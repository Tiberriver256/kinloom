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

const preparedStatementCaches = new WeakMap<D1Database, Map<string, D1PreparedStatement>>();

export interface JsonArrayChunk {
  readonly json: string;
  readonly start: number;
  readonly count: number;
}

export function utf8ByteLength(value: string): number {
  const len = value.length;
  let bytes = len;
  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      continue;
    }
    if (code < 0x800) {
      bytes += 1;
    } else {
      bytes += 2;
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
        const next = value.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          i += 1;
        }
      }
    }
  }
  return bytes;
}

export function prepareD1Statement(db: D1Database, sql: string): D1PreparedStatement {
  let cache = preparedStatementCaches.get(db);
  if (!cache) {
    cache = new Map();
    preparedStatementCaches.set(db, cache);
  }
  let stmt = cache.get(sql);
  if (stmt) {
    cache.delete(sql);
    cache.set(sql, stmt);
    return stmt;
  }
  stmt = db.prepare(sql);
  if (cache.size >= PREPARED_STATEMENT_CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(sql, stmt);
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
        currentExactBytes = 2 + current.length - 1;
        for (const item of current) {
          currentExactBytes += utf8ByteLength(item);
        }
        exactStale = false;
      }
      const encodedBytes = utf8ByteLength(encoded);
      const itemExactBytes = encodedBytes + 1;
      if (currentExactBytes + itemExactBytes > D1_JSON_PARAM_MAX_BYTES) {
        chunks.push({ json: `[${current.join(',')}]`, start: chunkStart, count: current.length });
        current = [encoded];
        currentMaxBytes = 2 + itemMaxBytes;
        currentExactBytes = 2 + encodedBytes;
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

export function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed JSON payloads.
  }
  return null;
}

export function extractErrorMessages(error: unknown): string[] {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && !seen.has(current); depth += 1) {
    seen.add(current);
    if (current instanceof Error) {
      parts.push(current.message);
      const code = Reflect.get(current, 'code');
      if (typeof code === 'string' && code.length > 0) {
        parts.push(code);
      }
      current = 'cause' in current ? current.cause : undefined;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts;
}

export function isMissingTableError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => text.toLowerCase().includes('no such table'));
}

export function isMissingColumnError(error: unknown, columnSubstring?: string): boolean {
  const normalizedColumn = columnSubstring?.toLowerCase();
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    if (!lower.includes('no such column') && !lower.includes('has no column named')) {
      return false;
    }
    return normalizedColumn === undefined || lower.includes(normalizedColumn);
  });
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

export function isMissingMediaUrlReferencesSchemaError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return (
      lower.includes('no such table') &&
      (lower.includes('media_url_references') || lower.includes('media_url_references_meta'))
    );
  });
}

export function isMissingPortraitMediaLinksSchemaError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return (
      lower.includes('no such table') &&
      (lower.includes('portrait_media_links') || lower.includes('portrait_media_links_meta'))
    );
  });
}

export function isMissingReadingSourceLinksSchemaError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return (
      lower.includes('no such table') &&
      (lower.includes('reading_source_links') || lower.includes('reading_source_links_meta'))
    );
  });
}

export function isMissingPersonNarrativeLinksSchemaError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return (
      lower.includes('no such table') &&
      (lower.includes('person_narrative_links') || lower.includes('person_narrative_links_meta'))
    );
  });
}

export function isMissingPersonPrivacyIndexSchemaError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return (
      lower.includes('no such table') &&
      (lower.includes('person_privacy_index') || lower.includes('person_privacy_index_meta'))
    );
  });
}

const TRANSIENT_SQLITE_LOCK_TOKENS: readonly string[] = [
  'SQLITE_BUSY',
  'SQLITE_LOCKED',
  'DATABASE IS LOCKED',
  'DATABASE TABLE IS LOCKED',
];

const TRANSIENT_D1_TRANSPORT_TOKENS: readonly string[] = [
  'NETWORK CONNECTION LOST',
  'CANNOT RESOLVE OVERLOADED',
  'STORAGE OPERATION TIMED OUT',
  'DURABLE OBJECT RESET',
  'RESET BECAUSE ITS CODE WAS UPDATED',
  'OTHER SIDE CLOSED',
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'SOCKET HANG UP',
  'EPIPE',
];

export function isTransientSqliteBusyError(error: unknown): boolean {
  return extractErrorMessages(error).some((msg) => {
    const upper = msg.toUpperCase();
    return TRANSIENT_SQLITE_LOCK_TOKENS.some((token) => upper.includes(token));
  });
}

export function isTransientD1Error(
  error: unknown,
  options?: { readonly includeTransportErrors?: boolean }
): boolean {
  const includeTransport = options?.includeTransportErrors !== false;
  return extractErrorMessages(error).some((msg) => {
    const upper = msg.toUpperCase();
    if (TRANSIENT_SQLITE_LOCK_TOKENS.some((token) => upper.includes(token))) {
      return true;
    }
    return includeTransport && TRANSIENT_D1_TRANSPORT_TOKENS.some((token) => upper.includes(token));
  });
}

export async function withTransientD1Retry<T>(
  operation: () => Promise<T>,
  options?: {
    readonly maxAttempts?: number;
    readonly baseDelayMs?: number;
    readonly retryTransportErrors?: boolean;
  }
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 5);
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 15);
  const includeTransportErrors = options?.retryTransportErrors !== false;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !isTransientD1Error(error, { includeTransportErrors })) {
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

export interface AdditiveColumnSpec {
  readonly name: string;
  readonly alterSql: string;
}

function isDuplicateColumnNameError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return msg.toLowerCase().includes('duplicate column name');
}

async function runAlterStatementsIndividually(statements: readonly D1PreparedStatement[]): Promise<boolean> {
  for (const stmt of statements) {
    try {
      await stmt.run();
    } catch (error) {
      if (!isDuplicateColumnNameError(error)) {
        return false;
      }
    }
  }
  return true;
}

export async function ensureAdditiveColumns(
  db: D1Database,
  tableName: string,
  columns: readonly AdditiveColumnSpec[]
): Promise<boolean> {
  try {
    const info = await db.prepare(`PRAGMA table_info(${tableName})`).all<{ name?: unknown }>();
    const rows = Array.isArray(info.results) ? info.results : [];
    if (rows.length === 0) {
      return false;
    }
    const existingNames = new Set<string>();
    for (const col of rows) {
      if (typeof col.name === 'string') {
        existingNames.add(col.name);
      }
    }
    const missing: AdditiveColumnSpec[] = [];
    for (const col of columns) {
      if (!existingNames.has(col.name)) {
        missing.push(col);
      }
    }
    if (missing.length === 0) {
      return true;
    }
    const statements = missing.map((col) => db.prepare(col.alterSql));
    if (statements.length === 1) {
      return runAlterStatementsIndividually(statements);
    }
    try {
      const batchResults = await db.batch(statements);
      if (
        Array.isArray(batchResults) &&
        batchResults.length === statements.length &&
        batchResults.every((res) => res.success === true)
      ) {
        return true;
      }
    } catch (error) {
      if (!isDuplicateColumnNameError(error)) {
        return false;
      }
    }
    return runAlterStatementsIndividually(statements);
  } catch {
    return false;
  }
}

export async function ensureCachedAdditiveColumns(
  db: D1Database,
  cache: WeakSet<D1Database>,
  tableName: string,
  columns: readonly AdditiveColumnSpec[],
  options?: { readonly onVerified?: (db: D1Database) => void }
): Promise<boolean> {
  if (cache.has(db)) {
    options?.onVerified?.(db);
    return true;
  }
  const verified = await ensureAdditiveColumns(db, tableName, columns);
  if (!verified) {
    return false;
  }
  cache.add(db);
  options?.onVerified?.(db);
  return true;
}
