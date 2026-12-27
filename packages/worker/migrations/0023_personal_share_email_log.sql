-- Migration 0023: Persistent per-sender rate-limit log for personal share invite emails.
CREATE TABLE IF NOT EXISTS personal_share_email_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_email TEXT NOT NULL,
  sent_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_personal_share_email_log_sender_sent_at
  ON personal_share_email_log (sender_email, sent_at DESC);
