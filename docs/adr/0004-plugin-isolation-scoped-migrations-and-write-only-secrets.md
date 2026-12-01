# ADR 0004: Plugin isolation, scoped SQL migrations, and write-only secrets

## Status

Accepted

## Date

2026-11-30

## Context

Kinloom supports built-in opt-in plugins (such as `book-publishing`, `recipes`, `open-finance`, `page-visit-stats`, `workers-observability`, and `pronunciation`) as well as custom community plugins across `@kinloom/server`, `@kinloom/ui`, and `@kinloom/cli`. Because plugins run inside the same Cloudflare Worker isolate and share a single Cloudflare D1 database binding with the core archive, an unconstrained plugin could:

- Crash core wiki requests or revision writes when a hook throws an uncaught error.
- Read, alter, or corrupt core archive tables (`entities`, `revisions`, `users`, `agent_tokens`, `plugin_setting_secrets`) via raw SQL.
- Leak API keys or webhook secrets back to browsers through admin settings endpoints or diagnostic payloads.
- Access the host `sessionSecret` to forge session cookies.

## Decision

Kinloom enforces four isolation boundaries across plugin contracts (`packages/core/src/schemas/pluginDatabase.ts` and `pluginSettings.ts`), server lifecycle middleware (`packages/server/src/http/pluginLifecycle.ts` and `pluginMigrations.ts`), and D1 adapters (`packages/worker/src/adapters/d1PluginDatabase.ts` and `d1PluginSettingsStore.ts`):

1. **Fault-isolated lifecycle and role-gated routes.** Every `KinloomServerPluginRoute` declares an explicit `minRole` (`public`, `archive_read`, `viewer`, `editor`, or `admin`) enforced by the host router before the handler runs. Lifecycle hooks (`onRevisionCommitted`, `onSettingsUpdated`, `onRequestStart`, `onResponse`, `onError`, and `onSecurityEvent`) execute inside host fault-isolation wrappers (`onPluginError`) so a failing plugin never aborts core archive reads or writes. When a plugin needs HMAC signing, `ctx.derivePluginSigningKey(purpose?)` derives a domain-separated key without exposing the host `sessionSecret`.
2. **Namespace-scoped SQL port (`PluginDatabasePort`).** Plugins requiring relational storage declare a `databaseNamespace` matching `PLUGIN_DATABASE_NAMESPACE_RE` (`/^[a-z][a-z0-9_]{1,24}$/`). `D1PluginDatabasePort` passes every statement in `query()`, `first()`, `run()`, and `batch()` through `assertScopedPluginSql(namespace, sql)` before calling `db.prepare()`. The validator restricts all tables to `plugin_<namespace>_*` and indexes to `idx_plugin_<namespace>_*`, rejects references to `FORBIDDEN_PLUGIN_CORE_TABLES` (including `entities`, `revisions`, `users`, `invites`, `magic_links`, `agent_tokens`, `plugin_settings`, `plugin_setting_secrets`, `d1_migrations`, and `plugin_migrations`), and blocks `ATTACH`, `DETACH`, `PRAGMA`, `VACUUM`, and `REINDEX`.
3. **Checksummed plugin SQL migrations.** Plugins declare ordered, idempotent `PluginSqlMigration` records (`version`, `id` matching `PLUGIN_MIGRATION_ID_RE`, `description`, `sql`). `runPluginMigrations()` validates namespace scoping on every DDL statement, executes each migration atomically with a SHA-256 checksum insert into the `plugin_migrations` ledger (created by `0006_plugin_migrations.sql`), and fails fast if a previously applied migration's SQL checksum drifts.
4. **Separate write-only secret storage.** `PluginSettingsStore` separates non-secret scalar values in `plugin_settings` (`values_json`) from sensitive credentials in `plugin_setting_secrets` (`secret_value`, created by `0004_plugin_settings.sql`). `validatePluginSettingsSchemaDefinition()` rejects any secret field that declares a `defaultValue` or collides with `preserveKeys`. `D1PluginSettingsStore.getSecretMetadata()` queries only `field_key` and `updated_at`—never selecting `secret_value`—so admin GET responses return `{ configured: boolean, updated_at: string | null }`. Updates apply explicit `keep`, `set`, or `clear` operations via `PluginSecretMutationSchema`.

## Consequences

### Positive consequences

- Default archives with no database-backed plugins incur zero extra SQL tables or runtime queries (`D1PluginDatabaseFactory` executes no SQL on construction).
- A compromised or buggy plugin cannot read core user accounts, session secrets, or another plugin's tables and credentials.
- Administrators can inspect whether a plugin secret is configured and rotate or clear it without ever exposing plaintext credentials over HTTP.

### Negative consequences and trade-offs

- Plugins cannot perform cross-table SQL joins against core `entities` or `revisions` tables; they must read core archive data through the typed `ports.repository` or `ArchiveBundle` contracts instead.
- Plugin SQL statements must pass Kinloom's SQL tokenizer and table-prefix validator, which intentionally forbids vendor-specific SQLite pragmas and multi-database `ATTACH` statements.

## Related topics

- [Kinloom architecture](../developers/architecture.md)
- [Plugin authoring guide](../developers/plugin-authoring.md)
- [Plugin settings reference](../plugin-settings.md)
- [ADR 0001: Hexagonal monorepo and Cloudflare D1/R2 edge architecture](0001-hexagonal-monorepo-and-d1-r2-edge-architecture.md)
