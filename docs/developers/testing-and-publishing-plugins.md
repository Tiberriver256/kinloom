# Testing and publishing Kinloom plugins

**Diataxis mode:** How-to and reference.

This guide is for developers testing, packaging, and publishing plugins for `Tiberriver256/kinloom`—an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit. If you have not built your plugin yet, start with the [Kinloom plugin authoring guide](plugin-authoring.md).

Every Kinloom plugin must pass behavioral tests against both fast in-memory ports and real SQLite/D1 semantics before publication, enforce living-person privacy redaction, and meet Kinloom's `>= 90%` V8 coverage bar.

## Test server plugins with Vitest fixtures and Miniflare D1/R2

### Fast in-memory server harness for RBAC and CSRF

Use `createInMemoryServerPorts` and `createKinloomServer` from `@kinloom/server` to exercise real HTTP routing, cookie signing, RBAC, CSRF origin validation, secret non-echo, and SQL isolation without network sockets:

```ts kinloom-check
import { parseKinloomConfigYaml } from '@kinloom/core';
import {
  createInMemoryServerPorts,
  createKinloomServer,
  type KinloomServerPlugin,
} from '@kinloom/server';

const SAMPLE_CONFIG_YAML = `
schemaVersion: 1
site:
  title: Alder Family Archive
  familyName: Alder Family
  gedcomSourceName: ALDER_ARCHIVE
defaultBranchId: alder
branches:
  - id: alder
    label: Alder Line
    rootPersonId: p_alder_01
`;

export async function verifyPluginAccessControl(
  plugin: KinloomServerPlugin
): Promise<void> {
  const siteConfig = parseKinloomConfigYaml(SAMPLE_CONFIG_YAML);
  const ports = createInMemoryServerPorts(siteConfig);
  ports.plugins = [plugin];

  const privateServer = createKinloomServer({
    siteConfig,
    ports,
    mode: 'private',
    sessionSecret: 'synthetic-test-session-secret-32-chars',
    bootstrapAdminEmail: 'steward@archive.example.test',
  });

  // 1. Anonymous caller on a private archive receives 401 for archive_read.
  const anonRes = await privateServer.fetch(
    new Request('https://archive.example.test/api/plugins/field-notes', {
      method: 'GET',
    })
  );
  if (anonRes.status !== 401) {
    throw new Error(
      `Expected 401 for anonymous private read, got ${anonRes.status}`
    );
  }

  // 2. Cross-origin state-changing requests fail CSRF origin validation.
  const csrfRes = await privateServer.fetch(
    new Request('https://archive.example.test/api/plugins/field-notes', {
      method: 'POST',
      headers: {
        origin: 'https://untrusted.example.org',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ person_id: 'p_alder_01', summary: 'Note' }),
    })
  );
  if (csrfRes.status !== 403) {
    throw new Error(`Expected 403 CSRF_ORIGIN_MISMATCH, got ${csrfRes.status}`);
  }
}
```

### Fixture-based privacy filter and SQL isolation tests

Store synthetic YAML and JSON fixtures under a `__fixtures__/` directory next to your test suite using culturally diverse fictional names (`Sidney Jones`, `Zhang Wei`, `Alex Garcia`) and RFC-reserved domains (`archive.example.test`, `alex@example.com`). Verify both `@kinloom/core` living-person redaction (`applyPrivacyFilter`) and SQL migration isolation (`validatePluginMigrations`) directly:

```ts kinloom-check
import {
  applyPrivacyFilter,
  type PluginSqlMigration,
} from '@kinloom/core';
import { validatePluginMigrations } from '@kinloom/server';
import {
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  createSyntheticSiteConfig,
} from '@kinloom/server/testing';

export function verifyPrivacyAndSqlFixtures(): void {
  const siteConfig = createSyntheticSiteConfig();
  const deceased = createSyntheticHistoricalPerson({
    id: 'p_sidney_jones',
    full_name: 'Sidney Jones',
  });
  const living = createSyntheticLivingPerson({
    id: 'p_zhang_wei',
    full_name: 'Zhang Wei',
  });

  const filtered = applyPrivacyFilter([deceased, living], [], [], 'public', {
    privacy: siteConfig.privacy,
    referenceYear: 2026,
  });

  const redactedLiving = filtered.people.find((p) => p.id === 'p_zhang_wei');
  if (!redactedLiving || redactedLiving.full_name !== 'Living') {
    throw new Error('Living person record was not redacted to Living.');
  }

  const validMigrations: readonly PluginSqlMigration[] = [
    {
      version: 1,
      id: '0001_field_notes_initial',
      description: 'Create namespaced field notes table.',
      sql:
        'CREATE TABLE IF NOT EXISTS plugin_field_notes_entries ' +
        '(id TEXT PRIMARY KEY, person_id TEXT NOT NULL);',
    },
  ];
  validatePluginMigrations({
    id: 'archival-field-notes',
    databaseNamespace: 'field_notes',
    migrations: validMigrations,
  });
}
```

### Mandatory server plugin test matrix

Cover all five behavioral categories in every server plugin test suite:

| Test category | Verification target | Description |
| --- | --- | --- |
| RBAC and visibility modes | `401`, `403`, `private` vs. `public` | Assert `401 UNAUTHORIZED` for anonymous callers, `403 FORBIDDEN` or `403 ADMIN_REQUIRED` for insufficient roles, and both `private` and `public` behavior for `'archive_read'` routes. |
| CSRF protection | `403 CSRF_ORIGIN_MISMATCH` | Send cookie-authenticated `POST`, `PUT`, `PATCH`, and `DELETE` requests with missing or cross-origin `Origin` headers and assert `403`. |
| Secret non-echo (`settingsSchema`) | `PUT`/`GET` `/api/admin/plugin-settings` | Save a secret via `{ action: 'set', value: 'synthetic-token' }` and assert that `GET`, `PUT`, and `/api/admin/system` return `{ configured: true, updated_at }` without echoing `'synthetic-token'`, while preserving `preserveKeys`. |
| SQL namespace isolation | `RangeError` and `500 PLUGIN_SQL_SCOPE_VIOLATION` | Assert `validatePluginMigrations` throws `RangeError` for core table references (`users`, `entities`, `plugin_settings`, `plugin_migrations`) and runtime queries outside `plugin_PLUGIN_NAMESPACE_*` throw `KinloomHttpError(500, 'PLUGIN_SQL_SCOPE_VIOLATION', ...)`. |
| Miniflare D1 and R2 parity | `runBackendAdapterContractTests` | Run shared contract suites against both in-memory adapters and real Miniflare D1/R2 databases using `D1PluginDatabaseFactory` and `runD1PluginMigrations`, including `EXPLAIN QUERY PLAN` assertions on hot queries. |

### Run backend adapter contract suites against Miniflare D1 and R2

If your plugin implements a storage adapter or SQL repository, pair an in-memory harness with a Miniflare D1 and R2 harness (matching `packages/worker/src/pluginsMultiIsolate.test.ts`). Reuse `runBackendAdapterContractTests` from `@kinloom/server/testing` for full backend adapters or follow `runRecipesRepositoryContractSuite` (`packages/server/src/plugins/recipes/recipesRepositoryContractSuite.ts`) for plugin-specific SQL repositories:

```ts kinloom-check
import {
  type BackendAdapterContractFactory,
  runBackendAdapterContractTests,
} from '@kinloom/server/testing';

export function registerCustomAdapterContractSuite(
  createHarness: BackendAdapterContractFactory
): void {
  runBackendAdapterContractTests('Custom D1 + R2 Adapter', createHarness);
}
```

When running Miniflare D1 tests, apply the core SQL migrations (`0001_initial.sql` through `0006_plugin_migrations.sql`) to an empty test database, run `runD1PluginMigrations(db, [plugin])` from `@kinloom/worker`, and dispose the `Miniflare` instance in `afterAll` so Vitest exits cleanly.

## Test UI and CLI plugins

### UI behavioral and registration tests

- **Fail-fast startup validation:** Call `validateAndCompileUiPlugins` directly in unit tests to assert `RangeError` on empty or duplicate IDs, reserved route collisions (`RESERVED_UI_ROUTE_PATHS`), duplicate dynamic routes, and duplicate `entityEditForms` or `entityCreateForms` overrides.
- **Full shell integration:** Render `<KinloomApp siteConfig={siteConfig} dataSource={dataSource} initialEntries={['/field-notes']} plugins={[createFieldNotesUiPlugin()]} />` with Vitest and Testing Library, injecting a mock `PluginApiClient` or `fetchImpl` so tests run offline.
- **Settings bus sync:** Assert that saving settings in `PluginSettingsSection` notifies subscribed plugin components via `subscribePluginSettings` and updates rendered UI state.
- **Living-person redaction:** Confirm that `personRelated` slots and ancestor pickers (`searchDeceasedPeople`, `getDeceasedPersonById`) never render records with `is_living: true`.

### CLI plugin tests

- **Collision guards:** Pass your `KinloomCliPlugin` to `resolvePluginCommands([plugin])` (`@kinloom/cli`) and assert that command names, `auditChecks`, and `verifyChecks` never collide with built-in commands, `RESERVED_AUDIT_CHECK_IDS`, or `RESERVED_VERIFY_CHECK_IDS`.
- **Check execution:** Call `runRegisteredCheck(plugin.id, check, syntheticContext)` with synthetic YAML records and assert exact `ok`, `strictOk`, `errors`, and `warnings` arrays.
- **Auto-discovery:** Verify that `discoverSiteCliPlugins(tempDir)` loads your plugin from `extensions/PLUGIN_SLUG/cli.mjs` and from `kinloom.config.yaml` `plugins: []`.

### Coverage thresholds, Playwright E2E, and visual review

Match Kinloom's `>= 90%` V8 coverage bar across lines, statements, functions, and branches under `@vitest/coverage-v8`:

```bash
npm run test:coverage
```

Verify custom routes and slots in Playwright at mobile (`390x844`) and desktop (`1440x900`) viewports in both `light` and `dark` themes (`data-theme='dark'` and `prefers-color-scheme: dark`). Capture full-page and slot screenshots with `kinloom screenshots`:

```bash
kinloom screenshots \
    --url http://127.0.0.1:4173 \
    --out-dir ./plugin-ui-review \
    --plugin-routes /field-notes \
    --themes light,dark
```

See [UI screenshots guide](../ui-screenshots.md) for authentication and capture flags.

## Package and publish third-party npm plugins

Publish third-party plugins as pure ESM packages with explicit subpath `exports` so Cloudflare Worker runtimes never pull in React and browser bundles never pull in Node-only CLI modules.

### Recommended `package.json` template

Include bundled `.d.ts` type declarations, `files`, `exports`, `peerDependencies`, standardized npm `keywords` (`kinloom-plugin`, `genealogy`, `edtf`, `gedcom`, `oral-history`), and—for database-backed `@kinloom/plugin-*` packages—the `kinloom` manifest block plus a `./migrations` subpath export so `kinloom migrate` discovers SQL migrations automatically:

```json
{
  "name": "@kinloom/plugin-field-notes",
  "version": "1.0.0",
  "type": "module",
  "license": "MIT",
  "description": "Record source-backed archival field notes for deceased ancestors in Kinloom.",
  "keywords": [
    "kinloom-plugin",
    "genealogy",
    "edtf",
    "gedcom",
    "oral-history"
  ],
  "sideEffects": ["**/*.css"],
  "files": ["dist", "migrations", "versions.json"],
  "kinloom": {
    "pluginId": "archival-field-notes",
    "databaseNamespace": "field_notes",
    "migrationsExport": "./migrations"
  },
  "exports": {
    "./server": {
      "types": "./dist/server/index.d.ts",
      "import": "./dist/server/index.js"
    },
    "./ui": {
      "types": "./dist/ui/index.d.ts",
      "import": "./dist/ui/index.js"
    },
    "./cli": {
      "types": "./dist/cli/index.d.ts",
      "import": "./dist/cli/index.js"
    },
    "./migrations": {
      "types": "./dist/migrations/index.d.ts",
      "import": "./dist/migrations/index.js"
    }
  },
  "peerDependencies": {
    "@kinloom/cli": "^0.105.0",
    "@kinloom/core": "^0.105.0",
    "@kinloom/server": "^0.105.0",
    "@kinloom/tokens": "^0.105.0",
    "@kinloom/ui": "^0.105.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "react-router-dom": "^7.0.0"
  },
  "peerDependenciesMeta": {
    "@kinloom/cli": { "optional": true },
    "@kinloom/server": { "optional": true },
    "@kinloom/tokens": { "optional": true },
    "@kinloom/ui": { "optional": true },
    "react": { "optional": true },
    "react-dom": { "optional": true },
    "react-router-dom": { "optional": true }
  }
}
```

### Automatic CLI migration discovery (`kinloom` manifest and `./migrations`)

When an archive runs `kinloom migrate`, the CLI scans `dependencies` and `optionalDependencies` in the archive's `package.json` for installed `@kinloom/plugin-*` packages (`packages/cli/src/commands/ops/migrate/packagePlugins.ts`). For each package whose `package.json` declares `kinloom.migrationsExport`, the CLI enforces three rules:

- **`kinloom` manifest fields:** `pluginId` must be a non-empty string, `databaseNamespace` must pass `assertValidPluginNamespace()` (`/^[a-z][a-z0-9_]{1,24}$/`), and `migrationsExport` must be a relative subpath starting with `./` (typically `"./migrations"`).
- **Package `exports` resolution:** The package `exports` map must expose the exact `migrationsExport` subpath (`import`, `node`, or `default` target) resolving to a file inside the package directory.
- **Required `migrations` module export:** The loaded module must export a `migrations` array (either as a named export or on the default exported object) of `PluginSqlMigration` entries (`version`, `id`, `description`, `sql`) validated by `validatePluginMigrations()`. If the module also exports `pluginId` or `databaseNamespace`, they must match the `package.json` manifest exactly.

```ts kinloom-check
import type { PluginSqlMigration } from '@kinloom/core/plugin-sdk';

export const pluginId = 'archival-field-notes';
export const databaseNamespace = 'field_notes';

export const migrations: readonly PluginSqlMigration[] = [
  {
    version: 1,
    id: '0001_field_notes_initial',
    description: 'Create namespaced archival field notes table.',
    sql: `
      CREATE TABLE IF NOT EXISTS plugin_field_notes_entries (
        id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
];
```

### Compatibility mapping with `versions.json`

Include a root `versions.json` mapping each plugin version to its minimum compatible `@kinloom/core` release so archives running older Kinloom builds resolve compatible plugin versions cleanly:

```json
{
  "1.0.0": "0.105.0"
}
```

### Vite `resolve.dedupe` rule

Never bundle `react`, `react-dom`, `react-router-dom`, or `@kinloom/core` inside your plugin build output. Duplicate React or Router instances break `KinloomPluginContext` and hooks at runtime. In host Vite applications (matching `examples/demo/vite.config.ts`), configure deduplication explicitly:

```ts
export default {
  resolve: {
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
};
```

### Semantic versioning and lockstep releases

Core `@kinloom/*` packages release in lockstep using Conventional Commits via `scripts/release-version.mjs`:

- `BREAKING CHANGE` or `type!:` bumps the major version.
- `feat:` bumps the minor version.
- `fix:`, `perf:`, and `revert:` bump the patch version.
- `docs:`, `chore:`, `test:`, `ci:`, and `refactor:` do not trigger a release.

For external plugins, pin `peerDependencies` to compatible `@kinloom/*` minor ranges and run your Vitest suite against new Kinloom releases in CI.

## Pre-publish security and privacy checklist

Run every check below before publishing a plugin package or opening a pull request:

- [ ] **Default-off behavior:** Disabling the plugin registers zero routes, renders zero UI panels, and executes zero SQL statements.
- [ ] **Living-person privacy fence:** Public and viewer endpoints never return living-person portraits, exact birth dates, street addresses, or enrolled member emails. Reject writes attaching public artifacts to living people (`getLivingPersonIds()`).
- [ ] **Write-only secrets:** Credentials live in `settingsSchema` secret fields or Wrangler secrets, never in source code, `kinloom.config.yaml`, `GET` responses, or error logs.
- [ ] **XSS and CSP safety:** Render untrusted prose through `ArchivalMarkdown` or plain React text nodes. Never use `dangerouslySetInnerHTML`, and declare `documentContributions.csp` entries only for verified `https://` origins.
- [ ] **Privacy disclosure:** If your plugin stores visitor telemetry or sends browser requests to external origins, register a `ServerPrivacyDisclosure` under `documentContributions.privacyDisclosures`.
- [ ] **SQL isolation:** Every plugin table starts with `plugin_PLUGIN_NAMESPACE_` and every index starts with `idx_plugin_PLUGIN_NAMESPACE_`, with zero core-table or `sqlite_*` references.
- [ ] **Contrast and accessibility:** Custom components use `@kinloom/tokens` CSS variables, maintain `>= 44px` mobile tap targets, provide `:focus-visible` outlines, and remain legible in light and dark themes.
- [ ] **Leak, coverage, and doc gates:** Fixtures use synthetic PII (`archive.example.test`, `steward@archive.example.test`), V8 coverage meets `>= 90%`, and `npm run check:leaks` and `npm run check:docs` pass with zero findings.

## Related topics

- [Kinloom plugin authoring guide](plugin-authoring.md)
- [Specialty Stories authoring guide](specialty-stories.md)
- [Plugin settings reference](../plugin-settings.md)
- [UI screenshots guide](../ui-screenshots.md)
- [Kinloom architecture overview](architecture.md)

## Troubleshooting

- **"Invalid hook call" or `KinloomPluginContext` undefined at runtime:** Your plugin bundled its own copy of `react` or `react-router-dom`. Mark React and `@kinloom/*` packages as `external` in your bundler config and add `resolve.dedupe: ['react', 'react-dom', 'react-router-dom']` in the host Vite config.
- **"PLUGIN_SQL_SCOPE_VIOLATION" during Miniflare D1 tests:** A query in your repository touched an unprefixed table or a core table listed in `FORBIDDEN_PLUGIN_CORE_TABLES`. Scope every table to `plugin_PLUGIN_NAMESPACE_*` and route queries through `D1PluginDatabaseFactory`.
- **Vitest hangs after Miniflare D1/R2 tests finish:** An active `Miniflare` worker handle remained open. Call `await mf.dispose()` inside an `afterAll` hook.
- **Secret value appears in snapshot or diagnostic output:** A credential was stored in `values` instead of `secrets`, or declared without `secret: true` in `settingsSchema`. Mark the field `{ type: 'string', secret: true }` and verify with a non-echo assertion.
- **`node scripts/check-docs.mjs --typecheck-snippets` fails with `TS2307`:** Workspace packages have not been built into `dist/` yet. Run `npm run build` before running `node scripts/check-docs.mjs --typecheck-snippets`.
