-- Core structured changesets migration (0011_revision_batches.sql).
-- Preserves strict append-only immutability on `revisions` while adding
-- first-class `revision_batches` metadata and additive columns on `revisions`.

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
