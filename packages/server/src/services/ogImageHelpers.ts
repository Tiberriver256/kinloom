import type { AssetHandler, KinloomSiteConfig, MediaStore, StoredMediaObject } from '@kinloom/core';
import {
  isMediaBlobLinkedToLiving,
  isSafeRelativeMediaKey,
  type MediaLivingCheckStore,
  matchesMagicBytesForMime,
} from './mediaService.js';

export const MAX_OG_VIGNETTE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_OG_RASTERIZE_TIMEOUT_MS = 5_000;

// Restrict to raster formats that @resvg/resvg-wasm can decode cleanly (WebP renders blank in resvg).
const ALLOWED_VIGNETTE_MIMES = new Set(['image/jpeg', 'image/png']);

const MAX_CACHE_SEGMENT_LENGTH = 64;
const PORTRAIT_VIGNETTE_PROBE_BATCH_SIZE = 4;

const BASE64_ASCII_TABLE = new TextEncoder().encode(
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
);
const ASCII_DECODER = new TextDecoder('ascii');

type Uint8ArrayWithToBase64 = Uint8Array & { toBase64?: () => string };

export function fnv1aHex64(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function normalizeBoundedCacheSegment(raw: string): string {
  const encoded = encodeURIComponent(raw);
  if (encoded.length <= MAX_CACHE_SEGMENT_LENGTH) {
    return encoded;
  }
  return `h-${fnv1aHex64(raw)}`;
}

export function computeOgBrandConfigHash(siteConfig: KinloomSiteConfig): string {
  const input = JSON.stringify({
    site: siteConfig.site,
    theme: siteConfig.theme,
    brand: siteConfig.brand,
    privacy: siteConfig.privacy,
  });
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function bytesToBase64(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  if (len === 0) {
    return '';
  }

  const maybeToBase64 = (bytes as Uint8ArrayWithToBase64).toBase64;
  if (typeof maybeToBase64 === 'function') {
    return maybeToBase64.call(bytes);
  }

  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, len).toString('base64');
  }

  const fullLen = len - (len % 3);
  const out = new Uint8Array(Math.ceil(len / 3) * 4);
  let outIdx = 0;

  for (let i = 0; i < fullLen; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out[outIdx++] = BASE64_ASCII_TABLE[(triple >>> 18) & 0x3f] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(triple >>> 12) & 0x3f] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(triple >>> 6) & 0x3f] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[triple & 0x3f] ?? 0;
  }

  const rem = len - fullLen;
  if (rem === 1) {
    const b0 = bytes[fullLen] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(b0 >>> 2) & 0x3f] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(b0 & 0x03) << 4] ?? 0;
    out[outIdx++] = 0x3d; // '='
    out[outIdx++] = 0x3d; // '='
  } else if (rem === 2) {
    const b0 = bytes[fullLen] ?? 0;
    const b1 = bytes[fullLen + 1] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(b0 >>> 2) & 0x3f] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[((b0 & 0x03) << 4) | (b1 >>> 4)] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(b1 & 0x0f) << 2] ?? 0;
    out[outIdx++] = 0x3d; // '='
  }

  return ASCII_DECODER.decode(out);
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export function normalizeVignetteCandidateKeys(
  candidateUrl: string | null | undefined
): readonly string[] | null {
  if (!candidateUrl) {
    return null;
  }
  const trimmed = candidateUrl.trim();
  if (
    !trimmed ||
    trimmed.includes('://') ||
    trimmed.startsWith('//') ||
    trimmed.includes(':') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return null;
  }
  const normalized = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;
  if (!isSafeRelativeMediaKey(normalized)) {
    return null;
  }
  return normalized.startsWith('media/') || normalized.startsWith('sources/')
    ? [normalized]
    : [`media/${normalized}`, normalized];
}

async function cancelStoredMediaObject(obj: StoredMediaObject | null | undefined): Promise<void> {
  if (!obj) {
    return;
  }
  await obj.body.cancel().catch(() => undefined);
}

async function tryDecodeVignetteObject(
  obj: StoredMediaObject,
  maxBytes: number
): Promise<string | undefined> {
  const normalizedMime = obj.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_VIGNETTE_MIMES.has(normalizedMime) || obj.sizeBytes <= 0 || obj.sizeBytes > maxBytes) {
    await cancelStoredMediaObject(obj);
    return undefined;
  }
  const bytes = await readStreamWithLimit(obj.body, maxBytes);
  if (!bytes || bytes.byteLength === 0) {
    return undefined;
  }
  if (!matchesMagicBytesForMime(normalizedMime, bytes)) {
    return undefined;
  }
  return `data:${normalizedMime};base64,${bytesToBase64(bytes)}`;
}

export async function resolveFirstValidVignetteFromCandidates(
  candidates: readonly (readonly string[])[],
  mediaStore: MediaStore,
  maxBytes: number
): Promise<string | undefined> {
  for (let start = 0; start < candidates.length; start += PORTRAIT_VIGNETTE_PROBE_BATCH_SIZE) {
    const batch = candidates.slice(start, start + PORTRAIT_VIGNETTE_PROBE_BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map((keys) => Promise.all(keys.map((key) => mediaStore.get(key))))
    );

    let winner: string | undefined;
    let processedCount = 0;
    try {
      for (let i = 0; i < batchResults.length; i += 1) {
        processedCount = i + 1;
        const candidateObjects = batchResults[i] ?? [];
        if (winner !== undefined) {
          await Promise.all(candidateObjects.map((obj) => cancelStoredMediaObject(obj)));
          continue;
        }
        let firstObj: StoredMediaObject | null = null;
        const nonWinning: StoredMediaObject[] = [];
        for (const obj of candidateObjects) {
          if (firstObj === null && obj !== null) {
            firstObj = obj;
          } else if (obj !== null) {
            nonWinning.push(obj);
          }
        }
        if (nonWinning.length > 0) {
          await Promise.all(nonWinning.map((obj) => cancelStoredMediaObject(obj)));
        }
        if (firstObj !== null) {
          winner = await tryDecodeVignetteObject(firstObj, maxBytes);
        }
      }
    } finally {
      if (processedCount < batchResults.length) {
        const remaining = batchResults.slice(processedCount).flat();
        await Promise.all(remaining.map((obj) => cancelStoredMediaObject(obj)));
      }
    }

    if (winner !== undefined) {
      return winner;
    }
  }
  return undefined;
}

/**
 * Resolves a local `mediaStore` portrait, recipe cover, or place photo as a base64 data URI.
 * Strictly blocks external URLs (SSRF prevention), validates relative keys, verifies
 * living-person media linkage via `isMediaBlobLinkedToLiving` when `repository` is supplied,
 * verifies image magic bytes, restricts to resvg-decodable raster formats (JPEG/PNG), and
 * enforces a 2 MiB size cap by default.
 *
 * Living-person privacy filter: when `repository` is supplied, evaluates raw repository state
 * fail-closed via `isMediaBlobLinkedToLiving` before reading any bytes from `mediaStore`,
 * returning `undefined` if the blob is linked to any living person.
 */
export async function resolveVignetteDataUri(
  candidateUrl: string | null | undefined,
  mediaStore?: MediaStore,
  maxBytes: number = MAX_OG_VIGNETTE_BYTES,
  repository?: MediaLivingCheckStore
): Promise<string | undefined> {
  if (!mediaStore || !candidateUrl) {
    return undefined;
  }
  const candidateKeys = normalizeVignetteCandidateKeys(candidateUrl);
  if (!candidateKeys) {
    return undefined;
  }
  if (repository && (await isMediaBlobLinkedToLiving(repository, candidateUrl))) {
    return undefined;
  }
  return resolveFirstValidVignetteFromCandidates([candidateKeys], mediaStore, maxBytes);
}

/**
 * Resolves a static story raster asset via `assetHandler` as a base64 data URI.
 * Strictly blocks external URLs (SSRF prevention), validates relative paths via
 * `normalizeVignetteCandidateKeys`, restricts to resvg-decodable raster formats (JPEG/PNG),
 * verifies magic bytes, and enforces `maxBytes` (2 MiB default).
 */
export async function resolveAssetVignetteDataUri(
  candidateUrl: string | null | undefined,
  assetHandler: AssetHandler | undefined,
  origin: string,
  maxBytes: number = MAX_OG_VIGNETTE_BYTES
): Promise<string | undefined> {
  if (!assetHandler || !candidateUrl) {
    return undefined;
  }
  const candidateKeys = normalizeVignetteCandidateKeys(candidateUrl);
  if (!candidateKeys) {
    return undefined;
  }
  const trimmed = candidateUrl.trim();
  const normalizedPath = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;
  if (!normalizedPath) {
    return undefined;
  }

  let response: Response;
  try {
    const baseOrigin = new URL(origin).origin;
    const assetUrl = new URL(`/${normalizedPath}`, baseOrigin);
    if (assetUrl.origin !== baseOrigin) {
      return undefined;
    }
    response = await assetHandler.fetch(new Request(assetUrl.toString(), { method: 'GET' }));
  } catch {
    return undefined;
  }

  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }

  const contentType = response.headers.get('content-type') ?? '';
  const normalizedMime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_VIGNETTE_MIMES.has(normalizedMime)) {
    await response.body.cancel().catch(() => undefined);
    return undefined;
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && (parsedLength <= 0 || parsedLength > maxBytes)) {
      await response.body.cancel().catch(() => undefined);
      return undefined;
    }
  }

  const bytes = await readStreamWithLimit(response.body, maxBytes);
  if (!bytes || bytes.byteLength === 0) {
    return undefined;
  }
  if (!matchesMagicBytesForMime(normalizedMime, bytes)) {
    return undefined;
  }
  return `data:${normalizedMime};base64,${bytesToBase64(bytes)}`;
}
