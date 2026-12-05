import {
  type AtomicMutationOp,
  asRevisionId,
  type BatchId,
  type ChangeKind,
  type EntityPayload,
  type EntityType,
  type RevisionAuthor,
  type RevisionRecord,
  type StoredEntityRow,
  type StoredKinshipRow,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import type { D1Database, D1PreparedStatement } from '../../types.js';

// Set-based statements pass rows as one JSON array bind, read with json_each().
// D1 caps a single bound value at 2 MB, so keep each JSON chunk well under it.
const D1_JSON_PARAM_MAX_BYTES = 900_000;
const PREPARED_STATEMENT_CACHE_LIMIT = 64;

const utf8 = new TextEncoder();
const preparedStatementCaches = new WeakMap<D1Database, Map<string, D1PreparedStatement>>();

export interface JsonArrayChunk {
  readonly json: string;
  readonly start: number;
  readonly count: number;
}

export function prepareD1Statement(db: D1Database, sql: string): D1PreparedStatement {
  let cache = preparedStatementCaches.get(db);
  if (!cache) {
    cache = new Map();
    preparedStatementCaches.set(db, cache);
  }
  let stmt = cache.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    if (cache.size < PREPARED_STATEMENT_CACHE_LIMIT) {
      cache.set(sql, stmt);
    }
  }
  return stmt;
}

export function chunkJsonArrayWithRanges(items: readonly unknown[]): JsonArrayChunk[] {
  const chunks: JsonArrayChunk[] = [];
  let current: string[] = [];
  let currentMaxBytes = 2;
  let currentExactBytes = 2;
  let exactStale = false;
  let chunkStart = 0;

  for (let i = 0; i < items.length; i += 1) {
    const encoded = JSON.stringify(items[i]);
    const itemMaxBytes = encoded.length * 3 + 1;

    if (current.length > 0 && currentMaxBytes + itemMaxBytes > D1_JSON_PARAM_MAX_BYTES) {
      if (exactStale) {
        currentExactBytes = utf8.encode(current.join(',')).length + 2;
        exactStale = false;
      }
      const itemExactBytes = utf8.encode(encoded).length + 1;
      if (currentExactBytes + itemExactBytes > D1_JSON_PARAM_MAX_BYTES) {
        chunks.push({ json: `[${current.join(',')}]`, start: chunkStart, count: current.length });
        current = [encoded];
        currentMaxBytes = 2 + itemMaxBytes;
        currentExactBytes = 2 + itemExactBytes;
        exactStale = false;
        chunkStart = i;
        continue;
      }
      current.push(encoded);
      currentMaxBytes += itemMaxBytes;
      currentExactBytes += itemExactBytes;
      continue;
    }

    current.push(encoded);
    currentMaxBytes += itemMaxBytes;
    exactStale = true;
  }

  if (current.length > 0) {
    chunks.push({ json: `[${current.join(',')}]`, start: chunkStart, count: current.length });
  }
  return chunks;
}

export function chunkJsonArray(items: readonly unknown[]): string[] {
  return chunkJsonArrayWithRanges(items).map((c) => c.json);
}

export function buildCommittedRevisionRecord(params: {
  revisionId: number;
  parentRevisionId: number | null;
  op: AtomicMutationOp;
  batchId: BatchId | null;
  author: RevisionAuthor;
  nowIso: string;
  defaultChangeKind?: ChangeKind | null;
  defaultIncludeInDigest?: boolean | null;
}): RevisionRecord {
  const {
    revisionId,
    parentRevisionId,
    op,
    batchId,
    author,
    nowIso,
    defaultChangeKind = null,
    defaultIncludeInDigest = null,
  } = params;
  const changeKind = op.change_kind ?? defaultChangeKind ?? null;
  const includeInDigest = op.include_in_digest ?? defaultIncludeInDigest ?? null;
  return {
    revision_id: asRevisionId(revisionId),
    batch_id: batchId,
    entity_type: op.entity_type,
    entity_id: op.entity_id,
    parent_revision_id: parentRevisionId !== null ? asRevisionId(parentRevisionId) : null,
    action: op.action,
    reverted_revision_id: op.reverted_revision_id ?? null,
    author_id: author.author_id,
    author_name: author.author_name,
    author_type: author.author_type,
    summary: op.summary,
    has_primary_source: op.has_primary_source,
    ...(changeKind !== null ? { change_kind: changeKind } : {}),
    ...(includeInDigest !== null ? { include_in_digest: includeInDigest } : {}),
    before_json: op.before_json,
    after_json: op.after_json,
    created_at: nowIso,
  };
}

export function entityCompositeKey(entityType: EntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

export function rowToEntityPayload(row: StoredEntityRow | StoredKinshipRow): EntityPayload {
  return storedRecordToEntityPayload(row);
}

export function extractErrorMessages(error: unknown): string[] {
  const parts: string[] = [];
  if (error instanceof Error) {
    parts.push(error.message);
    if ('cause' in error && error.cause !== undefined) {
      parts.push(error.cause instanceof Error ? error.cause.message : String(error.cause));
    }
  } else {
    parts.push(String(error));
  }
  return parts;
}

export function isSqliteConstraintError(error: unknown): boolean {
  return extractErrorMessages(error).some(
    (message) =>
      message.includes('SQLITE_CONSTRAINT') ||
      message.includes('CHECK constraint failed') ||
      message.includes('UNIQUE constraint failed') ||
      message.includes('PRIMARY KEY constraint failed')
  );
}

export function isDuplicateRevisionBatchError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return (
      lower.includes('revision_batches.batch_id') ||
      (lower.includes('revision_batches') &&
        (lower.includes('unique constraint failed') || lower.includes('primary key constraint failed')))
    );
  });
}

export function isInvalidChangeKindCheckError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return lower.includes('check constraint failed') && lower.includes('change_kind');
  });
}

export function isMissingChangesetSchemaError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return (
      (lower.includes('no such table') && lower.includes('revision_batches')) ||
      ((lower.includes('no such column') || lower.includes('has no column named')) &&
        (lower.includes('change_kind') || lower.includes('include_in_digest')))
    );
  });
}

export function isTransientSqliteBusyError(error: unknown): boolean {
  return extractErrorMessages(error).some((msg) => {
    const upper = msg.toUpperCase();
    return (
      upper.includes('SQLITE_BUSY') ||
      upper.includes('SQLITE_LOCKED') ||
      upper.includes('DATABASE IS LOCKED') ||
      upper.includes('DATABASE TABLE IS LOCKED')
    );
  });
}

export async function withTransientD1Retry<T>(
  operation: () => Promise<T>,
  options?: { readonly maxAttempts?: number; readonly baseDelayMs?: number }
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 4);
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 8);
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !isTransientSqliteBusyError(error)) {
        throw error;
      }
      const backoffMs = baseDelayMs * 2 ** (attempt - 1);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, backoffMs);
      });
    }
  }
  throw lastError;
}

export function resolveSlugForOp(op: AtomicMutationOp): { updateSlug: boolean; value: string | null } {
  if (op.slug !== undefined) {
    return { updateSlug: true, value: op.slug };
  }
  if (op.after_json && typeof op.after_json['slug'] === 'string') {
    return { updateSlug: true, value: op.after_json['slug'] };
  }
  return { updateSlug: false, value: null };
}
