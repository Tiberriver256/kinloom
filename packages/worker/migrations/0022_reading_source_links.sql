-- Migration 0022: Indexed reading source-link projection table and backfill watermark
-- Eliminates full-table D1 scans of active `event`, `media`, and `narrative` rows in
-- `resolveSafeReadingDocumentForOg` when checking living-person links for `/evidence?read=`
-- HTML head rewrites, preview-key checks, and `/og/evidence.png?read=` cards.
--
-- Sentinel convention: `source_id = ''` with `entity_type = 'event'` tracks active malformed
-- `event` rows so living-person checks preserve fail-closed redaction in O(1).

CREATE TABLE IF NOT EXISTS reading_source_links (
  source_id TEXT NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('event', 'media', 'narrative')),
  entity_id TEXT NOT NULL,
  PRIMARY KEY (source_id, entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_reading_source_links_entity
  ON reading_source_links (entity_type, entity_id);

CREATE TABLE IF NOT EXISTS reading_source_links_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
  backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
  updated_at TEXT NOT NULL,
  entity_cursor_type TEXT,
  entity_cursor_id TEXT
);
