-- Migration 0018: Indexed portrait media link projection table and backfill watermark
-- Eliminates full scans of active `media` rows with unindexed json_extract/json_each
-- filters in `D1EntityReadStore.listPortraitMediaForPerson`.

CREATE TABLE IF NOT EXISTS portrait_media_links (
  person_id TEXT NOT NULL,
  media_entity_id TEXT NOT NULL,
  PRIMARY KEY (person_id, media_entity_id)
);

CREATE INDEX IF NOT EXISTS idx_portrait_media_links_media
  ON portrait_media_links (media_entity_id);

CREATE TABLE IF NOT EXISTS portrait_media_links_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
  backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
  updated_at TEXT NOT NULL
);
