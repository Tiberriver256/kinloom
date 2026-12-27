import { type AtomicMutationOp, getMediaPersonIds, safeParseEntityPayload } from '@kinloom/core';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import {
  collectFinalMutationOps,
  isSoftDeleteMutationOp,
  parseIndexMetaRow,
  runEntityIndexBackfill,
} from './indexBackfillHelpers.js';
import { chunkJsonArray, prepareD1Statement } from './sqlHelpers.js';

export interface PortraitMediaLinkRow {
  readonly person_id: string;
  readonly media_entity_id: string;
}

export interface PortraitMediaLinksMetaRow {
  readonly backfilledRevisionId: number;
  readonly backfillComplete: boolean;
  readonly entityCursor?: string;
}

export interface BackfillPortraitMediaLinksOptions {
  /** Number of active `media` rows processed per D1 batch (default: 200). */
  readonly batchSize?: number;
  /** Optional cap on total batches processed in a single invocation. */
  readonly maxBatches?: number;
  /** Optional entity_id resume cursor returned by a previous bounded invocation. */
  readonly entityCursor?: string;
  /** Optional ISO timestamp recorded on `portrait_media_links_meta.updated_at`. */
  readonly nowIso?: string;
}

export interface BackfillPortraitMediaLinksResult {
  readonly complete: boolean;
  readonly backfilledRevisionId: number;
  readonly entitiesScanned: number;
  readonly linksInserted: number;
  readonly nextEntityCursor?: string;
}

/**
 * Indexed lookup of active portrait `media` entities linked to a person.
 * Uses the `portrait_media_links` primary key `(person_id, media_entity_id)` and the
 * `entities` primary key `(entity_type, entity_id)`, avoiding full scans of active media rows.
 */
export const PORTRAIT_MEDIA_LINKS_LOOKUP_SQL = `SELECT e.data_json
   FROM portrait_media_links AS pml
   INNER JOIN entities AS e
     ON e.entity_type = 'media'
    AND e.entity_id = pml.media_entity_id
  WHERE pml.person_id = ?
    AND e.deleted_at IS NULL
  ORDER BY pml.media_entity_id`;

export const PORTRAIT_MEDIA_LINKS_META_SQL =
  'SELECT backfilled_revision_id, backfill_complete FROM portrait_media_links_meta WHERE id = 1';

const PORTRAIT_MEDIA_LINKS_META_WITH_CURSOR_SQL =
  'SELECT backfilled_revision_id, backfill_complete, entity_cursor_id FROM portrait_media_links_meta WHERE id = 1';

/**
 * Seeds `portrait_media_links_meta` once on bootstrap or before the first atomic media mutation:
 * - Fresh databases (no pre-existing active `media` rows) start with `backfill_complete = 1`.
 * - Pre-populated databases upgraded via migration 0018 start with `backfill_complete = 0` until
 *   `backfillPortraitMediaLinks` completes.
 */
export const PORTRAIT_MEDIA_LINKS_INIT_META_SQL = `INSERT OR IGNORE INTO portrait_media_links_meta (
   id, backfilled_revision_id, backfill_complete, updated_at
 )
 SELECT 1,
        0,
        CASE
          WHEN EXISTS (SELECT 1 FROM entities WHERE entity_type = 'media' AND deleted_at IS NULL LIMIT 1)
          THEN 0
          ELSE 1
        END,
        ?`;

const DELETE_PORTRAIT_MEDIA_LINKS_BATCH_SQL = `DELETE FROM portrait_media_links
  WHERE media_entity_id IN (SELECT value FROM json_each(?))`;

const INSERT_PORTRAIT_MEDIA_LINKS_BATCH_SQL = `INSERT OR IGNORE INTO portrait_media_links (
   person_id, media_entity_id
 )
 SELECT
   json_extract(j.value, '$.person_id'),
   json_extract(j.value, '$.media_entity_id')
 FROM json_each(?) AS j`;

const UPSERT_PORTRAIT_MEDIA_LINKS_META_SQL = `INSERT INTO portrait_media_links_meta (
   id, backfilled_revision_id, backfill_complete, updated_at
 ) VALUES (1, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
   backfilled_revision_id = CASE
     WHEN excluded.backfilled_revision_id > portrait_media_links_meta.backfilled_revision_id
       THEN excluded.backfilled_revision_id
     ELSE portrait_media_links_meta.backfilled_revision_id
   END,
   backfill_complete = CASE
     WHEN portrait_media_links_meta.backfill_complete = 1 OR excluded.backfill_complete = 1
       THEN 1
     ELSE 0
   END,
   updated_at = excluded.updated_at`;

const UPSERT_PORTRAIT_MEDIA_LINKS_META_WITH_CURSOR_SQL = `INSERT INTO portrait_media_links_meta (
   id, backfilled_revision_id, backfill_complete, updated_at, entity_cursor_id
 ) VALUES (1, ?, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
   backfilled_revision_id = CASE
     WHEN excluded.backfilled_revision_id > portrait_media_links_meta.backfilled_revision_id
       THEN excluded.backfilled_revision_id
     ELSE portrait_media_links_meta.backfilled_revision_id
   END,
   backfill_complete = CASE
     WHEN portrait_media_links_meta.backfill_complete = 1 OR excluded.backfill_complete = 1
       THEN 1
     ELSE 0
   END,
   updated_at = excluded.updated_at,
   entity_cursor_id = CASE
     WHEN portrait_media_links_meta.backfill_complete = 1 OR excluded.backfill_complete = 1
       THEN NULL
     WHEN excluded.entity_cursor_id IS NOT NULL
       AND (
         portrait_media_links_meta.entity_cursor_id IS NULL
         OR excluded.entity_cursor_id > portrait_media_links_meta.entity_cursor_id
       )
       THEN excluded.entity_cursor_id
     ELSE portrait_media_links_meta.entity_cursor_id
   END`;

const PORTRAIT_MEDIA_LINKS_BACKFILL_PAGE_SQL = `SELECT entity_id, data_json, current_revision_id
   FROM entities
  WHERE entity_type = 'media'
    AND deleted_at IS NULL
    AND entity_id > ?
  ORDER BY entity_id ASC
  LIMIT ?`;

const PORTRAIT_MEDIA_LINKS_CAPABILITY_KEYS = [
  'portraitMediaLinks',
  'portraitMediaLinksTable',
  'portraitMediaLinksMetaSeeded',
] as const;

export function parsePortraitMediaLinksMetaRow(rawRow: unknown): PortraitMediaLinksMetaRow | null {
  return parseIndexMetaRow(rawRow, 'entityId');
}

/**
 * Extracts deduplicated `(person_id, media_entity_id)` rows from a raw `media` payload.
 * Returns an empty array when the payload is not a valid portrait media item.
 */
export function extractPortraitMediaLinkRows(
  mediaEntityId: string,
  payload: Record<string, unknown>
): PortraitMediaLinkRow[] {
  const parsed = safeParseEntityPayload('media', payload);
  if (!parsed.success || parsed.data.kind !== 'portrait') {
    return [];
  }
  const personIds = getMediaPersonIds(parsed.data);
  if (personIds.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const rows: PortraitMediaLinkRow[] = [];
  for (const personId of personIds) {
    const trimmed = personId.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    rows.push({ person_id: trimmed, media_entity_id: mediaEntityId });
  }
  return rows;
}

/**
 * Builds atomic D1 statements synchronizing `portrait_media_links` for all `media`
 * operations (`create`, `update`, `delete`, `restore`, `revert`) in a mutation batch.
 *
 * When multiple operations target the same `media` entity within one batch, the final
 * operation determines the resulting active portrait links.
 */
export function buildSyncPortraitMediaLinksStatements(
  db: D1Database,
  ops: readonly AtomicMutationOp[]
): D1PreparedStatement[] {
  const finalMediaOps = collectFinalMutationOps(
    ops,
    (entityType): entityType is 'media' => entityType === 'media'
  );
  if (finalMediaOps.size === 0) {
    return [];
  }

  const mediaIdsToDelete: string[] = [];
  const rowsToInsert: PortraitMediaLinkRow[] = [];
  for (const op of finalMediaOps.values()) {
    mediaIdsToDelete.push(op.entity_id);
    if (!isSoftDeleteMutationOp(op) && op.after_json !== null) {
      rowsToInsert.push(...extractPortraitMediaLinkRows(op.entity_id, op.after_json));
    }
  }

  const statements: D1PreparedStatement[] = [];
  for (const idsJson of chunkJsonArray(mediaIdsToDelete)) {
    statements.push(prepareD1Statement(db, DELETE_PORTRAIT_MEDIA_LINKS_BATCH_SQL).bind(idsJson));
  }
  for (const rowsJson of chunkJsonArray(rowsToInsert)) {
    statements.push(prepareD1Statement(db, INSERT_PORTRAIT_MEDIA_LINKS_BATCH_SQL).bind(rowsJson));
  }
  return statements;
}

/**
 * One-time idempotent, watermark-resumable backfill populating `portrait_media_links` from
 * existing active `media` rows in `entities`. Safe to re-run at any time (`INSERT OR IGNORE`).
 */
export function backfillPortraitMediaLinks(
  db: D1Database,
  options?: BackfillPortraitMediaLinksOptions
): Promise<BackfillPortraitMediaLinksResult> {
  return runEntityIndexBackfill({
    db,
    options,
    cursorMode: 'entityId',
    metaWithCursorSql: PORTRAIT_MEDIA_LINKS_META_WITH_CURSOR_SQL,
    fallbackMetaSql: PORTRAIT_MEDIA_LINKS_META_SQL,
    missingCursorColumnSubstring: 'entity_cursor_id',
    pageQuerySql: PORTRAIT_MEDIA_LINKS_BACKFILL_PAGE_SQL,
    insertBatchSql: INSERT_PORTRAIT_MEDIA_LINKS_BATCH_SQL,
    upsertMetaWithCursorSql: UPSERT_PORTRAIT_MEDIA_LINKS_META_WITH_CURSOR_SQL,
    upsertMetaFallbackSql: UPSERT_PORTRAIT_MEDIA_LINKS_META_SQL,
    capabilityKeys: PORTRAIT_MEDIA_LINKS_CAPABILITY_KEYS,
    extractRows: (entityId, payload) =>
      payload !== null ? extractPortraitMediaLinkRows(entityId, payload) : [],
  });
}
