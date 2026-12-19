-- Covering index for discussion write rate-limit checks by author and timestamp.
-- Intentionally omits a partial WHERE deleted_at IS NULL filter so soft-deleted
-- comments remain counted and cannot be used to bypass rate limits.
CREATE INDEX IF NOT EXISTS idx_discussion_comments_author_created
  ON discussion_comments (author_id, created_at);
