import {
  type ArchiveBundle,
  getMediaPersonIds,
  type KinloomServerPluginContext,
  resolveEffectiveLiving,
} from '@kinloom/core';
import {
  base64UrlDecodeString,
  base64UrlEncodeString,
  hmacSignBase64Url,
  hmacVerifyBase64Url,
  sha256Hex,
} from '../../crypto.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { isSafeRelativeMediaKey, matchesMagicBytesForMime } from '../../services/mediaService.js';
import { BOOK_MEDIA_BYTES_CACHE_LATEST_KEY } from './artifactCache.js';
import { parseImageBytesDimensions } from './bookDataModel.js';
import type { EpubResolvedMediaAsset } from './epubFromIr.js';
import {
  BOOK_PUBLISHING_MEDIA_ROUTE,
  type BookPublishingRuntimeContext,
  parseReferenceYear,
} from './runtimeContext.js';

const BOOK_MEDIA_TOKEN_TTL_SECONDS = 600;
const HEADER_PROBE_BYTES = 65536;
const MEDIA_PROBE_CONCURRENCY = 6;
const MEDIA_HEAD_CONCURRENCY = 12;
const EPUB_MEDIA_MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MiB per embedded image in Worker hydration
const EPUB_MEDIA_MAX_TOTAL_BYTES = 24 * 1024 * 1024; // 24 MiB total media budget per on-demand EPUB
export const EPUB_COVER_WIDTH_PX = 600;
export const EPUB_COVER_HEIGHT_PX = 900;
const EPUB_COVER_RASTERIZE_TIMEOUT_MS = 5_000;

export interface BookMediaTokenClaims {
  readonly key: string;
  readonly includeLiving: boolean;
  readonly exp: number;
}

const EXT_TO_IMAGE_MIME: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

function isValidPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isWebpSignature(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

const EPUB_ON_DEMAND_ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif']);

export async function rasterizeEpubCoverWithTimeout(
  rasterizer: NonNullable<KinloomServerPorts['ogImageRasterizer']>,
  svg: string
): Promise<Uint8Array | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), EPUB_COVER_RASTERIZE_TIMEOUT_MS);
  });
  try {
    const rendered = await Promise.race([
      rasterizer.rasterizeSvgToPng(svg, {
        width: EPUB_COVER_WIDTH_PX,
        height: EPUB_COVER_HEIGHT_PX,
      }),
      timeoutPromise,
    ]);
    return rendered && isValidPngSignature(rendered) ? rendered : null;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function readStreamUpToLimit(
  body: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | null> {
  if (maxBytes <= 0) {
    await body.cancel().catch(() => undefined);
    return null;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let exceeded = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      if (total + value.byteLength > maxBytes) {
        exceeded = true;
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  } finally {
    if (!exceeded) {
      reader.releaseLock();
    } else {
      try {
        reader.releaseLock();
      } catch {
        // Reader may already be released after cancel.
      }
    }
  }
  if (total === 0) {
    return null;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const runners = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        await worker(item, current);
      }
    }
  });
  await Promise.all(runners);
}

export function isValidBookMediaStoreKey(storeKey: string): boolean {
  if (storeKey.startsWith('media/')) {
    return isSafeRelativeMediaKey(storeKey.slice('media/'.length));
  }
  if (storeKey.startsWith('sources/')) {
    return isSafeRelativeMediaKey(storeKey.slice('sources/'.length));
  }
  return false;
}

/**
 * Signs a short-lived capability token scoped strictly to one canonical `storeKey`
 * (`media/...` or `sources/...`) and its living-person privacy policy (`includeLiving`).
 */
export async function signBookMediaToken(
  runtime: BookPublishingRuntimeContext,
  ctx: Pick<KinloomServerPluginContext, 'derivePluginSigningKey'>,
  nowMs: number,
  storeKey: string,
  includeLiving = false
): Promise<string> {
  const exp = nowMs + BOOK_MEDIA_TOKEN_TTL_SECONDS * 1000;
  const payload: { p: 'book-media'; exp: number; key: string; includeLiving?: boolean } = {
    p: 'book-media',
    exp,
    key: storeKey,
    ...(includeLiving ? { includeLiving: true } : {}),
  };
  const payloadB64 = base64UrlEncodeString(JSON.stringify(payload));
  const secret = `${await runtime.resolveArtifactSigningSecret(ctx)}:book-media`;
  const sig = await hmacSignBase64Url(secret, payloadB64);
  return `${payloadB64}.${sig}`;
}

/**
 * Verifies a book media capability token and returns its signed `key` and `includeLiving`
 * claims. Fails closed (`null`) if the signature is invalid, expired, or lacks a bound `key`.
 */
export async function verifyBookMediaToken(
  runtime: BookPublishingRuntimeContext,
  ctx: Pick<KinloomServerPluginContext, 'derivePluginSigningKey'>,
  token: string,
  nowMs: number
): Promise<BookMediaTokenClaims | null> {
  const dot = token.indexOf('.');
  if (dot <= 0 || dot >= token.length - 1) {
    return null;
  }
  const payloadB64 = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);
  const secret = `${await runtime.resolveArtifactSigningSecret(ctx)}:book-media`;
  const valid = await hmacVerifyBase64Url(secret, payloadB64, providedSig);
  if (!valid) {
    return null;
  }
  const decoded = base64UrlDecodeString(payloadB64);
  if (!decoded) {
    return null;
  }
  try {
    const parsed = JSON.parse(decoded) as {
      p?: unknown;
      exp?: unknown;
      key?: unknown;
      includeLiving?: unknown;
    };
    if (
      parsed.p !== 'book-media' ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      nowMs > parsed.exp ||
      typeof parsed.key !== 'string' ||
      parsed.key.length === 0 ||
      (parsed.includeLiving !== undefined && typeof parsed.includeLiving !== 'boolean')
    ) {
      return null;
    }
    return {
      key: parsed.key,
      includeLiving: parsed.includeLiving === true,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function inferImageMimeFromPath(rawPath: string): string {
  const clean = rawPath.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
  const ext = clean.slice(clean.lastIndexOf('.') + 1);
  return EXT_TO_IMAGE_MIME[ext] ?? '';
}

export function isDataImageUri(rawPath: string | null | undefined): boolean {
  return typeof rawPath === 'string' && /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(rawPath.trim());
}

export function resolveMediaStoreCandidates(rawPath: string, origin: string): string[] {
  const trimmed = rawPath.trim();
  if (!trimmed || /^data:/i.test(trimmed) || /^[/\\]{2}/.test(trimmed)) {
    return [];
  }
  let pathPart = trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) {
      return [];
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return [];
    }
    if (parsed.origin !== origin || parsed.username || parsed.password) {
      return [];
    }
    pathPart = parsed.pathname;
  }
  const clean = (pathPart.split(/[?#]/, 1)[0] ?? '').replace(/^\/+/, '');
  if (!clean || clean.includes('..')) {
    return [];
  }
  let decoded: string;
  try {
    decoded = clean
      .split('/')
      .map((seg) => decodeURIComponent(seg))
      .join('/');
  } catch {
    return [];
  }
  if (!decoded || decoded.split('/').some((seg) => seg === '..' || seg === '.')) {
    return [];
  }
  return decoded.startsWith('media/') || decoded.startsWith('sources/')
    ? [decoded]
    : [`media/${decoded}`, decoded];
}

export function encodeMediaKeyPath(storeKey: string): string {
  return storeKey
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export async function prepareBookMediaForServerRender<TBundle extends ArchiveBundle>(
  runtime: BookPublishingRuntimeContext,
  params: {
    readonly bundle: TBundle;
    readonly ctx: KinloomServerPluginContext;
    readonly ports: KinloomServerPorts;
    readonly nowMs: number;
    readonly includeLiving?: boolean | undefined;
    readonly allowLivingPortraits?: boolean | undefined;
    readonly branchId?: string | undefined;
    readonly onProgress?: ((completed: number, total: number) => void) | undefined;
  }
): Promise<{
  readonly bundle: TBundle;
  readonly imageDimensionsByFile: Readonly<
    Record<string, { readonly widthPx: number; readonly heightPx: number }>
  >;
}> {
  const { bundle, ctx, ports, nowMs, includeLiving, allowLivingPortraits, branchId, onProgress } = params;
  const allowLivingMedia = includeLiving === true && allowLivingPortraits === true;
  const imageDimensionsByFile: Record<string, { readonly widthPx: number; readonly heightPx: number }> = {};
  if (!ports.mediaStore || typeof ports.mediaStore.get !== 'function') {
    return {
      bundle: {
        ...bundle,
        media: (bundle.media ?? []).map((item) => (isDataImageUri(item.file) ? item : { ...item, file: '' })),
        people: bundle.people.map((person) =>
          !person.portrait_url || isDataImageUri(person.portrait_url)
            ? person
            : { ...person, portrait_url: null }
        ),
      },
      imageDimensionsByFile,
    };
  }

  const origin = ctx.url.origin;
  const resolvedUrlCache = new Map<string, string | null>();
  const normalizedBranch = branchId?.trim().toLowerCase() ?? '';

  const eligiblePersonIds = new Set<string>();
  for (const person of bundle.people) {
    if (!allowLivingMedia && person.is_living) {
      continue;
    }
    if (normalizedBranch) {
      const pBranch = (person.branch ?? person.lineage_group ?? '').toLowerCase();
      if (pBranch !== normalizedBranch) {
        continue;
      }
    }
    eligiblePersonIds.add(person.id);
  }

  // Collect deduplicated raw paths only for eligible people & their media.
  const uniquePaths: string[] = [];
  const seenPaths = new Set<string>();
  const enqueuePath = (rawPath: string | null | undefined): void => {
    if (!rawPath || isDataImageUri(rawPath) || seenPaths.has(rawPath)) {
      return;
    }
    seenPaths.add(rawPath);
    uniquePaths.push(rawPath);
  };

  for (const person of bundle.people) {
    if (eligiblePersonIds.has(person.id) && person.portrait_url) {
      enqueuePath(person.portrait_url);
    }
  }
  for (const item of bundle.media ?? []) {
    if (item.person_id && !eligiblePersonIds.has(item.person_id)) {
      continue;
    }
    enqueuePath(item.file);
  }

  let completedCount = 0;
  const totalCount = uniquePaths.length;
  if (totalCount > 0) {
    onProgress?.(0, totalCount);
  }

  await runWithConcurrency(uniquePaths, MEDIA_PROBE_CONCURRENCY, async (rawPath) => {
    const candidates = resolveMediaStoreCandidates(rawPath, origin);
    let resolved: string | null = null;
    for (const key of candidates) {
      if (!isValidBookMediaStoreKey(key)) {
        continue;
      }
      try {
        const obj = await ports.mediaStore.get(key, {
          range: { offset: 0, length: HEADER_PROBE_BYTES },
        });
        if (!obj) {
          continue;
        }
        const mime =
          (obj.contentType || inferImageMimeFromPath(key) || '').split(';')[0]?.trim().toLowerCase() ?? '';
        if (!mime.startsWith('image/') || mime === 'image/svg+xml') {
          continue;
        }
        const headerBuf = await new Response(obj.body).arrayBuffer();
        const dims = parseImageBytesDimensions(new Uint8Array(headerBuf));
        const mediaToken = await signBookMediaToken(runtime, ctx, nowMs, key, allowLivingMedia);
        const signedUrl = `${origin}${BOOK_PUBLISHING_MEDIA_ROUTE}/${mediaToken}/${encodeMediaKeyPath(key)}`;
        if (dims) {
          const entry = { widthPx: dims.width, heightPx: dims.height };
          imageDimensionsByFile[signedUrl] = entry;
          const baseName = key.split('/').pop();
          if (baseName) {
            imageDimensionsByFile[baseName] = entry;
          }
        }
        resolved = signedUrl;
        break;
      } catch {
        // Try next candidate key.
      }
    }
    resolvedUrlCache.set(rawPath, resolved);
    completedCount += 1;
    if (completedCount === totalCount || completedCount % 6 === 0) {
      onProgress?.(completedCount, totalCount);
    }
  });

  const rewrittenMedia = (bundle.media ?? []).map((item) => {
    if (isDataImageUri(item.file)) {
      return item;
    }
    const signedUrl = item.file ? resolvedUrlCache.get(item.file) : null;
    return signedUrl ? { ...item, file: signedUrl } : { ...item, file: '' };
  });

  const rewrittenPeople = bundle.people.map((person) => {
    if (!person.portrait_url || isDataImageUri(person.portrait_url)) {
      return person;
    }
    const signedUrl = resolvedUrlCache.get(person.portrait_url);
    return signedUrl ? { ...person, portrait_url: signedUrl } : { ...person, portrait_url: null };
  });

  return {
    bundle: {
      ...bundle,
      media: rewrittenMedia,
      people: rewrittenPeople,
    },
    imageDimensionsByFile,
  };
}

/**
 * Bounded media hydration for on-demand Book IR EPUB compilation.
 * Fetches eligible raster image bytes directly from `ports.mediaStore.get` for deceased
 * people (and allowed proof media) while enforcing living-person privacy gates and
 * per-image / total memory caps suitable for Cloudflare Workers.
 */
export async function hydrateBookMediaForEpub(params: {
  readonly bundle: ArchiveBundle;
  readonly ctx: KinloomServerPluginContext;
  readonly ports: KinloomServerPorts;
  readonly includeLiving?: boolean | undefined;
  readonly allowLivingPortraits?: boolean | undefined;
  readonly branchId?: string | undefined;
  readonly referenceYear?: number | undefined;
  readonly maxImageBytes?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
  readonly onProgress?: ((completed: number, total: number) => void) | undefined;
}): Promise<{
  readonly resolveMediaAsset: (mediaFile: string) => EpubResolvedMediaAsset | null;
  readonly imageDimensionsByFile: Readonly<
    Record<string, { readonly widthPx: number; readonly heightPx: number }>
  >;
  readonly hydratedCount: number;
  readonly hydratedBytes: number;
  readonly skippedWebpCount: number;
  readonly warnings: readonly string[];
}> {
  const {
    bundle,
    ctx,
    ports,
    includeLiving,
    allowLivingPortraits,
    branchId,
    referenceYear,
    maxImageBytes = EPUB_MEDIA_MAX_IMAGE_BYTES,
    maxTotalBytes = EPUB_MEDIA_MAX_TOTAL_BYTES,
    onProgress,
  } = params;
  const allowLivingMedia = includeLiving === true && allowLivingPortraits === true;
  const assetsByPath = new Map<string, EpubResolvedMediaAsset>();
  const imageDimensionsByFile: Record<string, { readonly widthPx: number; readonly heightPx: number }> = {};
  const warnings: string[] = [];
  let skippedWebpCount = 0;

  if (!ports.mediaStore || typeof ports.mediaStore.get !== 'function') {
    return {
      resolveMediaAsset: () => null,
      imageDimensionsByFile,
      hydratedCount: 0,
      hydratedBytes: 0,
      skippedWebpCount: 0,
      warnings,
    };
  }

  const origin = ctx.url.origin;
  const normalizedBranch = branchId?.trim().toLowerCase() ?? '';
  const effectiveRefYear =
    referenceYear ?? ctx.siteConfig.privacy.referenceYear ?? parseReferenceYear(ports.clock.nowIso());
  const livingPersonIds = new Set<string>();
  const eligiblePersonIds = new Set<string>();

  for (const person of bundle.people) {
    if (resolveEffectiveLiving(person, ctx.siteConfig.privacy, effectiveRefYear)) {
      livingPersonIds.add(person.id);
      if (!allowLivingMedia) {
        continue;
      }
    }
    if (normalizedBranch) {
      const pBranch = (person.branch ?? person.lineage_group ?? '').toLowerCase();
      if (pBranch !== normalizedBranch) {
        continue;
      }
    }
    eligiblePersonIds.add(person.id);
  }

  const livingEventIds = new Set<string>();
  if (!allowLivingMedia) {
    for (const ev of bundle.events) {
      if (ev.participants.some((pt) => livingPersonIds.has(pt.person_id))) {
        livingEventIds.add(ev.id);
      }
    }
  }

  const uniquePaths: string[] = [];
  const seenPaths = new Set<string>();
  const enqueuePath = (rawPath: string | null | undefined): void => {
    if (!rawPath || isDataImageUri(rawPath) || seenPaths.has(rawPath)) {
      return;
    }
    seenPaths.add(rawPath);
    uniquePaths.push(rawPath);
  };

  for (const person of bundle.people) {
    if (eligiblePersonIds.has(person.id) && person.portrait_url) {
      enqueuePath(person.portrait_url);
    }
  }
  for (const item of bundle.media ?? []) {
    const linkedPersonIds = getMediaPersonIds(item);
    if (!allowLivingMedia) {
      if (item.event_id && livingEventIds.has(item.event_id)) {
        continue;
      }
      if (linkedPersonIds.some((pid) => livingPersonIds.has(pid))) {
        continue;
      }
    }
    if (linkedPersonIds.length > 0 && !linkedPersonIds.some((pid) => eligiblePersonIds.has(pid))) {
      continue;
    }
    enqueuePath(item.file);
  }

  let completedCount = 0;
  let totalHydratedBytes = 0;
  const totalCount = uniquePaths.length;
  if (totalCount > 0) {
    onProgress?.(0, totalCount);
  }

  await runWithConcurrency(uniquePaths, MEDIA_PROBE_CONCURRENCY, async (rawPath) => {
    if (totalHydratedBytes < maxTotalBytes) {
      const candidates = resolveMediaStoreCandidates(rawPath, origin);
      for (const key of candidates) {
        if (!isValidBookMediaStoreKey(key)) {
          continue;
        }
        const remainingBudget = maxTotalBytes - totalHydratedBytes;
        if (remainingBudget <= 0) {
          break;
        }
        const effectiveLimit = Math.min(maxImageBytes, remainingBudget);
        try {
          const obj = await ports.mediaStore.get(key);
          if (!obj) {
            continue;
          }
          const rawMime =
            (obj.contentType || inferImageMimeFromPath(key) || '').split(';')[0]?.trim().toLowerCase() ?? '';
          const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
          if (mime === 'image/webp') {
            skippedWebpCount += 1;
            warnings.push(
              `Skipped WebP image '${rawPath}' during on-demand Worker EPUB hydration because Kindle requires JPEG or PNG.`
            );
            await obj.body.cancel().catch(() => undefined);
            break;
          }
          if (!EPUB_ON_DEMAND_ALLOWED_MIMES.has(mime)) {
            await obj.body.cancel().catch(() => undefined);
            continue;
          }
          if (
            typeof obj.sizeBytes === 'number' &&
            Number.isFinite(obj.sizeBytes) &&
            (obj.sizeBytes <= 0 || obj.sizeBytes > effectiveLimit)
          ) {
            await obj.body.cancel().catch(() => undefined);
            continue;
          }
          const bytes = await readStreamUpToLimit(obj.body, effectiveLimit);
          if (!bytes || bytes.byteLength === 0) {
            continue;
          }
          if (isWebpSignature(bytes)) {
            skippedWebpCount += 1;
            warnings.push(
              `Skipped WebP-encoded image '${rawPath}' during on-demand Worker EPUB hydration because Kindle requires JPEG or PNG.`
            );
            break;
          }
          if (!matchesMagicBytesForMime(mime, bytes)) {
            continue;
          }
          if (totalHydratedBytes + bytes.byteLength > maxTotalBytes) {
            continue;
          }
          totalHydratedBytes += bytes.byteLength;
          const asset: EpubResolvedMediaAsset = {
            bytes,
            mediaType: mime,
            ...(obj.sha256 ? { sha256: obj.sha256 } : {}),
          };
          assetsByPath.set(rawPath, asset);
          assetsByPath.set(key, asset);
          const dims = parseImageBytesDimensions(bytes);
          if (dims) {
            const entry = { widthPx: dims.width, heightPx: dims.height };
            imageDimensionsByFile[rawPath] = entry;
            const baseName = key.split('/').pop();
            if (baseName) {
              imageDimensionsByFile[baseName] = entry;
            }
          }
          break;
        } catch {
          // Try next candidate key.
        }
      }
    }
    completedCount += 1;
    if (completedCount === totalCount || completedCount % 6 === 0) {
      onProgress?.(completedCount, totalCount);
    }
  });

  const resolveMediaAsset = (mediaFile: string): EpubResolvedMediaAsset | null => {
    const direct = assetsByPath.get(mediaFile);
    if (direct) {
      return direct;
    }
    const trimmed = mediaFile.trim();
    if (trimmed !== mediaFile) {
      const trimmedHit = assetsByPath.get(trimmed);
      if (trimmedHit) {
        return trimmedHit;
      }
    }
    const stripped = trimmed.replace(/^\/+/, '');
    return assetsByPath.get(stripped) ?? assetsByPath.get(`media/${stripped}`) ?? null;
  };

  return {
    resolveMediaAsset,
    imageDimensionsByFile,
    hydratedCount: assetsByPath.size > 0 ? uniquePaths.filter((p) => assetsByPath.has(p)).length : 0,
    hydratedBytes: totalHydratedBytes,
    skippedWebpCount,
    warnings,
  };
}

const MEDIA_BYTES_CACHE_SCHEMA = 'kinloom-book-media-bytes-v1';
export const BOOK_MEDIA_BYTES_CACHE_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB upper bound for cached media-bytes JSON
const CONTENT_ADDRESSED_MEDIA_KEY_PATTERN = /^media\/[a-f0-9]{64}\.[a-z0-9]{1,16}$/i;
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface CachedMediaBytesIndex {
  readonly version: 1;
  readonly schema: typeof MEDIA_BYTES_CACHE_SCHEMA;
  readonly fingerprint: string;
  readonly origin: string;
  readonly bytesByFile: Readonly<Record<string, number>>;
}

function collectArchiveMediaPaths(bundle: ArchiveBundle): string[] {
  const livingPersonIds = new Set<string>();
  for (const person of bundle.people) {
    if (person.is_living) {
      livingPersonIds.add(person.id);
    }
  }
  const livingEventIds = new Set<string>();
  if (livingPersonIds.size > 0) {
    for (const ev of bundle.events) {
      if (ev.participants.some((pt) => livingPersonIds.has(pt.person_id))) {
        livingEventIds.add(ev.id);
      }
    }
  }

  const uniquePaths: string[] = [];
  const seenPaths = new Set<string>();
  const enqueue = (rawPath: string | null | undefined): void => {
    if (!rawPath || rawPath.startsWith('data:') || seenPaths.has(rawPath)) {
      return;
    }
    seenPaths.add(rawPath);
    uniquePaths.push(rawPath);
  };
  for (const person of bundle.people) {
    if (!livingPersonIds.has(person.id) && person.portrait_url) {
      enqueue(person.portrait_url);
    }
  }
  for (const item of bundle.media ?? []) {
    if (item.event_id && livingEventIds.has(item.event_id)) {
      continue;
    }
    const linkedPersonIds = getMediaPersonIds(item);
    if (linkedPersonIds.some((pid) => livingPersonIds.has(pid))) {
      continue;
    }
    enqueue(item.file);
  }
  return uniquePaths;
}

async function computeArchiveMediaFingerprint(
  uniquePaths: readonly string[],
  origin: string
): Promise<string> {
  const sortedPaths = [...uniquePaths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const payload = JSON.stringify({
    schema: MEDIA_BYTES_CACHE_SCHEMA,
    origin,
    paths: sortedPaths,
  });
  return sha256Hex(new TextEncoder().encode(payload));
}

export function isContentAddressedMediaPath(rawPath: string, origin: string): boolean {
  const candidates = resolveMediaStoreCandidates(rawPath, origin);
  return candidates.length === 1 && CONTENT_ADDRESSED_MEDIA_KEY_PATTERN.test(candidates[0] ?? '');
}

/**
 * Returns `true` when any privacy-eligible media path in `bundle` is not content-addressed
 * (and may therefore change size in place without altering the archive bundle hash).
 */
export function hasMutableArchiveMediaPaths(bundle: ArchiveBundle, origin: string): boolean {
  const uniquePaths = collectArchiveMediaPaths(bundle);
  return uniquePaths.some((rawPath) => !isContentAddressedMediaPath(rawPath, origin));
}

async function readCachedMediaBytesIndex(
  ports: KinloomServerPorts,
  cacheKey: string,
  expectedOrigin: string,
  expectedFingerprint?: string
): Promise<CachedMediaBytesIndex | null> {
  if (!ports.mediaStore || typeof ports.mediaStore.get !== 'function') {
    return null;
  }
  try {
    const obj = await ports.mediaStore.get(cacheKey);
    if (!obj) {
      return null;
    }
    if (
      typeof obj.sizeBytes === 'number' &&
      Number.isFinite(obj.sizeBytes) &&
      (obj.sizeBytes <= 0 || obj.sizeBytes > BOOK_MEDIA_BYTES_CACHE_MAX_BYTES)
    ) {
      await obj.body.cancel().catch(() => undefined);
      return null;
    }
    const rawBytes = await readStreamUpToLimit(obj.body, BOOK_MEDIA_BYTES_CACHE_MAX_BYTES);
    if (!rawBytes) {
      return null;
    }
    const raw: unknown = JSON.parse(new TextDecoder().decode(rawBytes));
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return null;
    }
    const rec = raw as Record<string, unknown>;
    if (
      rec['version'] !== 1 ||
      rec['schema'] !== MEDIA_BYTES_CACHE_SCHEMA ||
      typeof rec['fingerprint'] !== 'string' ||
      rec['fingerprint'].length === 0 ||
      rec['origin'] !== expectedOrigin
    ) {
      return null;
    }
    if (expectedFingerprint !== undefined && rec['fingerprint'] !== expectedFingerprint) {
      return null;
    }
    const rawMap = rec['bytesByFile'];
    if (typeof rawMap !== 'object' || rawMap === null || Array.isArray(rawMap)) {
      return null;
    }
    const bytesByFile: Record<string, number> = {};
    for (const [fileKey, sizeVal] of Object.entries(rawMap as Record<string, unknown>)) {
      if (FORBIDDEN_RECORD_KEYS.has(fileKey)) {
        continue;
      }
      if (typeof sizeVal !== 'number' || !Number.isFinite(sizeVal) || sizeVal < 0) {
        return null;
      }
      bytesByFile[fileKey] = sizeVal;
    }
    return {
      version: 1,
      schema: MEDIA_BYTES_CACHE_SCHEMA,
      fingerprint: rec['fingerprint'],
      origin: expectedOrigin,
      bytesByFile,
    };
  } catch {
    return null;
  }
}

async function writeCachedMediaBytesIndex(
  ports: KinloomServerPorts,
  index: CachedMediaBytesIndex
): Promise<void> {
  if (!ports.mediaStore || typeof ports.mediaStore.put !== 'function') {
    return;
  }
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(index));
    if (bytes.byteLength > BOOK_MEDIA_BYTES_CACHE_MAX_BYTES) {
      return;
    }
    const sha256 = await sha256Hex(bytes);
    await ports.mediaStore.put({
      key: BOOK_MEDIA_BYTES_CACHE_LATEST_KEY,
      body: new Uint8Array(bytes).buffer,
      contentType: 'application/json',
      sha256,
    });
  } catch {
    // Best-effort cache persistence; never fail a book status or compile request on cache write errors.
  }
}

/**
 * Attempts to read a previously cached `mediaBytesByFile` map from the single latest R2 cache
 * object for the exact archive media-path fingerprint and request `origin` without issuing any
 * `mediaStore.head` subrequests.
 *
 * Privacy state: Callers should pass a public-redacted bundle (from
 * `buildPublicRedactedArchiveForReadiness`). `collectArchiveMediaPaths` additionally excludes
 * living-person portraits, living-linked media, and living-event media as defense in depth.
 *
 * Returns `{}` immediately when the archive has no probeable media paths, or `null` on a cache
 * miss, incomplete cache entry, or when any path is non-content-addressed (mutable paths must be
 * re-probed rather than served from cache).
 */
export async function readCachedArchiveMediaBytes(params: {
  readonly bundle: ArchiveBundle;
  readonly ports: KinloomServerPorts;
  readonly origin: string;
}): Promise<Readonly<Record<string, number>> | null> {
  const { bundle, ports, origin } = params;
  const uniquePaths = collectArchiveMediaPaths(bundle);
  if (uniquePaths.length === 0) {
    return {};
  }
  if (uniquePaths.some((rawPath) => !isContentAddressedMediaPath(rawPath, origin))) {
    return null;
  }
  if (!ports.mediaStore || typeof ports.mediaStore.get !== 'function') {
    return null;
  }
  const fingerprint = await computeArchiveMediaFingerprint(uniquePaths, origin);
  const hit = await readCachedMediaBytesIndex(ports, BOOK_MEDIA_BYTES_CACHE_LATEST_KEY, origin, fingerprint);
  if (!hit) {
    return null;
  }
  const out: Record<string, number> = {};
  for (const rawPath of uniquePaths) {
    if (!Object.hasOwn(hit.bytesByFile, rawPath)) {
      return null;
    }
    const sizeVal = hit.bytesByFile[rawPath];
    if (typeof sizeVal !== 'number' || !Number.isFinite(sizeVal) || sizeVal < 0) {
      return null;
    }
    out[rawPath] = sizeVal;
  }
  return out;
}

/**
 * Probes archive media byte sizes for book volume planning, reusing cached byte sizes from
 * `BOOK_MEDIA_BYTES_CACHE_LATEST_KEY` strictly for immutable content-addressed paths while always
 * re-probing mutable non-content-addressed paths.
 *
 * Privacy state: Callers should pass a public-redacted bundle (from
 * `buildPublicRedactedArchiveForReadiness`). `collectArchiveMediaPaths` additionally excludes
 * living-person portraits, living-linked media, and living-event media as defense in depth so
 * living-person media paths are never probed or written to the R2 media-bytes cache.
 */
export async function probeArchiveMediaBytes(params: {
  readonly bundle: ArchiveBundle;
  readonly ports: KinloomServerPorts;
  readonly origin: string;
}): Promise<Readonly<Record<string, number>>> {
  const { bundle, ports, origin } = params;
  const out: Record<string, number> = {};
  if (!ports.mediaStore || typeof ports.mediaStore.head !== 'function') {
    return out;
  }
  const uniquePaths = collectArchiveMediaPaths(bundle);
  if (uniquePaths.length === 0) {
    return out;
  }

  const fingerprint = await computeArchiveMediaFingerprint(uniquePaths, origin);
  const latestIndex = await readCachedMediaBytesIndex(ports, BOOK_MEDIA_BYTES_CACHE_LATEST_KEY, origin);

  const contentAddressedPaths: string[] = [];
  const pathsToProbe: string[] = [];
  let cacheNeedsUpdate = latestIndex === null || latestIndex.fingerprint !== fingerprint;

  for (const rawPath of uniquePaths) {
    if (isContentAddressedMediaPath(rawPath, origin)) {
      contentAddressedPaths.push(rawPath);
      if (latestIndex && Object.hasOwn(latestIndex.bytesByFile, rawPath)) {
        const knownBytes = latestIndex.bytesByFile[rawPath];
        if (typeof knownBytes === 'number' && Number.isFinite(knownBytes) && knownBytes >= 0) {
          out[rawPath] = knownBytes;
          continue;
        }
      }
      cacheNeedsUpdate = true;
    }
    pathsToProbe.push(rawPath);
  }

  let hasIncompleteProbe = false;
  await runWithConcurrency(pathsToProbe, MEDIA_HEAD_CONCURRENCY, async (rawPath) => {
    const candidates = resolveMediaStoreCandidates(rawPath, origin);
    if (candidates.length === 0) {
      return;
    }
    let resolved = false;
    for (const key of candidates) {
      try {
        const head = await ports.mediaStore.head(key);
        if (
          head.exists &&
          typeof head.sizeBytes === 'number' &&
          Number.isFinite(head.sizeBytes) &&
          head.sizeBytes >= 0
        ) {
          out[rawPath] = head.sizeBytes;
          resolved = true;
          break;
        }
      } catch {
        // Fall back to next candidate key or unprobed estimate.
      }
    }
    if (!resolved) {
      hasIncompleteProbe = true;
    }
  });

  if (!hasIncompleteProbe && cacheNeedsUpdate && contentAddressedPaths.length > 0) {
    const cacheableBytesByFile: Record<string, number> = {};
    let allContentAddressedResolved = true;
    for (const rawPath of contentAddressedPaths) {
      if (!Object.hasOwn(out, rawPath)) {
        allContentAddressedResolved = false;
        break;
      }
      const sizeVal = out[rawPath];
      if (typeof sizeVal !== 'number' || !Number.isFinite(sizeVal) || sizeVal < 0) {
        allContentAddressedResolved = false;
        break;
      }
      cacheableBytesByFile[rawPath] = sizeVal;
    }
    if (allContentAddressedResolved) {
      await writeCachedMediaBytesIndex(ports, {
        version: 1,
        schema: MEDIA_BYTES_CACHE_SCHEMA,
        fingerprint,
        origin,
        bytesByFile: cacheableBytesByFile,
      });
    }
  }

  return out;
}
