import {
  type AtomicMutationOp,
  getMediaPersonIds,
  normalizeMediaReferencePath,
  type RawEvent,
  safeParseEntityPayload,
  validateMediaForPrivacy,
} from '@kinloom/core';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { setD1SchemaCapability } from './schemaCapabilities.js';
import { chunkJsonArray, prepareD1Statement } from './sqlHelpers.js';

export type MediaUrlReferenceSourceKind =
  | 'person_portrait'
  | 'media_person'
  | 'media_event'
  | 'media_malformed';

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

export interface BackfillMediaUrlReferencesOptions {
  /** Number of revision/entity rows processed per D1 batch (default: 200). */
  readonly batchSize?: number;
  /** Optional cap on revision batches processed in a single invocation for incremental/resumable backfill. */
  readonly maxBatches?: number;
  /** Optional ISO timestamp recorded on `media_url_references_meta.updated_at`. */
  readonly nowIso?: string;
}

export interface BackfillMediaUrlReferencesResult {
  readonly complete: boolean;
  readonly backfilledRevisionId: number;
  readonly revisionsScanned: number;
  readonly entitiesScanned: number;
  readonly referencesInserted: number;
}

/**
 * Indexed single-URL lookup joining active `event` rows for `media_event` references.
 * Uses `idx_media_url_references_url` on `media_url_references.media_url` and the
 * `entities` primary key `(entity_type, entity_id)` for O(1) seeks.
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
    AND e.deleted_at IS NULL
  WHERE r.media_url = ?`;

export const MEDIA_URL_REFERENCES_META_SQL =
  'SELECT backfilled_revision_id, backfill_complete FROM media_url_references_meta WHERE id = 1';

/**
 * Seeds `media_url_references_meta` once before the first atomic mutation:
 * - Fresh databases (no pre-existing `person` or `media` rows) start with `backfill_complete = 1`.
 * - Pre-populated databases upgraded via migration 0014 start with `backfill_complete = 0` until
 *   `backfillMediaUrlReferences` completes.
 */
export const MEDIA_URL_REFERENCES_INIT_META_SQL = `INSERT OR IGNORE INTO media_url_references_meta (
   id, backfilled_revision_id, backfill_complete, updated_at
 )
 SELECT 1,
        0,
        CASE
          WHEN EXISTS (SELECT 1 FROM entities WHERE entity_type IN ('person', 'media') LIMIT 1)
            OR EXISTS (SELECT 1 FROM revisions WHERE entity_type IN ('person', 'media') LIMIT 1)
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

const UPSERT_MEDIA_URL_REFERENCES_META_SQL = `INSERT INTO media_url_references_meta (
   id, backfilled_revision_id, backfill_complete, updated_at
 ) VALUES (1, ?, ?, ?)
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
   updated_at = excluded.updated_at`;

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
 * Extracts append-only `media_url_references` rows from a `person` or `media` payload.
 *
 * Privacy invariant (raw payload input):
 * - Person payloads record `portrait_url` and `thumb_url` as `person_portrait`.
 * - Valid media payloads record `file`, `thumb_file`, `poster_url`, and `transcript_url`
 *   against every linked person (`media_person`) and linked event (`media_event`).
 * - Malformed media payloads fail closed by recording `media_malformed` (`is_malformed = 1`)
 *   for every referenced URL so downloads return `404 NOT_FOUND`.
 */
export function extractMediaUrlReferenceRows(
  entityType: 'person' | 'media',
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
    if (op.entity_type !== 'person' && op.entity_type !== 'media') {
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
  return chunkJsonArray(rows).map((chunkJson) =>
    prepareD1Statement(db, INSERT_MEDIA_URL_REFERENCES_SQL).bind(chunkJson)
  );
}

export function parseMediaUrlReferenceMetaRow(
  raw: unknown
): { readonly backfilledRevisionId: number; readonly backfillComplete: boolean } | null {
  if (raw === null || typeof raw !== 'object') {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const rev = Number(rec['backfilled_revision_id'] ?? 0);
  const complete = Number(rec['backfill_complete'] ?? 0) === 1;
  return {
    backfilledRevisionId: Number.isFinite(rev) ? rev : 0,
    backfillComplete: complete,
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
 * Evaluates rows returned by `MEDIA_URL_REFERENCES_LOOKUP_SQL` against the current set of
 * effective living person IDs using `validateMediaForPrivacy` for event-linked media and
 * failing closed on any `media_malformed` reference.
 */
export function evaluateMediaUrlReferenceRows(
  rawRows: readonly unknown[],
  livingPersonIds: ReadonlySet<string>
): boolean {
  if (livingPersonIds.size === 0) {
    return false;
  }

  for (const rawRow of rawRows) {
    const row = parseMediaUrlReferenceLookupRow(rawRow);
    if (!row) {
      continue;
    }
    if (row.is_malformed === 1 || row.source_kind === 'media_malformed') {
      return true;
    }
    if (
      (row.source_kind === 'person_portrait' || row.source_kind === 'media_person') &&
      row.linked_person_id !== null &&
      livingPersonIds.has(row.linked_person_id)
    ) {
      return true;
    }
    if (row.source_kind === 'media_event' && row.linked_event_id !== null && row.event_data_json !== null) {
      try {
        const parsedJson: unknown = JSON.parse(row.event_data_json);
        if (typeof parsedJson === 'object' && parsedJson !== null) {
          const parsedEv = safeParseEntityPayload('event', parsedJson);
          if (parsedEv.success) {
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
          }
        }
      } catch {
        // Malformed event JSON cannot be parsed to inspect participants.
      }
    }
  }

  return false;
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
 * existing `revisions` and `entities` rows. Safe to re-run at any time (`INSERT OR IGNORE`).
 */
export async function backfillMediaUrlReferences(
  db: D1Database,
  options?: BackfillMediaUrlReferencesOptions
): Promise<BackfillMediaUrlReferencesResult> {
  const batchSize = Math.max(1, Math.min(1000, Math.floor(options?.batchSize ?? 200)));
  const maxBatches = options?.maxBatches ?? Number.POSITIVE_INFINITY;
  const nowIso = options?.nowIso ?? new Date().toISOString();

  const metaRaw = await prepareD1Statement(db, MEDIA_URL_REFERENCES_META_SQL).first<unknown>();
  const meta = parseMediaUrlReferenceMetaRow(metaRaw);
  if (meta?.backfillComplete) {
    setD1SchemaCapability(db, 'mediaUrlReferences', true);
    setD1SchemaCapability(db, 'mediaUrlReferencesTable', true);
    return {
      complete: true,
      backfilledRevisionId: meta.backfilledRevisionId,
      revisionsScanned: 0,
      entitiesScanned: 0,
      referencesInserted: 0,
    };
  }

  let watermarkRevId = meta?.backfilledRevisionId ?? 0;
  let revisionsScanned = 0;
  let entitiesScanned = 0;
  let referencesInserted = 0;
  let batchesRun = 0;
  let finishedRevisions = false;

  while (batchesRun < maxBatches) {
    const revRes = await prepareD1Statement(
      db,
      `SELECT revision_id, entity_type, entity_id, before_json, after_json
         FROM revisions
        WHERE revision_id > ?
          AND entity_type IN ('person', 'media')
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
      if ((entityType !== 'person' && entityType !== 'media') || typeof entityId !== 'string') {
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
      prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_SQL).bind(watermarkRevId, 0, nowIso)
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

  // Scan `entities` to ensure any rows created outside `revisions` (e.g. direct SQL seeds) are indexed.
  let lastEntityType = '';
  let lastEntityId = '';
  for (;;) {
    const entRes = await prepareD1Statement(
      db,
      `SELECT entity_type, entity_id, data_json
         FROM entities
        WHERE entity_type IN ('person', 'media')
          AND (entity_type > ? OR (entity_type = ? AND entity_id > ?))
        ORDER BY entity_type ASC, entity_id ASC
        LIMIT ?`
    )
      .bind(lastEntityType, lastEntityType, lastEntityId, batchSize)
      .all<unknown>();

    const entRows = entRes.results;
    if (entRows.length === 0) {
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
      if ((entityType !== 'person' && entityType !== 'media') || typeof entityId !== 'string') {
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
    if (deduped.length > 0) {
      await db.batch(buildInsertMediaUrlReferenceStatements(db, deduped));
      referencesInserted += deduped.length;
    }
    entitiesScanned += entRows.length;

    if (entRows.length < batchSize) {
      break;
    }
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

  await prepareD1Statement(db, UPSERT_MEDIA_URL_REFERENCES_META_SQL).bind(finalWatermark, 1, nowIso).run();

  setD1SchemaCapability(db, 'mediaUrlReferences', true);
  setD1SchemaCapability(db, 'mediaUrlReferencesTable', true);

  return {
    complete: true,
    backfilledRevisionId: finalWatermark,
    revisionsScanned,
    entitiesScanned,
    referencesInserted,
  };
}
