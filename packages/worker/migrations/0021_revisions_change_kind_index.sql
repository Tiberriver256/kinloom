-- Partial composite index for recent revision feeds filtered by change_kind.
-- Enables bounded index seeks on (change_kind = ? AND change_kind IS NOT NULL)
-- ordered by revision_id DESC (including revision_id < ? cursor pagination)
-- without scanning the revisions table or creating a temporary B-tree sort.
CREATE INDEX IF NOT EXISTS idx_revisions_change_kind_recent
  ON revisions (change_kind, revision_id DESC)
  WHERE change_kind IS NOT NULL;
