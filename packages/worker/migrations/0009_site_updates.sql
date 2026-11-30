-- Additive expand-only schema for Admin Panel automatic updates, checkpoints, and rollback history.
-- Backward-compatible with earlier Kinloom Worker versions to guarantee zero-downtime code rollback.

CREATE TABLE IF NOT EXISTS site_update_policy (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT NOT NULL DEFAULT 'patch_only',
  channel TEXT NOT NULL DEFAULT 'stable',
  auto_backup_before_update INTEGER NOT NULL DEFAULT 1,
  auto_rollback_on_health_failure INTEGER NOT NULL DEFAULT 1,
  maintenance_window_utc TEXT,
  updated_at TEXT,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS site_update_checkpoints (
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
);

CREATE TABLE IF NOT EXISTS site_update_runs (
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
);

CREATE INDEX IF NOT EXISTS idx_site_update_checkpoints_created_at
  ON site_update_checkpoints (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_site_update_runs_started_at
  ON site_update_runs (started_at DESC);
