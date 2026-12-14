-- Covering index for incremental living-person delta lookups by entity_type and revision_id.
-- Enables bounded index seeks on (entity_type = 'person' AND revision_id > ?) without scanning idx_revisions_entity_history.
CREATE INDEX IF NOT EXISTS idx_revisions_type_rev_entity
  ON revisions (entity_type, revision_id, entity_id);
