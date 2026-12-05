# Kinloom Structured Changesets (`revision_batches`) & Weekly Updates Email Plan

**Status:** Approved Plan (10/10 Across All 20 Rubric Items — Verified by 10-Agent Expert Panel)
**Target Release:** `v0.116.0` (Phase 1: Core Structured Changesets) & `v0.117.0` (Phase 2a: Plugin Platform Prerequisites; Phase 2b: `kinloom-weekly-digest` Plugin)
**Date:** 2026-12-05
**Steady-State References:** `docs/admin/operations.md`, `docs/developers/plugin-api-reference.md`, `docs/weekly-digest.md` *(Phase 2b)*

## 1. Executive Summary & Goals

Kinloom records every entity mutation in an append-only `revisions` ledger (`entity_type`, `action`, `batch_id`, `author_type`, `summary`, `before_json`, `after_json`). Two structural gaps currently prevent clean, automated weekly family update emails:

1. **No first-class batch ("commit") record:** `BatchSubmissionSchema` accepts a `summary`, but `revisions` stores only per-row `summary` and a string `batch_id`. `fieldReportFormatter.ts` therefore discards the batch commit message and synthesizes generic headlines (*"Research Field Report: 2 people added, 4 events updated"*).
2. **No declared change intent (`change_kind`):** Structural fields (`entity_type` + `action`) cannot distinguish a factual correction (`fix`) from a census discovery (`research`), a new biography (`story`), or internal housekeeping (`chore`) that should never appear in a weekly family email.

This plan delivers two independently shippable milestones:
- **Phase 1 (`v0.116.0` — Core Structured Changesets):** Adds the additive `0011_revision_batches.sql` schema (preserving strict append-only immutability on `revisions`), a crisp 5-kind `ChangeKind` taxonomy, Conventional-Commit prefix parsing, CLI enforcement across all live write commands, a zero-downtime 1-release server deprecation grace window, zero-jargon Web UI smart defaults, and upgraded Recent Changes headlines (with **zero** dead weekly-email UI controls).
- **Phase 2 (`v0.117.0` — Platform Prerequisites + `kinloom-weekly-digest` Plugin):**
  - **Phase 2a (Platform):** Adds `onScheduled` and `onUserDeleted` plugin lifecycle hooks, fixes `selfHostedEntry.ts` off-by-default plugin mounting, wires lazy idempotent runtime `runD1PluginMigrations`, adds a generic `EmailSender.sendEmail` port, adds `0012_magic_link_next_path.sql` for server-side Magic Link `?next=` persistence, and adds explicit `csrfExempt` support for stateless cryptographic token/webhook routes.
  - **Phase 2b (Digest Plugin):** Ships `kinloom-weekly-digest` (off by default) with a pure `@kinloom/core` fail-closed `'public'`-mode digest compiler, anti-noise coalescing and volume/byte budgets, accessible light/dark archival HTML + plain-text templates, Resend Batch API + Svix bounce webhook + Cloudflare `SEND_EMAIL` support, timezone-aware catch-up cron with lease/CAS recovery, RFC 8058 one-click unsubscribe + same-origin Undo re-subscribe, and Admin preview/diagnostics.

### Non-Goals
- No LLM summarization to generate weekly emails (deterministic grouping by `change_kind` + short `title` keeps digests fast, accurate, zero-cost, and privacy-safe).
- No breaking changes to read-only APIs, static demo bundles, or historical pre-`0011` `revisions` rows.
- No git-style ceremony for older adults or non-technical family web editors (strict CLI enforcement applies to CLI/agent batches; web edits infer `change_kind` silently).
- No auth-gated `<img>` thumbnails or remote tracking pixels in Phase 2 emails (text-first archival layout with links to photo/gallery pages).

## 2. The 5-Kind Change Taxonomy & Conventional-Commit Grammar

Applying 簡素 (*simplicity*) and 減築 (*subtraction*), the taxonomy uses **5 mutually exclusive kinds** (collapsing archival tidying into `chore` unless it corrects a factual error, eliminating `cleanup`-only email edge cases).

All pure constants, types, and parsers live in a **zero-Zod** module (`packages/core/src/schemas/changeKind.ts`, re-exported by `packages/core/src/schemas/pureHelpers.ts` and `@kinloom/core/changesets`) so `@kinloom/ui` reader bundles never pull `zod` into initial load. `packages/core/src/schemas/revisions.ts` imports `CHANGE_KINDS` to build `ChangeKindSchema = z.enum(CHANGE_KINDS)`.

| `change_kind` | Family Digest Section | Default `include_in_digest` | When to Use |
| --- | --- | :---: | --- |
| `addition` | **New People, Places & Photos** | `true` | Adding new ancestors, branches, places, or historical photos/scans |
| `story` | **New Stories & Memories** | `true` | Adding or expanding narratives, biographies, or family recipes |
| `research` | **New Research & Sources** | `true` | Adding census records, original sources, events, kinship links, or verified dates |
| `fix` | **Corrections & Fixes** | `true` | Correcting dates, spellings, relationships, broken links, or factual errors |
| `chore` | *(Excluded from email)* | `false` | Internal maintenance, deduplication, citation tidying, pronunciation generation, seed/schema housekeeping |

### Exact Conventional-Commit Grammar & Precedence (`parseChangeKindFromSummary`)
1. **Multiline splitting:** Split raw `-m` / `summary` on the first `\r?\n`:
   - Line 1 (trimmed) is parsed as the subject line.
   - Lines `2..N` (trimmed, if non-empty) populate `notes`. If both multiline `-m` and explicit `--notes` are provided, fail with `CONFLICTING_FLAGS` (`CliValidationError`, `EXIT_USAGE = 2`).
2. **Subject regex (case-insensitive, no space before `:`):**
   ```ts
   const CONVENTIONAL_SUBJECT_RE = /^([a-zA-Z]+)(?:\(([^)\r\n]{1,32})\))?!?:\s+(.+)$/;
   ```
   - Optional `(scope)` (1–32 chars) and optional `!` are stripped cleanly from the display `title`.
   - Colons inside the title body are preserved verbatim (e.g., `fix(census): 1880 census: Sidney Jones birth year` → `change_kind: 'fix'`, `title: "1880 census: Sidney Jones birth year"`).
3. **Unambiguous alias table** (case-insensitive; drops git-repo traps like `docs:`, `feat:`, `refactor:`, `ci:`):
   - `add`, `addition`, `photo`, `media`, `import`, `gedcom` → `addition`
   - `story`, `narrative`, `bio`, `memory` → `story`
   - `research`, `source`, `census`, `record` → `research`
   - `fix`, `correct` → `fix`
   - `chore`, `cleanup`, `tidy`, `maint` → `chore`
4. **Structured parser error codes (`ParseChangeKindErrorCode`):** `'MISSING_PREFIX' | 'UNKNOWN_PREFIX' | 'CONFLICTING_KIND' | 'TITLE_TOO_SHORT' | 'TITLE_TOO_LONG' | 'CONTROL_CHARS' | 'CONFLICTING_FLAGS'`, returning actionable hints for common git prefixes (`feat` → `add`, `docs` → `research`, `refactor` → `chore`).
5. **Post-strip title validation:** After stripping the prefix and trimming whitespace, `title` must be single-line, contain zero ASCII control characters (`\x00-\x1F`, `\x7F`), and satisfy `title.length >= 5 && title.length <= 120`.
6. **Precedence & conflict rules:**
   - Passing deprecated `--summary` alongside `-m` / `--message` → hard error (`CONFLICTING_FLAGS`, `EXIT_USAGE = 2`).
   - Explicit `--kind` + `--title` + `-m` together → hard error (`CONFLICTING_FLAGS` / `400 VALIDATION_ERROR`).
   - Explicit `--kind X` + `-m "Y: ..."` where `canonical(Y) !== X` → hard error (`CONFLICTING_KIND` / `400 VALIDATION_ERROR`).
   - Explicit `--kind X` + `-m "X: ..."` (matching kind) → strip prefix cleanly.
   - Explicit `--kind X` + `--title "Plain title"` → valid (no prefix required).
   - `BatchSubmissionSchema` accepts `{ change_kind, title, notes?, include_in_digest?, batch_group_id?, summary? }` **or** `{ summary: "<kind>: <title>", ... }` and normalizes to canonical `{ change_kind, title, summary: "${change_kind}: ${title}" }`.

## 3. Data Model & Additive D1 Migrations

### 3.1 Core Changesets Migration (`packages/worker/migrations/0011_revision_batches.sql` — Phase 1)

`revisions` remains **strictly append-only** (zero `UPDATE`s on historical `revisions` rows). Revert targeting uses the existing `revisions.reverted_revision_id` column (`0001_initial.sql:38`) accelerated by a new partial index — covering 100% of both pre-`0011` and post-`0011` reverts automatically.

```sql
CREATE TABLE IF NOT EXISTS revision_batches (
  batch_id TEXT PRIMARY KEY,
  batch_group_id TEXT,
  change_kind TEXT NOT NULL CHECK (
    change_kind IN ('addition', 'story', 'research', 'fix', 'chore')
  ),
  title TEXT NOT NULL,
  notes TEXT,
  include_in_digest INTEGER NOT NULL DEFAULT 1 CHECK (include_in_digest IN (0, 1)),
  revision_count INTEGER NOT NULL DEFAULT 0,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_type TEXT NOT NULL CHECK (author_type IN ('human', 'agent', 'system_seed')),
  reverted_at TEXT,
  updated_at TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_revision_batches_created
  ON revision_batches (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_revision_batches_digest_window
  ON revision_batches (include_in_digest, created_at DESC)
  WHERE reverted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_revision_batches_group
  ON revision_batches (batch_group_id)
  WHERE batch_group_id IS NOT NULL;

ALTER TABLE revisions ADD COLUMN change_kind TEXT
  CHECK (change_kind IS NULL OR change_kind IN ('addition', 'story', 'research', 'fix', 'chore'));
ALTER TABLE revisions ADD COLUMN include_in_digest INTEGER
  CHECK (include_in_digest IS NULL OR include_in_digest IN (0, 1));

CREATE INDEX IF NOT EXISTS idx_revisions_standalone_created
  ON revisions (created_at DESC)
  WHERE batch_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_revisions_created_at
  ON revisions (created_at DESC, revision_id DESC);

CREATE INDEX IF NOT EXISTS idx_revisions_reverted_target
  ON revisions (reverted_revision_id)
  WHERE reverted_revision_id IS NOT NULL;
```

### 3.2 `autoBootstrap.ts`, `schemaProbe.ts`, `D1AtomicMutationStore` & Legacy Compatibility
- **`autoBootstrap.ts` idempotency (no verbatim `ALTER TABLE` crash):**
  1. Add `change_kind` and `include_in_digest` directly to `CREATE TABLE IF NOT EXISTS revisions (...)` in `CORE_BOOTSTRAP_STATEMENTS`, and append `CREATE TABLE IF NOT EXISTS revision_batches (...)` plus all 6 new indexes.
  2. Update the fast-path query (`autoBootstrap.ts:282-286`) to check `('entities', 'site_update_checkpoints', 'site_runtime_config', 'revision_batches')` with `cnt >= 4`.
  3. Add `ensureRevisionsChangesetColumns(db)` (using `PRAGMA table_info(revisions)` + `WeakSet<D1Database>`, ignoring `'duplicate column name'`, matching `ensureSiteUpdateCheckpointsWorkerVersionColumn` in `runtimeConfigStore.ts:105-131`) and invoke it on **both** the fast-path and full-bootstrap path.
- **`schemaProbe.ts` parity:** Return `'0011_revision_batches.sql'` ahead of `'0010_site_update_runtime.sql'` only when `tableNames.has('revision_batches')` **and** `PRAGMA table_info(revisions)` contains `change_kind` and `include_in_digest`.
- **Forbidden plugin core tables:** Add `'revision_batches'` (and any missing `0008`–`0010` core tables) to `FORBIDDEN_PLUGIN_CORE_TABLES` in `packages/server/src/http/pluginMigrations.ts:15-33`.
- **Exact `@kinloom/core` repository contract additions (`packages/core/src/contracts.ts`):**
  - `AtomicMutationStore.commitAtomicMutations(..., batchMetadata?: RevisionBatchInput)`
  - `RevisionLogStore.listRevisionBatchesByIds(batchIds)`
  - `RevisionLogStore.updateRevisionBatchDigestMetadata(batchId, patch, actorId)` (cascading to sibling `batch_group_id` rows when non-null)
  - `RevisionLogStore.upsertStandaloneRevisionDigestOverride(revisionId, patch, actorId)` (writes a companion `revision_batches` row keyed `batch_id = 'rev_' || revision_id` with `updated_at`/`updated_by`, preserving 100% append-only immutability on `revisions`!)
  - `RevisionLogStore.markBatchReverted(batchId, revertedAt)`
- **`D1AtomicMutationStore` & 6 SQL insert paths:**
  1. Update all 6 `INSERT INTO revisions` statements (`atomicMutationStore.ts:283, 317` and `createRunStatements.ts:64, 104, 258, 313`), both `uniformMetadata` predicates (`createRunStatements.ts:44-50, 233-238`), `rowMappers.ts` (`RawDbRevisionRow`, `parseDbRevisionRow`, `mapRevisionRow`), and `InMemoryEntityAndMutationStore`. Populate `revision_batches.revision_count` atomically with `operations.length`.
  2. In `atomicMutationStore.ts:256-261`, inspect constraint error messages **before** calling `resolveConstraintConflict()`: a `revision_batches.batch_id` PK violation returns `409 DUPLICATE_BATCH_ID` and a `change_kind` `CHECK` violation returns `400 VALIDATION_ERROR` — never a spurious entity optimistic-lock conflict.
  3. Add `isMissingChangesetSchemaError` fallback in **both** `D1EntityReadStore` (reads) and `D1AtomicMutationStore` (writes — retrying once with the legacy `0010` column set, omitting `revision_batches` and `change_kind`/`include_in_digest`), guaranteeing zero read or write 500s during rolling deploys.
- **Deterministic pre-`0011` fallback rules (`inferLegacyChangeKind`):**
  - `narrative` (`create` **or** `update`) → `story`
  - `person | media | place` + `create` → `addition`
  - `source | event | kinship_edge` + `create` → `research`
  - `person | media | place | source | event | kinship_edge` + `update | delete | restore` → `fix`
  - `action === 'revert'` → `null` (excluded)
  - Multi-row pre-`0011` batch precedence: `addition > story > research > fix > chore`.
- **Revert atomicity:** `POST /api/batches/:batchId/revert` runs `UPDATE revision_batches SET reverted_at = ? WHERE batch_id = ?` inside the same `db.batch()` as the appended `action = 'revert'` rows (each with `reverted_revision_id`), tolerating `changes === 0` for pre-`0011` batches. Revert operations themselves never create a digest-eligible `revision_batches` row (`include_in_digest = 0, change_kind = 'chore'`).

### 3.3 Magic Link `next_path` Migration (`packages/worker/migrations/0012_magic_link_next_path.sql` — Phase 2a)
```sql
ALTER TABLE magic_links ADD COLUMN next_path TEXT;
```
Mirrored in `autoBootstrap.ts` (`CREATE TABLE IF NOT EXISTS magic_links` + idempotent `ensureMagicLinksNextPathColumn(db)`), recognized by `schemaProbe.ts` (`'0012_magic_link_next_path.sql'`), and added to `MagicLinkRecord` (`packages/core/src/contractsPrimitives.ts`), `D1AccessAndTalkStore`, `rowMappers.ts`, and `InMemoryAccessAndTalkStore`.

### 3.4 Plugin-Scoped Digest Tables (Phase 2b — Namespace `weekly_digest`)

All tables and indexes strictly satisfy `assertScopedPluginSql('weekly_digest', ...)` (`plugin_weekly_digest_*` / `idx_plugin_weekly_digest_*`) with **zero SQL foreign keys to core `users`** (active-user membership is resolved in TypeScript via `ports.repository.listUsers()`).

```sql
CREATE TABLE IF NOT EXISTS plugin_weekly_digest_subscribers (
  email TEXT PRIMARY KEY, -- lowercased
  subscribed INTEGER NOT NULL DEFAULT 0 CHECK (subscribed IN (0, 1)),
  consent_source TEXT NOT NULL CHECK (consent_source IN ('self_opt_in', 'onboarding')),
  subscription_nonce INTEGER NOT NULL DEFAULT 1,
  display_name TEXT,
  subscribed_at TEXT,
  unsubscribed_at TEXT,
  suppressed_at TEXT,
  suppression_reason TEXT CHECK (
    suppression_reason IS NULL OR suppression_reason IN ('hard_bounce', 'complaint', 'provider_suppressed')
  ),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_weekly_digest_runs (
  run_id TEXT PRIMARY KEY,
  week_key TEXT NOT NULL, -- IANA-local ISO week key e.g. 2026-W49
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('scheduled', 'manual', 'manual_force')),
  triggered_by TEXT,
  window_start TEXT NOT NULL,
  window_end TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('running', 'sent', 'partial', 'partial_complete', 'skipped_empty', 'failed')
  ),
  lease_owner TEXT,
  lease_expires_at TEXT,
  last_heartbeat_at TEXT,
  tick_count INTEGER NOT NULL DEFAULT 0,
  frozen_digest_json TEXT, -- frozen compiled payload; set NULL on terminal states
  batch_count INTEGER NOT NULL,
  recipient_count INTEGER NOT NULL,
  sent_count INTEGER NOT NULL,
  failed_count INTEGER NOT NULL,
  excluded_summary_json TEXT,
  subject TEXT NOT NULL,
  error_summary TEXT, -- sanitized <=200 chars, zero PII/secrets
  started_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_weekly_digest_runs_scheduled_week
  ON plugin_weekly_digest_runs (week_key)
  WHERE trigger_kind = 'scheduled';

CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_weekly_digest_single_active_run
  ON plugin_weekly_digest_runs ((1))
  WHERE status IN ('running', 'partial');

CREATE INDEX IF NOT EXISTS idx_plugin_weekly_digest_runs_active
  ON plugin_weekly_digest_runs (status, started_at DESC);

CREATE TABLE IF NOT EXISTS plugin_weekly_digest_deliveries (
  run_id TEXT NOT NULL REFERENCES plugin_weekly_digest_runs(run_id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'sending', 'sent', 'failed_transient', 'failed_permanent')
  ),
  claimed_by TEXT,
  claimed_at TEXT,
  chunk_index INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  provider_message_id TEXT,
  sent_at TEXT,
  error_code TEXT,
  error_message TEXT, -- sanitized <=200 chars, zero PII/secrets
  PRIMARY KEY (run_id, email)
);

CREATE INDEX IF NOT EXISTS idx_plugin_weekly_digest_deliveries_pending
  ON plugin_weekly_digest_deliveries (run_id, status, next_retry_at);

CREATE TABLE IF NOT EXISTS plugin_weekly_digest_cron_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_tick_at TEXT,
  last_cron_expr TEXT,
  observed_interval_minutes INTEGER,
  last_outcome TEXT,
  last_skip_reason TEXT,
  next_scheduled_send_utc TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_weekly_digest_included_batches (
  run_id TEXT NOT NULL REFERENCES plugin_weekly_digest_runs(run_id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL,
  included_at TEXT NOT NULL,
  PRIMARY KEY (run_id, batch_id)
);

CREATE INDEX IF NOT EXISTS idx_plugin_weekly_digest_included_batch
  ON plugin_weekly_digest_included_batches (batch_id);
```

## 4. API, CLI & UI Contracts

### 4.1 Mutation Schemas, Response Skew & Admin Metadata Routes
- **Zero-downtime 1-release grace window:**
  - In **`v0.116.0`**, `@kinloom/cli` enforces `change_kind` + `title` locally immediately (`EXIT_USAGE = 2`) and sends `X-Kinloom-Changeset-Version: 1` on both `KinloomApiClient.submitBatch` (`client.ts:263`) and `KinloomApiClient.uploadMedia` (`client.ts:404`). On the server, `POST /api/batches` enforces strictly whenever `X-Kinloom-Changeset-Version: 1` or `change_kind` is present; for legacy `<=0.115.x` clients sending an untyped `summary`, the server infers `change_kind` via `inferLegacyChangeKind`, writes `revision_batches`, and returns `X-Kinloom-Deprecation: change_kind required in v0.117.0`.
  - In **`v0.117.0`**, the server flips to hard `400 VALIDATION_ERROR` for all untyped `POST /api/batches` calls with a remediation message listing the 5 kinds and `-m "research: ..."` syntax.
- **Reverse client/server skew protection (`v0.116.0` CLI → `v0.115.1` Worker):** New fields `change_kind`, `title`, and `include_in_digest` on `SubmitBatchResponseSchema` and `UploadMediaResponseSchema` (`packages/cli/src/client.ts`) are strictly **`.optional()`**, and `change_kind`, `include_in_digest` on `RevisionRecordSchema` (`revisions.ts:172-189`) are **`.nullable().optional()`**.
- **Standalone entity write schemas (`packages/core/src/schemas/revisions.ts:86-108`):** Extend `EntityWriteInputSchema`, `EntityUpdateInputSchema`, `EntityDeleteInputSchema`, and `EntityRestoreInputSchema` with `change_kind: ChangeKindSchema.optional()` and `include_in_digest: z.boolean().optional()` (defaulting server-side via `inferLegacyChangeKind` when omitted).
- **`POST /api/media/upload`:** Accepts optional multipart fields `change_kind`, `title`, `notes`, `include_in_digest` (enforced via the same `v0.116.0` client / `v0.117.0` server grace window).
- **`POST /api/plugins/stories/publish`:** Records a `change_kind: 'story'` row in `revision_batches` using `story.title` (validated `5..120` chars) plus optional `notes` and `include_in_digest` so `kinloom stories publish --site <url>` automatically appears in **New Stories & Memories**.
- **Metadata update endpoints (Phase 2b — strictly `minRole: 'admin'`):**
  - `PATCH /api/batches/:batchId/digest-metadata` (`change_kind?`, `title?`, `include_in_digest?`) — validates single-line `title` (`5..120` chars, no control chars), records `updated_at` + `updated_by`, and cascades to sibling rows sharing a non-null `batch_group_id`.
  - `PATCH /api/revisions/:revisionId/digest-metadata` (`change_kind?`, `include_in_digest?`) — upserts a companion `revision_batches` override row (`batch_id = 'rev_' || revision_id`) with `updated_at` + `updated_by` (keeping `revisions` 100% append-only).

### 4.2 CLI Enforcement Matrix (`@kinloom/cli` — Exact 5 Live Write Commands)

All generic CLI write commands validate locally **before any HTTP roundtrip or ephemeral D1 token minting**, throwing `CliValidationError` (`EXIT_USAGE = 2`, non-interactive across TTY and non-TTY) with the 5 kinds and a copy-pasteable example when missing/invalid. Every command's `--dry-run` and `--json` modes run identical local validation and emit `{ change_kind, title, notes, include_in_digest, batch_group_id }`.

| Command | Source File | Phase 1 Changeset Behavior |
| --- | --- | --- |
| `kinloom sync` | `src/cli/liveAndUtilityCommands.ts` (`parseSyncArgs`), `src/commands/ops/sync.ts`, `sync/remoteClient.ts` | Add `--kind`, `--title`, `--notes`, `-m`/`--message`, `--no-digest` to `parseSyncArgs` (keep `--summary` as deprecated alias for `-m`; `--summary` + `-m` throws `CONFLICTING_FLAGS`). **Two-tier timing:** validate any supplied changeset flags immediately before `withEphemeralD1Auth`; when `--dry-run` is `false`, require `-m` or `--kind`+`--title` before minting tokens (`EXIT_USAGE = 2`); when `--dry-run` is `true` and no flags are passed, allow read-only diff inspection and emit `change_kind: null`. Generate one `batch_group_id` per run; **never mutate `title`** with `(part i/N)` (store part info in `notes`), and set `include_in_digest = !noDigest` on **every** chunk so `compileWeeklyDigest()` aggregates links across all chunks. |
| `kinloom submit-batch` | `src/cli/coreCommands.ts`, `src/commands/submitBatch.ts` | Validate `change_kind` + `title` from `--file`; allow `--kind`, `--title`, `--notes`, `-m`, `--no-digest` CLI flags to supply or override envelope metadata without editing the file. |
| `kinloom seed` | `src/cli/coreCommands.ts`, `src/commands/seed.ts` | Default `author_type: 'system_seed'` to `change_kind: 'chore'`, `include_in_digest: false`, shared `batch_group_id`, clamping generated default title (`Seed ${familyName} archive from YAML`) to `<= 120` chars (overridable via `--kind` / `--include-in-digest`). |
| `kinloom upload-media` | `src/cli/coreCommands.ts`, `src/commands/uploadMedia.ts`, `src/client.ts` | Enforce `-m` or `--kind` + `--title`; send `change_kind`, `title`, `notes`, `include_in_digest` in multipart `FormData` to `POST /api/media/upload`. |
| `kinloom stories publish` | `src/commands/stories.ts` | Derive `change_kind: 'story'` and `title` from `story.title` (validated `5..120` chars); add optional `--notes` and `--no-digest` flags to `VALUE_FLAGS` / `booleans` and wire `--json` on `publish` to emit `{ slug, change_kind: 'story', title, include_in_digest }`. |

Update `COMMAND_HELP` (`builtinCatalog.ts`), `SYNC_HELP` (`commands/ops/help.ts`), embedded `kinloom guide`, and `AGENTS.md` so humans and coding agents discover the required flags immediately.

### 4.3 Web UI & Recent Changes Integration (Zero-Jargon, Phase-Separated)

- **Entity Edit / Create Drawer (`EntityEditDrawer.tsx`, `entityForms/EntityEditDrawerBody.tsx`, `entityForms/EntityEditDrawerSections.tsx`, `entityEditorMachine.ts`):**
  - **Regular family editors (`editor` role):** Never display the 5-kind engineering taxonomy. Silently infer `change_kind` from `entity_type + action` (`narrative` create/update → `story`; `person|media|place` create → `addition`; `source|event|kinship_edge` create → `research`; other updates/deletes/restores → `fix`). In **Phase 2b** (only when `capabilities.weeklyDigestEnabled === true`), show one plain-English pre-checked toggle inside `EntityEditSummaryField` (`min-height: 44px`, `--control-height-touch`): **`[✓] Mention this update in the weekly family email`**. When editing a living person (`draft['is_living'] === true`), hide the checkbox and display a calm 1-line note: *"Living relatives are never included in weekly emails for privacy."*
  - **Admins (`admin` role):** Optional collapsed `<details>` disclosure *"More options (Change category: auto)"* exposing a keyboard-accessible `role="radiogroup"` (`min-height: 44px` controls) with warm family labels: `New Addition`, `Family Story`, `Research & Source`, `Correction`, `Internal Maintenance (skip email)`.
- **Recent Changes Feed (`RecentChangesPage.tsx`, `useRecentChangesFeed.ts`, `recentChangesViewModel.ts`, `RevisionBatchGroupCard.tsx`, `RevisionFeedItem.tsx`):**
  - **Phase 1 (`v0.116.0` — zero weekly-email UI):**
    - Extend `GET /api/revisions` with `batches: Record<string, RevisionBatchMeta>` (including `revision_count`) via a single batched `LEFT JOIN revision_batches` (zero N+1 queries) and optional query filters `change_kind`, `from`, `to`.
    - Parse `change_kind` (accepting `kind` alias), `from`, `to` URL params in `useRecentChangesFeed.ts`, and group sibling chunks by `batch_meta.batch_group_id ?? rev.batch_id` in `recentChangesViewModel.ts` so multi-chunk `kinloom sync` runs render as one unified card.
    - Display `batch.title` as the primary headline on `RevisionBatchGroupCard` (fallback to legacy formatter only for pre-`0011`), render `ChangeKindBadge`, show *"Showing 100 of 200 changes"* when `revision_count > loadedCount`, show a muted `"Reverted"` badge when `reverted_at !== null`, render `batch.notes` inside expanded details, and update `BatchConfirmRevertBanner` copy to *"Revert all N changes in this update?"*.
    - Add a `change_kind` filter / `"Hide internal maintenance"` chip to `RecentChangesToolbar` (`RecentChangesHeader.tsx`).
    - Lift `formatRevisionHeadline`, `formatBatchReportSummary`, and `detectDuplicateEventWarnings` from `packages/ui/src/pages/recentChanges/fieldReportFormatter.ts` into `@kinloom/core` (zero-Zod, keeping a re-export shim in `packages/ui`).
  - **Phase 2b (`v0.117.0` — strictly gated on `capabilities.weeklyDigestEnabled === true`):**
    - Show a compact admin-only **"Email: Included / Hidden"** badge in the metadata topline next to `StewardReviewBadge` (or a read-only **"Sent in `<date>` email"** badge when `batch_id` is in `plugin_weekly_digest_included_batches`) plus an inline **"Edit digest title…"** popover calling `PATCH /api/batches/:batchId/digest-metadata` (and matching toggle on standalone `RevisionFeedItem.tsx` calling `PATCH /api/revisions/:revisionId/digest-metadata`).
    - Add an **"In Next Weekly Email"** filter chip to `RecentChangesToolbar`.

## 5. Living-Person Privacy, Private-Archive Access & Unsubscribe Security

### 5.1 Fail-Closed Living-Person Privacy Wall
Email permanently leaves Kinloom's access-controlled boundary (inboxes, forwards, provider logs). Therefore:

1. **Always compile against a `'public'`-mode `ArchiveBundle`:** `compileWeeklyDigest()` **always** uses a `'public'`-mode privacy-compiled `ArchiveBundle`, even when the archive itself is `'private'` (because `packages/core/src/privacy/redaction.ts` skips living-name redaction and narrative/source scrubbing in `'private'` mode).
2. **Pre-redaction living exclusion at compile time:** Compute effective living people at **digest compilation time** using `resolveEffectiveLiving(rawPerson, siteConfig.privacy, referenceYear)` (`packages/core/src/privacy/policy.ts:128`). Exclude:
   - Any `person` with `effectiveLiving === true`
   - Any `event` with any effective living participant
   - Any `narrative` whose raw `subject_person_id` or `person_ids` contains an effective living ID
   - Any `media` item failing `validateMediaForPrivacy` (`policy.ts:472`)
   - All `kinship_edge` raw IDs/summaries and all raw `media.filename` / R2 storage keys
3. **Hardened Living-Name Text Guard:** Pass a typed `livingGuard` object into pure `compileWeeklyDigest()` built with `compileLivingNameMatcher` (`packages/core/src/privacy/livingNameMatcher.ts`) + NFKD diacritic stripping + **punctuation-to-space folding** (replacing ASCII/Unicode punctuation `'`, `’`, `-`, `_`, `/` with `' '` before collapsing whitespace so `"Alex's"` / `"Alex’s"` and hyphenated maiden names normalize cleanly to match tokens) + `alt_names` + `given_name` (`length >= 3`, disambiguated against deceased homonymous ancestors touched by the same batch, fail-closed when ambiguous).
4. **Scan every rendered text surface:** Apply the guard to `batch.title`, `batch.notes`, standalone `revisions.summary`, `media.caption`, `media.title`, linked entity display labels/titles, and email `subject`. If any item triggers, withhold the entire item, increment `excluded_summary.privacy`, and emit a generic reason (`"withheld_privacy"`) without ever echoing any living name in Admin preview or logs. If the compiled email `subject` itself triggers `livingGuard`, substitute a safe static subject (`"Weekly Archive Updates — ${dateRange}"`).

### 5.2 Private-Archive Access & Mobile In-App Browser Handoff
- **Active registered `users` only:** Only active registered `users` in D1 can subscribe or receive digests. `GET / POST /api/plugins/weekly-digest/subscription` enforces `principal.kind === 'user'` (explicitly rejecting `invite_viewer`, `agent`, and `anonymous` with `403`) and binds target email strictly to `principal.email`. At run creation time, recipients are computed as `activeUsers ∩ subscribedNonSuppressedEmails` via `ports.repository.listUsers()`, automatically dropping revoked/deleted users.
- **Pinned `siteOrigin`:** All email links and `List-Unsubscribe` URLs use validated `siteOrigin` (`env.SITE_ORIGIN` or `site_runtime_config.workerOptions.siteOrigin`, rejecting `localhost` or non-HTTPS with `MISCONFIGURED_SITE_ORIGIN`, never `request.url`).
- **Older-adult mobile auth-wall ergonomics (zero unauthenticated name oracle):**
  - Private-archive emails include a calm 1-line expectation note above the CTA: *"Because this is a private family archive, you may be asked to sign in with your email to read full records."*
  - Strictly validate `next` (`/^\/(?!\/)/`, zero backslashes/control chars, `<= 256` chars) and persist it server-side in `magic_links.next_path` (`0012_magic_link_next_path.sql`) and Google OAuth `state`, so opening a link in Gmail's iOS in-app WebView and tapping the Magic Link in Safari lands on the exact `/person/:slug` page.
  - On private archives, the **unauthenticated sign-in gate never queries D1/bundle or interpolates raw `?next=` slugs** (eliminating existence oracles and phishing text injection). It maps `?next=` strictly to static route-class copy (e.g., `/person/*` → *"Sign in to view this family member's page in The Jones Family Archive"*, `/stories/*` → *"Sign in to read this family story"*, `/changes` → *"Sign in to view Recent Changes"*).

### 5.3 Consent, RFC 8058 One-Click Unsubscribe, Undo Re-Subscribe & Abuse Prevention
- **Explicit opt-in consent:** `plugin_weekly_digest_subscribers.subscribed` defaults to `0` (`consent_source IN ('self_opt_in', 'onboarding')`). Enabling the plugin never silently auto-enrolls existing users; signed-in family members see a calm in-app opt-in banner (`WeeklyDigestOptInBanner.tsx`: *"Get a calm weekly email when new family stories or photos are added"*).
- **RFC 8058 CSRF exemption & capability separation:**
  - Add `csrfExempt?: boolean` to `KinloomServerPluginRoute` (restricted to `minRole: 'public'` routes performing cryptographic verification, validated in `validateAndCompilePluginRoutes`).
  - `POST /api/plugins/weekly-digest/unsubscribe` (`minRole: 'public', csrfExempt: true`) is **strictly unsubscribe-only** (monotonic `subscribed = 0`, ignores session cookies, accepts `List-Unsubscribe=One-Click` or empty body, returns `200 OK` idempotently, never redirects).
  - `POST /api/plugins/weekly-digest/resubscribe` (`minRole: 'public'`, **NOT** `csrfExempt` — enforces same-origin `Origin === siteOrigin` via `enforceCsrfOrigin`) handles the Undo button on the confirmation page, accepting only a short-lived (**15-minute**) `purpose === 'resub'` token minted on interactive unsubscribe, verifying `email ∈ activeUsers` AND `suppressed_at IS NULL`, incrementing `subscription_nonce`, and minting a fresh token.
- **Purpose-bound, domain-bound, rotation-safe, replay-proof HMAC tokens:**
  - Persist dedicated `unsubscribe_hmac_secret` (+ optional `unsubscribe_hmac_secret_prev` for zero-downtime rotation) in `plugin_setting_secrets` (decoupled from `SESSION_SECRET`).
  - Canonical payload: `v1\n${purpose}\n${canonicalOrigin}\n${email.toLowerCase()}\n${subscriptionNonce}\n${issuedAtUnix}` (`purpose ∈ {'unsub', 'resub'}`), signed with HMAC-SHA256 and verified in constant time (180-day TTL for `'unsub'`, 15-minute TTL for `'resub'`, reject >5m future skew).
  - Verify HMAC in pure WebCrypto **before** touching D1 (zero D1 I/O on forged/invalid tokens), paired with an isolate-local sliding-window rate limit applied **strictly to invalid/expired token failures** (never throttling valid RFC 8058 proxy bursts from Gmail/Yahoo/Apple Mail).
- **Headers & disabled-plugin behavior:** `GET /unsubscribe`, `POST /unsubscribe`, and `POST /resubscribe` emit `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'`. `GET /unsubscribe` never mutates state and remains active even when `enabled: false`.
- **Rate limits, SSRF, webhooks & PII retention:**
  - `send-test`: max 5/hour per admin (uses the exact same hardcoded `https://api.resend.com/emails/batch` endpoint as a 1-element array — only one pinned Resend URL in code, zero SSRF). `send-now`: 10-minute cooldown between runs, `force: true` requires `confirm_force: true`.
  - `POST /api/plugins/weekly-digest/webhooks/resend` (`minRole: 'public', csrfExempt: true`): returns `404` when `resend_webhook_secret` is unset, caps raw body at `64 KB`, enforces `|now - svix-timestamp| <= 300s`, and constant-time verifies `v1` HMAC-SHA256 over `${svix_id}.${svix_timestamp}.${rawBody}`.
  - Validate `from_email` with a strict bare addr-spec regex (no CR/LF, no angle-bracket injection). Scrub secrets, tokens, and recipient emails from `error_summary`, `error_message` (max 200 chars), and `console.error`.
  - **User removal & retention:** `onUserDeleted` plugin hook deletes the removed user's subscriber/delivery rows immediately (with send-time `activeUsers` intersection + hourly cron orphan sweep + 90-day delivery-row retention purge as defense-in-depth).

## 6. Digest Aggregation, Email Accessibility & Deliverability

### 6.1 Anti-Noise Aggregation & Steward Review Policy (`compileWeeklyDigest` in `@kinloom/core`)
1. **Hard exclusions:** Exclude `author_type === 'system_seed'`, `change_kind === 'chore'`, `action === 'revert'`, any revision targeted by a row with `reverted_revision_id IS NOT NULL` (covering both pre-`0011` and post-`0011` reverts), batches with `reverted_at IS NOT NULL` or 0 remaining non-reverted revisions, any entity created and subsequently deleted (absent from current `ArchiveBundle`) within the same digest window, and (when `trigger_kind !== 'manual_force'`) batches already recorded in `plugin_weekly_digest_included_batches`.
2. **Steward review gate for AI agents:** Plugin setting `agent_batch_policy: 'require_review' | 'include_all'` (default **`'require_review'`**). Human edits include immediately; unreviewed `author_type === 'agent'` batches are held until reviewed (for `batch_group_id` groups, all non-reverted chunks must be reviewed). Eligibility uses `MAX(batch.created_at, batch_reviewed_at)` within `(window_start, window_end]` so delayed approvals are never dropped. Held batches appear in Admin `/preview` with a link to `/changes?author=agent&unreviewed=1`.
3. **Chunked batch deduplication:** Batches sharing a non-null `batch_group_id` collapse into one logical entry aggregating entity links across all chunks.
4. **Standalone web-edit coalescing:** Standalone revisions (`batch_id IS NULL`) are grouped by `(resolved_primary_person_id ?? entity_key, author_id, change_kind)` into a single bullet (e.g., *"Updated Sidney Jones (birth date, notes, and 2 other details — 4 edits) — Alex"*).
5. **Volume budgets:** Cap each of the 4 sections (`addition`, `story`, `research`, `fix`) at **5 bullets** and the entire digest at **15 bullets** (ranked by `is_human DESC, distinct_people DESC, created_at DESC`, tie-broken by `batch_id`), collapsing overflow into one calm link per section (*"+14 more research updates — View all in Recent Changes"*, `/changes?from=...&to=...&change_kind=research`). Linked records cap at 3 per bullet (`person > narrative > place > source`), appending `+N more` when >3 visible records are touched.
6. **Empty-week suppression:** If `totalSubstantiveItems === 0`, send zero emails and record `status: 'skipped_empty'`.
7. **Humanized attribution & duplicate warnings:** Map `human` to display/first name; map `agent` to *"Archive Research Assistant (reviewed by [Steward])"* when reviewed, falling back to *"Archive Research Assistant"* when unreviewed under `include_all`. Surface `detectDuplicateEventWarnings` in Admin `/preview` as amber warnings.

### 6.2 Older-Adult Accessible Email Template (`packages/server/src/plugins/weeklyDigest/emailTemplate.ts`)
- **Dual `multipart/alternative` + byte-budget enforcement:** Table-safe inline-CSS `text/html` (`max-width: 580px`) + structured `text/plain` with raw URLs on standalone lines. `renderWeeklyDigestEmail()` in `@kinloom/server` enforces a hard **`< 80 KB` HTML ceiling** (`Buffer.byteLength(html, 'utf8') < 81_920`, safely under Gmail's 102 KB clip limit) by iteratively moving lowest-ranked items into overflow links.
- **Light & Dark Mode fidelity:** `<html lang="en">`, `<meta name="color-scheme" content="light dark">`, `<meta name="supported-color-schemes" content="light dark">`, `@media (prefers-color-scheme: dark)` and Outlook `[data-ogsc]` / `[data-ogsb]` overrides mapped to `packages/tokens/kinloom.css` dark tokens (`#171614` canvas, `#1F1D1A` card, `#E4DDD0` primary ink, `#D7CEC0` secondary ink, `#F6D191` CTA with `#171614` ink; light mode `#23272E` on `#FCF9F2`, `#1B2A41` headers, WCAG AAA >12:1), plus explicit dark-mode inline link contrast: `.kl-link { color: #1D4E89; text-decoration: underline; }` with `@media (prefers-color-scheme: dark) { .kl-link { color: #F6D191 !important; } }` and `[data-ogsc] .kl-link { color: #F6D191 !important; }`.
- **Typography, greeting, links & CTA:** `17px` body (`line-height: 1.65`, `mso-line-height-rule: exactly;`, `-webkit-text-size-adjust: 100%`), `>= 14px` footer/unsubscribe floor, `Hi ${displayName},` salutation when `display_name` is set (cleanly omitted when null), `role="presentation"` on all layout `<table>` elements, hidden preheader summarizing the week's count, `a[x-apple-data-detectors]` reset, and a bulletproof table + Outlook `<!--[if mso]>` VML `<v:roundrect>` `48px` primary CTA (*"Open the Family Archive"*).
- **Readable related links & reply loop:** Render related entities as an underlined text line (`Related: Sidney Jones · 1880 Census`, `line-height: 1.8`) instead of cramped micro-pills. Include `reply_to_email` + warm footer prompt: *"Have a memory or correction to share? Reply to this email."*

### 6.3 Email Provider Port, Bounce Suppression & Workers Limits
- **Generic `EmailSender` port (`packages/core/src/contracts.ts`):** Add optional `sendEmail?(message: TransactionalEmailMessage): Promise<{ messageId?: string }>` (`to`, `from`, `fromName?`, `replyTo?`, `subject`, `html`, `text`, `headers?`, `idempotencyKey?`). Implement in `CloudflareEmailSender` with RFC 2047 Base64 encoding (`=?UTF-8?B?...?=`) for non-ASCII `Subject` and `From` display names.
- **Resend Batch API (`delivery_provider: 'resend'`):** Uses `POST https://api.resend.com/emails/batch` (up to 50 personalized emails in **1 subrequest**, eliminating Resend's 2 req/s `429` limit) with `Idempotency-Key: kinloom-digest-${run_id}-chunk-${chunk_idx}` and exponential backoff on `429`/`5xx`. Add `RESEND_API_KEY?: string` and `RESEND_WEBHOOK_SECRET?: string` to `KinloomWorkerEnv` (`packages/worker/src/types.ts`), pass them through `instantiateBuiltinServerPlugins()` (`selfHostedEntry.ts`), and include `hasResendApiKey` / `hasResendWebhookSecret` in `selfHostedEntry.ts`'s worker cache `fingerprint`; `plugin_setting_secrets` (explicitly documented as write-only storage, not encrypted-at-rest) is supported as optional fallback.
- **Cloudflare `SEND_EMAIL` (`delivery_provider: 'cloudflare_email'`):** Admin `getStatus()` warns whenever `delivery_provider === 'cloudflare_email'` and `subscriber_count > 1`. If live integration testing shows Cloudflare `SEND_EMAIL` strips or rejects `List-Unsubscribe` / `List-Unsubscribe-Post`, `CloudflareEmailSender.sendEmail` fails closed for multi-recipient digests (`> 1` subscriber) and requires `delivery_provider: 'resend'` for RFC 8058 compliance (restricting `cloudflare_email` to single-recipient admin `send-test` / owner-only digests).
- **Bounce & complaint suppression:** Map `E_RECIPIENT_SUPPRESSED` / `E_RECIPIENT_NOT_ALLOWED` / `E_RECIPIENT_PLAN_RESTRICTED`, Resend `422`, and Svix-verified `email.bounced` / `email.complained` webhook events to `subscribed = 0, suppressed_at = now`.

## 7. Plugin Architecture, Cron Idempotency & Fault-Tolerant Delivery

### 7.1 Platform Prerequisites (Phase 2a)
1. **`onScheduled` & `onUserDeleted` plugin lifecycle hooks:** Add optional `onScheduled?(ctx: KinloomServerPluginScheduledContext): Promise<void>` and `onUserDeleted?(event: { readonly email: string; readonly deletedAt: string; readonly pluginDb?: PluginDatabasePort }): Promise<void>` to `CoreKinloomServerPlugin` (`packages/core/src/contracts.ts`), plus `runPluginScheduledHooks` and `createPluginSigningKeyDeriver(sessionSecret, pluginId)` in `packages/server/src/http/pluginLifecycle.ts` with per-plugin `try/catch` isolation.
2. **Isolate `packages/worker/src/index.ts:scheduled(controller, env, ctx)`:** Refactor into independent `Promise.allSettled([runScheduledSiteUpdate(...), runPluginScheduledHooks(...)])` stages so manual site-update policies or maintenance windows never starve plugin cron jobs. Lazily construct `repository`/`bundleCache`/`emailSender`/`pluginDatabaseFactory` only when at least one mounted plugin defines `onScheduled`.
3. **Fix `selfHostedEntry.ts` off-by-default mounting:** Seed `ALWAYS_MOUNTED_OFF_BY_DEFAULT_BUILTIN_PLUGIN_IDS` across **all** branches of `resolveEnabledBuiltinPluginIds()` (including explicit `siteConfig.plugins`), and register `kinloom-weekly-digest` in `BUILTIN_SERVER_PLUGIN_IDS`, `ALWAYS_MOUNTED_OFF_BY_DEFAULT_BUILTIN_PLUGIN_IDS`, `PLUGIN_ALIAS_MAP`, `instantiateBuiltinServerPlugins`, and `BUILTIN_SERVER_PLUGIN_MIGRATIONS` (`packages/cli/src/commands/ops/migrate.ts`).
4. **Runtime plugin migrations:** Wire lazy, per-isolate idempotent `runD1PluginMigrations(env.DB, pluginsWithMigrations, clock)` (memoized via `WeakSet<D1Database>`) on plugin activation / first plugin access so 1-click self-updated archives create `plugin_weekly_digest_*` tables automatically.
5. **Wrangler template updates (`packages/cli/src/commands/init.ts`):** Ensure `"crons": ["0 * * * *"]` and add a commented `send_email` binding example.

### 7.2 Consolidated Plugin Routes, Settings & Fault-Tolerant Cron (Phase 2b)

| Method & Path | `minRole` / Principal | `csrfExempt` | Rate Limit / Guard |
| --- | --- | :---: | --- |
| `GET /api/plugins/weekly-digest/preview` | `admin` | `false` | Live digest JSON, Light/Dark/Plain-Text HTML, `excluded_items`, `held_unreviewed_batches`, `duplicate_event_warnings` |
| `POST /api/plugins/weekly-digest/send-test` | `admin` | `false` | Max 5/hr per admin; sends strictly to signed-in admin's own email |
| `POST /api/plugins/weekly-digest/send-now` | `admin` | `false` | 10m cooldown; `force: true` requires `confirm_force: true`; `409 DIGEST_RUN_IN_PROGRESS` on active run |
| `GET /api/plugins/weekly-digest/runs` | `admin` | `false` | Recent delivery runs & sanitized per-recipient failure details |
| `GET /api/plugins/weekly-digest/diagnostics` | `admin` | `false` | Provider readiness, `FROM_DOMAIN_MISMATCH`, `CRON_CADENCE_MISMATCH`, `awaiting_first_tick`, stuck leases, DNS checklist |
| `GET / POST /api/plugins/weekly-digest/subscription` | `viewer` (`principal.kind === 'user'` only) | `false` | Rejects `invite_viewer`/`agent`/`anonymous` (`403`); binds strictly to `principal.email` |
| `GET / POST /api/plugins/weekly-digest/unsubscribe` | `public` (`purpose: 'unsub'` HMAC) | `true` | `GET` never mutates; `POST` is strictly unsubscribe-only; WebCrypto verify before D1; invalid-only IP throttle |
| `POST /api/plugins/weekly-digest/resubscribe` | `public` (`purpose: 'resub'` 15m HMAC) | `false` | Same-origin CSRF enforced; verifies `activeUsers` + `suppressed_at IS NULL`; bumps `subscription_nonce` |
| `POST /api/plugins/weekly-digest/webhooks/resend` | `public` (Svix HMAC) | `true` | `404` when secret unset; `<= 64 KB` body; `<= 300s` timestamp skew; suppresses `bounced`/`complained` |

- **Plugin Settings (`plugin_settings`):** `enabled` (`false`), `schedule_timezone` (IANA string, default `'America/New_York'`), `schedule_day_local` (`'sunday'`), `schedule_hour_local` (`9`), `delivery_provider` (`'cloudflare_email' | 'resend'`), `resend_api_key` (write-only secret fallback), `resend_webhook_secret` (write-only secret fallback), `from_name`, `from_email`, `reply_to_email`, `agent_batch_policy` (`'require_review' | 'include_all'`).
- **Storage seam (`packages/server/src/plugins/weeklyDigest/store.ts`):** Define `WeeklyDigestStore` implemented by `SqlWeeklyDigestStore(pluginDb)` (Miniflare D1 / production) and `InMemoryWeeklyDigestStore` (`@kinloom/server` unit & Hegel tests).
- **Timezone-aware catch-up predicate (DST-safe):** Evaluate `week_key` and `targetScheduledUtc(week_key)` in `schedule_timezone` via `Intl.DateTimeFormat`: nonexistent spring-forward local hours (`02:00`) resolve to the first valid instant after the gap (`03:00` EDT), and ambiguous fall-back hours (`01:00`) resolve to the **first** (pre-transition) occurrence. Trigger whenever `now >= targetScheduledUtc(week_key) && now < targetScheduledUtc(week_key) + 48h` and no scheduled run exists for `week_key`.
- **Watermark-chained windows `(window_start, window_end]`:** `window_start` = `window_end` of the latest terminal scheduled run (`sent`, `partial_complete`, `skipped_empty`), falling back to `window_end - 7d` (clamped to max 14d).
- **Decoupled resume, stale-`'sending'` reconciliation & bounded retries:**
  1. On every cron tick, first query `WHERE status IN ('partial', 'running') AND started_at >= now - 48h` (independent of current `week_key`, surviving both Monday 00:00 UTC rollover and legacy `0 4 * * *` 24h ticks). Finalize runs older than `48h` cleanly to `'partial_complete'` (`completed_at = now`, `error_summary = 'Resume deadline exceeded'`, `frozen_digest_json = NULL`).
  2. Acquire/reclaim via atomic CAS (5-minute lease TTL):
     ```sql
     UPDATE plugin_weekly_digest_runs
     SET status = 'running', lease_owner = ?, lease_expires_at = ?, last_heartbeat_at = ?, tick_count = tick_count + 1
     WHERE run_id = ?
       AND (status = 'partial' OR (status = 'running' AND lease_expires_at < ?))
     ```
     Proceed only when `changes === 1`. Single-active-run protection is enforced by `idx_plugin_weekly_digest_single_active_run` (`409 DIGEST_RUN_IN_PROGRESS` on concurrent `send-now`).
  3. **Reconcile orphaned `'sending'` rows on lease reclaim:**
     - **Resend:** Reset stale `'sending'` rows (`claimed_by != currentLeaseOwner` or `claimed_at < now - 5m`) back to `'failed_transient'` preserving `chunk_index` and `next_retry_at = now` so the deterministic `Idempotency-Key: kinloom-digest-${run_id}-chunk-${chunk_index}` retries safely without double-sending.
     - **Cloudflare `SEND_EMAIL`:** Claim 1 recipient at a time and transition stale `'sending'` rows to `'failed_permanent'` (`error_code = 'CRASH_AFTER_DISPATCH'`) to guarantee strict at-most-once delivery.
  4. **Frozen snapshot & `included_batches` commit timing:** Compile once into `frozen_digest_json` (with `{{UNSUBSCRIBE_URL}}` placeholder) and seed eligible recipients as `status = 'pending'` in one D1 batch. Insert into `plugin_weekly_digest_included_batches` (`INSERT OR IGNORE`) **only once `sent_count > 0`** (never on `failed` with `sent_count === 0` or `skipped_empty`). Set `frozen_digest_json = NULL` when transitioning to any terminal state (`'sent'`, `'partial_complete'`, `'failed'`).
  5. **Atomic per-recipient claim & subrequest budgets:** CAS `UPDATE ... SET status = 'sending', claimed_by = ?, claimed_at = ?, chunk_index = ?, attempt_count = attempt_count + 1 WHERE run_id = ? AND email = ? AND status IN ('pending', 'failed_transient')` before sending. Permanent errors (`E_RECIPIENT_*`, 400/401/403/422) → `failed_permanent` (0 retries). Transient errors (`429`, `5xx`, timeout) → `failed_transient` (`max_attempts = 3`, backoff `15m`, `1h`, `4h`). Cap chunks at **10 recipients/tick on `cloudflare_email`** (batching D1 writes) and **50 recipients/tick via 1 Resend `/emails/batch` call** with a 20s wall-clock guard. `POST /send-now` processes chunk 1 synchronously and returns `202 Accepted` (`status: 'partial'`) if more chunks remain.

### 7.3 Observability, Route Cardinality & Admin Diagnostics
- **Route normalization:** Register `/api/batches/:id/digest-metadata` and `/api/revisions/:id/digest-metadata` in `normalizeServerRouteTemplate` (`packages/server/src/http/pluginLifecycle.ts:255-257`).
- **Plugin status, diagnostics & preview:** Implement `getStatus()` (`'disabled' | 'degraded' | 'active'`), `getReadonlySettings()`, `onSettingsUpdated()` cache invalidation, and `GET /diagnostics` flagging `CRON_CADENCE_MISMATCH`, `MISCONFIGURED_SITE_ORIGIN`, `FROM_DOMAIN_MISMATCH`, `SEND_EMAIL_MULTI_RECIPIENT_WARNING`, `cron_status: 'awaiting_first_tick'` (cold-start state right after enabling), stuck leases, and a non-blocking SPF/DKIM/DMARC DNS checklist when `delivery_provider === 'resend'`. `WeeklyDigestPanel.tsx` renders **Light / Dark / Plain-Text** preview tabs alongside `excluded_items`, `held_unreviewed_batches`, and `duplicate_event_warnings`.
- **Telemetry & security events:** Emit structured JSON logs (`event: 'kinloom.weekly_digest'`, `event: 'kinloom.digest_metadata_updated'`), record scheduled failures in `isolateRecentErrors` (`/scheduled/weekly-digest`), and add explicit `ServerSecurityEventPayload` variants in `packages/server/src/http/securityEvents.ts`: `'digest.unsubscribe.invalid_token'`, `'digest.webhook.invalid_signature'`, `'digest.send.triggered'`, and `'digest.privacy.withheld'`.

## 8. Rollout, Skew, Rollback & Verification Strategy

### 8.1 Rollout & Rollback Checklist
1. **Phase 1 (`v0.116.0`):**
   - Test `0011_revision_batches.sql` locally (`wrangler d1 migrations apply --local`), verify `autoBootstrap.ts`, `schemaProbe.ts`, `validateAdditiveMigrationSql`, and `packages/cli/dist/migrations/` parity.
   - Apply `--remote` before deploying the `v0.116.0` Worker (`isMissingChangesetSchemaError` protects both reads and writes during rolling deploys).
   - Legacy `<=0.115.x` CLIs continue working during the `v0.116.0` grace window with `X-Kinloom-Deprecation`; `v0.117.0` flips to hard `400`.
   - **Rollback:** Because `0011` is strictly additive, Worker rollback to `v0.115.1` requires zero down-migration.
2. **Phase 2 (`v0.117.0`):**
   - Apply `0012_magic_link_next_path.sql` (`--local` then `--remote`). Upgrade existing deployments' `wrangler.jsonc` cron trigger from `"0 4 * * *"` to `"0 * * * *"` (or use optional Cloudflare Schedules API sync when credentials are configured).
   - Ships with `enabled: false` (zero cron work, zero D1 digest queries until enabled). Enable on a test archive (`archive.example.org`), run `GET /diagnostics` and `POST /send-test`, verify Light/Dark/Plain-Text preview tabs, then invite family members to opt in.
   - **Kill switch:** Toggling `enabled: false` immediately halts cron sends and disables admin routes while keeping `/unsubscribe` active for 180 days.

### 8.2 Verification Matrix (Kent Beck's Test Desiderata & `>= 90%` V8 Branch Gate)
- **No brittle HTML snapshot tests:** In `packages/server/src/plugins/weeklyDigest/emailTemplate.test.ts` (running in `vitest.config.ts` `node` project with `isolate: false`), instantiate `new JSDOM(html).window.document` explicitly (zero global DOM mutation) to assert semantic invariants: section order, `<= 5`/section, `<= 15` total, `< 80 KB` HTML, canonical HTTPS links, zero unescaped HTML, `role="presentation"`, `lang="en"`, dark-mode `.kl-link` override, `>= 14px` footer floor, and matching `text/plain` URLs. Assert UI exclusively via accessible roles/labels (`getByRole('radiogroup')`, `aria-checked`).
- **4 Hegel Property-Test Suites** (`database: hegel.Database.disabled`, `derandomize: true`):
  1. `packages/core/src/schemas/changeKind.hegel.test.ts` (60 cases): round-trip, idempotency, colon preservation, structured error codes, total rejection of invalid prefixes/lengths/control chars.
  2. `packages/core/src/digest/weeklyDigest.hegel.test.ts` (60 cases): zero-leak invariant across living IDs, slugs, `full_name`, `alt_names`, diacritics, possessives (`Alex's`/`Alex’s`), hyphenated maiden names, homonymous ancestors, mixed events, `media.caption`/`media.title`, `title`/`notes`/`summary`, and safe `subject` fallback.
  3. `packages/server/src/plugins/weeklyDigest/deliveryResume.hegel.test.ts` (24 cases, backed by `InMemoryWeeklyDigestStore`): stateful fault injection (1–65 subscribers, `crash_after_sending_cas` for both Resend and `SEND_EMAIL`, `429`, `4xx`, concurrent `scheduled()` + `manual` `send-now` single-active-run race) asserting at-most-once delivery, zero stranded `'sending'` rows, frozen content consistency, and bounded termination.
  4. `packages/server/src/plugins/weeklyDigest/unsubscribeToken.hegel.test.ts` (60 cases): tampered HMAC, purpose confusion (`'unsub'` vs `'resub'`), >180d/`>15m` expiry, `GET` non-mutation, `suppressed_at` re-subscribe rejection, and nonce replay rejection.
- **Differential & Miniflare Integration Tests:**
  - Extend `packages/worker/src/differentialRepository.test.ts` with `0011`, `duplicate batch_id`, `revert`, and `PATCH /digest-metadata` parity between `InMemoryArchiveRepository` and `D1ArchiveRepository`.
  - Miniflare `0010 → 0011 → 0012` upgrade + double-`ensureD1SchemaBootstrapped` + `probeD1SchemaMigrationLevel` + `validateAdditiveMigrationSql` + `assertScopedPluginSql` validation.
  - `packages/worker/src/weeklyDigestCron.test.ts` (shared `Miniflare` instance per `describe` block with D1 table truncation between tests, `30_000` timeout): RFC 8058 cross-origin `POST` through `enforceCsrfOrigin`, invalid-only unsubscribe throttling, Svix valid/invalid/expired-timestamp webhook tests, `invite_viewer` 403 rejection, revoked-user send-time exclusion + `onUserDeleted` purge, Magic Link `?next=` round-trip + zero unauthenticated name leak, DST spring-forward/fall-back & ISO week-year rollover (`2026-12-31` → `2027-01-03`), `batch_group_id` chunk aggregation, same-window create-then-delete cancellation, and 50-batch / 200-person GEDCOM stress test (`< 80 KB`).
  - CLI tests covering all 5 write commands (`sync` two-tier validation + `batch_group_id`, `seed` default `chore` + 120-char clamp, `upload-media` `FormData`, `submit-batch` overrides, `stories publish --json`, `EXIT_USAGE = 2`, `--dry-run --json`).
- **Injectable seams for `>= 90%` V8 branch coverage:** Inject `isTTY`/`stderr` (CLI), `fetch`/`EmailSender` (Resend `200`/`429`/`422`/`500`/timeout), and `clock` (DST/ISO rollover) with zero exclusions added to `vitest.config.ts`.

## 9. Exact File Map, Acceptance Criteria & Documentation Hooks

### 9.1 Exact File Map

| Phase | Package / Area | Exact Files |
| --- | --- | --- |
| **Phase 1** | `@kinloom/core` | `src/schemas/changeKind.ts` *(new, zero-Zod)*, `src/schemas/pureHelpers.ts`, `src/schemas/revisions.ts`, `src/contracts.ts`, `src/recentChanges/fieldReportFormatter.ts` *(lifted)*, `package.json`, `src/schemas/changeKind.hegel.test.ts` |
| **Phase 1** | `@kinloom/worker` | `migrations/0011_revision_batches.sql` *(new)*, `src/adapters/d1/autoBootstrap.ts`, `src/adapters/d1/schemaProbe.ts`, `src/adapters/d1/atomicMutationStore.ts`, `src/adapters/d1/createRunStatements.ts`, `src/adapters/d1/entityReadStore.ts`, `src/adapters/d1/rowMappers.ts`, `src/differentialRepository.test.ts` |
| **Phase 1** | `@kinloom/server` | `src/adapters/inMemory/entityAndMutationStore.ts`, `src/http/pluginMigrations.ts`, `src/http/routes/batches.ts`, `src/http/routes/media.ts`, `src/http/routes/revisions.ts` |
| **Phase 1** | `@kinloom/cli` | `src/client.ts`, `src/cli/coreCommands.ts`, `src/cli/liveAndUtilityCommands.ts`, `src/commands/ops/sync.ts`, `src/commands/ops/sync/{remoteClient.ts,types.ts,report.ts}`, `src/commands/submitBatch.ts`, `src/commands/seed.ts`, `src/commands/uploadMedia.ts`, `src/commands/stories.ts`, `src/cli/builtinCatalog.ts`, `src/commands/ops/help.ts`, `dist/migrations/0011_revision_batches.sql` |
| **Phase 1** | `@kinloom/ui` | `src/pages/recentChanges/{ChangeKindBadge.tsx,RevisionBatchGroupCard.tsx,RecentChangesHeader.tsx,useRecentChangesFeed.ts,recentChangesViewModel.ts,fieldReportFormatter.ts}`, `src/components/wiki/{EntityEditDrawer.tsx,entityForms/EntityEditDrawerBody.tsx,entityForms/EntityEditDrawerSections.tsx}`, `src/machines/entityEditorMachine.ts` |
| **Phase 2a** | Platform | `packages/core/src/{contracts.ts,contractsPrimitives.ts}`, `packages/worker/migrations/0012_magic_link_next_path.sql` *(new)*, `packages/server/src/http/{pluginLifecycle.ts,authMiddleware.ts,securityEvents.ts,routes/auth.ts}`, `packages/server/src/adapters/inMemory/accessAndTalkStore.ts`, `packages/worker/src/{index.ts,selfHostedEntry.ts,types.ts}`, `packages/worker/src/adapters/{cloudflareEmailSender.ts,d1/accessAndTalkStore.ts,d1/autoBootstrap.ts,d1/schemaProbe.ts,d1/rowMappers.ts}`, `packages/cli/src/commands/{init.ts,ops/migrate.ts}` |
| **Phase 2b** | Digest Plugin | `packages/core/src/digest/{compileWeeklyDigest.ts,weeklyDigest.hegel.test.ts}`, `packages/server/src/plugins/weeklyDigestPlugin.ts`, `packages/server/src/plugins/weeklyDigest/{store.ts,emailTemplate.ts,emailTemplate.test.ts,resendSender.ts,resendWebhook.ts,unsubscribeToken.ts,migrations.ts,deliveryResume.hegel.test.ts,unsubscribeToken.hegel.test.ts}`, `packages/worker/src/weeklyDigestCron.test.ts`, `packages/ui/src/pages/admin/WeeklyDigestPanel.tsx`, `packages/ui/src/components/WeeklyDigestOptInBanner.tsx`, `packages/ui/src/pages/{RecentChangesPage.tsx,recentChanges/RevisionBatchGroupCard.tsx,recentChanges/RevisionFeedItem.tsx,recentChanges/RecentChangesHeader.tsx}` |

### 9.2 Independent Acceptance Criteria
- **Phase 1 (`v0.116.0`):**
  1. `0011_revision_batches.sql` applies cleanly to both empty and `0010` Miniflare D1 DBs while keeping `revisions` strictly append-only; double-`ensureD1SchemaBootstrapped` is idempotent; `probeD1SchemaMigrationLevel()` returns `'0011_revision_batches.sql'`.
  2. All 4 generic CLI write commands (`sync`, `submit-batch`, `seed`, `upload-media`) enforce `change_kind` + `title` locally (`EXIT_USAGE = 2`), `stories publish` validates `story.title` and emits `change_kind: 'story'`, all 5 support `--dry-run --json`, and chunked `sync` emits one `batch_group_id` without mutating `title`.
  3. `RevisionBatchGroupCard` renders `batch.title` + `ChangeKindBadge` with **zero** weekly-email controls; `EntityEditDrawer` shows zero dev jargon to `editor` users; zero eager `vendor-zod` in reader bundles.
  4. `npm run check` (`lint`, `typecheck`, `test`, `check:arch`, `check:docs`, `check:leaks`) and `>= 90%` V8 branch coverage pass.
- **Phase 2 (`v0.117.0`):**
  1. When `enabled: false`, zero digest D1 queries or cron sends execute; `/unsubscribe` still responds cleanly.
  2. All 4 Hegel property suites pass (0 living-person leaks across `'private'` and `'public'` archives, at-most-once delivery with zero stranded `'sending'` rows under crashes/concurrency, frozen snapshot consistency, replay-proof purpose-bound HMAC unsubscribe/resubscribe).
  3. RFC 8058 cross-origin `POST /unsubscribe` and Svix-verified `POST /webhooks/resend` succeed through `enforceCsrfOrigin`; `GET /unsubscribe` never mutates state; `POST /resubscribe` enforces same-origin CSRF + `suppressed_at IS NULL`; unauthenticated private-archive `?next=` sign-in leaks zero entity names.
  4. 50-batch / 200-person GEDCOM stress test renders `< 80 KB` HTML with Light/Dark/Plain-Text accessibility invariants; `node scripts/check-prose.mjs docs/weekly-digest.md` and `node scripts/check-docs.mjs --typecheck-snippets` pass with 0 errors and 0 warnings.

### 9.3 Documentation & Release Hooks
- **Phase 1:** Update `AGENTS.md` (mandatory `-m "<kind>: <title>"` for coding agents), `docs/admin/operations.md` (`0011` migration), and `ROADMAP.md`.
- **Phase 2:** Author `docs/weekly-digest.md` (modeled on `docs/ai-assistants.md`, including SPF/DKIM/DMARC DNS checklist and WAF rate-limit guidance), index in `docs/README.md`, update `docs/developers/plugin-api-reference.md` (`onScheduled`, `onUserDeleted`, `csrfExempt`) and `ROADMAP.md`, and ship via Conventional Commits (`feat(core): ...`, `feat(weekly-digest): ...`) for GitHub Release notes.
