-- Kinloom D1 migration 0022: event-driven discussion alerts, notification cooldowns, and windowed digest index
-- 1. Add independent email opt-out columns for discussion reply alerts and new research request alerts.
ALTER TABLE users ADD COLUMN discussion_reply_email_opt_out INTEGER NOT NULL DEFAULT 0 CHECK (discussion_reply_email_opt_out IN (0, 1));
ALTER TABLE users ADD COLUMN research_request_alert_opt_out INTEGER NOT NULL DEFAULT 0 CHECK (research_request_alert_opt_out IN (0, 1));

-- 2. Per-recipient, per-thread cooldown table to prevent reply alert bursts.
CREATE TABLE IF NOT EXISTS discussion_notification_cooldowns (
  thread_id TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  last_sent_at TEXT NOT NULL,
  PRIMARY KEY (thread_id, recipient_email)
);

-- 3. Partial index for Weekly Digest windowed discussion activity queries (zero full-table scans).
CREATE INDEX IF NOT EXISTS idx_discussion_threads_updated_at
  ON discussion_threads (updated_at DESC)
  WHERE deleted_at IS NULL;
