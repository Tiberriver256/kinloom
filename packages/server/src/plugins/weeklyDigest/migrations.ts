import type { PluginSqlMigration } from '@kinloom/core';

export const WEEKLY_DIGEST_PLUGIN_ID = 'kinloom-weekly-digest';
export const WEEKLY_DIGEST_DB_NAMESPACE = 'weekly_digest';

export const WEEKLY_DIGEST_PLUGIN_MIGRATIONS: readonly PluginSqlMigration[] = [
  {
    version: 1,
    id: '0001_weekly_digest_initial',
    description:
      'Create plugin-scoped weekly digest subscribers, runs, deliveries, cron state, and included batches tables.',
    sql: [
      `CREATE TABLE IF NOT EXISTS plugin_weekly_digest_subscribers (
        email TEXT PRIMARY KEY,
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
      );`,
      `CREATE TABLE IF NOT EXISTS plugin_weekly_digest_runs (
        run_id TEXT PRIMARY KEY,
        week_key TEXT NOT NULL,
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
        frozen_digest_json TEXT,
        batch_count INTEGER NOT NULL,
        recipient_count INTEGER NOT NULL,
        sent_count INTEGER NOT NULL,
        failed_count INTEGER NOT NULL,
        excluded_summary_json TEXT,
        subject TEXT NOT NULL,
        error_summary TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT
      );`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_weekly_digest_runs_scheduled_week
        ON plugin_weekly_digest_runs (week_key)
        WHERE trigger_kind = 'scheduled';`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_weekly_digest_single_active_run
        ON plugin_weekly_digest_runs ((1))
        WHERE status IN ('running', 'partial');`,
      `CREATE INDEX IF NOT EXISTS idx_plugin_weekly_digest_runs_active
        ON plugin_weekly_digest_runs (status, started_at DESC);`,
      `CREATE TABLE IF NOT EXISTS plugin_weekly_digest_deliveries (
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
        error_message TEXT,
        PRIMARY KEY (run_id, email)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_plugin_weekly_digest_deliveries_pending
        ON plugin_weekly_digest_deliveries (run_id, status, next_retry_at);`,
      `CREATE TABLE IF NOT EXISTS plugin_weekly_digest_cron_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        last_tick_at TEXT,
        last_cron_expr TEXT,
        observed_interval_minutes INTEGER,
        last_outcome TEXT,
        last_skip_reason TEXT,
        next_scheduled_send_utc TEXT,
        updated_at TEXT NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS plugin_weekly_digest_included_batches (
        run_id TEXT NOT NULL REFERENCES plugin_weekly_digest_runs(run_id) ON DELETE CASCADE,
        batch_id TEXT NOT NULL,
        included_at TEXT NOT NULL,
        PRIMARY KEY (run_id, batch_id)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_plugin_weekly_digest_included_batch
        ON plugin_weekly_digest_included_batches (batch_id);`,
    ].join('\n'),
  },
];
