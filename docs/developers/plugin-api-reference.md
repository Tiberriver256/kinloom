# Kinloom plugin API reference

This reference is for developers writing custom plugins for Kinloom (`Tiberriver256/kinloom`), an open-source, privacy-first, local-first collaborative family archive wiki and genealogy research toolkit. If you are building your first plugin step by step, start with the [Kinloom plugin authoring guide](plugin-authoring.md); if you are an archive administrator configuring an existing plugin, see [Archive configuration](../admin/configuration.md) and [Declarative plugin settings schema](../plugin-settings.md).

## Plugin API surface reference

Kinloom plugins stay off by default and extend up to four workspace surfaces: `@kinloom/server` (HTTP routes, lifecycle hooks, settings, and scoped SQL tables), `@kinloom/worker` (Cloudflare Workers wiring), `@kinloom/ui` (React routes, named slots, media renderers, form overrides, onboarding, and tutorials), and `@kinloom/cli` (subcommands, audit checks, and verify checks). Extracted plugins should import shared contracts from the narrow public SDK subpaths—`@kinloom/core/plugin-sdk`, `@kinloom/server/plugin-sdk`, and `@kinloom/ui/plugin-sdk`—rather than internal package paths.

| Plugin SDK subpath | Package | Primary exports |
| --- | --- | --- |
| `@kinloom/core/plugin-sdk` | `@kinloom/core` | `KinloomServerPlugin`, `KinloomServerPluginContext`, `KinloomServerPluginScheduledContext`, `KinloomServerPluginUserDeletedEvent`, `KinloomServerPluginVersionUpdatedEvent`, `PluginSettingsSchema`, `PluginSqlMigration`, `applyPrivacyFilter`, `scrubLivingNames`, MCP/WebMCP contribution types, and SSRF IP policy helpers. |
| `@kinloom/server/plugin-sdk` | `@kinloom/server` | `KinloomServerPlugin`, `KinloomHttpError`, `jsonResponse`, `readJsonBody`, `PluginOgResolveContext`, `ResolvedPluginOgContent`, `PluginSitemapRoutesContext`, `PluginSitemapRoutesResult`, `validatePluginMigrations`, `assertValidPluginNamespace`, `ServerDocumentContributions`, `ServerSecurityEvent`, crypto/CSP helpers, and `PageVisitStatsStore`. |
| `@kinloom/ui/plugin-sdk` | `@kinloom/ui` | `KinloomUiPlugin`, `KinloomUiPluginSlotContext`, `useKinloomPluginContext`, `useKinloomPlugins`, `ArchivalLayout` and `ArchivalPrimitives` wrappers, a11y hooks, and all six `PluginSdkPrimitives` components. |

The compiled TypeScript block below shows the complete factory and hook surface across `@kinloom/core/plugin-sdk`, `@kinloom/server/plugin-sdk`, `@kinloom/ui/plugin-sdk`, and `@kinloom/cli`:

```ts kinloom-check
import { EXIT_OK, type KinloomCliPlugin } from '@kinloom/cli';
import type { RevisionId, RevisionRecord } from '@kinloom/core';
import type {
  KinloomServerPluginContext,
  KinloomServerPluginReadonlySettingsContext,
  KinloomServerPluginRoute,
  KinloomServerPluginScheduledContext,
  KinloomServerPluginSettingsUpdatedEvent,
  KinloomServerPluginStatusContext,
  KinloomServerPluginUserDeletedEvent,
  KinloomServerPluginVersionUpdatedEvent,
  PluginRouteMinRole,
  PluginSettingsSchema,
  PluginSqlMigration,
  PluginStatusProbeResult,
} from '@kinloom/core/plugin-sdk';
import type { ServerPluginObservabilityFlags } from '@kinloom/server';
import type {
  KinloomServerPlugin,
  PluginOgResolveContext,
  PluginSitemapRoutesContext,
  PluginSitemapRoutesResult,
  ResolvedPluginOgContent,
  ServerDocumentContributions,
  ServerRequestErrorEvent,
  ServerRequestResponseEvent,
  ServerRequestStartEvent,
  ServerSecurityEvent,
} from '@kinloom/server/plugin-sdk';
import type {
  KinloomUiPlugin,
  KinloomUiPluginSlotContext,
} from '@kinloom/ui/plugin-sdk';
import { z } from 'zod';

export const CitationPluginOptionsSchema = z.object({
  enabled: z.boolean().default(false),
  maxNotesPerPerson: z.number().int().min(1).max(200).default(50),
});

export type CitationPluginOptions = z.input<typeof CitationPluginOptionsSchema>;

export function createCitationServerPlugin(
  rawOptions: CitationPluginOptions = {}
): KinloomServerPlugin {
  const options = CitationPluginOptionsSchema.parse(rawOptions);
  const role: PluginRouteMinRole = 'archive_read';
  const migrations: readonly PluginSqlMigration[] = [];
  const settingsSchema: PluginSettingsSchema = {
    title: 'Citation notes',
    sections: [
      {
        id: 'limits',
        title: 'Limits',
        fields: [
          {
            key: 'max_notes',
            label: 'Maximum notes per person',
            type: 'number',
            integer: true,
            min: 1,
            max: 200,
            defaultValue: options.maxNotesPerPerson,
          },
        ],
      },
    ],
  };

  const routes: readonly KinloomServerPluginRoute[] = options.enabled
    ? [
        {
          method: 'GET',
          pathPrefix: '/api/plugins/citation-notes',
          minRole: role,
          async handle(ctx: KinloomServerPluginContext): Promise<Response> {
            return Response.json({
              mode: ctx.mode ?? 'private',
              hasDb: Boolean(ctx.pluginDb),
            });
          },
        },
        {
          method: 'POST',
          pathPrefix: '/api/plugins/citation-notes/webhook',
          minRole: 'public',
          csrfExempt: true,
          async handle(_ctx: KinloomServerPluginContext): Promise<Response> {
            // Verify HMAC signature or signed token before mutating state.
            return Response.json({ ok: true });
          },
        },
      ]
    : [];

  const documentContributions: ServerDocumentContributions | undefined =
    options.enabled
      ? {
          privacyDisclosures: [
            {
              id: 'citation-notes-storage',
              summary: 'Stores citation notes for deceased people in D1.',
            },
          ],
        }
      : undefined;

  return {
    id: 'citation-notes',
    name: 'Citation Notes',
    version: '1.0.0',
    status: options.enabled ? 'active' : 'disabled',
    databaseNamespace: 'citation_notes',
    migrations,
    settingsSchema,
    documentContributions,
    routes,
    getStatus(
      _ctx?: KinloomServerPluginStatusContext
    ): PluginStatusProbeResult {
      return { status: options.enabled ? 'active' : 'disabled' };
    },
    getObservabilityFlags(): ServerPluginObservabilityFlags {
      return {
        enabled: options.enabled,
        serverTiming: false,
        securityTelemetry: false,
        webAnalytics: false,
      };
    },
    getReadonlySettings(
      ctx: KinloomServerPluginReadonlySettingsContext
    ): Readonly<Record<string, string>> {
      return { adapter: ctx.ports.repository.adapterKind ?? 'custom' };
    },
    onSettingsUpdated(
      _event: KinloomServerPluginSettingsUpdatedEvent
    ): void {
      // React to validated non-secret values and configuredSecrets flags.
    },
    async onRevisionCommitted(_event: {
      revisions: readonly RevisionRecord[];
      headRevisionId: RevisionId;
    }): Promise<void> {
      // Observe committed wiki revisions.
    },
    async onScheduled(_ctx: KinloomServerPluginScheduledContext): Promise<void> {
      // Execute periodic background work on cron ticks.
    },
    async onUserDeleted(_event: KinloomServerPluginUserDeletedEvent): Promise<void> {
      // Remove plugin-owned records for the normalized lowercase event.email.
    },
    async onPluginVersionUpdated(
      _event: KinloomServerPluginVersionUpdatedEvent
    ): Promise<void> {
      // Synchronize plugin state after a site version update succeeds.
    },
    async resolveOgContent(
      ctx: PluginOgResolveContext
    ): Promise<ResolvedPluginOgContent | null> {
      if (ctx.mode !== 'public' || ctx.kind !== 'recipe') {
        return null;
      }
      return {
        title: `Heirloom note: ${ctx.slug}`,
        summary: 'Privacy-filtered preview summary.',
        attributedPersonRedacted: false,
        recipeJsonLd: {
          title: `Heirloom note: ${ctx.slug}`,
          description: 'Privacy-filtered structured recipe metadata.',
          authorRedacted: false,
        },
      };
    },
    async listPublicSitemapRoutes(
      ctx: PluginSitemapRoutesContext
    ): Promise<PluginSitemapRoutesResult | null> {
      if (ctx.mode !== 'public') {
        return null;
      }
      return {
        routes: ['/citation-notes'],
        watermark: 'v1',
      };
    },
    onRequestStart(_event: ServerRequestStartEvent): void {},
    onSecurityEvent(_event: ServerSecurityEvent): void {},
    onError(_event: ServerRequestErrorEvent): void {},
    onResponse(_event: ServerRequestResponseEvent): void {},
  };
}

export function createCitationUiPlugin(): KinloomUiPlugin {
  return {
    id: 'citation-notes',
    name: 'Citation Notes',
    version: '1.0.0',
    slots: {
      personRelated: (_ctx: KinloomUiPluginSlotContext) => null,
    },
  };
}

export function createCitationCliPlugin(): KinloomCliPlugin {
  return {
    id: 'citation-notes-cli',
    name: 'Citation Notes CLI',
    commands: [
      {
        name: 'citation-notes',
        summary: 'Inspect citation notes plugin configuration.',
        help: 'Usage: kinloom citation-notes',
        run: (_args, ctx) => {
          ctx.io.stdout(`${ctx.siteConfig?.site.title ?? 'Archive'}\n`);
          return EXIT_OK;
        },
      },
    ],
  };
}
```

## Plugin execution order and privacy boundaries

Kinloom executes registered plugins sequentially in the exact order declared in the configuration array (`plugins` in `createKinloomServer` or `createCloudflareWorker`, `<KinloomApp plugins={...} />`, and `plugins` in `kinloom.config.yaml`). Design plugins to be order-independent whenever possible; if your plugin must run first or last relative to archive compilation, telemetry headers, or privacy redaction, document that ordering constraint in your plugin README.

```mermaid
flowchart TD
  accTitle: Kinloom server plugin request and lifecycle execution order
  accDescr: Flowchart showing startup validation, per-request lifecycle hooks, CSRF and role checks, route dispatch, security event flushing, HTML finalization, and error or response hooks.

  Start[Startup: validateAndCompilePluginRoutes & validatePluginSettingsSchemaDefinition]
  Req[Incoming HTTP request]
  OnStart[onRequestStart runs sequentially across plugins]
  Match{Matches core route?}
  Core[Core route handler executes]
  MatchPlug{Matches compiled plugin route?}
  Csrf[enforceCsrfOrigin & requireMinRole check]
  PlugHandle[route.handle runs with scoped pluginDb]
  Asset[Static asset fallback or 404 KinloomHttpError]
  ErrCheck{Handler threw error?}
  ErrResp[Map error & applySecurityHeaders]
  FlushErr[Flush queued onSecurityEvent hooks]
  OnErr[onError runs sequentially]
  Finalize[finalizeServerResponse injects documentContributions]
  FlushOk[Flush queued onSecurityEvent hooks]
  OnResp[onResponse runs sequentially]
  Headers[applyResponseHeaders & return Response]

  Start -.-> Req
  Req --> OnStart
  OnStart --> Match
  Match -->|Yes| Core
  Match -->|No| MatchPlug
  MatchPlug -->|Yes| Csrf
  Csrf --> PlugHandle
  MatchPlug -->|No| Asset
  Core --> ErrCheck
  PlugHandle --> ErrCheck
  Asset --> ErrCheck
  ErrCheck -->|No| Finalize
  Finalize --> FlushOk
  FlushOk --> OnResp
  ErrCheck -->|Yes| ErrResp
  ErrResp --> FlushErr
  FlushErr --> OnErr
  OnErr --> OnResp
  OnResp --> Headers
```

> **Warning:** Living-person privacy filter boundary. Server route handlers (`route.handle`), `onRevisionCommitted`, and CLI `auditChecks` / `verifyChecks` can access raw repository entities or unredacted `RawPerson` records. Always check `ctx.ports.repository.getLivingPersonIds()` or `@kinloom/core` privacy redaction helpers before returning person fields on `'public'` or `'archive_read'` routes.

## Server plugin route registration (`routes`)

- **Previous hook:** `onRequestStart` (after startup `validateAndCompilePluginRoutes`).
- **Next hook:** `finalizeServerResponse` (`documentContributions`), `onSecurityEvent`, and `onResponse` (or `onError` on throw).
- **When:** Runs on incoming HTTP requests that do not match a core route when method and normalized `pathPrefix` match a compiled `KinloomServerPluginRoute`.
- **Why:** Expose custom plugin JSON or HTML endpoints under `/api/plugins/<plugin-slug>` with built-in CSRF origin checks (`enforceCsrfOrigin`), RBAC (`requireMinRole`), and scoped `pluginDb` injection.
- **Options / Types:** `KinloomServerPluginRoute` (`method: string`, `pathPrefix: string`, `minRole: PluginRouteMinRole`, `csrfExempt?: boolean`, `handle(ctx: KinloomServerPluginContext): Promise<Response>`). **Added in:** `@kinloom/core` `0.40.0` (`derivePluginSigningKey` added in `0.95.0`).

> **Warning:** CSRF exemption boundary (`csrfExempt`). Setting `csrfExempt: true` skips browser `Origin` CSRF enforcement (`enforceCsrfOrigin`) for non-browser callers such as RFC 8058 unsubscribe endpoints or cryptographically verified webhooks. `validateAndCompilePluginRoutes` throws a `RangeError` at startup if `csrfExempt: true` is declared on any route whose `minRole` is not `'public'`. Every `csrfExempt: true` handler must verify an HMAC signature or signed token before mutating state.

> **Warning:** Living-person privacy filter state. Data read from `ctx.ports.repository` or `ctx.pluginDb` inside `route.handle` is **raw and unredacted**. Never return unredacted living-person names, birth dates, notes, or identifiers on `'public'` or `'archive_read'` routes; filter against `await ctx.ports.repository.getLivingPersonIds()` or serve only pre-redacted bundle data.

### `PluginRouteMinRole` access levels

| Role | Effective gate in private mode | Effective gate in public mode | Allowed agent token scopes | Description |
| --- | --- | --- | --- | --- |
| `'public'` | Anonymous allowed | Anonymous allowed | None required | Open to all callers, including unauthenticated visitors on private archives. |
| `'archive_read'` | Resolves to `'viewer'` | Resolves to `'public'` | `read_backup`, `write_batch` (private mode) | Matches the archive's overall visibility mode for read-only plugin endpoints. |
| `'viewer'` | Invite, user, or agent token | Invite, user, or agent token | `read_backup`, `write_batch` | Requires an active invite link, enrolled user, or backup/batch agent token. |
| `'editor'` | Editor, admin, or write agent | Editor, admin, or write agent | `write_batch` | Requires an enrolled `editor` or `admin` user, or a `write_batch` agent token. |
| `'admin'` | Admin user only | Admin user only | None | Restricted to `admin` users; non-admins receive HTTP `403 ADMIN_REQUIRED`. |

### Reserved server route prefixes

`validateAndCompilePluginRoutes` throws a `RangeError` at startup if any plugin route collides with `RESERVED_SERVER_ROUTE_PREFIXES`: `/api/health`, `/api/bootstrap`, `/api/site-config`, `/api/bundle`, `/api/entities`, `/api/revisions`, `/api/batches`, `/api/export`, `/api/calendar`, `/api/podcast`, `/api/auth`, `/api/media`, `/api/talk`, `/api/discussions`, `/api/research-requests`, `/api/invites`, `/api/admin/invites`, `/api/admin/agent-tokens`, `/api/admin/users`, `/api/admin/system`, `/api/admin/updates`, `/api/admin/changelogs`, `/api/admin/docs`, `/api/admin/plugin-settings`, `/api/pronunciations`, `/api/pronunciation`, `/api/og`, `/privacy`, `/og`, `/robots.txt`, `/sitemap.xml`, `/invite`, `/media`, `/sources`, and `/data`.

## Scoped SQL migrations (`databaseNamespace` and `migrations`)

- **Previous hook:** None (validated at server startup via `validateRegisteredPluginDatabases`; applied before request handling via `runPluginMigrations` or `runD1PluginMigrations`).
- **Next hook:** `route.handle` (receives scoped `ctx.pluginDb: PluginDatabasePort`).
- **When:** Validated eagerly during `validateAndCompilePluginRoutes(plugins)` and applied idempotently against the `plugin_migrations` ledger (`0006_plugin_migrations.sql`) with SHA-256 SQL checksums.
- **Why:** Provision isolated SQLite/D1 tables for plugin state without permitting reads or writes against core Kinloom tables.
- **Options / Types:** `databaseNamespace: string` (matches `/^[a-z][a-z0-9_]{1,24}$/`), `migrations: readonly PluginSqlMigration[]` (`version`, `id`, `description`, `sql`), `PluginDatabasePort` (`query`, `first`, `run`, `batch`). **Added in:** `@kinloom/core` / `@kinloom/server` `0.60.0`.

> **Warning:** Living-person privacy filter state. Rows stored in `plugin_<namespace>_*` tables are **not automatically filtered** by `@kinloom/core`'s living-person privacy filter. Avoid storing living-person PII in plugin tables, or cross-check `getLivingPersonIds()` before returning rows on public or archive-read endpoints.

### SQL namespace and scope guard rules

Every table or view in migration DDL and runtime DML must start with `plugin_<namespace>_`, and every index must start with `idx_plugin_<namespace>_`. Both `validatePluginMigrationSql` (startup `RangeError`) and `assertScopedPluginSql` (runtime `KinloomHttpError(500, 'PLUGIN_SQL_SCOPE_VIOLATION', ...)`) reject `ATTACH`, `DETACH`, `PRAGMA`, `VACUUM`, `REINDEX`, `CREATE TRIGGER`, schema-qualified targets (`main.*`), any `sqlite_*` catalog, multi-statement runtime calls (use `batch()` instead), and all 23 core tables in `FORBIDDEN_PLUGIN_CORE_TABLES`: `entities`, `kinship_edges`, `revisions`, `users`, `invites`, `magic_links`, `agent_tokens`, `talk_comments`, `watchlists`, `pronunciation_lexicon`, `plugin_settings`, `plugin_setting_secrets`, `page_visit_daily`, `observability_cache_daily`, `d1_migrations`, `plugin_migrations`, `steward_reviews`, `user_onboarding_state`, `site_update_policy`, `site_update_checkpoints`, `site_update_runs`, `site_runtime_config`, and `revision_batches`.

## Settings lifecycle (`settingsSchema`, `getReadonlySettings`, `onSettingsUpdated`)

- **Previous hook:** Startup `validatePluginSettingsSchemaDefinition` (validates schema structure and `preserveKeys`).
- **Next hook:** `getReadonlySettings` runs on snapshot builds (`GET` and post-save `PUT`); `onSettingsUpdated` runs after `savePluginSettings` persists changes.
- **When:** `getReadonlySettings` runs whenever `PluginSettingsService` builds a snapshot for `/api/admin/plugin-settings`; `onSettingsUpdated` runs after an admin saves via `PUT /api/admin/plugin-settings/:pluginId`.
- **Why:** Expose declarative admin configuration forms, dynamic read-only runtime status, and write-only secrets without writing custom admin routes. Prefer `preserveKeys` when a dedicated admin route stores auxiliary non-secret keys in `plugin_settings.values_json`.
- **Options / Types:** `settingsSchema: PluginSettingsSchema`, `getReadonlySettings(ctx: KinloomServerPluginReadonlySettingsContext)`, `onSettingsUpdated(event: KinloomServerPluginSettingsUpdatedEvent)`. **Added in:** `@kinloom/core` / `@kinloom/server` `0.43.0` (`preserveKeys` added in `0.58.0`).

See [Declarative plugin settings schema](../plugin-settings.md) for the complete field-type table, write-only secret controls, and HTTP API contract.

## Server request and telemetry hooks

All four request-lifecycle hooks below are fault-isolated: thrown errors are forwarded to `onPluginError(pluginId, error)` so plugin failures never abort user requests.

### `onRequestStart`

- **Previous hook:** None (first per-request plugin hook inside `createKinloomServer().fetch()`).
- **Next hook:** Core route handler or `route.handle`.
- **When:** Runs sequentially across plugins at the start of every request when at least one plugin defines `onRequestStart`, `onResponse`, or `onError`.
- **Why:** Initialize per-request correlation IDs or state in `event.telemetry.metadata` before routing begins.
- **Options / Types:** `onRequestStart(event: ServerRequestStartEvent): void | Promise<void>` where `event.telemetry` exposes `request`, `method`, `route` (bounded-cardinality template from `normalizeServerRouteTemplate`), `startedAtMs`, `spans`, `responseHeaders`, and `metadata`. **Added in:** `@kinloom/server` `0.45.0`.

> **Warning:** Living-person privacy filter state. `event.telemetry.request.url` contains the raw request URL, which may include person slugs or query parameters. Log only the bounded-cardinality `event.telemetry.route` template—never raw URLs, query strings, or living-person identifiers.

### `onSecurityEvent`

- **Previous hook:** Core auth/CSRF/media middleware or `ctx.emitSecurityEvent(payload)` inside `route.handle`.
- **Next hook:** `onError` (on failure) or `onResponse` (on success).
- **When:** Flushed after route handling finishes (`tracker.flushSecurityEvents()`) for every queued event in `SERVER_SECURITY_EVENT_TYPES`.
- **Why:** Stream structured security telemetry (`auth.magic_link.rate_limited`, `auth.magic_link.invalid_or_expired`, `auth.oauth.failed`, `auth.invite.invalid`, `auth.agent_token.rejected`, `auth.write.forbidden`, `media.upload.rejected`, `csrf.rejected`) to external sinks using `event.waitUntil`.
- **Options / Types:** `onSecurityEvent(event: ServerSecurityEvent): void | Promise<void>`. **Added in:** `@kinloom/server` `0.48.0`.

### `onError`

- **Previous hook:** `onSecurityEvent` flush on the error path.
- **Next hook:** `onResponse`.
- **When:** Runs sequentially when request handling throws an error, after `toErrorResponseData` maps the HTTP status and `errorCode`.
- **Why:** Record structured error diagnostics or increment error counters without mutating the HTTP error body.
- **Options / Types:** `onError(event: ServerRequestErrorEvent): void | Promise<void>` (`telemetry`, `error`, `status`, `errorCode`, `durationMs`). **Added in:** `@kinloom/server` `0.45.0`.

### `onResponse`

- **Previous hook:** `finalizeServerResponse` and `onSecurityEvent` (or `onError` on failure).
- **Next hook:** `tracker.applyResponseHeaders` (merges `event.telemetry.responseHeaders` onto the outgoing `Response`).
- **When:** Runs sequentially on every completed request (both 2xx/3xx and error responses) when request-lifecycle plugins are registered.
- **Why:** Append `Server-Timing` or `X-Request-Id` headers via `event.telemetry.responseHeaders`, emit structured access logs, or schedule asynchronous beacon writes via `event.waitUntil`.
- **Options / Types:** `onResponse(event: ServerRequestResponseEvent): void | Promise<void>` (`telemetry`, `response`, `status`, `durationMs`, `errorCode`, `waitUntil`, `reportPluginError`, `ports`, `siteConfig`, `mode`, `principal`). **Added in:** `@kinloom/server` `0.45.0`.

> **Warning:** Living-person privacy filter state. `event.response` on authenticated routes can carry private family records, and `event.principal` contains user email addresses. Do not log response bodies, user emails, or raw person paths from `onResponse` or `onError`.

## Revision, diagnostics, and document contribution hooks

### `onRevisionCommitted`

- **Previous hook:** `WikiWriteService` atomic revision commit and bundle cache invalidation.
- **Next hook:** HTTP response returned to the editing caller.
- **When:** Runs sequentially after `WikiWriteService` commits one or more wiki revisions.
- **Why:** Synchronize derived search indexes, rebuild plugin caches, or queue downstream archival tasks when entities change.
- **Options / Types:** `onRevisionCommitted(event: { revisions: readonly RevisionRecord[]; headRevisionId: RevisionId }): Promise<void>`. **Added in:** `@kinloom/core` `0.40.0`.

> **Warning:** Living-person privacy filter state. `event.revisions` contains **raw, unredacted entity payloads** as committed by an editor or agent. Never publish or forward `event.revisions` directly to public webhooks, feeds, or unauthenticated caches without passing through `@kinloom/core`'s living-person privacy filter.

### `getStatus`, `observabilityFlags`, `getObservabilityFlags`, `documentation`, and `changelog`

- **Previous hook:** `GET /api/admin/system`, `GET /api/admin/plugin-settings`, `GET /api/admin/docs`, or `GET /api/admin/changelogs` admin request.
- **Next hook:** Snapshot serialization in `SystemDiagnosticsService`, `PluginSettingsService`, `AdminDocsService`, or `ChangelogService`.
- **When:** Invoked on demand during admin diagnostics, settings snapshot assembly, and Admin Docs or Changelogs rendering.
- **Why:** Report live plugin health (`'active' | 'disabled' | 'degraded'` with optional `detail`), static (`observabilityFlags`) or dynamic (`getObservabilityFlags`) observability capabilities (`serverTiming`, `securityTelemetry`, `webAnalytics`), and structured admin `documentation` and `changelog` metadata.
- **Options / Types:** `getStatus(ctx?: KinloomServerPluginStatusContext): PluginStatusProbeResult | Promise<PluginStatusProbeResult>`, `observabilityFlags?: ServerPluginObservabilityFlags`, `getObservabilityFlags(ctx?: KinloomServerPluginStatusContext): ServerPluginObservabilityFlags | Promise<ServerPluginObservabilityFlags>`, `documentation?: PluginDocumentation`, and `changelog?: readonly ChangelogEntry[]`. **Added in:** `@kinloom/core` / `@kinloom/server` `0.45.0`.

### `resolveOgContent`

- **Previous hook:** Open Graph card, HTML `<head>` metadata, or Schema.org JSON-LD lookup inside `resolvePluginOgContentForRoute`.
- **Next hook:** Defense-in-depth living-person redaction in `resolvePluginOgContentForRoute`, followed by OG HTML/SVG rendering or JSON-LD serialization.
- **When:** Runs sequentially across plugins defining `resolveOgContent` for plugin-owned routes (such as `/recipes/:slug`); the first non-null result wins. Thrown errors are caught and isolated so OG resolution degrades to generic route metadata.
- **Why:** Provide custom Open Graph titles, summaries, deceased attribution, local cover vignettes (`coverMediaKey`), and optional Schema.org `Recipe` JSON-LD (`recipeJsonLd`) for plugin-owned pages.
- **Options / Types:** `resolveOgContent(ctx: PluginOgResolveContext): ResolvedPluginOgContent | null | Promise<ResolvedPluginOgContent | null>` exported from `@kinloom/server/plugin-sdk`. `PluginOgResolveContext` supplies `kind`, `slug`, `ports`, `siteConfig`, `mode`, optional `clock`, scoped `pluginDb`, and pre-fetched `livingPersonIds` and `livingNamePattern` caches. `ResolvedPluginOgContent` supports `title`, `summary`, `attributedPersonId`, `attributedPersonName`, `attributedPerson`, `attributedPersonRedacted`, `sourceEra`, `course`, `coverMediaKey` (relative `mediaStore` key only, never an external URL), and `recipeJsonLd?: SeoRecipeJsonLdInput | null`.

> **Warning:** Living-person privacy filter state. `ctx.ports.repository` and `ctx.pluginDb` contain **raw, unredacted** records. Implementations must redact living people using `ctx.livingPersonIds` and `ctx.livingNamePattern` before returning any title, summary, attribution, `coverMediaKey`, or `recipeJsonLd` fields. `resolvePluginOgContentForRoute` also applies defense-in-depth checks: it verifies `attributedPersonId` against `livingPersonIds` and `isOgPersonRedacted`, scrubs living names from `title`, `summary`, and `recipeJsonLd` ingredients/steps/tags, and clears `attributedPersonId`, `attributedPersonName`, `attributedPerson`, and `coverMediaKey` whenever `attributedPersonRedacted` is true.

### `listPublicSitemapRoutes`

- **Previous hook:** Pre-authentication `GET /sitemap.xml` handler (`createPublicSeoRouteHandler` in `packages/server/src/http/routes/seoRoutes.ts`).
- **Next hook:** Sitemap XML serialization and ETag caching (`Cache-Control: public, max-age=300, must-revalidate`).
- **When:** Runs only in `'public'` archive mode (`private` mode returns HTTP `404` before invoking plugins). All plugins defining `listPublicSitemapRoutes` execute concurrently via `Promise.all` with per-plugin error isolation (`onPluginError`).
- **Why:** Expose public, indexable plugin route paths (such as `/recipes` and `/recipes/:slug`) and a deterministic `watermark` string that invalidates the sitemap ETag whenever public plugin routes change.
- **Options / Types:** `listPublicSitemapRoutes(ctx: PluginSitemapRoutesContext): PluginSitemapRoutesResult | null | Promise<PluginSitemapRoutesResult | null>` exported from `@kinloom/server/plugin-sdk`. `PluginSitemapRoutesContext` provides `ports`, `siteConfig`, `mode`, optional `clock`, and scoped `pluginDb`. `PluginSitemapRoutesResult` returns `{ routes: readonly string[], watermark: string }`; the host keeps only relative paths starting with `/` that do not start with `//` or contain `..`.

> **Warning:** Living-person privacy and unmigrated tables. Never emit routes tied to living people or containing living-person names in titles or slugs; cross-check `ctx.ports.repository.getLivingPersonIds()` and a case-insensitive living-name matcher. When plugin SQL tables have not been migrated yet, catch missing-table errors and return `null` so `/sitemap.xml` degrades gracefully without failing or spamming `onPluginError`.

### `onScheduled`, `onUserDeleted`, and `onPluginVersionUpdated`

- **Previous hook:** Cloudflare Workers `scheduled` cron trigger (`runPluginScheduledHooks`), admin user deletion (`runPluginUserDeletedHooks`), or `SiteUpdateService` post-update callback (`onUpdateSucceeded` in `packages/server/src/http/router.ts`).
- **Next hook:** Next registered plugin in declaration order; each hook runs with per-plugin `try`/`catch` error isolation so failures in one plugin never abort other plugins, cron runs, user deletion, or site updates.
- **When:**
  - `onScheduled` runs sequentially on scheduled cron ticks via `runPluginScheduledHooks` (errors forwarded to `onPluginError`).
  - `onUserDeleted` runs sequentially after a user account is deleted via `runPluginUserDeletedHooks` (errors forwarded to `onPluginError`).
  - `onPluginVersionUpdated` runs sequentially as a best-effort sync after `SiteUpdateService` completes a version update.
- **Why:** Execute periodic background jobs (such as digest dispatch), erase plugin-owned user records (such as subscriber rows) on account deletion, and reconcile plugin state after archive upgrades.
- **Options / Types:** Exported from `@kinloom/core/plugin-sdk`:
  - `onScheduled(ctx: KinloomServerPluginScheduledContext): Promise<void>` (`cron`, `scheduledTime`, `siteConfig`, `ports`, `mode`, optional `siteOrigin`, scoped `pluginDb`, `derivePluginSigningKey`, `waitUntil`).
  - `onUserDeleted(event: KinloomServerPluginUserDeletedEvent): Promise<void>` (`email`, `deletedAt`, scoped `pluginDb`). `runPluginUserDeletedHooks` normalizes `event.email` with `.trim().toLowerCase()` before calling each plugin.
  - `onPluginVersionUpdated(event: KinloomServerPluginVersionUpdatedEvent): Promise<void>` (`previousVersion`, `targetVersion`, `siteConfig`, `ports`, `mode`, optional `pluginDb`, optional `siteOrigin`).

> **Warning:** Living-person privacy filter state. `onScheduled` and `onPluginVersionUpdated` receive raw `ports.repository` and `pluginDb` access. Apply `@kinloom/core` living-person privacy filters before sending outbound emails, webhooks, or public artifacts from scheduled tasks. `onUserDeleted` receives the deleted user's normalized email address; delete matching plugin rows without logging the email address.

### `documentContributions`

- **Previous hook:** Compiled once at startup by `compilePluginDocumentContributions(plugins)`.
- **Next hook:** `finalizeServerResponse` (HTML responses) and `/privacy` page rendering.
- **When:** Applied to 2xx `text/html` responses outside `/api`, `/media`, `/sources`, `/og`, and `/data` (excluding `HEAD` and `204`).
- **Why:** Add scoped `csp` (`scriptSrc`, `connectSrc`), idempotent `bodyEndHtml` snippets injected before `</body>`, and `privacyDisclosures` rendered on `/privacy`.
- **Options / Types:** `ServerDocumentContributions` (`csp`, `bodyEndHtml`, `privacyDisclosures` with optional `replacesZeroAnalyticsClaim`). **Added in:** `@kinloom/server` `0.48.0`.

### `onPluginError`

- **Previous hook:** Any throwing plugin lifecycle, settings, diagnostics, or revision hook.
- **Next hook:** Continues execution of remaining plugins and the active HTTP request.
- **When:** Configured on `createKinloomServer` or `createCloudflareWorker` and invoked whenever a fault-isolated plugin hook throws.
- **Why:** Capture plugin exceptions in structured logs without failing end-user archive requests.
- **Options / Types:** `onPluginError?: (pluginId: string, error: unknown) => void`. **Added in:** `@kinloom/server` `0.45.0`.

## UI plugin contracts (`@kinloom/ui`)

`KinloomPluginProvider` runs `validateAndCompileUiPlugins(plugins)` at startup and throws a `RangeError` on empty or duplicate plugin IDs, invalid `documentation`, non-finite `navOrder`, conflicting `entityEditForms` or `entityCreateForms`, invalid `onboardingSteps` or `tutorialChapters`, or route collisions with `RESERVED_UI_ROUTE_PATHS` (`/`, `/people`, `/person/:slug`, `/places`, `/place/:slug`, `/time`, `/tree`, `/map`, `/kinship`, `/evidence`, `/changes`, `/research`, `/admin`, `/ai-assistants`).

### UI routes, providers, renderers, and form overrides

- **Previous hook:** `validateAndCompileUiPlugins` inside `KinloomPluginProvider`.
- **Next hook:** Plugin `provider` wrappers (composed outermost-first via `reduceRight`), then React route and slot rendering.
- **When:** Evaluated once when `KinloomPluginProvider` mounts or when the `plugins` array reference changes.
- **Why:** Register top-level archive pages (`routes`), shared React state (`provider`), custom media viewers (`mediaRenderers`), and single-owner entity form replacements (`entityEditForms`, `entityCreateForms`).
- **Options / Types:** `KinloomUiPluginRoute` (`path`, `navLabel`, `navMatchPrefix`, `navIcon`, `navOrder`, `navMinRole`, `component`), `KinloomMediaRenderer` (`match`, `render`), `EntityEditFormEntry`, `EntityCreateFormEntry`. **Added in:** `@kinloom/ui` `0.42.0`.

### Dynamic onboarding and tutorial hooks

- **Previous hook:** Static `onboardingSteps` and `tutorialChapters` validation during `validateAndCompileUiPlugins`.
- **Next hook:** Sorted merge into the onboarding checklist and interactive tutorial drawer.
- **When:** `getOnboardingSteps(ctx)` and `getTutorialChapters(ctx)` run at runtime when archive session, role, or bundle state changes. Invalid, un-namespaced, `core:`-prefixed, duplicate, or throwing dynamic entries are dropped safely.
- **Why:** Contribute role-scoped onboarding steps (`<pluginId>:<slug>`) and interactive tutorial chapters (`<pluginId>:<slug>`) that adapt to live archive data.
- **Options / Types:** `getOnboardingSteps(ctx: KinloomOnboardingContext)` and `getTutorialChapters(ctx: KinloomTutorialContext)`. **Added in:** `@kinloom/ui` `0.78.0`.

### Shared UI primitives (`PluginSdkPrimitives` in `@kinloom/ui/plugin-sdk`)

`@kinloom/ui/plugin-sdk` exports six semantic layout and chrome primitives (`packages/ui/src/components/PluginSdkPrimitives.tsx`) so external UI plugins match core Admin, top-bar, and footer styling without importing internal CSS modules:

| Component | Key props | Description |
| --- | --- | --- |
| `PluginAdminPanel` | `heading`, `subtitle?`, `headerActions?`, `headingId?`, `dataTestId?`, `children` | Accessible `<section>` panel for `adminSettings` slots with automatic `aria-labelledby` wiring. |
| `PluginAdminFieldset` | `legend`, `description?`, `disabled?`, `className?`, `children` | Styled `<fieldset>` and `<legend>` grouping related admin controls. |
| `PluginAdminFeedbackBanner` | `tone?` (`'info' \| 'success' \| 'error'`), `role?` (`'status' \| 'alert'`), `children` | Status or alert banner defaulting `role="alert"` for errors and `role="status"` otherwise. |
| `PluginKpiGrid` | `items: readonly PluginKpiItem[]` (`key`, `label`, `value`, `meta?`, `valueTestId?`, `translateValue?`) | Responsive metric card grid for plugin summaries and counters. |
| `PluginTopBarNavLink` | `to`, `active?`, `variant?` (`'desktop' \| 'mobile'`), `icon?`, `children` | Router link styled for `topBarNav` desktop pills and `topBarMobileMenu` drawer items. |
| `PluginFooterLink` | `to`, `active?`, `external?`, `className?`, `children` | Quiet colophon or disclosure link for the `footer` slot supporting internal and external URLs. |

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

export const CitationSdkPrimitivesSample: React.FC = () => (
  <PluginAdminPanel
    heading="Citation notes status"
    subtitle="Configured through @kinloom/ui/plugin-sdk primitives."
    headerActions={
      <PluginTopBarNavLink to="/citation-notes" variant="desktop">
        Citation notes
      </PluginTopBarNavLink>
    }
  >
    <PluginAdminFeedbackBanner tone="success">
      Plugin routes are ready.
    </PluginAdminFeedbackBanner>
    <PluginKpiGrid
      items={[{ key: 'total', label: 'Citation notes', value: '12' }]}
    />
    <PluginAdminFieldset legend="Footer disclosure">
      <PluginFooterLink to="/citation-notes">Citation policy</PluginFooterLink>
    </PluginAdminFieldset>
  </PluginAdminPanel>
);
```

## Named UI slots contract (`KinloomUiPluginSlots`)

- **Previous hook:** `KinloomPluginProvider` startup compilation and `useArchiveData()` bundle hydration.
- **Next hook:** Individual plugin slot renderers run sequentially in plugin registration order inside `<PluginSlot name="..." />`.
- **When:** Rendered whenever the host surface mounts `<PluginSlot />`; returning `null`, `undefined`, or `false` adds zero wrapper DOM nodes.
- **Why:** Inject focused UI panels into core archive surfaces without forking core pages. Style slot components with `@kinloom/tokens` CSS variables and semantic classes rather than hardcoded inline hex colors so light and dark contrast modes work reliably.
- **Options / Types:** `KinloomUiPluginSlots` mapping each of the 14 slot names to `(ctx: KinloomUiPluginSlotContext) => React.ReactNode`, where `ctx` provides `bundle`, `siteConfig`, `baseUrl`, `session`, `capabilities`, and optional `person`, `place`, and `narrative`. **Added in:** `@kinloom/ui` `0.42.0` (`indexWidgets`, `personRelated`, `appShell`, `topBarNav`, `topBarMobileMenu`, `topBarAccountPreferences`, `footer`, and `adminSettings` added through `0.62.0` and later releases).

> **Warning:** Living-person privacy filter state. `ctx.bundle` in UI slots reflects the active viewer's session: it is pre-redacted for anonymous visitors on public archives, but contains full living-person fields for signed-in family members. For deceased-only features, check `!person.is_living && person.full_name !== 'Living'` or use `getDeceasedPersonById` and `searchDeceasedPeople` from `useKinloomPluginContext()`.

### All 14 named UI slots

| Slot name | Host surface | Context entities | Description |
| --- | --- | --- | --- |
| `indexHero` | `IndexPage` header band | `bundle`, `siteConfig` | Banner or featured callout rendered above the archive index. |
| `indexWidgets` | `IndexPage` widget shelf | `bundle`, `siteConfig` | Renders below `indexHero` and above the people filter bar. |
| `personDetail` | `PersonPage` main column | `person` | Additional panels rendered inside a Person Profile. |
| `personRelated` | `PersonPage` below media gallery | `person` | Renders strictly on deceased Person Profiles for linked plugin items. |
| `narrativeHeader` | Narrative reader header | `narrative` | Metadata or audio controls rendered above a family narrative. |
| `placeDetail` | `PlacePage` main column | `place` | Local history widgets or gazetteer panels on a Place page. |
| `sourceReaderFooter` | `SourceReaderDrawer` footer | `bundle`, `siteConfig` | Action bar or citation helpers at the bottom of the Source Reader. |
| `evidenceExtra` | `EvidencePage` | `bundle`, `siteConfig` | Additional audit or inventory panels alongside Sources. |
| `appShell` | Root shell sibling to routes | `bundle`, `session`, `capabilities` | Persistent across navigation for audio bars or visit beacons. |
| `topBarNav` | `ExplorerTopBar` desktop nav | `session`, `capabilities` | Inline navigation items rendered alongside core top-bar links. |
| `topBarMobileMenu` | `ExplorerTopBar` mobile menu | `session`, `capabilities` | Matching mobile drawer menu items inside the Archive Menu. |
| `topBarAccountPreferences` | `TopBarAccountMenu` dropdown | `session`, `capabilities` | Signed-in member preferences rendered inside the account menu dropdown. |
| `footer` | `KinloomFooter` | `siteConfig` | Colophon or disclosure links inside the site footer. |
| `adminSettings` | `AdminSettingsShell` | `session`, `capabilities` | Admin-only custom panels alongside automatic `settingsSchema` forms. |

## CLI plugin hooks (`@kinloom/cli`)

`discoverSiteCliPlugins(cwd)` loads CLI plugins in order from `plugins` in `kinloom.config.yaml` and then from `<archive>/extensions/<name>/cli.mjs` (or `cli.js`), importing `default`, `cliPlugin`, or `plugin`. `resolvePluginCommands` throws `CliPluginValidationError` (exit code `EXIT_USAGE`) on duplicate IDs or collisions with core commands and reserved check IDs.

### `commands`

- **Previous hook:** `discoverSiteCliPlugins` and `resolvePluginCommands`.
- **Next hook:** Process exit with the returned `CliExitCode`.
- **When:** Runs when the user invokes `kinloom <command.name>` from the terminal.
- **Why:** Add archive automation, export, or diagnostic subcommands without modifying `@kinloom/cli`.
- **Options / Types:** `KinloomCliCommand` (`name`, `summary`, `help`, `run(args, ctx)`). **Added in:** `@kinloom/cli` `0.50.0`.

### `auditChecks`

- **Previous hook:** Built-in `kinloom audit` checks.
- **Next hook:** Aggregated audit report and CLI exit status.
- **When:** Runs sequentially during `kinloom audit` against a staged research package.
- **Why:** Enforce custom archive conventions on staged patches before merging into canonical YAML.
- **Options / Types:** `KinloomAuditCheck` (`id`, `name`, `run(ctx: KinloomAuditCheckContext)` returning `KinloomCheckResult`). Reserved IDs (`RESERVED_AUDIT_CHECK_IDS`): `chronology`, `privacy`, `citations`, `scans`, `dryRun`, `dry-run`, `hygiene`, `pronunciation`. **Added in:** `@kinloom/cli` `0.50.0`.

### `verifyChecks`

- **Previous hook:** Built-in `kinloom verify` checks.
- **Next hook:** Aggregated verification report and CLI exit status.
- **When:** Runs sequentially during `kinloom verify` across the local archive dataset.
- **Why:** Validate cross-entity invariants across all people, events, places, sources, kinship edges, media, and narratives.
- **Options / Types:** `KinloomVerifyCheck` (`id`, `name`, `run(ctx: KinloomVerifyCheckContext)` returning `KinloomCheckResult`). Reserved IDs (`RESERVED_VERIFY_CHECK_IDS`): `citations`, `places`, `ssn`, `compile`, `media`, `livingNames`, `living-names`, `hygiene`, `pronunciation`. **Added in:** `@kinloom/cli` `0.50.0`.

> **Warning:** Living-person privacy filter state. Both `KinloomAuditCheckContext` (`livePeople`, `mergedPeople`) and `KinloomVerifyCheckContext` (`people: readonly RawPerson[]`) receive **raw, unredacted local YAML records**. Never write living-person names or birth dates to public artifacts or shared logs from CLI checks; use synthetic fixtures (`Sidney Jones`, `Zhang Wei`, `Alex Garcia`) in tests.

## AI assistant contribution hooks (`mcpTools`, `mcpResources`, `mcpPrompts`, `webMcpTools`)

Sibling plugins can expose domain-specific read-only tools, resources, and prompts to AI assistants without importing `kinloom-mcp-server`, `kinloom-webmcp-ui`, or any MCP transport SDK. `@kinloom/core` (`packages/core/src/schemas/mcpTools.ts`) defines runtime-agnostic contribution interfaces; the opt-in host plugins aggregate, namespace (`namespaceAgentToolName`), and rate-limit every contribution automatically when enabled.

### Server MCP contributions (`mcpTools`, `mcpResources`, `mcpPrompts`)

- **Previous hook:** `kinloom-mcp-server` authentication, `Origin` validation, and sliding-window rate limiting on `POST /mcp`.
- **Next hook:** 64 KB response capping (`capMcpToolPayload`) and JSON-RPC 2.0 response serialization.
- **When:** Discovered when `kinloom-mcp-server` handles `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, or `prompts/get`. When `kinloom-mcp-server` is disabled, sibling contributions incur zero runtime execution.
- **Why:** Expose sibling plugin domain data (for example, heirloom recipes or book-readiness summaries) through the archive's unified `/mcp` endpoint with automatic `<pluginPrefix>_<name>` namespacing, alphabetical prompt-cache ordering, and unified OAuth 2.1 / `klm_` bearer authorization.
- **Options / Types:** Declared on `KinloomServerPlugin` via optional `mcpTools?: readonly KinloomMcpToolContribution[]`, `mcpResources?: readonly KinloomMcpResourceContribution[]`, and `mcpPrompts?: readonly KinloomMcpPromptContribution[]`. Each tool requires a valid snake_case `name` (`isValidAgentToolSlug`), `description`, Zod `inputSchema`, `requiredScope: KinloomMcpScope` (`'archive:read' | 'archive:propose' | 'archive:write'`—`'archive:admin'` is structurally absent), `privacy: KinloomAgentPrivacyGuarantee` (`'deceased_only' | 'respects_archive_mode'`), `readOnly: boolean`, and `execute(input, ctx: KinloomMcpServerToolContext)`. **Added in:** `@kinloom/core` / `@kinloom/server` `0.113.0`.

> **Warning:** Living-person privacy filter state. The current `kinloom-mcp-server` host registers read-only tools (`readOnly: true`) and passes the pre-redacted `ctx.bundle` inside `KinloomMcpServerToolContext`. If your sibling tool queries `plugin_<namespace>_*` tables or external state, filter out every living person (`is_living: true` or `full_name === 'Living'`) before returning payloads, and set `untrustedContent: true` on free-text archival fields.

### Browser WebMCP contributions (`webMcpTools`)

- **Previous hook:** `WebMcpShellBridge` route-scope resolution and secure-context / `document.modelContext` feature detection inside `<PluginSlot name="appShell" />`.
- **Next hook:** Shared 30-calls-per-10-seconds rate limiting, uniform JSON envelope formatting, and `AbortController` teardown on route change or session revocation.
- **When:** Aggregated by `kinloom-webmcp-ui` whenever WebMCP is enabled, the browser supports `document.modelContext`, the archive bundle is loaded, and `routePrefix` (if set) matches the active pathname.
- **Why:** Let sibling `@kinloom/ui` plugins register contextual in-tab tools for browser-native AI assistants without duplicating browser adapters, rate limiters, or cleanup logic.
- **Options / Types:** Declared on `KinloomUiPlugin` via optional `webMcpTools?: readonly KinloomWebMcpToolContribution[]` (`name`, `description`, Zod `inputSchema`, optional `routePrefix`, `privacy: 'deceased_only'`, `readOnly: true`, optional `untrustedContent`, and `execute(input, ctx: KinloomWebMcpExecutionContext)`). The v1 WebMCP host skips any contribution that does not declare both `privacy: 'deceased_only'` and `readOnly: true`. **Added in:** `@kinloom/core` / `@kinloom/ui` `0.113.0`.

See [AI assistants (Remote MCP and browser WebMCP)](../ai-assistants.md) for administrator settings, built-in OAuth 2.1, and visitor onboarding details.

## Historical dates and EDTF handling in plugins

Do not coerce Extended Date/Time Format (EDTF) strings such as `1985-04`, `1984?`, `1789~`, `198X`, `1964/..`, or `[1667,1668]` with `new Date()`. JavaScript `Date` parsing silently drops archival precision, shifts time zones, or returns `Invalid Date` on EDTF Level 1 and Level 2 syntax. Parse and format dates with `@kinloom/core`'s EDTF utilities instead:

```ts kinloom-check
import {
  edtfSortKey,
  formatEdtfDisplay,
  getCompiledEdtfMeta,
} from '@kinloom/core';

export function summarizeArchivalDate(rawEdtf: string): {
  readonly label: string;
  readonly sortKey: number;
  readonly year: number | null;
} {
  const meta = getCompiledEdtfMeta(rawEdtf);
  return {
    label: formatEdtfDisplay(rawEdtf),
    sortKey: edtfSortKey(rawEdtf),
    year: meta.year,
  };
}
```

## Related topics

- [AI assistants (Remote MCP and browser WebMCP)](../ai-assistants.md)
- [Kinloom plugin authoring guide](plugin-authoring.md)
- [Declarative plugin settings schema](../plugin-settings.md)
- [Testing and publishing Kinloom plugins](testing-and-publishing-plugins.md)
- [Kinloom architecture reference](architecture.md)
- [Access control and living-person privacy](../admin/access-and-privacy.md)

## Troubleshooting

### `"Server plugin '<id>' route '<METHOD> <prefix>' collides with reserved built-in route prefix '<reserved>'."`

Move your plugin endpoint under `/api/plugins/<plugin-slug>`. Core API, media, and auth prefixes are reserved in `RESERVED_SERVER_ROUTE_PREFIXES`.

### `"Plugin namespace '<namespace>' SQL references table '<table>', which must start with 'plugin_<namespace>_'."`

Rename every table and view in your migrations and queries to start with `plugin_<namespace>_`, and every index to start with `idx_plugin_<namespace>_`. If your query reads core archive data, use `ctx.ports.repository` instead of SQL.

### `"Plugin migration checksum or identity mismatch for '<pluginId>' v<N>"`

Never edit the SQL of an already-applied migration. Append a new migration object with `version: N + 1` and a unique `id` matching `/^[a-z0-9][a-z0-9_-]{1,63}$/`.

### `"UI plugin '<id>' route '<path>' collides with reserved built-in route '<reserved>'."`

Choose a route path that does not match any entry in `RESERVED_UI_ROUTE_PATHS` after dynamic `:param` normalization (for example, use `/field-notes/:id` instead of `/person/:id`).
