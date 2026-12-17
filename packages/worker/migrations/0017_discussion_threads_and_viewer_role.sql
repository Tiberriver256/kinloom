-- Kinloom D1 migration 0017: anchored discussion threads, researcher queue, and viewer role
-- 1. Rebuild users to permit role = 'viewer' and add research_email_opt_out while preserving
--    all columns from 0001_initial.sql, 0013_user_calendar_token_nonce.sql, and
--    0016_user_podcast_token_nonce.sql.

CREATE TABLE users_v0017 (
  email TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL,
  last_login_at TEXT,
  calendar_token_nonce INTEGER NOT NULL DEFAULT 1,
  podcast_token_nonce INTEGER NOT NULL DEFAULT 1,
  research_email_opt_out INTEGER NOT NULL DEFAULT 0 CHECK (research_email_opt_out IN (0, 1))
);

INSERT INTO users_v0017 (
  email,
  display_name,
  role,
  added_by,
  added_at,
  last_login_at,
  calendar_token_nonce,
  podcast_token_nonce,
  research_email_opt_out
)
SELECT
  email,
  display_name,
  role,
  added_by,
  added_at,
  last_login_at,
  calendar_token_nonce,
  podcast_token_nonce,
  0
FROM users;

DROP TABLE users;
ALTER TABLE users_v0017 RENAME TO users;

-- 2. One row per anchored margin thread, photo-region thread, or whole-entity discussion/request
CREATE TABLE IF NOT EXISTS discussion_threads (
  thread_id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (
    entity_type IN ('person', 'event', 'place', 'source', 'media', 'narrative')
  ),
  entity_id TEXT NOT NULL,
  revision_id INTEGER NOT NULL,
  anchor_kind TEXT NOT NULL CHECK (
    anchor_kind IN ('text_quote', 'media_region', 'whole_entity')
  ),
  anchor_json TEXT NOT NULL,
  thread_kind TEXT NOT NULL DEFAULT 'comment' CHECK (
    thread_kind IN ('comment', 'research_request')
  ),
  status TEXT NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'in_progress', 'answered', 'resolved', 'declined')
  ),
  author_id TEXT NOT NULL,
  author_key TEXT NOT NULL,
  author_name TEXT NOT NULL,
  notify_on_complete INTEGER NOT NULL DEFAULT 1 CHECK (notify_on_complete IN (0, 1)),
  claimed_by_email TEXT,
  claimed_by_name TEXT,
  resolution_summary TEXT,
  linked_sources_json TEXT NOT NULL DEFAULT '[]',
  completion_email_sent_at TEXT,
  completion_email_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  deleted_at TEXT
);

-- 3. Replies inside a discussion thread (including the opening message)
CREATE TABLE IF NOT EXISTS discussion_comments (
  comment_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES discussion_threads(thread_id),
  author_id TEXT NOT NULL,
  author_key TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_role TEXT NOT NULL CHECK (author_role IN ('viewer', 'editor', 'admin')),
  body_md TEXT NOT NULL,
  is_resolution INTEGER NOT NULL DEFAULT 0 CHECK (is_resolution IN (0, 1)),
  created_at TEXT NOT NULL,
  edited_at TEXT,
  deleted_at TEXT
);

-- 4. Hot-path partial indexes (zero full-table scans)
CREATE INDEX IF NOT EXISTS idx_discussion_threads_entity
  ON discussion_threads (entity_type, entity_id, created_at ASC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_discussion_threads_research_queue
  ON discussion_threads (thread_kind, status, created_at DESC)
  WHERE deleted_at IS NULL AND thread_kind = 'research_request';

CREATE INDEX IF NOT EXISTS idx_discussion_comments_thread
  ON discussion_comments (thread_id, created_at ASC)
  WHERE deleted_at IS NULL;
