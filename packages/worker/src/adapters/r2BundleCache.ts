import {
  type ArchiveBundle,
  ArchiveBundleSchema,
  type ArchiveRawSnapshot,
  asRevisionId,
  type BuildMode,
  type BundleCache,
  type CachedBundleMetadata,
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
const UTF8_DECODER = new TextDecoder();

interface BundleEdgeCacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

function resolveBundleEdgeCache(): BundleEdgeCacheLike | null {
  const cachesObj: unknown = Reflect.get(globalThis, 'caches');
  if (typeof cachesObj !== 'object' || cachesObj === null) {
    return null;
  }
  const defaultCache: unknown = Reflect.get(cachesObj, 'default');
  if (typeof defaultCache !== 'object' || defaultCache === null) {
    return null;
  }
  if (
    typeof Reflect.get(defaultCache, 'match') === 'function' &&
    typeof Reflect.get(defaultCache, 'put') === 'function'
  ) {
    return defaultCache as BundleEdgeCacheLike;
  }
  return null;
}

function buildBundleEdgeCacheRequest(
  mode: BuildMode,
  configHash: string,
  revId: RevisionId,
  generatedAt: string
): Request {
  return new Request(
    `https://bundle-cache.kinloom.internal/${mode}/${encodeURIComponent(configHash)}/r${revId}/${encodeURIComponent(generatedAt)}`,
    { method: 'GET' }
  );
}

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

interface CollectionBlock {
  readonly items: readonly unknown[];
  readonly bytes: Uint8Array;
}

interface SerializedCollectionBlocks {
  readonly blocks: readonly CollectionBlock[];
  readonly byteLength: number;
}

interface SerializedCollectionEntry {
  bytes: Uint8Array | null;
  blocks: SerializedCollectionBlocks | null;
}

const OPEN_BRACE_BYTES = new Uint8Array([0x7b]);
const CLOSE_BRACE_BYTES = new Uint8Array([0x7d]);
const OPEN_BRACKET_BYTES = new Uint8Array([0x5b]);
const CLOSE_BRACKET_BYTES = new Uint8Array([0x5d]);
const COMMA_BYTES = new Uint8Array([0x2c]);
const EMPTY_ARRAY_BYTES = new Uint8Array([0x5b, 0x5d]);
const COLLECTION_BLOCK_SIZE = 64;
const MIN_REUSABLE_BLOCK_SIZE = 8;
const EMPTY_COLLECTION_BLOCKS: SerializedCollectionBlocks = {
  blocks: [],
  byteLength: 2,
};
const keyPrefixBytesCache = new Map<string, Uint8Array>();

// WeakMap cache for copy-on-write per-collection UTF-8 blocks (arrays) or UTF-8 bytes (objects).
// Untouched collections reuse cached UTF-8 entries in O(1); mutated arrays reuse unchanged
// 64-item UTF-8 block chunks without retaining redundant per-element or monolithic UTF-16 strings.
const collectionBytesCache = new WeakMap<object, SerializedCollectionEntry>();

function getKeyPrefixBytes(key: string): Uint8Array {
  let cached = keyPrefixBytesCache.get(key);
  if (cached === undefined) {
    cached = UTF8_ENCODER.encode(`${JSON.stringify(key)}:`);
    keyPrefixBytesCache.set(key, cached);
  }
  return cached;
}

function getOrCreateCollectionEntry(val: object): SerializedCollectionEntry {
  let entry = collectionBytesCache.get(val);
  if (entry === undefined) {
    entry = { bytes: null, blocks: null };
    collectionBytesCache.set(val, entry);
  }
  return entry;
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
  let idx = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      while (idx < chunks.length) {
        const chunk = chunks[idx];
        idx += 1;
        if (chunk && chunk.byteLength > 0) {
          controller.enqueue(chunk);
          return;
        }
      }
      controller.close();
    },
  });
}

function concatEncodedChunks(encoded: EncodedBundlePayload): Uint8Array {
  const out = new Uint8Array(encoded.byteLength);
  let offset = 0;
  for (const chunk of encoded.chunks) {
    if (chunk.byteLength > 0) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }
  return out;
}

function createR2UploadBody(encoded: EncodedBundlePayload): ReadableStream<Uint8Array> | Uint8Array {
  const flsCtor = Reflect.get(globalThis, 'FixedLengthStream') as
    | (new (
        expectedLength: number
      ) => TransformStream<Uint8Array, Uint8Array>)
    | undefined;
  if (typeof flsCtor === 'function') {
    const fls = new flsCtor(encoded.byteLength);
    const writer = fls.writable.getWriter();
    void (async () => {
      try {
        for (const chunk of encoded.chunks) {
          if (chunk.byteLength > 0) {
            await writer.write(chunk);
          }
        }
        await writer.close();
      } catch (err) {
        await writer.abort(err).catch(() => undefined);
      }
    })();
    return fls.readable;
  }
  return concatEncodedChunks(encoded);
}

function encodeBlockSlice(arr: readonly unknown[], start: number, end: number): CollectionBlock {
  const items = arr.slice(start, end);
  const fullBytes = UTF8_ENCODER.encode(JSON.stringify(items));
  return {
    items,
    bytes: fullBytes.subarray(1, fullBytes.byteLength - 1),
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
  cached.blocks = built;
  return built;
}

function serializeNonArrayCollectionBytes(val: object): Uint8Array {
  const cached = getOrCreateCollectionEntry(val);
  if (cached.bytes !== null) {
    return cached.bytes;
  }
  const out = UTF8_ENCODER.encode(JSON.stringify(val));
  cached.bytes = out;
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
    const cached = collectionBytesCache.get(val);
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
  return JSON.stringify(bundle);
}

export function stringifyArchiveBundleWithBytes(bundle: ArchiveBundle): SerializedWithBytes {
  const json = JSON.stringify(bundle);
  return { json, bytes: utf8ByteLengthFast(json) };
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

const MAX_META_PREFIX_BYTES = 8_192;

function extractMetaBuildModeFromPrefix(prefix: string): string | null | 'incomplete' {
  const metaKeyIdx = prefix.indexOf('"meta"');
  if (metaKeyIdx === -1) {
    return 'incomplete';
  }
  const openBrace = prefix.indexOf('{', metaKeyIdx + 6);
  if (openBrace === -1) {
    return 'incomplete';
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  let closeBrace = -1;
  for (let i = openBrace; i < prefix.length; i += 1) {
    const ch = prefix.charCodeAt(i);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === 92) {
        escaped = true;
      } else if (ch === 34) {
        inString = false;
      }
      continue;
    }
    if (ch === 34) {
      inString = true;
    } else if (ch === 123) {
      depth += 1;
    } else if (ch === 125) {
      depth -= 1;
      if (depth === 0) {
        closeBrace = i;
        break;
      }
    }
  }
  if (closeBrace === -1) {
    return 'incomplete';
  }
  try {
    const parsed: unknown = JSON.parse(prefix.slice(openBrace, closeBrace + 1));
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as { build_mode?: unknown }).build_mode === 'string'
    ) {
      return (parsed as { build_mode: string }).build_mode;
    }
    return null;
  } catch {
    return null;
  }
}

async function verifyStreamedBaseBuildMode(
  body: ReadableStream<Uint8Array>,
  expectedMode: 'private' | 'public'
): Promise<ReadableStream<Uint8Array> | null> {
  const reader = body.getReader();
  const buffered: Uint8Array[] = [];
  const decoder = new TextDecoder();
  let prefix = '';
  let totalRead = 0;
  let verifiedMode: string | null = null;
  let streamEnded = false;

  try {
    while (totalRead < MAX_META_PREFIX_BYTES) {
      const { value, done } = await reader.read();
      if (done) {
        streamEnded = true;
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      buffered.push(value);
      const remaining = MAX_META_PREFIX_BYTES - totalRead;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      prefix += decoder.decode(slice, { stream: true });
      totalRead += slice.byteLength;

      const status = extractMetaBuildModeFromPrefix(prefix);
      if (status !== 'incomplete') {
        verifiedMode = status;
        break;
      }
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  }

  if (verifiedMode !== expectedMode) {
    if (!streamEnded) {
      await reader.cancel().catch(() => undefined);
    }
    return null;
  }

  let bufferedIdx = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (bufferedIdx < buffered.length) {
        const chunk = buffered[bufferedIdx];
        bufferedIdx += 1;
        if (chunk) {
          controller.enqueue(chunk);
        }
        if (bufferedIdx === buffered.length && streamEnded) {
          controller.close();
        }
        return;
      }
      if (streamEnded) {
        controller.close();
        return;
      }
      const { value, done } = await reader.read();
      if (done) {
        streamEnded = true;
        controller.close();
        return;
      }
      if (value) {
        controller.enqueue(value);
      }
    },
    async cancel(reason) {
      if (!streamEnded) {
        streamEnded = true;
        await reader.cancel(reason).catch(() => undefined);
      }
    },
  });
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

  /**
   * Metadata-only R2 cache check backed by `bucket.head(this.key)`.
   * Never downloads, parses, replays, or encodes the compiled bundle payload.
   */
  async headCached(): Promise<{ status: 'hit'; metadata: CachedBundleMetadata } | { status: 'miss' }> {
    const headObj = await this.bucket.head(this.key);
    if (!headObj) {
      return { status: 'miss' };
    }
    const headRev = parseRevisionMetadata(headObj.customMetadata?.['revision']);
    if (headRev === null || !this.matchesCacheMetadata(headObj.customMetadata)) {
      return { status: 'miss' };
    }
    const etag = headObj.customMetadata?.['etag'] ?? `"r${headRev}-${this.configHash}"`;
    const generatedAt = headObj.customMetadata?.['generated_at'] ?? headObj.uploaded.toISOString();
    return {
      status: 'hit',
      metadata: {
        etag,
        revision_id: headRev,
        byteLength: headObj.size,
        generated_at: generatedAt,
      },
    };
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
      const edgeCache = resolveBundleEdgeCache();
      if (edgeCache) {
        const edgeReq = buildBundleEdgeCacheRequest(this.mode, this.configHash, revId, generatedAt);
        const edgeHit = await edgeCache.match(edgeReq).catch(() => undefined);
        if (edgeHit?.body) {
          await obj.body.cancel().catch(() => undefined);
          const contentLen = Number(edgeHit.headers.get('content-length') ?? '0');
          return {
            status: 'hit',
            object: {
              etag,
              revision_id: revId,
              body: edgeHit.body,
              byteLength: Number.isFinite(contentLen) && contentLen > 0 ? contentLen : 0,
              generated_at: generatedAt,
            },
          };
        }
      }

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
      if (delta.mutations.length === 0) {
        const verifiedBody = await verifyStreamedBaseBuildMode(baseObj.body, this.mode);
        if (!verifiedBody) {
          return { status: 'miss' };
        }
        return {
          status: 'hit',
          object: {
            etag,
            revision_id: revId,
            body: verifiedBody,
            byteLength: baseObj.size,
            generated_at: generatedAt,
          },
        };
      }
      let baseText: string | null = await baseObj.text();
      const baseBundle = parseArchiveBundleText(baseText);
      baseText = null;
      if (!baseBundle || baseBundle.meta.build_mode !== this.mode) {
        return { status: 'miss' };
      }

      const replayed = patchCompiledBundle(baseBundle, delta.mutations, this.siteConfig, this.mode, {
        generatedAt,
      });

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

      if (edgeCache) {
        const edgeReq = buildBundleEdgeCacheRequest(this.mode, this.configHash, revId, generatedAt);
        void edgeCache
          .put(
            edgeReq,
            new Response(createBytesStream(encoded.chunks), {
              status: 200,
              headers: {
                'content-type': 'application/json; charset=utf-8',
                'content-length': String(encoded.byteLength),
                'cache-control': 'public, max-age=31536000, immutable',
              },
            })
          )
          .catch(() => undefined);
      }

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

  private async tryAppendColdDeltaJournal(
    mutations: readonly RevisionRecord[],
    firstMutation: RevisionRecord
  ): Promise<CachedBundleObject | null> {
    const obj = await this.bucket.get(this.key);
    if (!obj) {
      return null;
    }
    const revId = parseRevisionMetadata(obj.customMetadata?.['revision']);
    if (
      revId === null ||
      revId !== firstMutation.revision_id - 1 ||
      !this.matchesCacheMetadata(obj.customMetadata) ||
      obj.customMetadata?.['format'] !== DELTA_FORMAT_V1
    ) {
      await obj.body.cancel().catch(() => undefined);
      return null;
    }

    const delta = parseDeltaJournal(await obj.text());
    if (!delta) {
      return null;
    }

    const nextMutations = coalesceDeltaMutations(delta.mutations, mutations);
    if (nextMutations.length > this.maxDeltaMutations) {
      return null;
    }

    const deltaPayload: DeltaJournalEnvelope = {
      format: DELTA_FORMAT_V1,
      base_revision: delta.base_revision,
      base_etag: delta.base_etag,
      mutations: nextMutations,
    };
    const deltaBytes = UTF8_ENCODER.encode(JSON.stringify(deltaPayload));
    if (deltaBytes.byteLength > this.maxDeltaBytes) {
      return null;
    }

    let maxRev = revId as number;
    for (const mut of mutations) {
      if (mut.revision_id > maxRev) {
        maxRev = mut.revision_id;
      }
    }
    const headRevisionId = asRevisionId(maxRev);
    const etag = `"r${headRevisionId}-${this.configHash}"`;
    const generatedAt = this.clock.nowIso();

    const putResult = await this.bucket.put(this.key, deltaBytes, {
      onlyIf: { etagMatches: obj.etag },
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
        base_revision: String(delta.base_revision),
        base_etag: delta.base_etag,
        delta_count: String(nextMutations.length),
      },
    });

    if (putResult === null) {
      return null;
    }

    this.incrementalPatchCount += 1;
    return {
      etag,
      revision_id: headRevisionId,
      body: '',
      byteLength: 0,
      generated_at: generatedAt,
    };
  }

  async tryApplyMutationsFromMemo(mutations: readonly RevisionRecord[]): Promise<CachedBundleObject | null> {
    const [firstMutation] = mutations;
    if (!firstMutation) {
      return null;
    }
    const priorMemo = storedBundleMemos.get(this.bucket)?.get(this.memoKey);
    if (!priorMemo) {
      return this.tryAppendColdDeltaJournal(mutations, firstMutation);
    }
    if (!priorMemo.r2Etag || priorMemo.revision !== firstMutation.revision_id - 1) {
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
        const deltaBytes = UTF8_ENCODER.encode(JSON.stringify(deltaPayload));
        if (deltaBytes.byteLength <= this.maxDeltaBytes) {
          const putResult = await this.bucket.put(this.key, deltaBytes, {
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
              base_etag: priorMemo.deltaState.baseR2Etag,
              delta_count: String(nextMutations.length),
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

    const priorBlocks = collectPriorCollectionBlocks(priorMemo.bundle, priorMemo.priorCollectionBlocks);
    const encoded = encodeArchiveBundleChunks(patched, priorBlocks);
    if (encoded.byteLength >= this.deltaThresholdBytes) {
      this.incrementalPatchCount += 1;
      return this.storeBundle(patched, headRevisionId, generatedAt, encoded);
    }

    const flatBytes = concatEncodedChunks(encoded);
    const putResult = await this.bucket.put(this.key, flatBytes, {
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
      encoded,
      priorCollectionBlocks: null,
      deltaState: null,
    });

    return {
      etag,
      revision_id: headRevisionId,
      body: UTF8_DECODER.decode(flatBytes),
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
    preEncoded?: EncodedBundlePayload
  ): Promise<CachedBundleObject> {
    const priorMemo = storedBundleMemos.get(this.bucket)?.get(this.memoKey);
    const encoded =
      preEncoded ??
      encodeArchiveBundleChunks(
        bundle,
        priorMemo ? collectPriorCollectionBlocks(priorMemo.bundle, priorMemo.priorCollectionBlocks) : null
      );
    const byteLength = encoded.byteLength;
    const isDeltaEligible = byteLength >= this.deltaThresholdBytes;

    const etag = `"r${headRevisionId}-${this.configHash}"`;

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

    let flatBytes: Uint8Array | null = null;
    const getFlatBytes = (): Uint8Array => {
      if (flatBytes === null) {
        flatBytes = concatEncodedChunks(encoded);
      }
      return flatBytes;
    };

    let deltaBasePutEtag: string | null = null;
    let payloadToPut: Uint8Array | null = null;
    let customMetadata: Record<string, string> = {
      revision: String(headRevisionId),
      config_hash: this.configHash,
      build_mode: this.mode,
      etag,
      generated_at: generatedAt,
    };

    if (isDeltaEligible) {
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
      const basePut = await this.bucket.put(this.baseKey, createR2UploadBody(encoded), {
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
        payloadToPut = UTF8_ENCODER.encode(JSON.stringify(initDelta));
        // Release temporary flat buffer immediately after uploading .base so it does not stay live across retries.
        flatBytes = null;
        customMetadata = {
          ...customMetadata,
          format: DELTA_FORMAT_V1,
          base_revision: String(headRevisionId),
          base_etag: basePut.etag,
          delta_count: '0',
        };
      } else {
        const fresher = await this.getCached(null);
        if (fresher.status === 'hit' && fresher.object.revision_id >= headRevisionId) {
          return fresher.object;
        }
      }
    }

    const finalPayload = payloadToPut ?? getFlatBytes();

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

      const putResult = await this.bucket.put(this.key, finalPayload, {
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
          encoded,
          priorCollectionBlocks: null,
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
          body: isDeltaEligible ? createBytesStream(encoded.chunks) : UTF8_DECODER.decode(finalPayload),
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
      body: isDeltaEligible ? createBytesStream(encoded.chunks) : UTF8_DECODER.decode(finalPayload),
      byteLength,
      generated_at: generatedAt,
      parsedBundle: bundle,
    };
  }
}
