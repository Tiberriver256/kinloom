import type { AtomicMutationOp, EntityType } from '@kinloom/core';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { type D1SchemaCapabilityKey, setD1SchemaCapability } from './schemaCapabilities.js';
import {
  chunkJsonArray,
  entityCompositeKey,
  isMissingColumnError,
  parseJsonObject,
  prepareD1Statement,
} from './sqlHelpers.js';

export interface BaseBackfillOptions {
  readonly batchSize?: number | undefined;
  readonly maxBatches?: number | undefined;
  readonly nowIso?: string | undefined;
}

export interface NormalizedBackfillOptions {
  readonly batchSize: number;
  readonly maxBatches: number;
  readonly nowIso: string;
}

export interface CompositeEntityCursor {
  readonly entityType: string;
  readonly entityId: string;
}

export interface ParsedIndexMetaRow<TCursor> {
  readonly backfilledRevisionId: number;
  readonly backfillComplete: boolean;
  readonly entityCursor?: TCursor;
}

export interface LoadIndexMetaRowParams<TMode extends 'entityId' | 'entityTypeAndId'> {
  readonly db: D1Database;
  readonly cursorMode: TMode;
  readonly metaWithCursorSql: string;
  readonly fallbackMetaSql?: string | undefined;
  readonly missingCursorColumnSubstring?: string | undefined;
}

export interface LoadedIndexMetaRow<TCursor> {
  readonly meta: ParsedIndexMetaRow<TCursor> | null;
  readonly hasEntityCursorColumns: boolean;
}

export interface EntityIndexBackfillResult<TCursor> {
  readonly complete: boolean;
  readonly backfilledRevisionId: number;
  readonly entitiesScanned: number;
  readonly linksInserted: number;
  readonly nextEntityCursor?: TCursor;
}

interface EntityIndexBackfillBaseParams<TCursor> {
  readonly db: D1Database;
  readonly options?: (BaseBackfillOptions & { readonly entityCursor?: TCursor | undefined }) | undefined;
  readonly metaWithCursorSql: string;
  readonly fallbackMetaSql?: string | undefined;
  readonly missingCursorColumnSubstring?: string | undefined;
  readonly pageQuerySql: string;
  readonly insertBatchSql: string;
  readonly upsertMetaWithCursorSql: string;
  readonly upsertMetaFallbackSql?: string | undefined;
  readonly capabilityKeys: readonly D1SchemaCapabilityKey[];
}

export interface SingleCursorEntityIndexBackfillParams<TRow> extends EntityIndexBackfillBaseParams<string> {
  readonly cursorMode: 'entityId';
  readonly extractRows: (entityId: string, payload: Record<string, unknown> | null) => readonly TRow[];
}

export interface CompositeCursorEntityIndexBackfillParams<TEntityType extends string, TRow>
  extends EntityIndexBackfillBaseParams<CompositeEntityCursor> {
  readonly cursorMode: 'entityTypeAndId';
  readonly isValidEntityType: (value: string) => value is TEntityType;
  readonly extractRows: (
    entityType: TEntityType,
    entityId: string,
    payload: Record<string, unknown> | null
  ) => readonly TRow[];
}

export function normalizeBackfillOptions(options?: BaseBackfillOptions): NormalizedBackfillOptions {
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
  return { batchSize, maxBatches, nowIso };
}

export function parseIndexMetaRow(rawRow: unknown, cursorMode: 'entityId'): ParsedIndexMetaRow<string> | null;
export function parseIndexMetaRow(
  rawRow: unknown,
  cursorMode: 'entityTypeAndId'
): ParsedIndexMetaRow<CompositeEntityCursor> | null;
export function parseIndexMetaRow(
  rawRow: unknown,
  cursorMode: 'entityId' | 'entityTypeAndId'
): ParsedIndexMetaRow<string> | ParsedIndexMetaRow<CompositeEntityCursor> | null {
  if (rawRow === null || rawRow === undefined || typeof rawRow !== 'object') {
    return null;
  }
  const rec = rawRow as Record<string, unknown>;
  const revId = Number(rec['backfilled_revision_id'] ?? 0);
  const backfilledRevisionId = Number.isFinite(revId) && revId > 0 ? Math.floor(revId) : 0;
  const backfillComplete = Number(rec['backfill_complete'] ?? 0) === 1;

  if (cursorMode === 'entityId') {
    const rawCursor = rec['entity_cursor_id'];
    const entityCursor = typeof rawCursor === 'string' && rawCursor.length > 0 ? rawCursor : undefined;
    return {
      backfilledRevisionId,
      backfillComplete,
      ...(entityCursor !== undefined ? { entityCursor } : {}),
    };
  }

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
    backfilledRevisionId,
    backfillComplete,
    ...(entityCursor !== undefined ? { entityCursor } : {}),
  };
}

export async function loadIndexMetaRow(
  params: LoadIndexMetaRowParams<'entityId'>
): Promise<LoadedIndexMetaRow<string>>;
export async function loadIndexMetaRow(
  params: LoadIndexMetaRowParams<'entityTypeAndId'>
): Promise<LoadedIndexMetaRow<CompositeEntityCursor>>;
export async function loadIndexMetaRow(
  params: LoadIndexMetaRowParams<'entityId' | 'entityTypeAndId'>
): Promise<LoadedIndexMetaRow<string> | LoadedIndexMetaRow<CompositeEntityCursor>> {
  let hasEntityCursorColumns = true;
  let metaRaw: unknown;
  try {
    metaRaw = await prepareD1Statement(params.db, params.metaWithCursorSql).first<unknown>();
  } catch (error) {
    if (
      params.fallbackMetaSql === undefined ||
      !isMissingColumnError(error, params.missingCursorColumnSubstring)
    ) {
      throw error;
    }
    hasEntityCursorColumns = false;
    metaRaw = await prepareD1Statement(params.db, params.fallbackMetaSql).first<unknown>();
  }
  if (params.cursorMode === 'entityId') {
    return {
      meta: parseIndexMetaRow(metaRaw, 'entityId'),
      hasEntityCursorColumns,
    };
  }
  return {
    meta: parseIndexMetaRow(metaRaw, 'entityTypeAndId'),
    hasEntityCursorColumns,
  };
}

export function markIndexBackfillCapabilities(
  db: D1Database,
  capabilityKeys: readonly D1SchemaCapabilityKey[]
): void {
  for (const key of capabilityKeys) {
    setD1SchemaCapability(db, key, true);
  }
}

export function isSoftDeleteMutationOp(op: AtomicMutationOp): boolean {
  return op.soft_delete === true || op.action === 'delete' || op.after_json === null;
}

export function collectFinalMutationOps<TEntityType extends EntityType>(
  ops: readonly AtomicMutationOp[],
  matchesEntityType: (entityType: EntityType) => entityType is TEntityType
): Map<string, AtomicMutationOp & { readonly entity_type: TEntityType }> {
  const finalOpByKey = new Map<string, AtomicMutationOp & { readonly entity_type: TEntityType }>();
  for (const op of ops) {
    if (matchesEntityType(op.entity_type)) {
      finalOpByKey.set(
        entityCompositeKey(op.entity_type, op.entity_id),
        op as AtomicMutationOp & { readonly entity_type: TEntityType }
      );
    }
  }
  return finalOpByKey;
}

export async function runEntityIndexBackfill<TRow>(
  params: SingleCursorEntityIndexBackfillParams<TRow>
): Promise<EntityIndexBackfillResult<string>>;
export async function runEntityIndexBackfill<TEntityType extends string, TRow>(
  params: CompositeCursorEntityIndexBackfillParams<TEntityType, TRow>
): Promise<EntityIndexBackfillResult<CompositeEntityCursor>>;
export async function runEntityIndexBackfill<TEntityType extends string, TRow>(
  params:
    | SingleCursorEntityIndexBackfillParams<TRow>
    | CompositeCursorEntityIndexBackfillParams<TEntityType, TRow>
): Promise<EntityIndexBackfillResult<string> | EntityIndexBackfillResult<CompositeEntityCursor>> {
  const { db, options, pageQuerySql, insertBatchSql, upsertMetaWithCursorSql, upsertMetaFallbackSql } =
    params;
  const { batchSize, maxBatches, nowIso } = normalizeBackfillOptions(options);

  const loadedMeta =
    params.cursorMode === 'entityId'
      ? await loadIndexMetaRow({
          db,
          cursorMode: 'entityId',
          metaWithCursorSql: params.metaWithCursorSql,
          fallbackMetaSql: params.fallbackMetaSql,
          missingCursorColumnSubstring: params.missingCursorColumnSubstring,
        })
      : await loadIndexMetaRow({
          db,
          cursorMode: 'entityTypeAndId',
          metaWithCursorSql: params.metaWithCursorSql,
          fallbackMetaSql: params.fallbackMetaSql,
          missingCursorColumnSubstring: params.missingCursorColumnSubstring,
        });

  const { meta, hasEntityCursorColumns } = loadedMeta;
  if (meta?.backfillComplete) {
    markIndexBackfillCapabilities(db, params.capabilityKeys);
    return {
      complete: true,
      backfilledRevisionId: meta.backfilledRevisionId,
      entitiesScanned: 0,
      linksInserted: 0,
    };
  }

  let watermarkRevId = meta?.backfilledRevisionId ?? 0;
  let cursorId =
    params.cursorMode === 'entityId'
      ? (params.options?.entityCursor ?? (typeof meta?.entityCursor === 'string' ? meta.entityCursor : ''))
      : (params.options?.entityCursor?.entityId ??
        (meta?.entityCursor !== undefined && typeof meta.entityCursor === 'object'
          ? meta.entityCursor.entityId
          : ''));
  let cursorType =
    params.cursorMode === 'entityTypeAndId'
      ? (params.options?.entityCursor?.entityType ??
        (meta?.entityCursor !== undefined && typeof meta.entityCursor === 'object'
          ? meta.entityCursor.entityType
          : ''))
      : '';
  let entitiesScanned = 0;
  let linksInserted = 0;
  let batchesRun = 0;

  const buildMetaUpsertStatement = (isComplete: boolean): D1PreparedStatement => {
    if (hasEntityCursorColumns || upsertMetaFallbackSql === undefined) {
      return params.cursorMode === 'entityId'
        ? prepareD1Statement(db, upsertMetaWithCursorSql).bind(
            watermarkRevId,
            isComplete ? 1 : 0,
            nowIso,
            isComplete ? null : cursorId
          )
        : prepareD1Statement(db, upsertMetaWithCursorSql).bind(
            watermarkRevId,
            isComplete ? 1 : 0,
            nowIso,
            isComplete ? null : cursorType,
            isComplete ? null : cursorId
          );
    }
    return prepareD1Statement(db, upsertMetaFallbackSql).bind(watermarkRevId, isComplete ? 1 : 0, nowIso);
  };

  while (batchesRun < maxBatches) {
    const res =
      params.cursorMode === 'entityId'
        ? await prepareD1Statement(db, pageQuerySql).bind(cursorId, batchSize).all<unknown>()
        : await prepareD1Statement(db, pageQuerySql)
            .bind(cursorType, cursorType, cursorId, batchSize)
            .all<unknown>();

    const rows = res.results;
    if (rows.length === 0) {
      break;
    }

    const extracted: TRow[] = [];
    for (const rawRow of rows) {
      if (rawRow === null || typeof rawRow !== 'object') {
        continue;
      }
      const rec = rawRow as Record<string, unknown>;
      const revId = Number(rec['current_revision_id'] ?? 0);
      if (Number.isFinite(revId) && revId > watermarkRevId) {
        watermarkRevId = revId;
      }
      if (params.cursorMode === 'entityId') {
        const entityId = rec['entity_id'];
        if (typeof entityId !== 'string') {
          continue;
        }
        cursorId = entityId;
        const obj = parseJsonObject(rec['data_json']);
        extracted.push(...params.extractRows(entityId, obj));
      } else {
        const entityType = rec['entity_type'];
        const entityId = rec['entity_id'];
        if (
          typeof entityType !== 'string' ||
          !params.isValidEntityType(entityType) ||
          typeof entityId !== 'string'
        ) {
          continue;
        }
        cursorType = entityType;
        cursorId = entityId;
        const obj = parseJsonObject(rec['data_json']);
        extracted.push(...params.extractRows(entityType, entityId, obj));
      }
    }

    const isFinalBatch = rows.length < batchSize;
    const statements: D1PreparedStatement[] = [];
    for (const rowsJson of chunkJsonArray(extracted)) {
      statements.push(prepareD1Statement(db, insertBatchSql).bind(rowsJson));
    }
    statements.push(buildMetaUpsertStatement(isFinalBatch));
    await db.batch(statements);

    entitiesScanned += rows.length;
    linksInserted += extracted.length;
    batchesRun += 1;

    if (isFinalBatch) {
      markIndexBackfillCapabilities(db, params.capabilityKeys);
      return {
        complete: true,
        backfilledRevisionId: watermarkRevId,
        entitiesScanned,
        linksInserted,
      };
    }
  }

  if (batchesRun >= maxBatches) {
    if (params.cursorMode === 'entityId') {
      return {
        complete: false,
        backfilledRevisionId: watermarkRevId,
        entitiesScanned,
        linksInserted,
        nextEntityCursor: cursorId,
      };
    }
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

  await buildMetaUpsertStatement(true).run();
  markIndexBackfillCapabilities(db, params.capabilityKeys);
  return {
    complete: true,
    backfilledRevisionId: watermarkRevId,
    entitiesScanned,
    linksInserted,
  };
}
