-- Migration 0015: Indexed append-only media URL reference table and backfill watermark
-- Eliminates full-table D1 scans of `entities` and `revisions` during living-person
-- privacy verification on `/media/*` and `/sources/*` downloads.
--
-- Append-only invariant: rows are never deleted on entity edits or soft-deletes so
-- historical portrait_url, thumb_url, file, thumb_file, poster_url, transcript_url,
-- event photo_url, local event source_url, and event sources[].scan_url values
-- remain protected for living people.

CREATE TABLE IF NOT EXISTS media_url_references (
  media_url TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (
    source_kind IN (
      'person_portrait',
      'media_person',
      'media_event',
      'media_malformed',
      'event_person',
      'event_malformed'
    )
  ),
  entity_id TEXT NOT NULL,
  linked_person_id TEXT,
  linked_event_id TEXT,
  is_malformed INTEGER NOT NULL DEFAULT 0 CHECK (is_malformed IN (0, 1))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_media_url_references_dedupe
  ON media_url_references (
    media_url,
    source_kind,
    entity_id,
    COALESCE(linked_person_id, ''),
    COALESCE(linked_event_id, ''),
    is_malformed
  );

CREATE INDEX IF NOT EXISTS idx_media_url_references_url
  ON media_url_references (media_url);

CREATE TABLE IF NOT EXISTS media_url_references_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
  backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
  updated_at TEXT NOT NULL
);
