# Kinloom plugin authoring guide

**Diataxis mode:** Tutorial and reference.

This guide is for TypeScript developers writing custom plugins for `Tiberriver256/kinloom`—an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit built with TypeScript, React, a CLI, and Cloudflare Workers, D1, and R2. If you are an archive administrator who wants to install or configure an existing plugin, go to [Plugin settings](../plugin-settings.md) and [Configuration reference](../admin/configuration.md).

All Kinloom plugins remain **off by default**. An unconfigured archive registers zero plugin HTTP routes, renders zero plugin UI panels, and executes zero plugin SQL statements.

> **Warning:** Living-person privacy applies to every data hook. Check whether incoming `Person` records are raw (`ctx.ports.repository.loadActiveSnapshot()`, CLI `verifyChecks`) or pre-filtered (`bundle` in public mode, `personRelated` slot). Always call `ctx.ports.repository.getLivingPersonIds()` on server writes and `applyPrivacyFilter()` or `resolveEffectiveLiving()` from `@kinloom/core` before exposing personal data in exports, search indexes, or custom routes.

## Build your first Kinloom plugin in 30 minutes

In this tutorial, we will create one working plugin—**Archival Field Notes** (`archival-field-notes`)—for the synthetic **Alder Family Archive** (`archive.example.test`). By the end of these five linear steps, researchers can record source-backed field notes on deceased ancestors, read them at `/field-notes`, configure length limits in **Admin Settings**, and audit note coverage from the CLI.

Every TypeScript block tagged `ts kinloom-check` or `tsx kinloom-check` in this guide compiles against workspace `@kinloom/*` packages via `node scripts/check-docs.mjs --typecheck-snippets`.

### Step 1: Create the server plugin and scoped SQL migration

We start by defining a `KinloomServerPlugin` factory with a namespaced SQL migration (`plugin_field_notes_entries`), a declarative `settingsSchema`, Zod request validation, and an explicit living-person guard on writes. Import server plugin contracts from `@kinloom/core/plugin-sdk` and `@kinloom/server/plugin-sdk` so extracted packages avoid internal package paths.

> **Warning:** Server route handlers receive raw repository access through `ctx.ports.repository`. Before saving or returning person-linked records, check `ctx.ports.repository.getLivingPersonIds()` so living people never receive public notes, portraits, or exact birth dates.

```ts kinloom-check
import type {
  KinloomServerPluginContext,
  PluginSettingsSchema,
  PluginSqlMigration,
} from '@kinloom/core/plugin-sdk';
import type { KinloomServerPlugin } from '@kinloom/server/plugin-sdk';
import { z } from 'zod';

export const FIELD_NOTES_PLUGIN_ID = 'archival-field-notes';
export const FIELD_NOTES_DATABASE_NAMESPACE = 'field_notes';
export const FIELD_NOTES_API_PREFIX = '/api/plugins/field-notes';

export const FIELD_NOTES_MIGRATIONS: readonly PluginSqlMigration[] = [
  {
    version: 1,
    id: '0001_field_notes_initial',
    description:
      'Create namespaced archival field notes table and person index.',
    sql: `
      CREATE TABLE IF NOT EXISTS plugin_field_notes_entries (
        id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_plugin_field_notes_person
        ON plugin_field_notes_entries (person_id, created_at DESC);
    `,
  },
];

export const FIELD_NOTES_SETTINGS_SCHEMA: PluginSettingsSchema = {
  title: 'Archival Field Notes',
  description:
    'Configure researcher field notes and optional outbound webhook delivery.',
  preserveKeys: ['last_exported_at'],
  sections: [
    {
      id: 'runtime',
      title: 'Runtime status',
      fields: [
        {
          key: 'storage_adapter',
          label: 'Database adapter',
          type: 'readonly',
          defaultValue: 'unconfigured',
        },
      ],
    },
    {
      id: 'limits',
      title: 'Limits and delivery',
      fields: [
        {
          key: 'max_summary_chars',
          label: 'Maximum summary length',
          type: 'number',
          defaultValue: 280,
          integer: true,
          min: 40,
          max: 1000,
        },
        {
          key: 'webhook_token',
          label: 'Webhook signing token',
          type: 'string',
          secret: true,
          minLength: 16,
          helpText:
            'Write-only token. Kinloom never echoes secret values back.',
        },
      ],
    },
  ],
};

const FieldNoteRowSchema = z.object({
  id: z.string(),
  person_id: z.string(),
  summary: z.string(),
  created_at: z.string(),
});

const CreateFieldNoteBodySchema = z.object({
  person_id: z.string().min(1),
  summary: z.string().trim().min(1).max(1000),
});

export interface FieldNotesServerPluginOptions {
  readonly enabled?: boolean;
}

export function createFieldNotesServerPlugin(
  options: FieldNotesServerPluginOptions = {}
): KinloomServerPlugin {
  const enabled = options.enabled === true;
  let maxSummaryChars = 280;

  return {
    id: FIELD_NOTES_PLUGIN_ID,
    name: 'Archival Field Notes',
    version: '1.0.0',
    status: enabled ? 'active' : 'disabled',
    databaseNamespace: FIELD_NOTES_DATABASE_NAMESPACE,
    migrations: FIELD_NOTES_MIGRATIONS,
    settingsSchema: FIELD_NOTES_SETTINGS_SCHEMA,
    documentContributions: enabled
      ? {
          privacyDisclosures: [
            {
              id: 'field-notes-storage',
              summary:
                'Archival Field Notes stores researcher notes for deceased ' +
                'ancestors inside this archive database.',
            },
          ],
        }
      : undefined,
    getStatus: () => ({
      status: enabled ? 'active' : 'disabled',
      detail: enabled
        ? `max_summary_chars=${maxSummaryChars}`
        : 'Plugin disabled by configuration.',
    }),
    getReadonlySettings: ({ ports }) => ({
      storage_adapter: ports.pluginDatabaseFactory?.adapterKind ?? 'none',
    }),
    onSettingsUpdated: ({ values }) => {
      if (typeof values.max_summary_chars === 'number') {
        maxSummaryChars = values.max_summary_chars;
      }
    },
    onRevisionCommitted: async ({ headRevisionId }) => {
      void headRevisionId;
    },
    routes: enabled
      ? [
          {
            method: 'GET',
            pathPrefix: FIELD_NOTES_API_PREFIX,
            minRole: 'archive_read',
            async handle(ctx: KinloomServerPluginContext): Promise<Response> {
              if (!ctx.pluginDb) {
                return Response.json(
                  {
                    error: {
                      code: 'PLUGIN_DB_UNAVAILABLE',
                      message: 'Plugin DB is not configured.',
                    },
                  },
                  { status: 503 }
                );
              }
              const personId = ctx.url.searchParams.get('personId');
              const rows = personId
                ? await ctx.pluginDb.query(
                    'SELECT id, person_id, summary, created_at ' +
                      'FROM plugin_field_notes_entries ' +
                      'WHERE person_id = ? ORDER BY created_at DESC LIMIT 50',
                    [personId],
                    (raw) => FieldNoteRowSchema.parse(raw)
                  )
                : await ctx.pluginDb.query(
                    'SELECT id, person_id, summary, created_at ' +
                      'FROM plugin_field_notes_entries ' +
                      'ORDER BY created_at DESC LIMIT 50',
                    [],
                    (raw) => FieldNoteRowSchema.parse(raw)
                  );
              return Response.json({
                mode: ctx.mode ?? 'private',
                items: rows,
              });
            },
          },
          {
            method: 'POST',
            pathPrefix: FIELD_NOTES_API_PREFIX,
            minRole: 'editor',
            async handle(ctx: KinloomServerPluginContext): Promise<Response> {
              if (!ctx.pluginDb) {
                return Response.json(
                  {
                    error: {
                      code: 'PLUGIN_DB_UNAVAILABLE',
                      message: 'Plugin DB is not configured.',
                    },
                  },
                  { status: 503 }
                );
              }
              const body = CreateFieldNoteBodySchema.parse(
                await ctx.request.json()
              );
              if (body.summary.length > maxSummaryChars) {
                return Response.json(
                  {
                    error: {
                      code: 'VALIDATION_ERROR',
                      message: `Summary exceeds ${maxSummaryChars} characters.`,
                    },
                  },
                  { status: 422 }
                );
              }
              const livingIds = await ctx.ports.repository.getLivingPersonIds();
              if (livingIds.has(body.person_id)) {
                return Response.json(
                  {
                    error: {
                      code: 'LIVING_PERSON_FORBIDDEN',
                      message: 'Field notes apply only to deceased people.',
                    },
                  },
                  { status: 422 }
                );
              }
              const id = crypto.randomUUID();
              const createdAt = ctx.ports.clock.nowIso();
              await ctx.pluginDb.run(
                'INSERT INTO plugin_field_notes_entries ' +
                  '(id, person_id, summary, created_at) VALUES (?, ?, ?, ?)',
                [id, body.person_id, body.summary, createdAt]
              );
              return Response.json(
                {
                  id,
                  person_id: body.person_id,
                  summary: body.summary,
                  created_at: createdAt,
                },
                { status: 201 }
              );
            },
          },
        ]
      : [],
  };
}
```

### Step 2: Wire the server plugin into Cloudflare Workers

Next, we pass our server plugin to `createCloudflareWorker` from `@kinloom/worker`. The worker binds `D1PluginSettingsStore`, `D1PluginDatabaseFactory`, and `D1PageVisitStatsStore` automatically, and isolates hook errors through `onPluginError`:

```ts kinloom-check
import type { KinloomSiteConfig } from '@kinloom/core/plugin-sdk';
import type { KinloomServerPlugin } from '@kinloom/server/plugin-sdk';
import {
  createCloudflareWorker,
  type ExportedHandler,
  type KinloomWorkerEnv,
} from '@kinloom/worker';

export function buildArchiveWorker(
  siteConfig: KinloomSiteConfig,
  optionalPlugins: readonly KinloomServerPlugin[] = []
): ExportedHandler<KinloomWorkerEnv> {
  return createCloudflareWorker({
    siteConfig,
    plugins: optionalPlugins,
    onPluginError: (pluginId, error) => {
      console.error(`[kinloom:plugin:${pluginId}]`, error);
    },
  });
}
```

### Step 3: Build the React UI plugin and slots

Now we create a `KinloomUiPlugin` that mounts `/field-notes`, subscribes to live settings updates, and renders in the `indexWidgets` and `personRelated` slots. Import plugin contracts, hooks, and shared layout wrappers from `@kinloom/ui/plugin-sdk`, and use `@kinloom/tokens` semantic classes (`kl-stack`, `kl-cluster`) instead of hardcoded inline styles so light Cotton Rag and dark Warm Slate themes stay customizable.

> **Warning:** UI slots receive `bundle` and `person` according to the active session. While `personRelated` mounts strictly on deceased Person Profiles, `indexWidgets` and `personDetail` can receive living people in authenticated private sessions. Always guard with `!person.is_living` and `getDeceasedPersonById()` when displaying deceased-only artifacts.

```tsx kinloom-check
import { ArchivalCardGrid, PersonPortrait } from '@kinloom/ui';
import {
  ArchivalBanner,
  ArchivalEmptyState,
  ArchivalPageShell,
  ArchivalSection,
  type KinloomUiPlugin,
  useKinloomPluginContext,
  useKinloomPlugins,
} from '@kinloom/ui/plugin-sdk';
import type React from 'react';
import { useEffect, useState } from 'react';
import { z } from 'zod';

const FieldNotesResponseSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      person_id: z.string(),
      summary: z.string(),
      created_at: z.string(),
    })
  ),
});

type FieldNoteItem = z.infer<typeof FieldNotesResponseSchema>['items'][number];

const FieldNotesPage: React.FC = () => {
  const { apiClient, baseUrl, getDeceasedPersonById } =
    useKinloomPluginContext();
  const { subscribePluginSettings } = useKinloomPlugins();
  const [items, setItems] = useState<readonly FieldNoteItem[]>([]);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    return subscribePluginSettings('archival-field-notes', () => {
      setReloadNonce((n) => n + 1);
    });
  }, [subscribePluginSettings]);

  useEffect(() => {
    let cancelled = false;
    void apiClient
      .requestJson('/api/plugins/field-notes', (raw) =>
        FieldNotesResponseSchema.parse(raw)
      )
      .then((data) => {
        if (!cancelled) {
          setItems(data.items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setItems([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [apiClient, reloadNonce]);

  return (
    <ArchivalPageShell variant="wide">
      <ArchivalBanner>
        <div>
          <h1>Archival Field Notes</h1>
          <p>
            Source-backed research notes attached to deceased ancestors in this
            archive.
          </p>
        </div>
      </ArchivalBanner>
      <ArchivalSection>
        {items.length === 0 ? (
          <ArchivalEmptyState
            title="No field notes yet"
            description="Add a field note from any deceased Person Profile."
          />
        ) : (
          <ArchivalCardGrid>
            {items.map((note) => {
              const person = getDeceasedPersonById(note.person_id);
              return (
                <article key={note.id} className="kl-stack">
                  <div className="kl-cluster">
                    <PersonPortrait
                      name={person?.full_name ?? note.person_id}
                      src={person?.portrait_url}
                      baseUrl={baseUrl}
                      size="sm"
                    />
                    <strong>{person?.full_name ?? 'Archived ancestor'}</strong>
                  </div>
                  <p>{note.summary}</p>
                </article>
              );
            })}
          </ArchivalCardGrid>
        )}
      </ArchivalSection>
    </ArchivalPageShell>
  );
};

export function createFieldNotesUiPlugin(): KinloomUiPlugin {
  return {
    id: 'archival-field-notes',
    name: 'Archival Field Notes',
    version: '1.0.0',
    status: 'active',
    routes: [
      {
        path: '/field-notes',
        navLabel: 'Field Notes',
        navMatchPrefix: '/field-notes',
        navOrder: 50,
        navMinRole: 'public',
        component: FieldNotesPage,
      },
    ],
    slots: {
      indexWidgets: ({ bundle }) => {
        const deceasedCount =
          bundle?.people.filter((p) => !p.is_living).length ?? 0;
        return (
          <ArchivalSection aria-label="Field notes overview">
            <p>
              Field notes enabled for {deceasedCount} deceased people.
            </p>
          </ArchivalSection>
        );
      },
      personRelated: ({ person }) => {
        if (!person || person.is_living) {
          return null;
        }
        return (
          <ArchivalSection aria-label="Person field notes">
            <h2>Field notes for {person.full_name}</h2>
          </ArchivalSection>
        );
      },
    },
  };
}
```

### Step 4: Add the CLI subcommand and verification checks

Next, we implement `KinloomCliPlugin` to register `kinloom field-notes` plus custom `auditChecks` and `verifyChecks`.

> **Warning:** CLI `verifyChecks` receive raw `people` arrays directly from local YAML files, including living relatives. Never print living people's full names, exact birth dates, or addresses to `stdout` or log files.

```ts kinloom-check
import { EXIT_OK, type KinloomCliPlugin } from '@kinloom/cli';

export function createFieldNotesCliPlugin(): KinloomCliPlugin {
  return {
    id: 'archival-field-notes-cli',
    name: 'Archival Field Notes CLI',
    commands: [
      {
        name: 'field-notes',
        summary: 'Inspect local field notes configuration for this archive.',
        help:
          'Usage: kinloom field-notes [--json]\n\n' +
          'Prints field-notes plugin status for the current archive.',
        run: (args, ctx) => {
          const asJson = args.includes('--json');
          const title = ctx.siteConfig?.site.title ?? 'Unconfigured Archive';
          ctx.io.stdout(
            asJson
              ? `${JSON.stringify({ plugin: 'archival-field-notes', title })}\n`
              : `${title}: ready\n`
          );
          return EXIT_OK;
        },
      },
    ],
    auditChecks: [
      {
        id: 'field-notes-summary',
        name: 'Field Notes Summary Check',
        run: ({ patch }) => ({
          errors: [],
          warnings:
            typeof patch.notes === 'string' && patch.notes.trim().length > 0
              ? []
              : ['Staged patch has no researcher field note.'],
        }),
      },
    ],
    verifyChecks: [
      {
        id: 'field-notes-deceased-coverage',
        name: 'Deceased Ancestor Note Check',
        run: ({ people }) => {
          const deceasedCount = people.filter(
            (person) => !person.is_living
          ).length;
          return {
            errors: [],
            warnings:
              deceasedCount === 0
                ? ['Archive contains zero deceased people.']
                : [],
          };
        },
      },
    ],
  };
}
```

### Step 5: Verify the plugin locally

Apply your plugin SQL migrations against a local archive database and verify that the CLI discovers your extension cleanly:

```bash
npx kinloom migrate --local \
    --plugin-migrations ./migrations/plugins
```

The output is similar to the following:

```text
Applied 1 plugin migration(s) (archival-field-notes v1).
```

Open your local archive in the browser, go to **Field Notes** in the top navigation bar, and confirm that the empty-state banner renders cleanly in both light and dark themes. Continue to [Testing and publishing Kinloom plugins](testing-and-publishing-plugins.md) to add Vitest and Miniflare D1/R2 tests.

## Parsing historical dates with `@kinloom/core` EDTF helpers

> **Warning:** Never pass genealogical date strings to JavaScript's `new Date()`. Coercing Extended Date/Time Format (EDTF) strings into `Date` objects destroys reduced precision (`1985-04`), shifts dates across local time zones, and throws or produces `Invalid Date` on Level 1/2 qualifiers (`1984?`, `1789~`, `1789%`, `198X`, `1964/..`).

Always parse, sort, compare, and display historical dates through `@kinloom/core` EDTF helpers (`parseEdtfInterval`, `getCompiledEdtfMeta`, `formatEdtfDisplay`, `edtfSortKey`, `edtfToBounds`, `intervalsOverlap`, and `parseGedcomDateToEdtf`):

```ts kinloom-check
import {
  edtfSortKey,
  formatEdtfDisplay,
  getCompiledEdtfMeta,
  intervalsOverlap,
  parseEdtfInterval,
  parseGedcomDateToEdtf,
} from '@kinloom/core';

export interface NormalizedHistoricalDate {
  readonly raw: string;
  readonly displayDate: string;
  readonly year: number | null;
  readonly precision: string | null;
  readonly approximate: boolean;
  readonly sortKey: number;
}

export function normalizePluginDate(rawInput: string): NormalizedHistoricalDate {
  const edtf = rawInput.includes('ABT') || rawInput.includes('BET')
    ? parseGedcomDateToEdtf(rawInput)
    : rawInput;
  const interval = parseEdtfInterval(edtf);
  const meta = getCompiledEdtfMeta(edtf);

  return {
    raw: edtf,
    displayDate: formatEdtfDisplay(edtf),
    year: meta.year,
    precision: interval?.precision ?? null,
    approximate: interval?.approximate ?? false,
    sortKey: edtfSortKey(edtf),
  };
}

export function didLivesOverlap(
  birthA: string,
  deathA: string,
  birthB: string,
  deathB: string
): boolean {
  const aStart = getCompiledEdtfMeta(birthA).timeMin;
  const aEnd = getCompiledEdtfMeta(deathA).timeMax;
  const bStart = getCompiledEdtfMeta(birthB).timeMin;
  const bEnd = getCompiledEdtfMeta(deathB).timeMax;
  return intervalsOverlap(aStart, aEnd, bStart, bEnd);
}
```

Use the `@kinloom/core` EDTF functions below when handling fuzzy dates in plugins:

| Function | Input examples | Description |
| --- | --- | --- |
| `parseEdtfInterval(raw)` | `'1985-04'`, `'1789~'`, `'198X'`, `'1906-08/1910-12'` | Parses an EDTF string into a `ParsedEdtfInterval` with `precision`, `approximate`, `startMs`, and `endMs`. |
| `getCompiledEdtfMeta(edtf)` | `'1984?'`, `'1964/..'`, `null` | Returns cached `timeMin`, `timeMax`, `displayDate`, and `year` for sorting and filtering. |
| `formatEdtfDisplay(edtf)` | `'1789~'`, `'198X'` | Produces human-readable display strings while preserving underlying precision. |
| `edtfSortKey(edtf)` | `'1884~'`, `'1884-05-12'` | Computes a deterministic numeric sort key without constructing `Date` objects. |
| `parseGedcomDateToEdtf(raw)` | `'ABT 1884'`, `'BET 1880 AND 1885'` | Converts GEDCOM date phrases (`ABT`, `BEF`, `AFT`, `BET...AND`, `FROM...TO`) into EDTF strings. |

## Handling GEDCOM 7.0 extensions and legacy 5.5.1 encodings

Plugins that import or export GEDCOM files must follow Kinloom's character-encoding, privacy, and extension-tag contracts. Use `@kinloom/core` GEDCOM helpers (`parseGedcomText`, `buildFilteredGedcom7`, `escapeGedcomValue`, `unescapeGedcomValue`, and `formatEdtfToGedcomDate`) instead of hand-rolled string splitting:

```ts kinloom-check
import {
  type ArchiveBundle,
  buildFilteredGedcom7,
  escapeGedcomValue,
  formatEdtfToGedcomDate,
  parseGedcomText,
  unescapeGedcomValue,
} from '@kinloom/core';

export function exportDeceasedBranchGedcom7(bundle: ArchiveBundle): string {
  const placesById = new Map(bundle.places.map((p) => [p.id, p]));
  const sourcesById = new Map(bundle.sources.map((s) => [s.id, s]));
  const deceased = bundle.people.filter((p) => !p.is_living);

  const gedcom = buildFilteredGedcom7({
    people: deceased,
    bundle,
    placesById,
    sourcesById,
    includeRedactedLiving: false,
  });

  // Verify round-trip parsing and @-escaping helpers.
  const parsed = parseGedcomText(gedcom);
  const escaped = escapeGedcomValue('@archive-note');
  void unescapeGedcomValue(escaped);
  void formatEdtfToGedcomDate('1884~');
  void parsed.indis.size;
  return gedcom;
}
```

> **Warning:** `buildFilteredGedcom7` emits `1 RESN CONFIDENTIAL` on living `INDI` records when `siteConfig.privacy.markGedcomLivingConfidential` is enabled and excludes redacted living stubs unless `includeRedactedLiving: true` is passed. Custom GEDCOM export plugins must apply the same living-person filter before serializing any `INDI` or `FAM` record.

Follow these four rules in every GEDCOM import or export plugin:

- **GEDCOM 7.0 `HEAD.SCHMA` extension declarations:** Prefix every custom extension tag with an underscore (`_`) and declare its URI mapping inside `HEAD.SCHMA` (`1 SCHMA` followed by `2 TAG _KINLOOM_NOTE https://archive.example.test/ns/note`) when generating GEDCOM 7.0 files.
- **GEDCOM 5.5.1 `_TAG` round-trip preservation:** Preserve unrecognized `_`-prefixed extension tags during import/export round-trips instead of silently discarding researcher data.
- **Strict UTF-8 for GEDCOM 7.0:** Emit UTF-8 streams (allowing an optional leading `U+FEFF` BOM while forbidding C0 control characters other than tab, CR, and LF) and double only a leading `@` character with `escapeGedcomValue`.
- **Legacy ANSEL, CP1252, and UTF-16 transcoding for GEDCOM 5.5.1:** Inspect `HEAD.CHAR` on incoming GEDCOM 5.5.1 files and transcode legacy `ANSEL`, `ANSI`/`CP1252`, or `UTF-16` payloads to UTF-8 before calling `parseGedcomText` so diacritics and non-Latin scripts remain intact.

## Server plugin routes, settings, SQL isolation, and lifecycle hooks

### Route roles, CSRF checks, and reserved server prefixes

`createKinloomServer` runs `validateAndCompilePluginRoutes(plugins)` at startup and throws a `RangeError` if any plugin ID is empty or duplicated, if two routes overlap on method and prefix, or if a route collides with `RESERVED_SERVER_ROUTE_PREFIXES` (`packages/server/src/http/router.ts`). See [Reserved server route prefixes](plugin-api-reference.md#reserved-server-route-prefixes) for the full canonical list of reserved prefixes.

Mount all plugin HTTP endpoints under `/api/plugins/PLUGIN_SLUG`. Before calling `route.handle(ctx)`, Kinloom enforces same-origin CSRF checks (`enforceCsrfOrigin`, rejecting mismatched cookie-authenticated writes with `403 CSRF_ORIGIN_MISMATCH`) and `PluginRouteMinRole`. For non-browser public callers such as RFC 8058 unsubscribe endpoints or cryptographically verified webhooks, a route may set `csrfExempt: true` to skip `enforceCsrfOrigin`, but `validateAndCompilePluginRoutes` throws a `RangeError` at startup if `csrfExempt: true` is paired with any `minRole` other than `'public'`. Every `csrfExempt: true` route must verify an HMAC signature or signed token before changing state.

| Role value | Access level | Description |
| --- | --- | --- |
| `'public'` | Unauthenticated | Accessible to all visitors, including anonymous requests on private archives. |
| `'archive_read'` | Mode-dependent | Resolves to `'public'` when `ctx.mode === 'public'` and `'viewer'` when `ctx.mode === 'private'`. |
| `'viewer'` | Authenticated | Requires an active invite link, enrolled user, or `read_backup` / `write_batch` agent token. |
| `'editor'` | Contributor | Requires an enrolled `editor` or `admin` user, or a `write_batch` agent token. |
| `'admin'` | Administrator | Requires an `admin` user; non-admins receive `403 ADMIN_REQUIRED`. |

### Sequential execution order and lifecycle hooks

Server plugins execute sequentially in the order declared in the host `plugins` array. Design plugins to be order-independent whenever possible, and document explicitly if a plugin must run before or after another hook.

| Hook or property | Data filter state | Description |
| --- | --- | --- |
| `getStatus()` | No person records | Returns `{ status: 'active' \| 'disabled' \| 'degraded', detail?: string }` for `/api/admin/system`. |
| `onRevisionCommitted` | Raw committed revisions | Runs after `WikiWriteService` commits revisions; receives `{ revisions, headRevisionId }`. |
| `onScheduled` | Raw repository and `pluginDb` | Runs on cron ticks via `runPluginScheduledHooks` with per-plugin error isolation; apply living-person filters before outbound delivery. |
| `onUserDeleted` | Normalized lowercase email | Runs after user deletion via `runPluginUserDeletedHooks` with per-plugin error isolation; remove plugin-owned subscriber or preference rows. |
| `onPluginVersionUpdated` | Raw repository and `pluginDb` | Runs as a best-effort sync after `SiteUpdateService` completes a version update; receives `{ previousVersion, targetVersion, siteConfig, ports, mode }`. |
| `resolveOgContent` | Raw input; must redact | Resolves Open Graph metadata and optional `recipeJsonLd` for plugin routes; `resolvePluginOgContentForRoute` applies defense-in-depth living-person redaction and isolates errors. |
| `listPublicSitemapRoutes` | Raw input; public mode only | Returns public indexable route paths and a cache `watermark` for `/sitemap.xml` with error isolation; exclude living-person routes and return `null` when plugin tables are unmigrated. |
| `onRequestStart`, `onResponse`, `onError` | Bounded route templates | Observes `normalizeServerRouteTemplate` paths, `Server-Timing` spans, cache status, and HTTP status codes. |
| `onSecurityEvent` | Structured telemetry | Subscribes to `SERVER_SECURITY_EVENT_TYPES` security events. |
| `documentContributions` | Public HTML shell | Adds scoped `csp` (`scriptSrc`, `connectSrc`), idempotent `bodyEndHtml` snippets on 2xx HTML pages outside `/api`, `/media`, `/sources`, `/og`, and `/data`, and `privacyDisclosures` rendered on `/privacy`. |
| `documentation` / `changelog` | Admin metadata | Registers structured `PluginDocumentation` bundles and `ChangelogEntry` arrays surfaced in Admin Docs and Changelogs. |
| `onPluginError` | Error isolation | Configured on `createKinloomServer` or `createCloudflareWorker` to log hook failures without breaking user requests. |

### Scoped SQL migrations and isolated storage

Plugins storing relational data declare `databaseNamespace` matching `/^[a-z][a-z0-9_]{1,24}$/` and ordered `migrations: readonly PluginSqlMigration[]`. Every table and view must start with `plugin_PLUGIN_NAMESPACE_`, and every index must start with `idx_plugin_PLUGIN_NAMESPACE_`.

Both registration-time DDL validation (`validatePluginMigrationSql`) and runtime query guards (`assertScopedPluginSql`) reject `ATTACH`, `DETACH`, `PRAGMA`, `VACUUM`, `REINDEX`, `CREATE TRIGGER`, schema-qualified targets (`main.*`), `sqlite_*` catalogs, and all protected core tables in `FORBIDDEN_PLUGIN_CORE_TABLES` (see [SQL namespace and scope guard rules](plugin-api-reference.md#sql-namespace-and-scope-guard-rules) for the full canonical list). Runtime violations throw `KinloomHttpError(500, 'PLUGIN_SQL_SCOPE_VIOLATION', ...)`.

## UI plugin slots, reserved routes, and styling rules

`validateAndCompileUiPlugins` (`packages/ui/src/plugins/validatePlugins.ts`) throws a `RangeError` on empty or duplicate plugin IDs, duplicate routes, non-finite `navOrder`, duplicate `entityEditForms` or `entityCreateForms` overrides, or collisions with `RESERVED_UI_ROUTE_PATHS` (see [UI plugin contracts](plugin-api-reference.md#ui-plugin-contracts-kinloomui) for the full canonical list).

All 14 slots in `KinloomUiPluginSlots` (`packages/ui/src/plugins/types.ts`) receive `KinloomUiPluginSlotContext`:

| Slot name | Host surface | Context entities | Description |
| --- | --- | --- | --- |
| `indexHero` | `IndexPage` header band | `bundle`, `siteConfig` | Renders a featured banner above the archive index. |
| `indexWidgets` | `IndexPage` widget shelf | `bundle`, `siteConfig` | Renders below `indexHero` and above the people filter bar. |
| `personDetail` | `PersonPage` main column | `person` | Adds custom panels inside a Person Profile. |
| `personRelated` | `PersonPage` below media gallery | `person` (deceased only) | Renders strictly on deceased Person Profiles for linked plugin artifacts. |
| `narrativeHeader` | Narrative reader header | `narrative` | Adds metadata or audio controls above a Biography or Family Story. |
| `placeDetail` | `PlacePage` main column | `place` | Adds local history widgets or gazetteer panels to a Place Profile. |
| `sourceReaderFooter` | `SourceReaderDrawer` footer | `bundle`, `siteConfig` | Adds citation or action controls at the bottom of the Source Reader. |
| `evidenceExtra` | `EvidencePage` | `bundle`, `siteConfig` | Adds audit or inventory panels alongside Sources. |
| `appShell` | Root shell sibling to routes | `bundle`, `session`, `capabilities` | Persists across navigation for audio bars or visit beacons. |
| `topBarNav` | `ExplorerTopBar` desktop nav | `session`, `capabilities` | Adds inline navigation items alongside core links. |
| `topBarMobileMenu` | `ExplorerTopBar` mobile menu | `session`, `capabilities` | Adds matching items to the mobile navigation drawer. |
| `topBarAccountPreferences` | `TopBarAccountMenu` dropdown | `session`, `capabilities` | Adds signed-in member preference controls inside the account menu dropdown. |
| `footer` | `KinloomFooter` | `siteConfig` | Adds quiet colophon or disclosure links in the site footer. |
| `adminSettings` | `AdminSettingsShell` | `session`, `capabilities` | Adds admin-only panels alongside automatic `settingsSchema` forms. |

UI plugins may also contribute `mediaRenderers`, `entityEditForms`, `entityCreateForms`, `provider`, `onboardingSteps` / `getOnboardingSteps`, `tutorialChapters` / `getTutorialChapters`, `documentation`, and `changelog` (`packages/ui/src/plugins/types.ts`).

### Public Plugin SDK subpaths and `PluginSdkPrimitives`

Extracted `@kinloom/plugin-*` packages should import public contracts and shared UI wrappers from the narrow `plugin-sdk` subpaths rather than internal package files:

- **`@kinloom/core/plugin-sdk`:** Server plugin contracts, `PluginSettingsSchema` helpers, `PluginSqlMigration`, living-person privacy guards (`applyPrivacyFilter`, `resolveEffectiveLiving`, `scrubLivingNames`), MCP/WebMCP contribution types, and SSRF IP helpers.
- **`@kinloom/server/plugin-sdk`:** HTTP primitives (`jsonResponse`, `readJsonBody`, `KinloomHttpError`), lifecycle and security event types, SQL migration validators (`validatePluginMigrations`, `assertValidPluginNamespace`), crypto/CSP helpers, and living-person server guards.
- **`@kinloom/ui/plugin-sdk`:** `KinloomUiPlugin` types, `useKinloomPluginContext`, `useKinloomPlugins`, `ArchivalLayout` and `ArchivalPrimitives` wrappers, form/a11y hooks, and six semantic UI primitives from `PluginSdkPrimitives`: `PluginAdminPanel`, `PluginAdminFieldset`, `PluginAdminFeedbackBanner`, `PluginKpiGrid`, `PluginTopBarNavLink`, and `PluginFooterLink`.

```tsx kinloom-check
import {
  PluginAdminFeedbackBanner,
  PluginAdminFieldset,
  PluginAdminPanel,
  PluginFooterLink,
  PluginKpiGrid,
  PluginTopBarNavLink,
} from '@kinloom/ui/plugin-sdk';
import type React from 'react';

export const FieldNotesAdminSummary: React.FC<{ readonly count: number }> = ({
  count,
}) => (
  <PluginAdminPanel
    heading="Archival Field Notes"
    subtitle="Review note totals and jump to the public notes shelf."
    headerActions={
      <PluginTopBarNavLink to="/field-notes" active={false}>
        Open Field Notes
      </PluginTopBarNavLink>
    }
  >
    <PluginAdminFeedbackBanner tone="info">
      Living-person guards remain active on all write routes.
    </PluginAdminFeedbackBanner>
    <PluginKpiGrid
      items={[
        {
          key: 'notes-total',
          label: 'Recorded notes',
          value: String(count),
          meta: 'Deceased people only',
        },
      ]}
    />
    <PluginAdminFieldset
      legend="Plugin links"
      description="Navigate to plugin surfaces using shared shell styles."
    >
      <PluginFooterLink to="/field-notes">Field Notes index</PluginFooterLink>
    </PluginAdminFieldset>
  </PluginAdminPanel>
);
```

## Plugin manifest hygiene, path normalization, and settings conventions

Apply these hygiene rules before publishing or submitting a plugin:

- **Naming and IDs:** Use lowercase Basic Latin letters and hyphens only for plugin `id` values (omitting `-plugin` or `kinloom` prefixes where practical). Keep `name` concise, unique, and free of emoji or redundant `Kinloom` / `Plugin` words.
- **Descriptions:** Start every plugin `description` with an imperative verb, keep it at 250 characters or fewer, capitalize proper nouns accurately (GEDCOM, EDTF, Markdown, PDF), and end with a period.
- **Runtime boundaries:** Keep `./server` entrypoints free of Node.js-only APIs (`node:fs`, `node:os`, `node:child_process`) so they run inside Cloudflare Worker isolates; isolate Node.js code inside `./cli`.
- **Path normalization:** Normalize any user-supplied archive or R2 path by converting `\` and duplicate `/` to single `/`, stripping leading and trailing slashes, replacing non-breaking spaces (`\u00A0`), and applying Unicode NFC normalization.
- **Deterministic cleanup:** Return unsubscribe callbacks from `useEffect` (such as `subscribePluginSettings`) and abort in-flight requests on unmount so plugin reloads leak zero listeners.
- **Settings tab sentence case:** Use sentence case for `settingsSchema` section titles and field labels (`Maximum summary length`, not `Maximum Summary Length`), omit redundant words like `Settings` from section headings, and list auxiliary non-secret keys in `preserveKeys`.
- **Clean production output:** Rename starter boilerplate, remove sample code, avoid default cross-OS hotkeys, and route genuine errors through `onPluginError` instead of leaving debug `console.log` statements behind.

## Built-in reference plugins in this repository

Inspect these shipped, off-by-default plugins as working examples of every contract above:

- **Observability and Page Visit Stats:** `packages/server/src/plugins/workersObservability.ts`, `packages/server/src/plugins/pageVisitStats.ts`, `packages/ui/src/plugins/observabilityStatsPlugin.tsx`, and `packages/cli/src/plugins/syntheticProbe.ts` ([Observability guide](../observability.md)).
- **Open Finance and Donations:** `packages/server/src/plugins/openFinance.ts` and `packages/ui/src/plugins/openFinancePlugin.tsx` ([Open Finance guide](../open-finance.md)).
- **Archival Book Publishing:** `packages/server/src/plugins/bookPublishing/serverPlugin.ts`, `packages/ui/src/plugins/bookPublishingPlugin.tsx`, and `packages/cli/src/plugins/bookPublishing.ts` ([Book Publishing guide](../book-publishing.md)).
- **Family Recipes (database-backed):** `packages/server/src/plugins/recipes/` and `packages/ui/src/plugins/recipesPlugin.tsx`.

## Related topics

- [Testing and publishing Kinloom plugins](testing-and-publishing-plugins.md)
- [Specialty Stories authoring guide](specialty-stories.md)
- [Plugin settings reference](../plugin-settings.md)
- [Kinloom architecture overview](architecture.md)
- [Kinloom ubiquitous language](../ubiquitous-language.md)

## Troubleshooting

- **"PLUGIN_SQL_SCOPE_VIOLATION" at runtime:** Your SQL statement referenced a core table, a `sqlite_*` catalog, or a table missing the `plugin_PLUGIN_NAMESPACE_` prefix. Rename all plugin tables to `plugin_PLUGIN_NAMESPACE_*` and indexes to `idx_plugin_PLUGIN_NAMESPACE_*`.
- **"CSRF_ORIGIN_MISMATCH" (HTTP 403) on plugin `POST`/`PUT`/`PATCH`/`DELETE`:** Cookie-authenticated writes require a same-origin `Origin` header. Send requests through `apiClient.requestJson()` from `useKinloomPluginContext()` or include a matching `Origin` header in server tests.
- **"PLUGIN_DB_UNAVAILABLE" (HTTP 503):** Your server plugin declared routes reading `ctx.pluginDb`, but either `databaseNamespace` is missing on the plugin or `ports.pluginDatabaseFactory` was not wired on the server host. Set `databaseNamespace` on the plugin and pass `D1PluginDatabaseFactory` (or an in-memory factory in tests).
- **`RangeError` from `validateAndCompilePluginRoutes` or `validateAndCompileUiPlugins`:** Two plugins share an `id`, a route overlaps a reserved prefix, or two plugins register the same `entityEditForms` key. Move HTTP routes under `/api/plugins/PLUGIN_SLUG` and verify unique plugin IDs.
- **`CliPluginValidationError` when running `kinloom`:** Your CLI plugin command or check ID collided with `CORE_CLI_COMMANDS`, `RESERVED_AUDIT_CHECK_IDS`, or `RESERVED_VERIFY_CHECK_IDS` (`packages/cli/src/plugins.ts`). Prefix check IDs with your plugin slug.
