import { type AtomicMutationOp, safeParseEntityPayload } from '@kinloom/core';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { setD1SchemaCapability } from './schemaCapabilities.js';
import { chunkJsonArray, prepareD1Statement } from './sqlHelpers.js';

export type ReadingSourceLinkEntityType = 'event' | 'media' | 'narrative';

/**
 * Empty-string sentinel `source_id` used with `entity_type = 'event'` to record active malformed
 * `event` rows so living-person checks preserve fail-closed redaction without scanning `entities`.
 * Valid `source_id` strings are always non-empty, so this sentinel never collides with real links.
 */
export const MALFORMED_EVENT_SOURCE_SENTINEL = '';

export interface ReadingSourceLinkRow {
  readonly source_id: string;
  readonly entity_type: ReadingSourceLinkEntityType;
  readonly entity_id: string;
}

export interface BackfillReadingSourceLinksEntityCursor {
  readonly entityType: string;
  readonly entityId: string;
}

export interface ReadingSourceLinksMetaRow {
  readonly backfilledRevisionId: number;
  readonly backfillComplete: boolean;
  readonly entityCursor?: BackfillReadingSourceLinksEntityCursor;
}

export interface BackfillReadingSourceLinksOptions {
  /** Number of active `event`/`media`/`narrative` rows processed per D1 batch (default: 200). */
  readonly batchSize?: number;
  /** Optional cap on total batches processed in a single invocation. */
  readonly maxBatches?: number;
  /** Optional `(entityType, entityId)` resume cursor returned by a previous bounded invocation. */
  readonly entityCursor?: BackfillReadingSourceLinksEntityCursor;
  /** Optional ISO timestamp recorded on `reading_source_links_meta.updated_at`. */
  readonly nowIso?: string;
}

export interface BackfillReadingSourceLinksResult {
  readonly complete: boolean;
  readonly backfilledRevisionId: number;
  readonly entitiesScanned: number;
  readonly linksInserted: number;
  readonly nextEntityCursor?: BackfillReadingSourceLinksEntityCursor;
}

/**
 * Indexed lookup of active `event`, `media`, and `narrative` rows citing `source_id`.
 * Uses the `reading_source_links` primary key `(source_id, entity_type, entity_id)` and the
 * `entities` primary key `(entity_type, entity_id)` with zero full-table scan of `entities`.
 */
export const READING_SOURCE_LINKS_LOOKUP_SQL = `SELECT e.entity_type,
        e.entity_id,
        e.slug,
        e.data_json,
        e.current_revision_id,
        e.has_primary_source,
        e.deleted_at,
        e.updated_at
   FROM reading_source_links AS rsl
   INNER JOIN entities AS e
     ON e.entity_type = rsl.entity_type
    AND e.entity_id = rsl.entity_id
  WHERE rsl.source_id = ?
    AND e.deleted_at IS NULL
  ORDER BY rsl.entity_type, rsl.entity_id`;

/**
 * O(1) indexed check for any active malformed `event` row recorded under the empty-string sentinel.
 * Uses the `reading_source_links` primary key `(source_id, entity_type, entity_id)` and the
 * `entities` primary key `(entity_type, entity_id)`.
 */
export const READING_SOURCE_LINKS_MALFORMED_EVENT_SQL = `SELECT 1 AS has_malformed
   FROM reading_source_links AS rsl
   INNER JOIN entities AS e
     ON e.entity_type = rsl.entity_type
    AND e.entity_id = rsl.entity_id
  WHERE rsl.source_id = ''
    AND rsl.entity_type = 'event'
    AND e.deleted_at IS NULL
  LIMIT 1`;

/**
 * Indexed lookup of active `event` rows matching a JSON array of `mappedEventIds` from
 * `readings.json` `event_page_map`, using the `entities` primary key `(entity_type, entity_id)`.
 */
export const READING_SOURCE_LINKS_MAPPED_EVENTS_SQL = `SELECT e.entity_type,
        e.entity_id,
        e.slug,
        e.data_json,
        e.current_revision_id,
        e.has_primary_source,
        e.deleted_at,
        e.updated_at
   FROM entities AS e
  WHERE e.entity_type = 'event'
    AND e.entity_id IN (SELECT value FROM json_each(?))
    AND e.deleted_at IS NULL`;

export const READING_SOURCE_LINKS_META_SQL =
  'SELECT backfilled_revision_id, backfill_complete, entity_cursor_type, entity_cursor_id FROM reading_source_links_meta WHERE id = 1';

/**
 * Seeds `reading_source_links_meta` once on bootstrap or before the first atomic
 * `event`/`media`/`narrative` mutation:
 * - Fresh databases (no pre-existing active `event`, `media`, or `narrative` rows) start with
 *   `backfill_complete = 1`.
 * - Pre-populated databases upgraded via migration 0022 start with `backfill_complete = 0` until
 *   `backfillReadingSourceLinks` completes.
 */
export const READING_SOURCE_LINKS_INIT_META_SQL = `INSERT OR IGNORE INTO reading_source_links_meta (
   id, backfilled_revision_id, backfill_complete, updated_at
 )
 SELECT 1,
        0,
        CASE
          WHEN EXISTS (
            SELECT 1
              FROM entities
             WHERE entity_type IN ('event', 'media', 'narrative')
               AND deleted_at IS NULL
             LIMIT 1
          )
          THEN 0
          ELSE 1
        END,
        ?`;

const DELETE_READING_SOURCE_LINKS_BY_TYPE_BATCH_SQL = `DELETE FROM reading_source_links
  WHERE entity_type = ?
    AND entity_id IN (SELECT value FROM json_each(?))`;

const INSERT_READING_SOURCE_LINKS_BATCH_SQL = `INSERT OR IGNORE INTO reading_source_links (
   source_id, entity_type, entity_id
 )
 SELECT
   json_extract(j.value, '$.source_id'),
   json_extract(j.value, '$.entity_type'),
   json_extract(j.value, '$.entity_id')
 FROM json_each(?) AS j`;

const UPSERT_READING_SOURCE_LINKS_META_SQL = `INSERT INTO reading_source_links_meta (
   id, backfilled_revision_id, backfill_complete, updated_at, entity_cursor_type, entity_cursor_id
 ) VALUES (1, ?, ?, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
   backfilled_revision_id = CASE
     WHEN excluded.backfilled_revision_id > reading_source_links_meta.backfilled_revision_id
       THEN excluded.backfilled_revision_id
     ELSE reading_source_links_meta.backfilled_revision_id
   END,
   backfill_complete = CASE
     WHEN reading_source_links_meta.backfill_complete = 1 OR excluded.backfill_complete = 1
       THEN 1
     ELSE 0
   END,
   updated_at = excluded.updated_at,
   entity_cursor_type = CASE
     WHEN reading_source_links_meta.backfill_complete = 1 OR excluded.backfill_complete = 1
       THEN NULL
     WHEN excluded.entity_cursor_type IS NOT NULL
       AND (
         reading_source_links_meta.entity_cursor_type IS NULL
         OR excluded.entity_cursor_type > reading_source_links_meta.entity_cursor_type
         OR (
           excluded.entity_cursor_type = reading_source_links_meta.entity_cursor_type
           AND COALESCE(excluded.entity_cursor_id, '') > COALESCE(reading_source_links_meta.entity_cursor_id, '')
         )
       )
       THEN excluded.entity_cursor_type
     ELSE reading_source_links_meta.entity_cursor_type
   END,
   entity_cursor_id = CASE
     WHEN reading_source_links_meta.backfill_complete = 1 OR excluded.backfill_complete = 1
       THEN NULL
     WHEN excluded.entity_cursor_type IS NOT NULL
       AND (
         reading_source_links_meta.entity_cursor_type IS NULL
         OR excluded.entity_cursor_type > reading_source_links_meta.entity_cursor_type
         OR (
           excluded.entity_cursor_type = reading_source_links_meta.entity_cursor_type
           AND COALESCE(excluded.entity_cursor_id, '') > COALESCE(reading_source_links_meta.entity_cursor_id, '')
         )
       )
       THEN excluded.entity_cursor_id
     ELSE reading_source_links_meta.entity_cursor_id
   END`;

export function isReadingSourceLinkEntityType(value: string): value is ReadingSourceLinkEntityType {
  return value === 'event' || value === 'media' || value === 'narrative';
}

export function parseReadingSourceLinksMetaRow(rawRow: unknown): ReadingSourceLinksMetaRow | null {
  if (rawRow === null || rawRow === undefined || typeof rawRow !== 'object') {
    return null;
  }
  const rec = rawRow as Record<string, unknown>;
  const revId = Number(rec['backfilled_revision_id'] ?? 0);
  const complete = Number(rec['backfill_complete'] ?? 0) === 1;
  const rawCursorType = rec['entity_cursor_type'];
  const rawCursorId = rec['entity_cursor_id'];
  const entityCursor =
    typeof rawCursorType === 'string' &&
    rawCursorType.length > 0 &&
    typeof rawCursorId === 'string' &&
    rawCursorId.length > 0
      ? { entityType: rawCursorType, entityId: rawCursorId }
      : undefined;
  return {
    backfilledRevisionId: Number.isFinite(revId) && revId > 0 ? Math.floor(revId) : 0,
    backfillComplete: complete,
    ...(entityCursor !== undefined ? { entityCursor } : {}),
  };
}

/**
 * Extracts deduplicated `(source_id, entity_type, entity_id)` rows for an active `event`,
 * `media`, or `narrative` payload.
 *
 * When `entityType === 'event'` and the payload fails schema validation (or is null/invalid JSON),
 * emits a single sentinel row with `source_id = ''` so living-person checks fail closed.
 */
export function extractReadingSourceLinkRows(
  entityType: ReadingSourceLinkEntityType,
  entityId: string,
  payload: Record<string, unknown> | null
): ReadingSourceLinkRow[] {
  if (entityType === 'event') {
    if (payload === null) {
      return [{ source_id: MALFORMED_EVENT_SOURCE_SENTINEL, entity_type: 'event', entity_id: entityId }];
    }
    const parsed = safeParseEntityPayload('event', payload);
    if (!parsed.success) {
      return [{ source_id: MALFORMED_EVENT_SOURCE_SENTINEL, entity_type: 'event', entity_id: entityId }];
    }
    const seen = new Set<string>();
    const rows: ReadingSourceLinkRow[] = [];
    for (const citation of parsed.data.sources) {
      const sourceId = citation.source_id;
      if (sourceId.length === 0 || seen.has(sourceId)) {
        continue;
      }
      seen.add(sourceId);
      rows.push({ source_id: sourceId, entity_type: 'event', entity_id: entityId });
    }
    return rows;
  }

  if (payload === null) {
    return [];
  }

  if (entityType === 'media') {
    const parsed = safeParseEntityPayload('media', payload);
    if (!parsed.success) {
      return [];
    }
    const sourceId = parsed.data.source_id;
    if (typeof sourceId !== 'string' || sourceId.length === 0) {
      return [];
    }
    return [{ source_id: sourceId, entity_type: 'media', entity_id: entityId }];
  }

  const parsed = safeParseEntityPayload('narrative', payload);
  if (!parsed.success) {
    return [];
  }
  const seen = new Set<string>();
  const rows: ReadingSourceLinkRow[] = [];
  for (const sourceId of parsed.data.source_ids) {
    if (sourceId.length === 0 || seen.has(sourceId)) {
      continue;
    }
    seen.add(sourceId);
    rows.push({ source_id: sourceId, entity_type: 'narrative', entity_id: entityId });
  }
  return rows;
}

/**
 * Builds atomic D1 statements synchronizing `reading_source_links` for all `event`, `media`,
 * and `narrative` operations (`create`, `update`, `delete`, `restore`, `revert`) in a mutation batch.
 *
 * When multiple operations target the same `(entity_type, entity_id)` within one batch, the final
 * operation determines the resulting active source links.
 */
export function buildSyncReadingSourceLinksStatements(
  db: D1Database,
  ops: readonly AtomicMutationOp[]
): D1PreparedStatement[] {
  const finalOpByKey = new Map<
    string,
    { readonly entityType: ReadingSourceLinkEntityType; readonly op: AtomicMutationOp }
  >();
  for (const op of ops) {
    if (isReadingSourceLinkEntityType(op.entity_type)) {
      finalOpByKey.set(`${op.entity_type}:${op.entity_id}`, {
        entityType: op.entity_type,
        op,
      });
    }
  }
  if (finalOpByKey.size === 0) {
    return [];
  }

  const idsToDeleteByType: Record<ReadingSourceLinkEntityType, string[]> = {
    event: [],
    media: [],
    narrative: [],
  };
  const rowsToInsert: ReadingSourceLinkRow[] = [];

  for (const { entityType, op } of finalOpByKey.values()) {
    idsToDeleteByType[entityType].push(op.entity_id);
    const isSoftDelete = op.soft_delete === true || op.action === 'delete' || op.after_json === null;
    if (!isSoftDelete && op.after_json !== null) {
      rowsToInsert.push(...extractReadingSourceLinkRows(entityType, op.entity_id, op.after_json));
    }
  }

  const statements: D1PreparedStatement[] = [];
  for (const entityType of ['event', 'media', 'narrative'] as const) {
    const ids = idsToDeleteByType[entityType];
    if (ids.length === 0) {
      continue;
    }
    for (const idsJson of chunkJsonArray(ids)) {
      statements.push(
        prepareD1Statement(db, DELETE_READING_SOURCE_LINKS_BY_TYPE_BATCH_SQL).bind(entityType, idsJson)
      );
    }
  }
  for (const rowsJson of chunkJsonArray(rowsToInsert)) {
    statements.push(prepareD1Statement(db, INSERT_READING_SOURCE_LINKS_BATCH_SQL).bind(rowsJson));
  }
  return statements;
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Malformed JSON is handled per entity type (fail-closed sentinel for events).
  }
  return null;
}

/**
 * One-time idempotent, watermark- and cursor-resumable backfill populating `reading_source_links`
 * from existing active `event`, `media`, and `narrative` rows in `entities`.
 */
export async function backfillReadingSourceLinks(
  db: D1Database,
  options?: BackfillReadingSourceLinksOptions
): Promise<BackfillReadingSourceLinksResult> {
  const rawBatchSize = options?.batchSize ?? 200;
  const batchSize = Number.isFinite(rawBatchSize)
    ? Math.max(1, Math.min(1000, Math.floor(rawBatchSize)))
    : 200;
  const rawMaxBatches = options?.maxBatches;
  const maxBatches =
    rawMaxBatches === undefined
      ? Number.POSITIVE_INFINITY
      : Number.isFinite(rawMaxBatches) && rawMaxBatches >= 1
        ? Math.floor(rawMaxBatches)
        : 1;
  const nowIso = options?.nowIso ?? new Date().toISOString();

  const metaRaw = await prepareD1Statement(db, READING_SOURCE_LINKS_META_SQL).first<unknown>();
  const meta = parseReadingSourceLinksMetaRow(metaRaw);
  if (meta?.backfillComplete) {
    setD1SchemaCapability(db, 'readingSourceLinks', true);
    setD1SchemaCapability(db, 'readingSourceLinksTable', true);
    setD1SchemaCapability(db, 'readingSourceLinksMetaSeeded', true);
    return {
      complete: true,
      backfilledRevisionId: meta.backfilledRevisionId,
      entitiesScanned: 0,
      linksInserted: 0,
    };
  }

  let watermarkRevId = meta?.backfilledRevisionId ?? 0;
  let cursorType = options?.entityCursor?.entityType ?? meta?.entityCursor?.entityType ?? '';
  let cursorId = options?.entityCursor?.entityId ?? meta?.entityCursor?.entityId ?? '';
  let entitiesScanned = 0;
  let linksInserted = 0;
  let batchesRun = 0;

  while (batchesRun < maxBatches) {
    const res = await prepareD1Statement(
      db,
      `SELECT entity_type, entity_id, data_json, current_revision_id
         FROM entities
        WHERE entity_type IN ('event', 'media', 'narrative')
          AND deleted_at IS NULL
          AND (
            entity_type > ?
            OR (entity_type = ? AND entity_id > ?)
          )
        ORDER BY entity_type ASC, entity_id ASC
        LIMIT ?`
    )
      .bind(cursorType, cursorType, cursorId, batchSize)
      .all<unknown>();

    const rows = res.results;
    if (rows.length === 0) {
      break;
    }

    const extracted: ReadingSourceLinkRow[] = [];
    for (const rawRow of rows) {
      if (rawRow === null || typeof rawRow !== 'object') {
        continue;
      }
      const rec = rawRow as Record<string, unknown>;
      const entityType = rec['entity_type'];
      const entityId = rec['entity_id'];
      const revId = Number(rec['current_revision_id'] ?? 0);
      if (Number.isFinite(revId) && revId > watermarkRevId) {
        watermarkRevId = revId;
      }
      if (
        typeof entityType !== 'string' ||
        !isReadingSourceLinkEntityType(entityType) ||
        typeof entityId !== 'string'
      ) {
        continue;
      }
      cursorType = entityType;
      cursorId = entityId;
      const obj = parseJsonObject(rec['data_json']);
      extracted.push(...extractReadingSourceLinkRows(entityType, entityId, obj));
    }

    const isFinalBatch = rows.length < batchSize;
    const statements: D1PreparedStatement[] = [];
    for (const rowsJson of chunkJsonArray(extracted)) {
      statements.push(prepareD1Statement(db, INSERT_READING_SOURCE_LINKS_BATCH_SQL).bind(rowsJson));
    }
    statements.push(
      prepareD1Statement(db, UPSERT_READING_SOURCE_LINKS_META_SQL).bind(
        watermarkRevId,
        isFinalBatch ? 1 : 0,
        nowIso,
        isFinalBatch ? null : cursorType,
        isFinalBatch ? null : cursorId
      )
    );
    await db.batch(statements);

    entitiesScanned += rows.length;
    linksInserted += extracted.length;
    batchesRun += 1;

    if (isFinalBatch) {
      setD1SchemaCapability(db, 'readingSourceLinks', true);
      setD1SchemaCapability(db, 'readingSourceLinksTable', true);
      setD1SchemaCapability(db, 'readingSourceLinksMetaSeeded', true);
      return {
        complete: true,
        backfilledRevisionId: watermarkRevId,
        entitiesScanned,
        linksInserted,
      };
    }
  }

  if (batchesRun >= maxBatches) {
    return {
      complete: false,
      backfilledRevisionId: watermarkRevId,
      entitiesScanned,
      linksInserted,
      ...(cursorType.length > 0 && cursorId.length > 0
        ? { nextEntityCursor: { entityType: cursorType, entityId: cursorId } }
        : {}),
    };
  }

  await prepareD1Statement(db, UPSERT_READING_SOURCE_LINKS_META_SQL)
    .bind(watermarkRevId, 1, nowIso, null, null)
    .run();
  setD1SchemaCapability(db, 'readingSourceLinks', true);
  setD1SchemaCapability(db, 'readingSourceLinksTable', true);
  setD1SchemaCapability(db, 'readingSourceLinksMetaSeeded', true);
  return {
    complete: true,
    backfilledRevisionId: watermarkRevId,
    entitiesScanned,
    linksInserted,
  };
}
