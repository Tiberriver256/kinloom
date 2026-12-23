import {
  type ArchiveBundle,
  ArchiveBundleSchema,
  type ArchiveRawSnapshot,
  asRevisionId,
  type BuildMode,
  type BundleCache,
  type CachedBundleObject,
  type Clock,
  compileArchive,
  extractCollectionsFromSnapshot,
  type KinloomSiteConfig,
  patchCompiledBundle,
  type RevisionId,
  type RevisionRecord,
  RevisionRecordSchema,
  tryValidateArchiveBundle,
} from '@kinloom/core';
import { matchesIfNoneMatch } from '@kinloom/server';
import type { R2Bucket } from '../types.js';

export const DEFAULT_COMPILED_BUNDLE_KEY = 'compiled/archive.json';
const DELTA_FORMAT_V1 = 'kinloom-delta-v1';
const DEFAULT_DELTA_THRESHOLD_BYTES = 65_536;
const DEFAULT_MAX_DELTA_MUTATIONS = 2_000;
const DEFAULT_MAX_DELTA_BYTES = 2_097_152;
const MAX_R2_STORE_ATTEMPTS = 5;
const UTF8_ENCODER = new TextEncoder();

export interface R2IncrementalPatchBundleCacheOptions {
  bucket: R2Bucket;
  siteConfig: KinloomSiteConfig;
  clock: Clock;
  mode?: BuildMode;
  key?: string;
  deltaThresholdBytes?: number;
  maxDeltaMutations?: number;
  maxDeltaBytes?: number;
}

interface StoredDeltaState {
  readonly baseRevision: RevisionId;
  readonly baseR2Etag: string;
  readonly mutations: readonly RevisionRecord[];
}

interface EncodedBundlePayload {
  readonly chunks: readonly Uint8Array[];
  readonly byteLength: number;
}

interface StoredBundleMemo {
  readonly revision: RevisionId;
  readonly etag: string;
  readonly r2Etag: string;
  readonly generatedAt: string;
  readonly bundle: ArchiveBundle;
  encoded: EncodedBundlePayload | null;
  priorCollectionBlocks: ReadonlyMap<string, SerializedCollectionBlocks> | null;
  readonly deltaState: StoredDeltaState | null;
}

interface DeltaJournalEnvelope {
  readonly format: typeof DELTA_FORMAT_V1;
  readonly base_revision: number;
  readonly base_etag: string;
  readonly mutations: RevisionRecord[];
}

interface SerializedWithBytes {
  readonly json: string;
  readonly bytes: number;
}

const RevisionRecordArraySchema = RevisionRecordSchema.array();

// Last bundle this isolate wrote or replayed, per bucket and key.
// - On reads (`getCached`), trusted only when R2 `head()` confirms the same revision, etag, and generated_at.
// - On writes (`tryApplyMutationsFromMemo`), verified atomically by R2 conditional `put({ onlyIf: { etagMatches } })`.
const MAX_MEMOS_PER_BUCKET = 8;
const storedBundleMemos = new WeakMap<R2Bucket, Map<string, StoredBundleMemo>>();

interface SerializedElementEntry {
  readonly json: string;
  byteLength: number | null;
}

interface CollectionBlock {
  readonly items: readonly unknown[];
  readonly bytes: Uint8Array;
}

interface SerializedCollectionBlocks {
  readonly blocks: readonly CollectionBlock[];
  readonly byteLength: number;
}

interface SerializedCollectionEntry {
  json: string | null;
  bytes: Uint8Array | null;
  blocks: SerializedCollectionBlocks | null;
  byteLength: number | null;
}

const OPEN_BRACE_BYTES = new Uint8Array([0x7b]);
const CLOSE_BRACE_BYTES = new Uint8Array([0x7d]);
const OPEN_BRACKET_BYTES = new Uint8Array([0x5b]);
const CLOSE_BRACKET_BYTES = new Uint8Array([0x5d]);
const COMMA_BYTES = new Uint8Array([0x2c]);
const EMPTY_ARRAY_BYTES = new Uint8Array([0x5b, 0x5d]);
const COLLECTION_BLOCK_SIZE = 64;
const MIN_REUSABLE_BLOCK_SIZE = 16;
const EMPTY_COLLECTION_BLOCKS: SerializedCollectionBlocks = {
  blocks: [],
  byteLength: 2,
};
const keyPrefixBytesCache = new Map<string, Uint8Array>();

// WeakMap caches for copy-on-write per-element and per-collection JSON + UTF-8 block serialization.
// Untouched collections reuse cached JSON/block entries in O(1); mutated arrays reuse
// cached per-element JSON strings and unchanged UTF-8 block chunks without copying.
const elementJsonCache = new WeakMap<object, SerializedElementEntry>();
const collectionJsonCache = new WeakMap<object, SerializedCollectionEntry>();

function getKeyPrefixBytes(key: string): Uint8Array {
  let cached = keyPrefixBytesCache.get(key);
  if (cached === undefined) {
    cached = UTF8_ENCODER.encode(`${JSON.stringify(key)}:`);
    keyPrefixBytesCache.set(key, cached);
  }
  return cached;
}

function getOrCreateCollectionEntry(val: object): SerializedCollectionEntry {
  let entry = collectionJsonCache.get(val);
  if (entry === undefined) {
    entry = { json: null, bytes: null, blocks: null, byteLength: null };
    collectionJsonCache.set(val, entry);
  }
  return entry;
}

function getOrSerializeElement(item: unknown): SerializedElementEntry {
  if (item !== null && typeof item === 'object') {
    let entry = elementJsonCache.get(item);
    if (entry === undefined) {
      entry = {
        json: JSON.stringify(item) ?? 'null',
        byteLength: null,
      };
      elementJsonCache.set(item, entry);
    }
    return entry;
  }
  return {
    json: JSON.stringify(item) ?? 'null',
    byteLength: null,
  };
}

function ensureElementByteLength(entry: SerializedElementEntry): number {
  if (entry.byteLength === null) {
    entry.byteLength = utf8ByteLengthFast(entry.json);
  }
  return entry.byteLength;
}

export function utf8ByteLengthFast(str: string): number {
  const len = str.length;
  let bytes = len;
  for (let i = 0; i < len; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      continue;
    }
    if (code < 0x800) {
      bytes += 1;
    } else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < len &&
      (str.charCodeAt(i + 1) & 0xfc00) === 0xdc00
    ) {
      bytes += 2;
      i += 1;
    } else {
      bytes += 2;
    }
  }
  return bytes;
}

function createBytesStream(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        if (chunk.byteLength > 0) {
          controller.enqueue(chunk);
        }
      }
      controller.close();
    },
  });
}

function serializeCollectionJson(val: object): string {
  const cached = getOrCreateCollectionEntry(val);
  if (cached.json !== null) {
    return cached.json;
  }
  if (Array.isArray(val)) {
    const len = val.length;
    if (len === 0) {
      cached.json = '[]';
      cached.blocks = EMPTY_COLLECTION_BLOCKS;
      cached.byteLength = 2;
      return '[]';
    }
    const parts = new Array<string>(len);
    for (let i = 0; i < len; i += 1) {
      parts[i] = getOrSerializeElement(val[i]).json;
    }
    const json = `[${parts.join(',')}]`;
    cached.json = json;
    return json;
  }
  const json = JSON.stringify(val);
  cached.json = json;
  return json;
}

function serializeCollectionWithBytes(val: object): SerializedWithBytes {
  const cached = getOrCreateCollectionEntry(val);
  if (cached.json !== null) {
    if (cached.byteLength === null) {
      cached.byteLength =
        cached.blocks !== null
          ? cached.blocks.byteLength
          : cached.bytes !== null
            ? cached.bytes.byteLength
            : utf8ByteLengthFast(cached.json);
    }
    return { json: cached.json, bytes: cached.byteLength };
  }
  if (Array.isArray(val)) {
    const len = val.length;
    if (len === 0) {
      cached.json = '[]';
      cached.blocks = EMPTY_COLLECTION_BLOCKS;
      cached.byteLength = 2;
      return { json: '[]', bytes: 2 };
    }
    const parts = new Array<string>(len);
    let byteLength = 2 + (len - 1);
    for (let i = 0; i < len; i += 1) {
      const entry = getOrSerializeElement(val[i]);
      parts[i] = entry.json;
      byteLength += ensureElementByteLength(entry);
    }
    const json = `[${parts.join(',')}]`;
    cached.json = json;
    cached.byteLength = byteLength;
    return { json, bytes: byteLength };
  }
  const json = JSON.stringify(val);
  const byteLength = cached.bytes !== null ? cached.bytes.byteLength : utf8ByteLengthFast(json);
  cached.json = json;
  cached.byteLength = byteLength;
  return { json, bytes: byteLength };
}

function encodeBlockSlice(arr: readonly unknown[], start: number, end: number): CollectionBlock {
  const count = end - start;
  const items = new Array<unknown>(count);
  const parts = new Array<string>(count);
  for (let i = 0; i < count; i += 1) {
    const item = arr[start + i];
    items[i] = item;
    parts[i] = getOrSerializeElement(item).json;
  }
  return {
    items,
    bytes: UTF8_ENCODER.encode(parts.join(',')),
  };
}

function flushDirtyRange(arr: readonly unknown[], start: number, end: number, out: CollectionBlock[]): void {
  for (let pos = start; pos < end; pos += COLLECTION_BLOCK_SIZE) {
    const chunkEnd = Math.min(pos + COLLECTION_BLOCK_SIZE, end);
    out.push(encodeBlockSlice(arr, pos, chunkEnd));
  }
}

function blockMatchesAt(arr: readonly unknown[], offset: number, block: CollectionBlock): boolean {
  const items = block.items;
  const blockLen = items.length;
  if (offset + blockLen > arr.length) {
    return false;
  }
  for (let j = 0; j < blockLen; j += 1) {
    if (arr[offset + j] !== items[j]) {
      return false;
    }
  }
  return true;
}

function computeBlocksByteLength(blocks: readonly CollectionBlock[]): number {
  if (blocks.length === 0) {
    return 2;
  }
  let total = 2 + (blocks.length - 1);
  for (const block of blocks) {
    total += block.bytes.byteLength;
  }
  return total;
}

function buildCollectionBlocks(
  arr: readonly unknown[],
  prior: SerializedCollectionBlocks | null
): SerializedCollectionBlocks {
  const len = arr.length;
  if (len === 0) {
    return EMPTY_COLLECTION_BLOCKS;
  }
  const resultBlocks: CollectionBlock[] = [];
  if (prior === null || prior.blocks.length === 0) {
    flushDirtyRange(arr, 0, len, resultBlocks);
    return {
      blocks: resultBlocks,
      byteLength: computeBlocksByteLength(resultBlocks),
    };
  }

  const priorBlocks = prior.blocks;
  let anchorMap: Map<unknown, number[]> | null = null;
  let nextIdx = 0;
  let priorIdx = 0;
  let dirtyStart = -1;

  while (nextIdx < len) {
    if (priorIdx < priorBlocks.length) {
      const candidate = priorBlocks[priorIdx];
      if (candidate !== undefined) {
        const atEnd = nextIdx + candidate.items.length === len;
        const reusable = candidate.items.length >= MIN_REUSABLE_BLOCK_SIZE || (dirtyStart === -1 && atEnd);
        if (reusable && blockMatchesAt(arr, nextIdx, candidate)) {
          if (dirtyStart !== -1) {
            flushDirtyRange(arr, dirtyStart, nextIdx, resultBlocks);
            dirtyStart = -1;
          }
          resultBlocks.push(candidate);
          nextIdx += candidate.items.length;
          priorIdx += 1;
          continue;
        }
      }
    }

    if (anchorMap === null) {
      anchorMap = new Map();
      for (let b = 0; b < priorBlocks.length; b += 1) {
        const blk = priorBlocks[b];
        if (blk === undefined || blk.items.length < MIN_REUSABLE_BLOCK_SIZE) {
          continue;
        }
        const first = blk.items[0];
        let indices = anchorMap.get(first);
        if (indices === undefined) {
          indices = [b];
          anchorMap.set(first, indices);
        } else {
          indices.push(b);
        }
      }
    }

    const candidates = anchorMap.get(arr[nextIdx]);
    let matchedIdx = -1;
    if (candidates !== undefined) {
      for (const b of candidates) {
        const blk = priorBlocks[b];
        if (blk !== undefined && blockMatchesAt(arr, nextIdx, blk)) {
          matchedIdx = b;
          break;
        }
      }
    }

    if (matchedIdx !== -1) {
      const matched = priorBlocks[matchedIdx];
      if (matched !== undefined) {
        if (dirtyStart !== -1) {
          flushDirtyRange(arr, dirtyStart, nextIdx, resultBlocks);
          dirtyStart = -1;
        }
        resultBlocks.push(matched);
        nextIdx += matched.items.length;
        priorIdx = matchedIdx + 1;
        continue;
      }
    }

    if (dirtyStart === -1) {
      dirtyStart = nextIdx;
    }
    nextIdx += 1;
  }

  if (dirtyStart !== -1) {
    flushDirtyRange(arr, dirtyStart, len, resultBlocks);
  }

  return {
    blocks: resultBlocks,
    byteLength: computeBlocksByteLength(resultBlocks),
  };
}

function serializeCollectionBlocks(
  val: readonly unknown[],
  prior: SerializedCollectionBlocks | null
): SerializedCollectionBlocks {
  const cached = getOrCreateCollectionEntry(val);
  if (cached.blocks !== null) {
    return cached.blocks;
  }
  const built = buildCollectionBlocks(val, prior);
  if (val.length === 0) {
    cached.json = '[]';
  }
  cached.blocks = built;
  cached.byteLength = built.byteLength;
  return built;
}

function serializeNonArrayCollectionBytes(val: object): Uint8Array {
  const cached = getOrCreateCollectionEntry(val);
  if (cached.bytes !== null) {
    return cached.bytes;
  }
  const json = cached.json ?? JSON.stringify(val);
  const out = UTF8_ENCODER.encode(json);
  cached.json = json;
  cached.bytes = out;
  cached.byteLength = out.byteLength;
  return out;
}

function collectPriorCollectionBlocks(
  bundle: ArchiveBundle,
  fallback?: ReadonlyMap<string, SerializedCollectionBlocks> | null
): Map<string, SerializedCollectionBlocks> | null {
  let result: Map<string, SerializedCollectionBlocks> | null = null;
  for (const [k, val] of Object.entries(bundle)) {
    if (k === 'meta' || !Array.isArray(val)) {
      continue;
    }
    const cached = collectionJsonCache.get(val);
    const blocks = cached?.blocks ?? fallback?.get(k) ?? null;
    if (blocks !== null && blocks.blocks.length > 0) {
      if (result === null) {
        result = new Map();
      }
      result.set(k, blocks);
    }
  }
  return result;
}

function encodeArchiveBundleChunks(
  bundle: ArchiveBundle,
  priorCollectionBlocks?: ReadonlyMap<string, SerializedCollectionBlocks> | null
): EncodedBundlePayload {
  const entries = Object.entries(bundle);
  const chunks: Uint8Array[] = [OPEN_BRACE_BYTES];
  let byteLength = 1;
  let hasEntry = false;

  for (const [k, val] of entries) {
    if (val === undefined) {
      continue;
    }
    if (hasEntry) {
      chunks.push(COMMA_BYTES);
      byteLength += 1;
    }
    hasEntry = true;

    const keyPrefix = getKeyPrefixBytes(k);
    chunks.push(keyPrefix);
    byteLength += keyPrefix.byteLength;

    if (k === 'meta') {
      const valBytes = UTF8_ENCODER.encode(JSON.stringify(val));
      chunks.push(valBytes);
      byteLength += valBytes.byteLength;
    } else if (Array.isArray(val)) {
      const serialized = serializeCollectionBlocks(val, priorCollectionBlocks?.get(k) ?? null);
      if (serialized.blocks.length === 0) {
        chunks.push(EMPTY_ARRAY_BYTES);
      } else {
        chunks.push(OPEN_BRACKET_BYTES);
        for (let i = 0; i < serialized.blocks.length; i += 1) {
          const block = serialized.blocks[i];
          if (block === undefined) {
            continue;
          }
          if (i > 0) {
            chunks.push(COMMA_BYTES);
          }
          chunks.push(block.bytes);
        }
        chunks.push(CLOSE_BRACKET_BYTES);
      }
      byteLength += serialized.byteLength;
    } else if (val !== null && typeof val === 'object') {
      const valBytes = serializeNonArrayCollectionBytes(val);
      chunks.push(valBytes);
      byteLength += valBytes.byteLength;
    } else {
      const valBytes = UTF8_ENCODER.encode(JSON.stringify(val));
      chunks.push(valBytes);
      byteLength += valBytes.byteLength;
    }
  }

  chunks.push(CLOSE_BRACE_BYTES);
  byteLength += 1;
  return { chunks, byteLength };
}

export function stringifyArchiveBundleJson(bundle: ArchiveBundle): string {
  const entries = Object.entries(bundle);
  const topParts: string[] = [];

  for (const [k, val] of entries) {
    if (val === undefined) {
      continue;
    }
    let valJson: string;
    if (k === 'meta') {
      valJson = JSON.stringify(val);
    } else if (val !== null && typeof val === 'object') {
      valJson = serializeCollectionJson(val);
    } else {
      valJson = JSON.stringify(val);
    }
    topParts.push(`${JSON.stringify(k)}:${valJson}`);
  }

  return `{${topParts.join(',')}}`;
}

export function stringifyArchiveBundleWithBytes(bundle: ArchiveBundle): SerializedWithBytes {
  const entries = Object.entries(bundle);
  const topParts: string[] = [];
  let totalBytes = 2; // '{' + '}'

  for (const [k, val] of entries) {
    if (val === undefined) {
      continue;
    }
    let valEntry: SerializedWithBytes;
    if (k === 'meta') {
      const json = JSON.stringify(val);
      valEntry = { json, bytes: utf8ByteLengthFast(json) };
    } else if (val !== null && typeof val === 'object') {
      valEntry = serializeCollectionWithBytes(val);
    } else {
      const json = JSON.stringify(val);
      valEntry = { json, bytes: utf8ByteLengthFast(json) };
    }
    const keyPrefix = `${JSON.stringify(k)}:`;
    if (topParts.length > 0) {
      totalBytes += 1; // ','
    }
    totalBytes += utf8ByteLengthFast(keyPrefix) + valEntry.bytes;
    topParts.push(`${keyPrefix}${valEntry.json}`);
  }

  return { json: `{${topParts.join(',')}}`, bytes: totalBytes };
}

export function stringifyArchiveBundleFast(bundle: ArchiveBundle): string {
  return stringifyArchiveBundleJson(bundle);
}

function ensureMemoEncoded(memo: StoredBundleMemo): EncodedBundlePayload {
  if (memo.encoded === null) {
    memo.encoded = encodeArchiveBundleChunks(memo.bundle, memo.priorCollectionBlocks);
    memo.priorCollectionBlocks = null;
  }
  return memo.encoded;
}

/**
 * Coalesces sequential delta journal entries by `(entity_type, entity_id)` so repeated updates
 * to the same entities stay bounded by active mutated entity count while preserving exact replay
 * semantics (`before_json` from the earliest delta against `.base`, `after_json` and `revision_id`
 * from the latest mutation).
 */
export function coalesceDeltaMutations(
  existing: readonly RevisionRecord[],
  incoming: readonly RevisionRecord[]
): RevisionRecord[] {
  if (existing.length === 0 && incoming.length <= 1) {
    return [...incoming];
  }
  const byEntityKey = new Map<string, RevisionRecord>();
  const appendOne = (mut: RevisionRecord): void => {
    const key = `${mut.entity_type}:${mut.entity_id}`;
    const prev = byEntityKey.get(key);
    if (!prev) {
      byEntityKey.set(key, mut);
      return;
    }
    byEntityKey.delete(key);
    if (prev.action === 'create' && mut.after_json === null) {
      return;
    }
    const mergedAction: RevisionRecord['action'] =
      prev.action === 'create' && mut.after_json !== null ? 'create' : mut.action;
    byEntityKey.set(key, {
      ...mut,
      action: mergedAction,
      parent_revision_id: prev.parent_revision_id,
      before_json: prev.before_json,
    });
  };

  let maxRevisionRecord: RevisionRecord | null = null;
  for (const m of existing) {
    if (!maxRevisionRecord || m.revision_id >= maxRevisionRecord.revision_id) {
      maxRevisionRecord = m;
    }
    appendOne(m);
  }
  for (const m of incoming) {
    if (!maxRevisionRecord || m.revision_id >= maxRevisionRecord.revision_id) {
      maxRevisionRecord = m;
    }
    appendOne(m);
  }

  const coalesced = [...byEntityKey.values()];
  const lastCoalesced = coalesced[coalesced.length - 1];
  if (maxRevisionRecord && (!lastCoalesced || lastCoalesced.revision_id < maxRevisionRecord.revision_id)) {
    coalesced.push({
      ...maxRevisionRecord,
      action: 'delete',
      before_json: null,
      after_json: null,
    });
  }
  return coalesced;
}

function parseDeltaJournal(rawText: string): DeltaJournalEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const rec = parsed as Record<string, unknown>;
    if (
      rec['format'] !== DELTA_FORMAT_V1 ||
      typeof rec['base_revision'] !== 'number' ||
      !Number.isSafeInteger(rec['base_revision']) ||
      rec['base_revision'] < 0 ||
      typeof rec['base_etag'] !== 'string' ||
      rec['base_etag'].length === 0 ||
      !Array.isArray(rec['mutations'])
    ) {
      return null;
    }
    const validatedMutations = RevisionRecordArraySchema.safeParse(rec['mutations']);
    if (!validatedMutations.success) {
      return null;
    }
    return {
      format: DELTA_FORMAT_V1,
      base_revision: rec['base_revision'],
      base_etag: rec['base_etag'],
      mutations: validatedMutations.data,
    };
  } catch {
    return null;
  }
}

function parseArchiveBundleText(rawText: string): ArchiveBundle | null {
  try {
    const raw: unknown = JSON.parse(rawText);
    const fast = tryValidateArchiveBundle(raw);
    if (fast !== null) {
      return fast;
    }
    const parsed = ArchiveBundleSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function parseRevisionMetadata(raw: string | undefined): RevisionId | null {
  if (!raw || !/^\d+$/.test(raw)) {
    return null;
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 0) {
    return null;
  }
  return asRevisionId(num);
}

// v3: appendResidenceSpansForPerson emits standalone multi-year interval residence spans and accurate closing end_year values.
const BUNDLE_COMPILER_EPOCH = 'v3';

/**
 * Deterministic 8-char hex fingerprint of siteConfig + compiler epoch (and optional build mode)
 * so any deploy that changes kinloom.config.yaml, ARCHIVE_MODE, or bundle compiler output (such
 * as v3 interval residence spans) automatically invalidates both the R2 bundle cache and browser
 * HTTP 304 ETag caches.
 */
export function computeSiteConfigHash(siteConfig: KinloomSiteConfig, mode?: BuildMode): string {
  const input =
    mode !== undefined
      ? `${BUNDLE_COMPILER_EPOCH}:${mode}:${JSON.stringify(siteConfig)}`
      : `${BUNDLE_COMPILER_EPOCH}:${JSON.stringify(siteConfig)}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Cloudflare R2 BundleCache that applies O(affected_people) incremental patches on writes,
 * persists compact CAS-guarded coalesced delta journals for large archives (avoiding multi-megabyte R2
 * snapshot rewrites on every mutation), and falls back to full compileArchive on cold misses.
 */
export class R2IncrementalPatchBundleCache implements BundleCache {
  readonly adapterKind = 'r2';
  private readonly bucket: R2Bucket;
  private readonly siteConfig: KinloomSiteConfig;
  private readonly clock: Clock;
  private readonly mode: BuildMode;
  private readonly key: string;
  private readonly baseKey: string;
  private readonly configHash: string;
  private readonly deltaThresholdBytes: number;
  private readonly maxDeltaMutations: number;
  private readonly maxDeltaBytes: number;
  public rebuildCount = 0;
  public incrementalPatchCount = 0;

  constructor(options: R2IncrementalPatchBundleCacheOptions) {
    this.bucket = options.bucket;
    this.siteConfig = options.siteConfig;
    this.clock = options.clock;
    this.mode = options.mode ?? 'private';
    this.key = options.key ?? DEFAULT_COMPILED_BUNDLE_KEY;
    this.baseKey = `${this.key}.base`;
    this.configHash = computeSiteConfigHash(options.siteConfig, this.mode);
    this.deltaThresholdBytes = options.deltaThresholdBytes ?? DEFAULT_DELTA_THRESHOLD_BYTES;
    this.maxDeltaMutations = options.maxDeltaMutations ?? DEFAULT_MAX_DELTA_MUTATIONS;
    this.maxDeltaBytes = options.maxDeltaBytes ?? DEFAULT_MAX_DELTA_BYTES;
  }

  private get memoKey(): string {
    return `${this.mode}:${this.configHash}:${this.key}`;
  }

  private matchesCacheMetadata(customMetadata: Record<string, string> | undefined): boolean {
    return (
      customMetadata?.['config_hash'] === this.configHash && customMetadata?.['build_mode'] === this.mode
    );
  }

  private saveMemo(memo: StoredBundleMemo): void {
    let memos = storedBundleMemos.get(this.bucket);
    if (!memos) {
      memos = new Map();
      storedBundleMemos.set(this.bucket, memos);
    }
    if (!memos.has(this.memoKey) && memos.size >= MAX_MEMOS_PER_BUCKET) {
      const oldestKey = memos.keys().next().value;
      if (oldestKey !== undefined) {
        memos.delete(oldestKey);
      }
    }
    memos.set(this.memoKey, memo);
  }

  hasWarmMemo(): boolean {
    return storedBundleMemos.get(this.bucket)?.has(this.memoKey) === true;
  }

  getCachedFromMemo(
    ifNoneMatch: string | null,
    expectedRevisionId: RevisionId
  ):
    | { status: 'not_modified'; etag: string }
    | { status: 'hit'; object: CachedBundleObject }
    | { status: 'miss' } {
    const memo = storedBundleMemos.get(this.bucket)?.get(this.memoKey);
    if (!memo || memo.revision !== expectedRevisionId) {
      return { status: 'miss' };
    }
    if (ifNoneMatch && matchesIfNoneMatch(ifNoneMatch, memo.etag)) {
      return { status: 'not_modified', etag: memo.etag };
    }
    const encoded = ensureMemoEncoded(memo);
    return {
      status: 'hit',
      object: {
        etag: memo.etag,
        revision_id: memo.revision,
        body: createBytesStream(encoded.chunks),
        byteLength: encoded.byteLength,
        generated_at: memo.generatedAt,
        parsedBundle: memo.bundle,
      },
    };
  }

  async getCached(
    ifNoneMatch: string | null
  ): Promise<
    | { status: 'not_modified'; etag: string }
    | { status: 'hit'; object: CachedBundleObject }
    | { status: 'miss' }
  > {
    const memo = storedBundleMemos.get(this.bucket)?.get(this.memoKey);
    if (ifNoneMatch || memo) {
      const headObj = await this.bucket.head(this.key);
      if (!headObj) {
        storedBundleMemos.get(this.bucket)?.delete(this.memoKey);
        return { status: 'miss' };
      }
      const headRev = parseRevisionMetadata(headObj.customMetadata?.['revision']);
      if (headRev === null || !this.matchesCacheMetadata(headObj.customMetadata)) {
        return { status: 'miss' };
      }
      const headEtag = headObj.customMetadata?.['etag'] ?? `"r${headRev}-${this.configHash}"`;
      if (ifNoneMatch && matchesIfNoneMatch(ifNoneMatch, headEtag)) {
        return { status: 'not_modified', etag: headEtag };
      }
      if (
        memo &&
        headRev === memo.revision &&
        headEtag === memo.etag &&
        headObj.customMetadata?.['generated_at'] === memo.generatedAt
      ) {
        const encoded = ensureMemoEncoded(memo);
        return {
          status: 'hit',
          object: {
            etag: memo.etag,
            revision_id: memo.revision,
            body: createBytesStream(encoded.chunks),
            byteLength: encoded.byteLength,
            generated_at: memo.generatedAt,
            parsedBundle: memo.bundle,
          },
        };
      }
    }

    const obj = await this.bucket.get(this.key);
    if (!obj) {
      return { status: 'miss' };
    }

    const revId = parseRevisionMetadata(obj.customMetadata?.['revision']);
    if (revId === null || !this.matchesCacheMetadata(obj.customMetadata)) {
      await obj.body.cancel().catch(() => undefined);
      return { status: 'miss' };
    }

    const etag = obj.customMetadata?.['etag'] ?? `"r${revId}-${this.configHash}"`;
    if (ifNoneMatch && matchesIfNoneMatch(ifNoneMatch, etag)) {
      await obj.body.cancel().catch(() => undefined);
      return { status: 'not_modified', etag };
    }

    const generatedAt = obj.customMetadata?.['generated_at'] ?? obj.uploaded.toISOString();

    if (obj.customMetadata?.['format'] === DELTA_FORMAT_V1) {
      const [deltaText, baseObj] = await Promise.all([obj.text(), this.bucket.get(this.baseKey)]);
      if (!baseObj || !this.matchesCacheMetadata(baseObj.customMetadata)) {
        if (baseObj) {
          await baseObj.body.cancel().catch(() => undefined);
        }
        return { status: 'miss' };
      }
      const delta = parseDeltaJournal(deltaText);
      if (!delta || delta.base_etag !== baseObj.etag) {
        await baseObj.body.cancel().catch(() => undefined);
        return { status: 'miss' };
      }
      const baseText = await baseObj.text();
      const baseBundle = parseArchiveBundleText(baseText);
      if (!baseBundle || baseBundle.meta.build_mode !== this.mode) {
        return { status: 'miss' };
      }

      const replayed =
        delta.mutations.length > 0
          ? patchCompiledBundle(baseBundle, delta.mutations, this.siteConfig, this.mode, {
              generatedAt,
            })
          : baseBundle;

      const coldMemo: StoredBundleMemo = {
        revision: revId,
        etag,
        r2Etag: obj.etag,
        generatedAt,
        bundle: replayed,
        encoded: null,
        priorCollectionBlocks: null,
        deltaState: {
          baseRevision: asRevisionId(delta.base_revision),
          baseR2Etag: baseObj.etag,
          mutations: delta.mutations,
        },
      };
      this.saveMemo(coldMemo);
      const encoded = ensureMemoEncoded(coldMemo);

      return {
        status: 'hit',
        object: {
          etag,
          revision_id: revId,
          body: createBytesStream(encoded.chunks),
          byteLength: encoded.byteLength,
          generated_at: generatedAt,
          parsedBundle: replayed,
        },
      };
    }

    return {
      status: 'hit',
      object: {
        etag,
        revision_id: revId,
        body: obj.body,
        byteLength: obj.size,
        generated_at: generatedAt,
      },
    };
  }

  async tryApplyMutationsFromMemo(mutations: readonly RevisionRecord[]): Promise<CachedBundleObject | null> {
    const [firstMutation] = mutations;
    if (!firstMutation) {
      return null;
    }
    const priorMemo = storedBundleMemos.get(this.bucket)?.get(this.memoKey);
    if (!priorMemo?.r2Etag || priorMemo.revision !== firstMutation.revision_id - 1) {
      return null;
    }

    const generatedAt = this.clock.nowIso();
    const patched = patchCompiledBundle(priorMemo.bundle, mutations, this.siteConfig, this.mode, {
      generatedAt,
    });
    let maxRev = priorMemo.bundle.meta.max_revision_id ?? 0;
    for (const mut of mutations) {
      if (mut.revision_id > maxRev) {
        maxRev = mut.revision_id;
      }
    }
    const headRevisionId = asRevisionId(maxRev);
    const etag = `"r${headRevisionId}-${this.configHash}"`;

    if (priorMemo.deltaState !== null) {
      const nextMutations = coalesceDeltaMutations(priorMemo.deltaState.mutations, mutations);
      if (nextMutations.length <= this.maxDeltaMutations) {
        const deltaPayload: DeltaJournalEnvelope = {
          format: DELTA_FORMAT_V1,
          base_revision: priorMemo.deltaState.baseRevision,
          base_etag: priorMemo.deltaState.baseR2Etag,
          mutations: nextMutations,
        };
        const deltaBody = JSON.stringify(deltaPayload);
        if (deltaBody.length <= this.maxDeltaBytes) {
          const putResult = await this.bucket.put(this.key, deltaBody, {
            onlyIf: { etagMatches: priorMemo.r2Etag },
            httpMetadata: {
              contentType: 'application/json; charset=utf-8',
            },
            customMetadata: {
              revision: String(headRevisionId),
              config_hash: this.configHash,
              build_mode: this.mode,
              etag,
              generated_at: generatedAt,
              format: DELTA_FORMAT_V1,
              base_revision: String(priorMemo.deltaState.baseRevision),
            },
          });

          if (putResult === null) {
            storedBundleMemos.get(this.bucket)?.delete(this.memoKey);
            return null;
          }

          this.incrementalPatchCount += 1;
          this.saveMemo({
            revision: headRevisionId,
            etag,
            r2Etag: putResult.etag,
            generatedAt,
            bundle: patched,
            encoded: null,
            priorCollectionBlocks: collectPriorCollectionBlocks(
              priorMemo.bundle,
              priorMemo.priorCollectionBlocks
            ),
            deltaState: {
              baseRevision: priorMemo.deltaState.baseRevision,
              baseR2Etag: priorMemo.deltaState.baseR2Etag,
              mutations: nextMutations,
            },
          });

          return {
            etag,
            revision_id: headRevisionId,
            body: '',
            byteLength: 0,
            generated_at: generatedAt,
            parsedBundle: patched,
          };
        }
      }

      // Delta journal reached compaction cap -> compact full snapshot into .base and reset journal.
      this.incrementalPatchCount += 1;
      return this.storeBundle(patched, headRevisionId, generatedAt);
    }

    const computed = stringifyArchiveBundleWithBytes(patched);
    if (computed.bytes >= this.deltaThresholdBytes) {
      this.incrementalPatchCount += 1;
      return this.storeBundle(patched, headRevisionId, generatedAt, computed.json, computed.bytes);
    }

    const putResult = await this.bucket.put(this.key, computed.json, {
      onlyIf: { etagMatches: priorMemo.r2Etag },
      httpMetadata: {
        contentType: 'application/json; charset=utf-8',
      },
      customMetadata: {
        revision: String(headRevisionId),
        config_hash: this.configHash,
        build_mode: this.mode,
        etag,
        generated_at: generatedAt,
      },
    });

    if (putResult === null) {
      storedBundleMemos.get(this.bucket)?.delete(this.memoKey);
      return null;
    }

    this.incrementalPatchCount += 1;
    this.saveMemo({
      revision: headRevisionId,
      etag,
      r2Etag: putResult.etag,
      generatedAt,
      bundle: patched,
      encoded: null,
      priorCollectionBlocks: collectPriorCollectionBlocks(priorMemo.bundle, priorMemo.priorCollectionBlocks),
      deltaState: null,
    });

    return {
      etag,
      revision_id: headRevisionId,
      body: computed.json,
      byteLength: putResult.size,
      generated_at: generatedAt,
      parsedBundle: patched,
    };
  }

  async applyMutationsAndStore(
    previous: ArchiveBundle,
    mutations: readonly RevisionRecord[]
  ): Promise<CachedBundleObject> {
    const generatedAt = this.clock.nowIso();
    const patched = patchCompiledBundle(previous, mutations, this.siteConfig, this.mode, {
      generatedAt,
    });
    let maxRev = previous.meta.max_revision_id ?? 0;
    for (const mutation of mutations) {
      if (mutation.revision_id > maxRev) {
        maxRev = mutation.revision_id;
      }
    }
    this.incrementalPatchCount += 1;
    return this.storeBundle(patched, asRevisionId(maxRev), generatedAt);
  }

  async rebuildAndStore(snapshot: ArchiveRawSnapshot): Promise<CachedBundleObject> {
    const collections = extractCollectionsFromSnapshot(snapshot);
    const generatedAt = this.clock.nowIso();
    const { bundle } = compileArchive({
      ...collections,
      siteConfig: this.siteConfig,
      mode: this.mode,
      generatedAt,
      maxRevisionId: snapshot.head_revision_id,
    });
    this.rebuildCount += 1;
    return this.storeBundle(bundle, snapshot.head_revision_id, generatedAt);
  }

  private async storeBundle(
    bundle: ArchiveBundle,
    headRevisionId: RevisionId,
    generatedAt: string,
    preSerialized?: string,
    preByteLength?: number
  ): Promise<CachedBundleObject> {
    let serialized: string;
    let byteLength: number;
    if (preSerialized !== undefined && preByteLength !== undefined) {
      serialized = preSerialized;
      byteLength = preByteLength;
    } else {
      const computed = stringifyArchiveBundleWithBytes(bundle);
      serialized = computed.json;
      byteLength = computed.bytes;
    }

    const etag = `"r${headRevisionId}-${this.configHash}"`;
    const priorMemo = storedBundleMemos.get(this.bucket)?.get(this.memoKey);

    // Check R2 head before writing .base so a stale isolate losing a race never clobbers an active fresher .base.
    let initialHead = await this.bucket.head(this.key);
    let initialHeadVanished = false;
    if (initialHead) {
      const existingRev = parseRevisionMetadata(initialHead.customMetadata?.['revision']);
      const sameCacheScope = this.matchesCacheMetadata(initialHead.customMetadata);
      if (sameCacheScope && existingRev !== null && existingRev > headRevisionId) {
        const fresher = await this.getCached(null);
        if (fresher.status === 'hit') {
          return fresher.object;
        }
        initialHead = null;
        initialHeadVanished = true;
      }
    }

    let deltaBasePutEtag: string | null = null;
    let payloadToPut = serialized;
    let customMetadata: Record<string, string> = {
      revision: String(headRevisionId),
      config_hash: this.configHash,
      build_mode: this.mode,
      etag,
      generated_at: generatedAt,
    };

    if (byteLength >= this.deltaThresholdBytes) {
      const existingBase = await this.bucket.head(this.baseKey);
      if (existingBase) {
        const existingBaseRev = parseRevisionMetadata(existingBase.customMetadata?.['revision']);
        const sameBaseScope = this.matchesCacheMetadata(existingBase.customMetadata);
        if (sameBaseScope && existingBaseRev !== null && existingBaseRev > headRevisionId) {
          const fresher = await this.getCached(null);
          if (fresher.status === 'hit' && fresher.object.revision_id >= headRevisionId) {
            return fresher.object;
          }
        }
      }
      const basePut = await this.bucket.put(this.baseKey, serialized, {
        onlyIf: existingBase ? { etagMatches: existingBase.etag } : { etagDoesNotMatch: '*' },
        httpMetadata: {
          contentType: 'application/json; charset=utf-8',
        },
        customMetadata: {
          revision: String(headRevisionId),
          config_hash: this.configHash,
          build_mode: this.mode,
        },
      });
      if (basePut !== null) {
        deltaBasePutEtag = basePut.etag;
        const initDelta: DeltaJournalEnvelope = {
          format: DELTA_FORMAT_V1,
          base_revision: headRevisionId,
          base_etag: basePut.etag,
          mutations: [],
        };
        payloadToPut = JSON.stringify(initDelta);
        customMetadata = {
          ...customMetadata,
          format: DELTA_FORMAT_V1,
          base_revision: String(headRevisionId),
        };
      } else {
        const fresher = await this.getCached(null);
        if (fresher.status === 'hit' && fresher.object.revision_id >= headRevisionId) {
          return fresher.object;
        }
      }
    }

    for (let attempt = 0; attempt < MAX_R2_STORE_ATTEMPTS; attempt += 1) {
      let matchR2Etag: string | null = null;
      if (attempt === 0 && initialHead !== null) {
        matchR2Etag = initialHead.etag;
      } else if (attempt === 0 && priorMemo && priorMemo.revision < headRevisionId && priorMemo.r2Etag) {
        matchR2Etag = priorMemo.r2Etag;
      } else if (attempt > 0 || initialHeadVanished) {
        const existingHead = await this.bucket.head(this.key);
        if (existingHead) {
          const existingRev = parseRevisionMetadata(existingHead.customMetadata?.['revision']);
          const sameCacheScope = this.matchesCacheMetadata(existingHead.customMetadata);
          if (sameCacheScope && existingRev !== null && existingRev > headRevisionId) {
            const fresher = await this.getCached(null);
            if (fresher.status === 'hit') {
              return fresher.object;
            }
            continue;
          }
          matchR2Etag = existingHead.etag;
        }
      }

      const putResult = await this.bucket.put(this.key, payloadToPut, {
        onlyIf: matchR2Etag !== null ? { etagMatches: matchR2Etag } : { etagDoesNotMatch: '*' },
        httpMetadata: {
          contentType: 'application/json; charset=utf-8',
        },
        customMetadata,
      });

      if (putResult !== null) {
        this.saveMemo({
          revision: headRevisionId,
          etag,
          r2Etag: putResult.etag,
          generatedAt,
          bundle,
          encoded: null,
          priorCollectionBlocks: priorMemo
            ? collectPriorCollectionBlocks(priorMemo.bundle, priorMemo.priorCollectionBlocks)
            : null,
          deltaState:
            deltaBasePutEtag !== null
              ? {
                  baseRevision: headRevisionId,
                  baseR2Etag: deltaBasePutEtag,
                  mutations: [],
                }
              : null,
        });

        return {
          etag,
          revision_id: headRevisionId,
          body: serialized,
          byteLength,
          generated_at: generatedAt,
          parsedBundle: bundle,
        };
      }
    }

    const latest = await this.getCached(null);
    if (latest.status === 'hit' && latest.object.revision_id >= headRevisionId) {
      return latest.object;
    }

    return {
      etag,
      revision_id: headRevisionId,
      body: serialized,
      byteLength,
      generated_at: generatedAt,
      parsedBundle: bundle,
    };
  }
}
