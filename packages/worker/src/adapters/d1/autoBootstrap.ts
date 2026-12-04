import type { D1Database } from '../../types.js';
import {
  ensureSiteUpdateCheckpointsWorkerVersionColumn,
  SITE_RUNTIME_CONFIG_DDL,
} from './runtimeConfigStore.js';

/**
 * Idempotent core D1 schema statements for zero-config first-boot provisioning
 * (used by 1-click "Deploy to Cloudflare" deployments before manual `kinloom migrate`).
 */
export const CORE_BOOTSTRAP_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS entities (
    entity_type TEXT NOT NULL CHECK (entity_type IN ('person', 'event', 'place', 'source', 'media', 'narrative')),
    entity_id TEXT NOT NULL,
    slug TEXT,
    data_json TEXT NOT NULL,
    current_revision_id INTEGER NOT NULL,
    has_primary_source INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (entity_type, entity_id)
  )`,
  `CREATE TABLE IF NOT EXISTS kinship_edges (
    edge_id TEXT PRIMARY KEY,
    from_person_id TEXT NOT NULL,
    to_person_id TEXT NOT NULL,
    relation TEXT NOT NULL CHECK (relation IN ('parent', 'child', 'spouse')),
    family_xref TEXT,
    current_revision_id INTEGER NOT NULL,
    deleted_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS revisions (
    revision_id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id TEXT,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('person', 'event', 'place', 'source', 'media', 'narrative', 'kinship_edge')),
    entity_id TEXT NOT NULL,
    parent_revision_id INTEGER,
    action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore', 'revert')),
    reverted_revision_id INTEGER,
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_type TEXT NOT NULL CHECK (author_type IN ('human', 'agent', 'system_seed')),
    summary TEXT NOT NULL,
    has_primary_source INTEGER NOT NULL,
    before_json TEXT,
    after_json TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    email TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'editor')),
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL,
    last_login_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS invites (
    token TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT,
    uses INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS magic_links (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    invite_token TEXT,
    expires_at TEXT NOT NULL,
    used_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS agent_tokens (
    token_id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL,
    label TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'write_batch' CHECK (scope IN ('write_batch', 'read_backup')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS talk_comments (
    comment_id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('person', 'event', 'place', 'source', 'media', 'narrative', 'kinship_edge')),
    entity_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    body_md TEXT NOT NULL,
    created_at TEXT NOT NULL,
    edited_at TEXT,
    deleted_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS plugin_settings (
    plugin_id TEXT PRIMARY KEY,
    values_json TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS plugin_setting_secrets (
    plugin_id TEXT NOT NULL,
    field_key TEXT NOT NULL,
    secret_value TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (plugin_id, field_key)
  )`,
  `CREATE TABLE IF NOT EXISTS plugin_migrations (
    namespace TEXT NOT NULL,
    migration_name TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    PRIMARY KEY (namespace, migration_name)
  )`,
  `CREATE TABLE IF NOT EXISTS steward_reviews (
    review_id TEXT PRIMARY KEY,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('revision', 'batch')),
    target_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('reviewed', 'needs_follow_up')),
    note TEXT,
    reviewer_email TEXT NOT NULL,
    reviewer_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (target_kind, target_id)
  )`,
  `CREATE TABLE IF NOT EXISTS user_onboarding_state (
    user_email TEXT PRIMARY KEY,
    completed_at TEXT,
    dismissed_at TEXT,
    last_step_id TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS site_update_policy (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    mode TEXT NOT NULL DEFAULT 'patch_only',
    channel TEXT NOT NULL DEFAULT 'stable',
    auto_backup_before_update INTEGER NOT NULL DEFAULT 1,
    auto_rollback_on_health_failure INTEGER NOT NULL DEFAULT 1,
    maintenance_window_utc TEXT,
    updated_at TEXT,
    updated_by TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS site_update_checkpoints (
    checkpoint_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    from_version TEXT NOT NULL,
    target_version TEXT NOT NULL,
    head_revision_id INTEGER NOT NULL,
    entity_count INTEGER NOT NULL,
    schema_migration_level TEXT,
    backup_ref TEXT NOT NULL,
    d1_bookmark TEXT,
    worker_version_id TEXT,
    note TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS site_update_runs (
    run_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    from_version TEXT NOT NULL,
    to_version TEXT NOT NULL,
    triggered_by TEXT NOT NULL,
    trigger_source TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    checkpoint_id TEXT,
    error_message TEXT,
    steps_json TEXT NOT NULL
  )`,
  SITE_RUNTIME_CONFIG_DDL,
];

export interface AutoBootstrapResult {
  readonly bootstrapped: boolean;
  readonly statementsExecuted: number;
}

/**
 * Idempotently ensures core Kinloom D1 tables exist on first boot.
 * Fast-paths with a single sqlite_master lookup when already provisioned.
 */
export async function ensureD1SchemaBootstrapped(db: D1Database): Promise<AutoBootstrapResult> {
  const existing = await db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name IN ('entities', 'site_update_checkpoints', 'site_runtime_config')"
    )
    .first<{ cnt: number }>();

  if (Number(existing?.cnt ?? 0) >= 3) {
    await ensureSiteUpdateCheckpointsWorkerVersionColumn(db);
    return { bootstrapped: false, statementsExecuted: 0 };
  }

  for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
    await db.prepare(sql).run();
  }
  await ensureSiteUpdateCheckpointsWorkerVersionColumn(db);
  return { bootstrapped: true, statementsExecuted: CORE_BOOTSTRAP_STATEMENTS.length };
}
