import type { AtomicMutationOp } from '@kinloom/core';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import {
  collectFinalMutationOps,
  isSoftDeleteMutationOp,
  parseIndexMetaRow,
  runEntityIndexBackfill,
} from './indexBackfillHelpers.js';
import { chunkJsonArray, prepareD1Statement } from './sqlHelpers.js';

export interface PersonNarrativeLinkRow {
  readonly person_id: string;
  readonly narrative_entity_id: string;
}

export interface PersonNarrativeLinksMetaRow {
  readonly backfilledRevisionId: number;
  readonly backfillComplete: boolean;
  readonly entityCursor?: string;
}

export interface BackfillPersonNarrativeLinksOptions {
  /** Number of active `narrative` rows processed per D1 batch (default: 200). */
  readonly batchSize?: number;
  /** Optional cap on total batches processed in a single invocation. */
  readonly maxBatches?: number;
  /** Optional entity_id resume cursor returned by a previous bounded invocation. */
  readonly entityCursor?: string;
  /** Optional ISO timestamp recorded on `person_narrative_links_meta.updated_at`. */
  readonly nowIso?: string;
}

export interface BackfillPersonNarrativeLinksResult {
  readonly complete: boolean;
  readonly backfilledRevisionId: number;
  readonly entitiesScanned: number;
  readonly linksInserted: number;
  readonly nextEntityCursor?: string;
}

/**
 * Indexed lookup of lightweight metadata for active `narrative` entities linked to a person
 * (raw store output without living-person filtering; callers enforce living-person redaction).
 * Uses the `person_narrative_links` primary key `(person_id, narrative_entity_id)` and the
 * `entities` primary key `(entity_type, entity_id)`, avoiding full active-narrative scans.
 */
export const PERSON_NARRATIVE_LINKS_LOOKUP_SQL = `SELECT e.entity_id,
        e.slug,
        e.current_revision_id,
        e.has_primary_source,
        e.deleted_at,
        e.updated_at,
        CASE
          WHEN json_type(e.data_json, '$.subject_person_id') = 'text'
          THEN json_extract(e.data_json, '$.subject_person_id')
          ELSE NULL
        END AS subject_person_id,
        CASE
          WHEN json_type(e.data_json, '$.person_ids') = 'array'
          THEN json_extract(e.data_json, '$.person_ids')
          ELSE NULL
        END AS person_ids_json,
        CASE
          WHEN json_type(e.data_json, '$.event_ids') = 'array'
          THEN json_extract(e.data_json, '$.event_ids')
          ELSE NULL
        END AS event_ids_json,
        CASE
          WHEN json_type(e.data_json, '$.living_redacted') = 'true'
          THEN 1
          ELSE 0
        END AS living_redacted
   FROM person_narrative_links AS pnl
   INNER JOIN entities AS e
     ON e.entity_type = 'narrative'
    AND e.entity_id = pnl.narrative_entity_id
  WHERE pnl.person_id = ?
    AND e.deleted_at IS NULL
  ORDER BY pnl.narrative_entity_id`;

export const PERSON_NARRATIVE_LINKS_META_SQL =
  'SELECT backfilled_revision_id, backfill_complete, entity_cursor_id FROM person_narrative_links_meta WHERE id = 1';

/**
 * Seeds `person_narrative_links_meta` once on bootstrap or before the first atomic narrative write:
 * - Fresh databases (no pre-existing active `narrative` rows) start with `backfill_complete = 1`.
 * - Pre-populated databases start with `backfill_complete = 0` until
 *   `backfillPersonNarrativeLinks` completes.
 */
export const PERSON_NARRATIVE_LINKS_INIT_META_SQL = `INSERT OR IGNORE INTO person_narrative_links_meta (
   id, backfilled_revision_id, backfill_complete, updated_at
 )
 SELECT 1,
        0,
        CASE
          WHEN EXISTS (SELECT 1 FROM entities WHERE entity_type = 'narrative' AND deleted_at IS NULL LIMIT 1)
          THEN 0
          ELSE 1
        END,
        ?`;

const DELETE_PERSON_NARRATIVE_LINKS_BATCH_SQL = `DELETE FROM person_narrative_links
  WHERE narrative_entity_id IN (SELECT value FROM json_each(?))`;

const INSERT_PERSON_NARRATIVE_LINKS_BATCH_SQL = `INSERT OR IGNORE INTO person_narrative_links (
   person_id, narrative_entity_id
 )
 SELECT
   json_extract(j.value, '$.person_id'),
   json_extract(j.value, '$.narrative_entity_id')
 FROM json_each(?) AS j`;

const UPSERT_PERSON_NARRATIVE_LINKS_META_SQL = `INSERT INTO person_narrative_links_meta (
   id, backfilled_revision_id, backfill_complete, updated_at, entity_cursor_id
 ) VALUES (1, ?, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
   backfilled_revision_id = CASE
     WHEN excluded.backfilled_revision_id > person_narrative_links_meta.backfilled_revision_id
       THEN excluded.backfilled_revision_id
     ELSE person_narrative_links_meta.backfilled_revision_id
   END,
   backfill_complete = CASE
     WHEN person_narrative_links_meta.backfill_complete = 1 OR excluded.backfill_complete = 1
       THEN 1
     ELSE 0
   END,
   updated_at = excluded.updated_at,
   entity_cursor_id = CASE
     WHEN person_narrative_links_meta.backfill_complete = 1 OR excluded.backfill_complete = 1
       THEN NULL
     WHEN excluded.entity_cursor_id IS NOT NULL
       AND (
         person_narrative_links_meta.entity_cursor_id IS NULL
         OR excluded.entity_cursor_id > person_narrative_links_meta.entity_cursor_id
       )
       THEN excluded.entity_cursor_id
     ELSE person_narrative_links_meta.entity_cursor_id
   END`;

const PERSON_NARRATIVE_LINKS_BACKFILL_PAGE_SQL = `SELECT entity_id, data_json, current_revision_id
   FROM entities
  WHERE entity_type = 'narrative'
    AND deleted_at IS NULL
    AND entity_id > ?
  ORDER BY entity_id ASC
  LIMIT ?`;

const PERSON_NARRATIVE_LINKS_CAPABILITY_KEYS = [
  'personNarrativeLinks',
  'personNarrativeLinksTable',
  'personNarrativeLinksMetaSeeded',
] as const;

/**
 * Trims ASCII whitespace (` `, `\t`, `\n`, `\v`, `\f`, `\r`) to match the legacy SQLite
 * `trim(val, ' ' || char(9, 10, 11, 12, 13))` predicate used by `listLinkedNarrativesForPerson`.
 */
export function trimNarrativePersonId(value: string): string {
  return value.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, '');
}

export function parsePersonNarrativeLinksMetaRow(rawRow: unknown): PersonNarrativeLinksMetaRow | null {
  return parseIndexMetaRow(rawRow, 'entityId');
}

/**
 * Extracts deduplicated `(person_id, narrative_entity_id)` rows from a raw `narrative` payload.
 * Inspects `subject_person_id` and `person_ids` directly (without rejecting payloads that contain
 * extra or non-strict auxiliary fields) so indexed lookups match legacy SQLite extraction semantics.
 */
export function extractPersonNarrativeLinkRows(
  narrativeEntityId: string,
  payload: Record<string, unknown> | null
): PersonNarrativeLinkRow[] {
  if (payload === null) {
    return [];
  }
  const seen = new Set<string>();
  const rows: PersonNarrativeLinkRow[] = [];

  const addCandidate = (candidate: unknown): void => {
    if (typeof candidate !== 'string') {
      return;
    }
    const trimmed = trimNarrativePersonId(candidate);
    if (trimmed.length === 0 || seen.has(trimmed)) {
      return;
    }
    seen.add(trimmed);
    rows.push({ person_id: trimmed, narrative_entity_id: narrativeEntityId });
  };

  addCandidate(payload['subject_person_id']);
  const personIds = payload['person_ids'];
  if (Array.isArray(personIds)) {
    for (const item of personIds) {
      addCandidate(item);
    }
  }
  return rows;
}

/**
 * Builds atomic D1 statements synchronizing `person_narrative_links` for all `narrative`
 * operations (`create`, `update`, `delete`, `restore`, `revert`) in a mutation batch.
 *
 * When multiple operations target the same `narrative` entity within one batch, the final
 * operation determines the resulting active person links.
 */
export function buildSyncPersonNarrativeLinksStatements(
  db: D1Database,
  ops: readonly AtomicMutationOp[]
): D1PreparedStatement[] {
  const finalNarrativeOps = collectFinalMutationOps(
    ops,
    (entityType): entityType is 'narrative' => entityType === 'narrative'
  );
  if (finalNarrativeOps.size === 0) {
    return [];
  }

  const narrativeIdsToDelete: string[] = [];
  const rowsToInsert: PersonNarrativeLinkRow[] = [];
  for (const op of finalNarrativeOps.values()) {
    narrativeIdsToDelete.push(op.entity_id);
    if (!isSoftDeleteMutationOp(op) && op.after_json !== null) {
      rowsToInsert.push(...extractPersonNarrativeLinkRows(op.entity_id, op.after_json));
    }
  }

  const statements: D1PreparedStatement[] = [];
  for (const idsJson of chunkJsonArray(narrativeIdsToDelete)) {
    statements.push(prepareD1Statement(db, DELETE_PERSON_NARRATIVE_LINKS_BATCH_SQL).bind(idsJson));
  }
  for (const rowsJson of chunkJsonArray(rowsToInsert)) {
    statements.push(prepareD1Statement(db, INSERT_PERSON_NARRATIVE_LINKS_BATCH_SQL).bind(rowsJson));
  }
  return statements;
}

/**
 * One-time idempotent, watermark- and cursor-resumable backfill populating `person_narrative_links`
 * from existing active `narrative` rows in `entities`. Raw store projection; callers remain
 * responsible for living-person privacy filtering on reads.
 */
export function backfillPersonNarrativeLinks(
  db: D1Database,
  options?: BackfillPersonNarrativeLinksOptions
): Promise<BackfillPersonNarrativeLinksResult> {
  return runEntityIndexBackfill({
    db,
    options,
    cursorMode: 'entityId',
    metaWithCursorSql: PERSON_NARRATIVE_LINKS_META_SQL,
    pageQuerySql: PERSON_NARRATIVE_LINKS_BACKFILL_PAGE_SQL,
    insertBatchSql: INSERT_PERSON_NARRATIVE_LINKS_BATCH_SQL,
    upsertMetaWithCursorSql: UPSERT_PERSON_NARRATIVE_LINKS_META_SQL,
    capabilityKeys: PERSON_NARRATIVE_LINKS_CAPABILITY_KEYS,
    extractRows: (entityId, payload) => extractPersonNarrativeLinkRows(entityId, payload),
  });
}
