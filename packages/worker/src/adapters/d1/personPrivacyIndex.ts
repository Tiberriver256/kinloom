import { type AtomicMutationOp, edtfYear } from '@kinloom/core';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import {
  collectFinalMutationOps,
  isSoftDeleteMutationOp,
  parseIndexMetaRow,
} from './indexBackfillHelpers.js';
import { chunkJsonArray, prepareD1Statement } from './sqlHelpers.js';

export interface PersonPrivacyIndexMetaRow {
  readonly backfilledRevisionId: number;
  readonly backfillComplete: boolean;
}

/**
 * Covering index query returning all effectively living person entity_ids:
 * - Branch 1: explicit `is_living = 1`
 * - Branch 2: `is_living = 0 AND has_death_date = 0 AND birth_year > cutoffYear`
 *
 * Uses `idx_person_privacy_living_cutoff (is_living, has_death_date, birth_year, entity_id)`
 * without touching `entities.data_json`.
 */
export const PERSON_PRIVACY_LIVING_QUERY_SQL = `SELECT entity_id
   FROM person_privacy_index
  WHERE is_living = 1
 UNION ALL
 SELECT entity_id
   FROM person_privacy_index
  WHERE is_living = 0
    AND has_death_date = 0
    AND birth_year > ?`;

export const PERSON_PRIVACY_INDEX_META_SQL =
  'SELECT backfilled_revision_id, backfill_complete FROM person_privacy_index_meta WHERE id = 1';

/**
 * Seeds `person_privacy_index_meta` once on bootstrap or before the first atomic person mutation:
 * - Fresh databases (no pre-existing active `person` rows) start with `backfill_complete = 1`.
 * - Pre-populated databases start with `backfill_complete = 0` until migration 0024 backfills them.
 */
export const PERSON_PRIVACY_INDEX_INIT_META_SQL = `INSERT OR IGNORE INTO person_privacy_index_meta (
   id, backfilled_revision_id, backfill_complete, updated_at
 )
 SELECT 1,
        0,
        CASE
          WHEN EXISTS (SELECT 1 FROM entities WHERE entity_type = 'person' AND deleted_at IS NULL LIMIT 1)
          THEN 0
          ELSE 1
        END,
        ?`;

const DELETE_PERSON_PRIVACY_INDEX_BATCH_SQL = `DELETE FROM person_privacy_index
  WHERE entity_id IN (SELECT value FROM json_each(?))`;

const UPSERT_PERSON_PRIVACY_INDEX_BATCH_SQL = `INSERT OR REPLACE INTO person_privacy_index (
   entity_id, is_living, has_death_date, birth_year, updated_at
 )
 SELECT
   json_extract(j.value, '$[0]'),
   json_extract(j.value, '$[1]'),
   json_extract(j.value, '$[2]'),
   json_extract(j.value, '$[3]'),
   ?
 FROM json_each(?) AS j`;

export function parsePersonPrivacyIndexMetaRow(raw: unknown): PersonPrivacyIndexMetaRow | null {
  const parsed = parseIndexMetaRow(raw, 'entityId');
  if (!parsed) {
    return null;
  }
  return {
    backfilledRevisionId: parsed.backfilledRevisionId,
    backfillComplete: parsed.backfillComplete,
  };
}

function normalizeEdtfField(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '';
}

/**
 * Builds atomic D1 sync statements for `person_privacy_index` from a batch of mutation operations.
 * Uses direct structural field extraction + `edtfYear` (zero Zod re-parsing).
 */
export function buildSyncPersonPrivacyIndexStatements(
  db: D1Database,
  operations: readonly AtomicMutationOp[],
  nowIso: string
): D1PreparedStatement[] {
  const finalByPersonKey = collectFinalMutationOps(
    operations,
    (entityType): entityType is 'person' => entityType === 'person'
  );
  if (finalByPersonKey.size === 0) {
    return [];
  }

  const deleteIds: string[] = [];
  const upsertRows: Array<readonly [string, number, number, number | null]> = [];

  for (const op of finalByPersonKey.values()) {
    const personId = op.entity_id;
    if (isSoftDeleteMutationOp(op) || op.after_json === null) {
      deleteIds.push(personId);
      continue;
    }
    const payload = op.after_json as Record<string, unknown>;
    const isLiving = Boolean(payload['is_living']) ? 1 : 0;
    const deathEdtf = normalizeEdtfField(payload['death_edtf']);
    const hasDeathDate = deathEdtf.trim().length > 0 ? 1 : 0;
    const birthEdtf = normalizeEdtfField(payload['birth_edtf']);
    const birthYear = birthEdtf.length > 0 ? edtfYear(birthEdtf) : null;
    upsertRows.push([personId, isLiving, hasDeathDate, birthYear]);
  }

  const statements: D1PreparedStatement[] = [];
  if (deleteIds.length > 0) {
    for (const idsJson of chunkJsonArray(deleteIds)) {
      statements.push(prepareD1Statement(db, DELETE_PERSON_PRIVACY_INDEX_BATCH_SQL).bind(idsJson));
    }
  }
  if (upsertRows.length > 0) {
    for (const rowsJson of chunkJsonArray(upsertRows)) {
      statements.push(prepareD1Statement(db, UPSERT_PERSON_PRIVACY_INDEX_BATCH_SQL).bind(nowIso, rowsJson));
    }
  }
  return statements;
}
