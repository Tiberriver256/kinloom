-- Migration 0019: Persist entity-phase backfill cursors on media_url_references_meta
-- and portrait_media_links_meta so bounded cron and background catch-up invocations
-- resume cleanly across ticks instead of restarting from the first entity row.

ALTER TABLE media_url_references_meta ADD COLUMN entity_cursor_type TEXT;
ALTER TABLE media_url_references_meta ADD COLUMN entity_cursor_id TEXT;
ALTER TABLE portrait_media_links_meta ADD COLUMN entity_cursor_id TEXT;
