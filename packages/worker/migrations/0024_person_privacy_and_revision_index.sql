-- Migration 0024: Materialized person_privacy_index (covering index for O(living) cold privacy queries)
-- and covering revisions(entity_id, revision_id DESC) index for entity-scoped revision history lookups.

CREATE TABLE IF NOT EXISTS person_privacy_index (
  entity_id TEXT PRIMARY KEY,
  is_living INTEGER NOT NULL CHECK (is_living IN (0, 1)),
  has_death_date INTEGER NOT NULL CHECK (has_death_date IN (0, 1)),
  birth_year INTEGER,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_person_privacy_living_cutoff
  ON person_privacy_index (is_living, has_death_date, birth_year, entity_id);

CREATE TABLE IF NOT EXISTS person_privacy_index_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
  backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_revisions_entity_id
  ON revisions (entity_id, revision_id DESC);

-- Backfill active person rows directly from entities when upgrading an existing database.
INSERT OR REPLACE INTO person_privacy_index (
  entity_id, is_living, has_death_date, birth_year, updated_at
)
SELECT
  e.entity_id,
  CASE
    WHEN json_extract(e.data_json, '$.is_living') IN (1, 'true') THEN 1
    ELSE 0
  END,
  CASE
    WHEN TRIM(COALESCE(CAST(json_extract(e.data_json, '$.death_edtf') AS TEXT), '')) != '' THEN 1
    ELSE 0
  END,
  CASE
    WHEN TRIM(COALESCE(CAST(json_extract(e.data_json, '$.birth_edtf') AS TEXT), '')) GLOB '[0-9][0-9][0-9][0-9]*'
    THEN CAST(SUBSTR(TRIM(CAST(json_extract(e.data_json, '$.birth_edtf') AS TEXT)), 1, 4) AS INTEGER)
    ELSE NULL
  END,
  e.updated_at
FROM entities AS e
WHERE e.entity_type = 'person'
  AND e.deleted_at IS NULL;

-- Mark backfill complete if every active non-empty birth_edtf starts with a 4-digit year
-- (otherwise leave backfill_complete = 0 so D1EntityReadStore falls back safely until rebuilt).
INSERT OR REPLACE INTO person_privacy_index_meta (
  id, backfilled_revision_id, backfill_complete, updated_at
)
SELECT
  1,
  COALESCE((SELECT MAX(revision_id) FROM revisions), 0),
  CASE
    WHEN EXISTS (
      SELECT 1
        FROM entities
       WHERE entity_type = 'person'
         AND deleted_at IS NULL
         AND TRIM(COALESCE(CAST(json_extract(data_json, '$.birth_edtf') AS TEXT), '')) != ''
         AND TRIM(CAST(json_extract(data_json, '$.birth_edtf') AS TEXT)) NOT GLOB '[0-9][0-9][0-9][0-9]*'
       LIMIT 1
    )
    THEN 0
    ELSE 1
  END,
  COALESCE((SELECT MAX(updated_at) FROM entities WHERE entity_type = 'person'), '1970-01-01T00:00:00.000Z');
