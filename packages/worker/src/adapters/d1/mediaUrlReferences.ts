import {
  type AtomicMutationOp,
  extractRawEventMediaUrls,
  extractRawPlaceMediaUrls,
  getMediaPersonIds,
  normalizeMediaReferencePath,
  type RawEvent,
  safeParseEntityPayload,
  validateMediaForPrivacy,
} from '@kinloom/core';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { setD1SchemaCapability } from './schemaCapabilities.js';
import { chunkJsonArray, extractErrorMessages, prepareD1Statement } from './sqlHelpers.js';

export type MediaUrlReferenceSourceKind =
  | 'person_portrait'
  | 'media_person'
  | 'media_event'
  | 'media_malformed'
  | 'event_person'
  | 'event_malformed'
  | 'place_photo'
  | 'place_malformed';

export interface MediaUrlReferenceRow {
  readonly media_url: string;
  readonly source_kind: MediaUrlReferenceSourceKind;
  readonly entity_id: string;
  readonly linked_person_id: string | null;
  readonly linked_event_id: string | null;
  readonly is_malformed: 0 | 1;
}

export interface MediaUrlReferenceLookupRow {
  readonly source_kind: string;
  readonly entity_id: string;
  readonly linked_person_id: string | null;
  readonly linked_event_id: string | null;
  readonly is_malformed: number;
  readonly event_data_json: string | null;
}

export interface BackfillMediaUrlReferencesEntityCursor {
  readonly entityType: string;
  readonly entityId: string;
}

export interface MediaUrlReferencesMetaRow {
  readonly backfilledRevisionId: number;
  readonly backfillComplete: boolean;
  readonly baseBackfillComplete: boolean;
  readonly placeBackfillComplete: boolean;
  readonly entityCursor?: BackfillMediaUrlReferencesEntityCursor;
}

export interface BackfillMediaUrlReferencesOptions {
  /** Number of revision/entity rows processed per D1 batch (default: 200). */
  readonly batchSize?: number;
  /** Optional cap on total batches (revisions + entities) processed in a single invocation. */
  readonly maxBatches?: number;
  /** Optional entity-scan resume cursor returned by a previous bounded invocation. */
  readonly entityCursor?: BackfillMediaUrlReferencesEntityCursor;
  /** Optional ISO timestamp recorded on `media_url_references_meta.updated_at`. */
  readonly nowIso?: string;
}

export interface BackfillMediaUrlReferencesResult {
  readonly complete: boolean;
  readonly backfilledRevisionId: number;
  readonly revisionsScanned: number;
  readonly entitiesScanned: number;
  readonly referencesInserted: number;
  readonly nextEntityCursor?: BackfillMediaUrlReferencesEntityCursor;
}

/**
 * Indexed single-URL lookup joining `event` rows (including soft-deleted rows) for `media_event`
 * references and unioning `place_media_url_references` for `place_photo` / `place_malformed`.
 * Omitting `deleted_at IS NULL` ensures soft-deleted living-participant events never leak their
 * media blobs. Uses `idx_media_url_references_url`, `idx_place_media_url_references_url`, and
 * the `entities` primary key.
 */
export const MEDIA_URL_REFERENCES_LOOKUP_SQL = `SELECT r.source_kind,
       r.entity_id,
       r.linked_person_id,
       r.linked_event_id,
       r.is_malformed,
       e.data_json AS event_data_json
  FROM media_url_references AS r
  LEFT JOIN entities AS e
    ON r.linked_event_id IS NOT NULL
   AND e.entity_type = 'event'
   AND e.entity_id = r.linked_event_id
 WHERE r.media_url = ?
UNION ALL
SELECT p.source_kind,
       p.entity_id,
       NULL AS linked_person_id,
       NULL AS linked_event_id,
       p.is_malformed,
       NULL AS event_data_json
  FROM place_media_url_references AS p
 WHERE p.media_url = ?1`;

/**
 * Indexed batch lookup joining a JSON array of canonical media URLs via `json_each(?)` against
 * `media_url_references` (`idx_media_url_references_url`), `place_media_url_references`
 * (`idx_place_media_url_references_url`), and `entities` (including soft-deleted events) so
 * callers can evaluate many candidate URLs in a single D1 statement.
 */
export const MEDIA_URL_REFERENCES_BATCH_LOOKUP_SQL = `SELECT r.media_url,
       r.source_kind,
       r.entity_id,
       r.linked_person_id,
       r.linked_event_id,
       r.is_malformed,
       e.data_json AS event_data_json
  FROM json_each(?) AS u
  JOIN media_url_references AS r
    ON r.media_url = u.value
  LEFT JOIN entities AS e
    ON r.linked_event_id IS NOT NULL
   AND e.entity_type = 'event'
   AND e.entity_id = r.linked_event_id
UNION ALL
SELECT p.media_url,
       p.source_kind,
       p.entity_id,
       NULL AS linked_person_id,
       NULL AS linked_event_id,
       p.is_malformed,
       NULL AS event_data_json
  FROM json_each(?1) AS u
  JOIN place_media_url_references AS p
    ON p.media_url = u.value`;

export const MEDIA_URL_REFERENCES_META_SQL =
  'SELECT backfilled_revision_id, backfill_complete, place_backfill_complete FROM media_url_references_meta WHERE id = 1';

const MEDIA_URL_REFERENCES_META_WITH_CURSOR_SQL =
  'SELECT backfilled_revision_id, backfill_complete, place_backfill_complete, entity_cursor_type, entity_cursor_id FROM media_url_references_meta WHERE id = 1';

/**
 * Seeds `media_url_references_meta` once on bootstrap or before the first atomic mutation:
 * - Fresh databases (no pre-existing `person`, `media`, `event`, or `place` rows) start with
 *   `backfill_complete = 1` and `place_backfill_complete = 1`.
 * - Pre-populated databases upgraded via migration 0015/0022 start with `0` until
 *   `backfillMediaUrlReferences` completes.
 */
export const MEDIA_URL_REFERENCES_INIT_META_SQL = `INSERT OR IGNORE INTO media_url_references_meta (
   id, backfilled_revision_id, backfill_complete, place_backfill_complete, updated_at
 )
 SELECT 1,
        0,
        CASE
          WHEN EXISTS (SELECT 1 FROM entities WHERE entity_type IN ('person', 'media', 'event', 'place') LIMIT 1)
            OR EXISTS (SELECT 1 FROM revisions WHERE entity_type IN ('person', 'media', 'event', 'place') LIMIT 1)
          THEN 0
          ELSE 1
        END,
        CASE
          WHEN EXISTS (SELECT 1 FROM entities WHERE entity_type IN ('person', 'media', 'event', 'place') LIMIT 1)
            OR EXISTS (SELECT 1 FROM revisions WHERE entity_type IN ('person', 'media', 'event', 'place') LIMIT 1)
          THEN 0
          ELSE 1
        END,
        ?`;

const INSERT_MEDIA_URL_REFERENCES_SQL = `INSERT OR IGNORE INTO media_url_references (
   media_url, source_kind, entity_id, linked_person_id, linked_event_id, is_malformed
 )
 SELECT
   json_extract(j.value, '$.media_url'),
   json_extract(j.value, '$.source_kind'),
   json_extract(j.value, '$.entity_id'),
   json_extract(j.value, '$.linked_person_id'),
   json_extract(j.value, '$.linked_event_id'),
   json_extract(j.value, '$.is_malformed')
 FROM json_each(?) AS j`;

const INSERT_PLACE_MEDIA_URL_REFERENCES_SQL = `INSERT OR IGNORE INTO place_media_url_references (
   media_url, source_kind, entity_id, is_malformed
 )
 SELECT
   json_extract(j.value, '$.media_url'),
   json_extract(j.value, '$.source_kind'),
   json_extract(j.value, '$.entity_id'),
   json_extract(j.value, '$.is_malformed')
 FROM json_each(?) AS j`;

const UPSERT_MEDIA_URL_REFERENCES_META_SQL = `INSERT INTO media_url_references_meta (
   id, backfilled_revision_id, backfill_complete, place_backfill_complete, updated_at
 ) VALUES (1, ?, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
   backfilled_revision_id = CASE
     WHEN excluded.backfilled_revision_id > media_url_references_meta.backfilled_revision_id
       THEN excluded.backfilled_revision_id
     ELSE media_url_references_meta.backfilled_revision_id
   END,
   backfill_complete = CASE
     WHEN media_url_references_meta.backfill_complete = 1 OR excluded.backfill_complete = 1
       THEN 1
     ELSE 0
   END,
   place_backfill_complete = CASE
     WHEN media_url_references_meta.place_backfill_complete = 1 OR excluded.place_backfill_complete = 1
       THEN 1
     ELSE 0
   END,
   updated_at = excluded.updated_at`;

const UPSERT_MEDIA_URL_REFERENCES_META_WITH_CURSOR_SQL = `INSERT INTO media_url_references_meta (
   id, backfilled_revision_id, backfill_complete, place_backfill_complete, updated_at, entity_cursor_type, entity_cursor_id
 ) VALUES (1, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(id) DO UPDATE SET
   backfilled_revision_id = CASE
     WHEN excluded.backfilled_revision_id > media_url_references_meta.backfilled_revision_id
       THEN excluded.backfilled_revision_id
     ELSE media_url_references_meta.backfilled_revision_id
   END,
   backfill_complete = CASE
     WHEN media_url_references_meta.backfill_complete = 1 OR excluded.backfill_complete = 1
       THEN 1
     ELSE 0
   END,
   place_backfill_complete = CASE
     WHEN media_url_references_meta.place_backfill_complete = 1 OR excluded.place_backfill_complete = 1
       THEN 1
     ELSE 0
   END,
   updated_at = excluded.updated_at,
   entity_cursor_type = CASE
     WHEN (media_url_references_meta.backfill_complete = 1 OR excluded.backfill_complete = 1)
       AND (media_url_references_meta.place_backfill_complete = 1 OR excluded.place_backfill_complete = 1)
       THEN NULL
     WHEN excluded.entity_cursor_type IS NOT NULL
       AND (
         media_url_references_meta.entity_cursor_type IS NULL
         OR excluded.entity_cursor_type > media_url_references_meta.entity_cursor_type
         OR (
           excluded.entity_cursor_type = media_url_references_meta.entity_cursor_type
           AND COALESCE(excluded.entity_cursor_id, '') > COALESCE(media_url_references_meta.entity_cursor_id, '')
         )
       )
       THEN excluded.entity_cursor_type
     ELSE media_url_references_meta.entity_cursor_type
   END,
   entity_cursor_id = CASE
     WHEN (media_url_references_meta.backfill_complete = 1 OR excluded.backfill_complete = 1)
       AND (media_url_references_meta.place_backfill_complete = 1 OR excluded.place_backfill_complete = 1)
       THEN NULL
     WHEN excluded.entity_cursor_type IS NOT NULL
       AND (
         media_url_references_meta.entity_cursor_type IS NULL
         OR excluded.entity_cursor_type > media_url_references_meta.entity_cursor_type
         OR (
           excluded.entity_cursor_type = media_url_references_meta.entity_cursor_type
           AND COALESCE(excluded.entity_cursor_id, '') > COALESCE(media_url_references_meta.entity_cursor_id, '')
         )
       )
       THEN excluded.entity_cursor_id
     ELSE media_url_references_meta.entity_cursor_id
   END`;

function isMissingEntityCursorColumnError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return (
      (lower.includes('no such column') || lower.includes('has no column named')) &&
      lower.includes('entity_cursor')
    );
  });
}

function collectNormalizedUrls(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  for (const val of values) {
    const normalized = normalizeMediaReferencePath(val);
    if (normalized !== null) {
      seen.add(normalized);
    }
  }
  return [...seen];
}

/**
 * Extracts append-only `media_url_references` / `place_media_url_references` rows from a raw
 * `person`, `media`, `event`, or `place` payload.
 *
 * Privacy invariant (raw payload input):
 * - Person payloads record `portrait_url` and `thumb_url` as `person_portrait`.
 * - Valid media payloads record `file`, `thumb_file`, `poster_url`, and `transcript_url`
 *   against every linked person (`media_person`) and linked event (`media_event`).
 * - Valid event payloads record `photo_url`, local `source_url`, and `sources[].scan_url`
 *   against every participant (`event_person`).
 * - Valid place payloads record `photo_url` and `sources[].scan_url` as `place_photo`.
 * - Malformed media, event, or place payloads fail closed by recording `media_malformed` /
 *   `event_malformed` / `place_malformed` (`is_malformed = 1`) for every referenced URL so
 *   downloads return `404 NOT_FOUND`.
 */
export function extractMediaUrlReferenceRows(
  entityType: 'person' | 'media' | 'event' | 'place',
  entityId: string,
  payload: Record<string, unknown>
): MediaUrlReferenceRow[] {
  if (entityType === 'person') {
    const urls = collectNormalizedUrls([payload['portrait_url'], payload['thumb_url']]);
    return urls.map((media_url) => ({
      media_url,
      source_kind: 'person_portrait',
      entity_id: entityId,
      linked_person_id: entityId,
      linked_event_id: null,
      is_malformed: 0,
    }));
  }

  if (entityType === 'place') {
    const urls = extractRawPlaceMediaUrls(payload);
    if (urls.length === 0) {
      return [];
    }
    const parsedPlace = safeParseEntityPayload('place', payload);
    if (!parsedPlace.success) {
      return urls.map((media_url) => ({
        media_url,
        source_kind: 'place_malformed',
        entity_id: entityId,
        linked_person_id: null,
        linked_event_id: null,
        is_malformed: 1,
      }));
    }
    return urls.map((media_url) => ({
      media_url,
      source_kind: 'place_photo',
      entity_id: entityId,
      linked_person_id: null,
      linked_event_id: null,
      is_malformed: 0,
    }));
  }

  if (entityType === 'event') {
    const urls = extractRawEventMediaUrls(payload);
    if (urls.length === 0) {
      return [];
    }
    const parsedEvent = safeParseEntityPayload('event', payload);
    if (!parsedEvent.success) {
      return urls.map((media_url) => ({
        media_url,
        source_kind: 'event_malformed',
        entity_id: entityId,
        linked_person_id: null,
        linked_event_id: entityId,
        is_malformed: 1,
      }));
    }
    const rows: MediaUrlReferenceRow[] = [];
    for (const participant of parsedEvent.data.participants) {
      for (const media_url of urls) {
        rows.push({
          media_url,
          source_kind: 'event_person',
          entity_id: entityId,
          linked_person_id: participant.person_id,
          linked_event_id: entityId,
          is_malformed: 0,
        });
      }
    }
    return rows;
  }

  const urls = collectNormalizedUrls([
    payload['file'],
    payload['thumb_file'],
    payload['poster_url'],
    payload['transcript_url'],
  ]);
  if (urls.length === 0) {
    return [];
  }

  const parsed = safeParseEntityPayload('media', payload);
  if (!parsed.success) {
    return urls.map((media_url) => ({
      media_url,
      source_kind: 'media_malformed',
      entity_id: entityId,
      linked_person_id: null,
      linked_event_id: null,
      is_malformed: 1,
    }));
  }

  const rows: MediaUrlReferenceRow[] = [];
  for (const personId of getMediaPersonIds(parsed.data)) {
    for (const media_url of urls) {
      rows.push({
        media_url,
        source_kind: 'media_person',
        entity_id: entityId,
        linked_person_id: personId,
        linked_event_id: null,
        is_malformed: 0,
      });
    }
  }

  if (parsed.data.event_id) {
    for (const media_url of urls) {
      rows.push({
        media_url,
        source_kind: 'media_event',
        entity_id: entityId,
        linked_person_id: null,
        linked_event_id: parsed.data.event_id,
        is_malformed: 0,
      });
    }
  }

  return rows;
}

export function dedupeMediaUrlReferenceRows(rows: readonly MediaUrlReferenceRow[]): MediaUrlReferenceRow[] {
  if (rows.length <= 1) {
    return [...rows];
  }
  const seen = new Set<string>();
  const deduped: MediaUrlReferenceRow[] = [];
  for (const row of rows) {
    const key = `${row.media_url}\0${row.source_kind}\0${row.entity_id}\0${row.linked_person_id ?? ''}\0${row.linked_event_id ?? ''}\0${row.is_malformed}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(row);
    }
  }
  return deduped;
}

export function extractMediaUrlReferencesFromOperations(
  operations: readonly AtomicMutationOp[]
): MediaUrlReferenceRow[] {
  const rows: MediaUrlReferenceRow[] = [];
  for (const op of operations) {
    if (
      op.entity_type !== 'person' &&
      op.entity_type !== 'media' &&
      op.entity_type !== 'event' &&
      op.entity_type !== 'place'
    ) {
      continue;
    }
    if (op.before_json !== null) {
      rows.push(...extractMediaUrlReferenceRows(op.entity_type, op.entity_id, op.before_json));
    }
    if (op.after_json !== null) {
      rows.push(...extractMediaUrlReferenceRows(op.entity_type, op.entity_id, op.after_json));
    }
  }
  return dedupeMediaUrlReferenceRows(rows);
}

export function buildInsertMediaUrlReferenceStatements(
  db: D1Database,
  rows: readonly MediaUrlReferenceRow[]
): D1PreparedStatement[] {
  if (rows.length === 0) {
    return [];
  }
  const coreRows: MediaUrlReferenceRow[] = [];
  const placeRows: MediaUrlReferenceRow[] = [];
  for (const row of rows) {
    if (row.source_kind === 'place_photo' || row.source_kind === 'place_malformed') {
      placeRows.push(row);
    } else {
      coreRows.push(row);
    }
  }
  const statements: D1PreparedStatement[] = [];
  if (coreRows.length > 0) {
    for (const chunkJson of chunkJsonArray(coreRows)) {
      statements.push(prepareD1Statement(db, INSERT_MEDIA_URL_REFERENCES_SQL).bind(chunkJson));
    }
  }
  if (placeRows.length > 0) {
    for (const chunkJson of chunkJsonArray(placeRows)) {
      statements.push(prepareD1Statement(db, INSERT_PLACE_MEDIA_URL_REFERENCES_SQL).bind(chunkJson));
    }
  }
  return statements;
}

export function parseMediaUrlReferenceMetaRow(raw: unknown): MediaUrlReferencesMetaRow | null {
  if (raw === null || typeof raw !== 'object') {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const rev = Number(rec['backfilled_revision_id'] ?? 0);
  const baseComplete = Number(rec['backfill_complete'] ?? 0) === 1;
  const placeComplete =
    'place_backfill_complete' in rec ? Number(rec['place_backfill_complete'] ?? 0) === 1 : baseComplete;
  const cursorType = rec['entity_cursor_type'];
  const cursorId = rec['entity_cursor_id'];
  const entityCursor =
    typeof cursorType === 'string' &&
    cursorType.length > 0 &&
    typeof cursorId === 'string' &&
    cursorId.length > 0
      ? { entityType: cursorType, entityId: cursorId }
      : undefined;
  return {
    backfilledRevisionId: Number.isFinite(rev) ? rev : 0,
    backfillComplete: baseComplete && placeComplete,
    baseBackfillComplete: baseComplete,
    placeBackfillComplete: placeComplete,
    ...(entityCursor !== undefined ? { entityCursor } : {}),
  };
}

function parseMediaUrlReferenceLookupRow(raw: unknown): MediaUrlReferenceLookupRow | null {
  if (raw === null || typeof raw !== 'object') {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const sourceKind = rec['source_kind'];
  const entityId = rec['entity_id'];
  if (typeof sourceKind !== 'string' || typeof entityId !== 'string') {
    return null;
  }
  const linkedPersonId = typeof rec['linked_person_id'] === 'string' ? rec['linked_person_id'] : null;
  const linkedEventId = typeof rec['linked_event_id'] === 'string' ? rec['linked_event_id'] : null;
  const isMalformed = Number(rec['is_malformed'] ?? 0);
  const eventDataJson = typeof rec['event_data_json'] === 'string' ? rec['event_data_json'] : null;
  return {
    source_kind: sourceKind,
    entity_id: entityId,
    linked_person_id: linkedPersonId,
    linked_event_id: linkedEventId,
    is_malformed: Number.isFinite(isMalformed) ? isMalformed : 0,
    event_data_json: eventDataJson,
  };
}

/**
 * Returns true if any row returned by `MEDIA_URL_REFERENCES_LOOKUP_SQL` or
 * `MEDIA_URL_REFERENCES_BATCH_LOOKUP_SQL` is a non-malformed `place_photo` reference that
 * requires `livingOnlyPlaceIds` to determine whether the place is living-only.
 */
export function hasPlacePhotoReferenceRow(rawRows: readonly unknown[]): boolean {
  for (const rawRow of rawRows) {
    const row = parseMediaUrlReferenceLookupRow(rawRow);
    if (row && row.source_kind === 'place_photo' && row.is_malformed !== 1) {
      return true;
    }
  }
  return false;
}

function isMediaUrlReferenceRowLivingLinked(
  row: MediaUrlReferenceLookupRow,
  livingPersonIds: ReadonlySet<string>,
  livingOnlyPlaceIds?: ReadonlySet<string>
): boolean {
  if (
    row.is_malformed === 1 ||
    row.source_kind === 'media_malformed' ||
    row.source_kind === 'event_malformed' ||
    row.source_kind === 'place_malformed'
  ) {
    return true;
  }
  if (row.source_kind === 'place_photo') {
    // Fail closed when livingOnlyPlaceIds is not provided by the caller.
    return livingOnlyPlaceIds === undefined ? true : livingOnlyPlaceIds.has(row.entity_id);
  }
  if (
    (row.source_kind === 'person_portrait' ||
      row.source_kind === 'media_person' ||
      row.source_kind === 'event_person') &&
    row.linked_person_id !== null &&
    livingPersonIds.has(row.linked_person_id)
  ) {
    return true;
  }
  if (row.source_kind === 'media_event' && row.linked_event_id !== null && row.event_data_json !== null) {
    try {
      const parsedJson: unknown = JSON.parse(row.event_data_json);
      if (typeof parsedJson !== 'object' || parsedJson === null) {
        return true;
      }
      const parsedEv = safeParseEntityPayload('event', parsedJson);
      if (!parsedEv.success) {
        return true;
      }
      const eventsById = new Map<string, Pick<RawEvent, 'id' | 'participants'>>([
        [
          parsedEv.data.id,
          {
            id: parsedEv.data.id,
            participants: parsedEv.data.participants,
          },
        ],
      ]);
      if (
        !validateMediaForPrivacy(
          { id: row.entity_id, event_id: row.linked_event_id },
          livingPersonIds,
          eventsById
        ).ok
      ) {
        return true;
      }
    } catch {
      // Fail closed when linked event JSON cannot be parsed to verify participants.
      return true;
    }
  }
  return false;
}

/**
 * Evaluates rows returned by `MEDIA_URL_REFERENCES_LOOKUP_SQL` against the current set of
 * effective living person IDs (and optional `livingOnlyPlaceIds` for `place_photo` rows) using
 * `validateMediaForPrivacy` for event-linked media and failing closed on any malformed reference
 * or unparseable linked event payload.
 */
export function evaluateMediaUrlReferenceRows(
  rawRows: readonly unknown[],
  livingPersonIds: ReadonlySet<string>,
  livingOnlyPlaceIds?: ReadonlySet<string>
): boolean {
  if (livingPersonIds.size === 0) {
    return false;
  }

  for (const rawRow of rawRows) {
    const row = parseMediaUrlReferenceLookupRow(rawRow);
    if (row && isMediaUrlReferenceRowLivingLinked(row, livingPersonIds, livingOnlyPlaceIds)) {
      return true;
    }
  }

  return false;
}

/**
 * Evaluates rows returned by `MEDIA_URL_REFERENCES_BATCH_LOOKUP_SQL` against the current set of
 * effective living person IDs (and optional `livingOnlyPlaceIds` for `place_photo` rows),
 * returning the set of normalized `media_url` values that are linked to a living person or fail
 * closed on malformed media/event/place payloads.
 */
export function evaluateMediaUrlReferenceRowsByUrl(
  rawRows: readonly unknown[],
  livingPersonIds: ReadonlySet<string>,
  livingOnlyPlaceIds?: ReadonlySet<string>
): Set<string> {
  const linkedUrls = new Set<string>();
  if (livingPersonIds.size === 0) {
    return linkedUrls;
  }

  for (const rawRow of rawRows) {
    if (rawRow === null || typeof rawRow !== 'object') {
      continue;
    }
    const mediaUrl = (rawRow as Record<string, unknown>)['media_url'];
    if (typeof mediaUrl !== 'string' || linkedUrls.has(mediaUrl)) {
      continue;
    }
    const row = parseMediaUrlReferenceLookupRow(rawRow);
    if (row && isMediaUrlReferenceRowLivingLinked(row, livingPersonIds, livingOnlyPlaceIds)) {
      linkedUrls.add(mediaUrl);
    }
  }

  return linkedUrls;
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Malformed JSON string cannot be parsed to extract URLs.
  }
  return null;
}

/**
 * One-time idempotent, watermark-resumable backfill populating `media_url_references` from
 * existing `revisions` and `entities` rows (`person`, `media`, and `event`). Both phases are
 * strictly bounded by `maxBatches`. Safe to re-run at any time (`INSERT OR IGNORE`).
 */
export async function backfillMediaUrlReferences(
  db: D1Database,
  options?: BackfillMediaUrlReferencesOptions
): Promise<BackfillMediaUrlReferencesResult> {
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

  let hasEntityCursorColumns = true;
  let metaRaw: unknown;
  try {
    metaRaw = await prepareD1Statement(db, MEDIA_URL_REFERENCES_META_WITH_CURSOR_SQL).first<unknown>();
  } catch (error) {
    if (!isMissingEntityCursorColumnError(error)) {
      throw error;
    }
    hasEntityCursorColumns = false;
    metaRaw = await prepareD1Statement(db, MEDIA_URL_REFERENCES_META_SQL).first<unknown>();
  }
  const meta = parseMediaUrlReferenceMetaRow(metaRaw);
  if (meta?.backfillComplete) {
    setD1SchemaCapability(db, 'mediaUrlReferences', true);
    setD1SchemaCapability(db, 'mediaUrlReferencesTable', true);
    setD1SchemaCapability(db, 'mediaUrlReferencesMetaSeeded', true);
    return {
      complete: true,
      backfilledRevisionId: meta.backfilledRevisionId,
      revisionsScanned: 0,
      entitiesScanned: 0,
      referencesInserted: 0,
    };
  }

  const placeOnlyBackfill = meta?.baseBackfillComplete === true && meta.placeBackfillComplete === false;
  let watermarkRevId = meta?.backfilledRevisionId ?? 0;
  let revisionsScanned = 0;
  let entitiesScanned = 0;
  let referencesInserted = 0;
  let batchesRun = 0;
  const initialEntityCursor = options?.entityCursor ?? meta?.entityCursor;

  if (placeOnlyBackfill) {
    // Existing database already completed 0015 backfill and was upgraded with migration 0022.
    // Scan only `place` revisions and `place` entities, persisting resumable progress in the
    // existing entity_cursor columns (`place_0_rev` -> `place_1_entity`, lexicographically monotonic).
    let placeRevWatermark =
      initialEntityCursor?.entityType === 'place_0_rev'
        ? Math.max(0, Number(initialEntityCursor.entityId) || 0)
        : 0;
    let finishedPlaceRevisions = initialEntityCursor?.entityType === 'place_1_entity';

    while (!finishedPlaceRevisions && batchesRun < maxBatches) {
      const revRes = await prepareD1Statement(
        db,
        `SELECT revision_id, entity_id, before_json, after_json
           FROM revisions
          WHERE revision_id > ?
            AND entity_type = 'place'
          ORDER BY revision_id ASC
          LIMIT ?`
      )
        .bind(placeRevWatermark, batchSize)
        .all<unknown>();

      const revRows = revRes.results;
      if (revRows.length === 0) {
        finishedPlaceRevisions = true;
        break;
      }

      const extracted: MediaUrlReferenceRow[] = [];
      for (const rawRow of revRows) {
        if (rawRow === null || typeof rawRow !== 'object') {
          continue;
        }
        const rec = rawRow as Record<string, unknown>;
        const revId = Number(rec['revision_id'] ?? 0);
        const entityId = rec['entity_id'];
        if (Number.isFinite(revId) && revId > placeRevWatermark) {
          placeRevWatermark = revId;
        }
        if (typeof entityId !== 'string') {
          continue;
        }
        const beforeObj = parseJsonObject(rec['before_json']);
        if (beforeObj !== null) {
          extracted.push(...extractMediaUrlReferenceRows('place', entityId, beforeObj));
        }
        const afterObj = parseJsonObject(rec['after_json']);
        if (afterObj !== null) {
          extracted.push(...extractMediaUrlReferenceRows('place', entityId, afterObj));
        }
      }

      const deduped = dedupeMediaUrlReferenceRows(extracted);
      const statements = buildInsertMediaUrlReferenceStatements(db, deduped);
      const paddedRevCursor = String(placeRevWatermark).padStart(12, '0');
      if (hasEntityCursorColumns) {
        statements.push(
          prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_WITH_CURSOR_SQL).bind(
            Math.max(watermarkRevId, placeRevWatermark),
            1,
            0,
            nowIso,
            'place_0_rev',
            paddedRevCursor
          )
        );
      } else {
        statements.push(
          prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_SQL).bind(
            Math.max(watermarkRevId, placeRevWatermark),
            1,
            0,
            nowIso
          )
        );
      }
      await db.batch(statements);

      revisionsScanned += revRows.length;
      referencesInserted += deduped.length;
      batchesRun += 1;

      if (revRows.length < batchSize) {
        finishedPlaceRevisions = true;
        break;
      }
    }

    if (!finishedPlaceRevisions) {
      return {
        complete: false,
        backfilledRevisionId: Math.max(watermarkRevId, placeRevWatermark),
        revisionsScanned,
        entitiesScanned,
        referencesInserted,
        nextEntityCursor: {
          entityType: 'place_0_rev',
          entityId: String(placeRevWatermark).padStart(12, '0'),
        },
      };
    }

    let lastPlaceId =
      initialEntityCursor?.entityType === 'place_1_entity' ? initialEntityCursor.entityId : '';
    let finishedPlaceEntities = false;

    while (batchesRun < maxBatches) {
      const entRes = await prepareD1Statement(
        db,
        `SELECT entity_id, data_json
           FROM entities
          WHERE entity_type = 'place'
            AND entity_id > ?
          ORDER BY entity_id ASC
          LIMIT ?`
      )
        .bind(lastPlaceId, batchSize)
        .all<unknown>();

      const entRows = entRes.results;
      if (entRows.length === 0) {
        finishedPlaceEntities = true;
        break;
      }

      const extracted: MediaUrlReferenceRow[] = [];
      for (const rawRow of entRows) {
        if (rawRow === null || typeof rawRow !== 'object') {
          continue;
        }
        const rec = rawRow as Record<string, unknown>;
        const entityId = rec['entity_id'];
        if (typeof entityId !== 'string') {
          continue;
        }
        lastPlaceId = entityId;
        const dataObj = parseJsonObject(rec['data_json']);
        if (dataObj !== null) {
          extracted.push(...extractMediaUrlReferenceRows('place', entityId, dataObj));
        }
      }

      const deduped = dedupeMediaUrlReferenceRows(extracted);
      const statements = buildInsertMediaUrlReferenceStatements(db, deduped);
      if (hasEntityCursorColumns && lastPlaceId.length > 0) {
        statements.push(
          prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_WITH_CURSOR_SQL).bind(
            watermarkRevId,
            1,
            0,
            nowIso,
            'place_1_entity',
            lastPlaceId
          )
        );
      }
      if (statements.length > 0) {
        await db.batch(statements);
      }
      referencesInserted += deduped.length;
      entitiesScanned += entRows.length;
      batchesRun += 1;

      if (entRows.length < batchSize) {
        finishedPlaceEntities = true;
        break;
      }
    }

    if (!finishedPlaceEntities) {
      return {
        complete: false,
        backfilledRevisionId: watermarkRevId,
        revisionsScanned,
        entitiesScanned,
        referencesInserted,
        nextEntityCursor: { entityType: 'place_1_entity', entityId: lastPlaceId },
      };
    }

    const headRaw = await prepareD1Statement(
      db,
      'SELECT COALESCE(MAX(revision_id), 0) AS head_revision_id FROM revisions'
    ).first<unknown>();
    const headRev =
      headRaw !== null && typeof headRaw === 'object'
        ? Number((headRaw as Record<string, unknown>)['head_revision_id'] ?? 0)
        : 0;
    const finalWatermark = Math.max(
      watermarkRevId,
      placeRevWatermark,
      Number.isFinite(headRev) ? headRev : 0
    );

    if (hasEntityCursorColumns) {
      await prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_WITH_CURSOR_SQL)
        .bind(finalWatermark, 1, 1, nowIso, null, null)
        .run();
    } else {
      await prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_SQL)
        .bind(finalWatermark, 1, 1, nowIso)
        .run();
    }

    setD1SchemaCapability(db, 'mediaUrlReferences', true);
    setD1SchemaCapability(db, 'mediaUrlReferencesTable', true);
    setD1SchemaCapability(db, 'mediaUrlReferencesMetaSeeded', true);

    return {
      complete: true,
      backfilledRevisionId: finalWatermark,
      revisionsScanned,
      entitiesScanned,
      referencesInserted,
    };
  }

  let finishedRevisions = initialEntityCursor !== undefined;

  while (!finishedRevisions && batchesRun < maxBatches) {
    const revRes = await prepareD1Statement(
      db,
      `SELECT revision_id, entity_type, entity_id, before_json, after_json
         FROM revisions
        WHERE revision_id > ?
          AND entity_type IN ('person', 'media', 'event', 'place')
        ORDER BY revision_id ASC
        LIMIT ?`
    )
      .bind(watermarkRevId, batchSize)
      .all<unknown>();

    const revRows = revRes.results;
    if (revRows.length === 0) {
      finishedRevisions = true;
      break;
    }

    const extracted: MediaUrlReferenceRow[] = [];
    for (const rawRow of revRows) {
      if (rawRow === null || typeof rawRow !== 'object') {
        continue;
      }
      const rec = rawRow as Record<string, unknown>;
      const revId = Number(rec['revision_id'] ?? 0);
      const entityType = rec['entity_type'];
      const entityId = rec['entity_id'];
      if (Number.isFinite(revId) && revId > watermarkRevId) {
        watermarkRevId = revId;
      }
      if (
        (entityType !== 'person' &&
          entityType !== 'media' &&
          entityType !== 'event' &&
          entityType !== 'place') ||
        typeof entityId !== 'string'
      ) {
        continue;
      }
      const beforeObj = parseJsonObject(rec['before_json']);
      if (beforeObj !== null) {
        extracted.push(...extractMediaUrlReferenceRows(entityType, entityId, beforeObj));
      }
      const afterObj = parseJsonObject(rec['after_json']);
      if (afterObj !== null) {
        extracted.push(...extractMediaUrlReferenceRows(entityType, entityId, afterObj));
      }
    }

    const deduped = dedupeMediaUrlReferenceRows(extracted);
    const statements = buildInsertMediaUrlReferenceStatements(db, deduped);
    statements.push(
      prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_SQL).bind(watermarkRevId, 0, 0, nowIso)
    );
    await db.batch(statements);

    revisionsScanned += revRows.length;
    referencesInserted += deduped.length;
    batchesRun += 1;

    if (revRows.length < batchSize) {
      finishedRevisions = true;
      break;
    }
  }

  if (!finishedRevisions) {
    return {
      complete: false,
      backfilledRevisionId: watermarkRevId,
      revisionsScanned,
      entitiesScanned,
      referencesInserted,
    };
  }

  // Scan `entities` (including soft-deleted rows) to ensure rows created outside `revisions` are indexed.
  let lastEntityType = initialEntityCursor?.entityType ?? '';
  let lastEntityId = initialEntityCursor?.entityId ?? '';
  let finishedEntities = false;

  while (batchesRun < maxBatches) {
    const entRes = await prepareD1Statement(
      db,
      `SELECT entity_type, entity_id, data_json
         FROM entities
        WHERE entity_type IN ('person', 'media', 'event', 'place')
          AND (entity_type > ? OR (entity_type = ? AND entity_id > ?))
        ORDER BY entity_type ASC, entity_id ASC
        LIMIT ?`
    )
      .bind(lastEntityType, lastEntityType, lastEntityId, batchSize)
      .all<unknown>();

    const entRows = entRes.results;
    if (entRows.length === 0) {
      finishedEntities = true;
      break;
    }

    const extracted: MediaUrlReferenceRow[] = [];
    for (const rawRow of entRows) {
      if (rawRow === null || typeof rawRow !== 'object') {
        continue;
      }
      const rec = rawRow as Record<string, unknown>;
      const entityType = rec['entity_type'];
      const entityId = rec['entity_id'];
      if (
        (entityType !== 'person' &&
          entityType !== 'media' &&
          entityType !== 'event' &&
          entityType !== 'place') ||
        typeof entityId !== 'string'
      ) {
        continue;
      }
      lastEntityType = entityType;
      lastEntityId = entityId;
      const dataObj = parseJsonObject(rec['data_json']);
      if (dataObj !== null) {
        extracted.push(...extractMediaUrlReferenceRows(entityType, entityId, dataObj));
      }
    }

    const deduped = dedupeMediaUrlReferenceRows(extracted);
    const statements = buildInsertMediaUrlReferenceStatements(db, deduped);
    if (hasEntityCursorColumns && lastEntityType.length > 0 && lastEntityId.length > 0) {
      statements.push(
        prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_WITH_CURSOR_SQL).bind(
          watermarkRevId,
          0,
          0,
          nowIso,
          lastEntityType,
          lastEntityId
        )
      );
    }
    if (statements.length > 0) {
      await db.batch(statements);
    }
    referencesInserted += deduped.length;
    entitiesScanned += entRows.length;
    batchesRun += 1;

    if (entRows.length < batchSize) {
      finishedEntities = true;
      break;
    }
  }

  if (!finishedEntities) {
    return {
      complete: false,
      backfilledRevisionId: watermarkRevId,
      revisionsScanned,
      entitiesScanned,
      referencesInserted,
      nextEntityCursor: { entityType: lastEntityType, entityId: lastEntityId },
    };
  }

  const headRaw = await prepareD1Statement(
    db,
    'SELECT COALESCE(MAX(revision_id), 0) AS head_revision_id FROM revisions'
  ).first<unknown>();
  const headRev =
    headRaw !== null && typeof headRaw === 'object'
      ? Number((headRaw as Record<string, unknown>)['head_revision_id'] ?? 0)
      : 0;
  const finalWatermark = Math.max(watermarkRevId, Number.isFinite(headRev) ? headRev : 0);

  if (hasEntityCursorColumns) {
    await prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_WITH_CURSOR_SQL)
      .bind(finalWatermark, 1, 1, nowIso, null, null)
      .run();
  } else {
    await prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_SQL)
      .bind(finalWatermark, 1, 1, nowIso)
      .run();
  }

  setD1SchemaCapability(db, 'mediaUrlReferences', true);
  setD1SchemaCapability(db, 'mediaUrlReferencesTable', true);
  setD1SchemaCapability(db, 'mediaUrlReferencesMetaSeeded', true);

  return {
    complete: true,
    backfilledRevisionId: finalWatermark,
    revisionsScanned,
    entitiesScanned,
    referencesInserted,
  };
}
