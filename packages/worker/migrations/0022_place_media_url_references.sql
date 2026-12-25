-- Migration 0022: Indexed append-only place media URL reference table and backfill gate
-- Extends living-person media privacy enforcement to `place.photo_url` and
-- `place.sources[].scan_url` without altering the existing `media_url_references` CHECK
-- constraint. Adding `place_backfill_complete` with DEFAULT 0 ensures existing databases
-- that already completed 0015 backfill re-scan `place` entities and revisions before
-- trusting the indexed path for place URLs.

CREATE TABLE IF NOT EXISTS place_media_url_references (
  media_url TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (
    source_kind IN (
      'place_photo',
      'place_malformed'
    )
  ),
  entity_id TEXT NOT NULL,
  is_malformed INTEGER NOT NULL DEFAULT 0 CHECK (is_malformed IN (0, 1))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_place_media_url_references_dedupe
  ON place_media_url_references (
    media_url,
    source_kind,
    entity_id,
    is_malformed
  );

CREATE INDEX IF NOT EXISTS idx_place_media_url_references_url
  ON place_media_url_references (media_url);

ALTER TABLE media_url_references_meta ADD COLUMN place_backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (place_backfill_complete IN (0, 1));
