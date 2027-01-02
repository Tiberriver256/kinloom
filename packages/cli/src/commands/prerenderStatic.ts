import { createHash } from 'node:crypto';
import { access, mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ArchiveBundleSchema,
  applyPrivacyFilter,
  type BookPublishedManifest,
  BookPublishedManifestSchema,
  buildBookOgAndJsonLdFromManifest,
  buildOgCardImagePathForDescriptor,
  buildReadingDocumentPath,
  buildRouteJsonLd,
  buildSitemapXml,
  collectLivingEventMediaUrls,
  collectLivingNames,
  compileArchive,
  compileLivingNamePattern,
  DEFAULT_PUBLIC_SITEMAP_ROUTES,
  type DocumentaryStory,
  edtfYear,
  extractCalendarMilestones,
  extractPodcastChaptersAndTranscripts,
  extractPodcastEpisodes,
  extractReadingExcerpt,
  filterPublicIndexablePlaces,
  formatDeceasedLifespan,
  getMediaPersonIds,
  isLivingOnlyNarrative,
  isOgPersonRedacted,
  isPersonLivingPublic,
  isSafeSameOriginRelativePath,
  joinPwaBasePath,
  KINLOOM_OG_DIMENSIONS,
  KINLOOM_PODCAST_ARTWORK_SIZE,
  type KinloomSiteConfig,
  type MediaItem,
  type Narrative,
  normalizePwaBaseUrl,
  type OgReadingDocumentMetadataInput,
  type Person,
  type Place,
  type PodcastChapterRecord,
  type PodcastEpisode,
  type PodcastTranscriptRecord,
  parseKinloomConfig,
  parseKinloomConfigYaml,
  type RawEvent,
  type RawPerson,
  type ReadingsBundle,
  ReadingsBundleSchema,
  type ResolvedBrandSpec,
  type RouteOgMetadata,
  renderOgCardSvg,
  renderPodcastArtworkSvg,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  type SeoBookJsonLdInput,
  type SeoReadingDocumentJsonLdInput,
  type SeoRecipeIngredientInput,
  type SeoRecipeJsonLdInput,
  type SeoRecipeStepInput,
  type SeoRouteDescriptor,
  type SeoStoryJsonLdInput,
  type SpecialtyStory,
  SpecialtyStorySchema,
  sanitizeReadingSourceId,
  scrubLivingNames,
  serializeMilestonesToIcs,
  serializePodcastChaptersJson,
  serializePodcastFeedXml,
  tryValidateArchiveBundle,
} from '@kinloom/core';
import {
  compileHtmlHeadOgRewriter,
  type RssFeedDiscoveryLink,
  renderRouteOgHeadTags,
} from '@kinloom/server/og-head';
import type sharpType from 'sharp';
import { CliValidationError } from '../errors.js';
import { loadArchiveDataDir } from './dataFiles.js';

type SharpFn = typeof sharpType;
let sharpModulePromise: Promise<SharpFn> | null = null;
async function getSharp(): Promise<SharpFn> {
  if (sharpModulePromise === null) {
    sharpModulePromise = import('sharp').then((mod) => {
      const candidate: unknown = mod.default;
      if (typeof candidate !== 'function') {
        throw new Error('Failed to load sharp module');
      }
      return candidate as SharpFn;
    });
  }
  return sharpModulePromise;
}

export type StaticOgSvgRasterizer = (svgMarkup: string, width: number, height: number) => Promise<Buffer>;

export interface PrerenderStaticCommandOptions {
  readonly distDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly configPath?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly canonicalOrigin?: string | undefined;
  readonly mediaDir?: string | undefined;
  readonly referenceYear?: number | undefined;
  readonly cwd?: string | undefined;
  readonly concurrency?: number | undefined;
  readonly rasterizeSvg?: StaticOgSvgRasterizer | undefined;
}

export interface PrerenderStaticCommandResult {
  readonly distDir: string;
  readonly baseUrl: string;
  readonly canonicalOrigin: string | null;
  readonly source: 'bundle' | 'yaml';
  readonly htmlFilesWritten: number;
  readonly ogImagesWritten: number;
  readonly secondaryRoutesWritten: number;
  readonly storyRoutesWritten: number;
  readonly recipeRoutesWritten: number;
  readonly readingRoutesWritten: number;
  readonly personRoutesWritten: number;
  readonly placeRoutesWritten: number;
  readonly skippedLivingPeople: number;
  readonly vignetteFallbacks: number;
  readonly sitemapWritten: boolean;
  readonly robotsWritten: boolean;
  readonly calendarFeedWritten: boolean;
  readonly podcastFeedWritten: boolean;
}

const MAX_CONCURRENCY = 16;
const DEFAULT_CONCURRENCY = Math.min(MAX_CONCURRENCY, Math.max(4, os.availableParallelism()));
const DEFAULT_FS_CONCURRENCY = Math.min(MAX_CONCURRENCY, Math.max(8, os.availableParallelism()));
const MAX_VIGNETTE_CACHE_ENTRIES = 512;
const VIGNETTE_WIDTH = 330;
const VIGNETTE_HEIGHT = 454;
const VIGNETTE_JPEG_QUALITY = 78;
const BOOK_PUBLISHING_PLUGIN_ID = 'kinloom-book-publishing';
const RECIPES_PLUGIN_ID = 'kinloom-recipes';
const MANAGED_PRERENDER_SUBDIRS = [
  'person',
  'place',
  'tree',
  'map',
  'kinship',
  'places',
  'time',
  'evidence',
] as const;

interface OgRasterCacheEntry {
  readonly svgHash: string;
  readonly rasterizerKey: string;
  readonly vignetteFallback: boolean;
  readonly inputHash?: string | undefined;
}

const customRasterizerCacheKeys = new WeakMap<object, string>();
let nextCustomRasterizerId = 1;

function resolveRasterizerCacheKey(customRasterize: unknown): string {
  if (typeof customRasterize !== 'function') {
    return 'default-sharp';
  }
  const existing = customRasterizerCacheKeys.get(customRasterize);
  if (existing !== undefined) {
    return existing;
  }
  const assigned = `custom-${nextCustomRasterizerId}`;
  nextCustomRasterizerId += 1;
  customRasterizerCacheKeys.set(customRasterize, assigned);
  return assigned;
}

function resolveOgCachePath(distDir: string): string {
  const hash = createHash('sha256').update(path.resolve(distDir)).digest('hex').slice(0, 24);
  return path.join(os.tmpdir(), 'kinloom-og-cache', `${hash}.json`);
}

async function loadOgRasterCache(cachePath: string): Promise<Map<string, OgRasterCacheEntry>> {
  const entries = new Map<string, OgRasterCacheEntry>();
  try {
    const raw = await readFile(cachePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as Record<string, unknown>)['version'] === 1 &&
      typeof (parsed as Record<string, unknown>)['entries'] === 'object' &&
      (parsed as Record<string, unknown>)['entries'] !== null
    ) {
      for (const [k, v] of Object.entries((parsed as { entries: Record<string, unknown> }).entries)) {
        if (
          typeof v === 'object' &&
          v !== null &&
          typeof (v as Record<string, unknown>)['svgHash'] === 'string' &&
          typeof (v as Record<string, unknown>)['rasterizerKey'] === 'string' &&
          typeof (v as Record<string, unknown>)['vignetteFallback'] === 'boolean'
        ) {
          const rawInputHash = (v as Record<string, unknown>)['inputHash'];
          entries.set(k, {
            svgHash: (v as { svgHash: string }).svgHash,
            rasterizerKey: (v as { rasterizerKey: string }).rasterizerKey,
            vignetteFallback: (v as { vignetteFallback: boolean }).vignetteFallback,
            ...(typeof rawInputHash === 'string' ? { inputHash: rawInputHash } : {}),
          });
        }
      }
    }
  } catch {
    // Missing or malformed cache is safely ignored.
  }
  return entries;
}

async function saveOgRasterCache(
  cachePath: string,
  entries: ReadonlyMap<string, OgRasterCacheEntry>
): Promise<void> {
  try {
    await mkdir(path.dirname(cachePath), { recursive: true });
    const obj: Record<string, OgRasterCacheEntry> = {};
    for (const [k, v] of entries) {
      obj[k] = v;
    }
    await writeFile(cachePath, JSON.stringify({ version: 1, entries: obj }), 'utf8');
  } catch {
    // Best-effort cache write; never fail prerender on temp-dir write errors.
  }
}

/**
 * Fail-closed cleanup of `dist/og/`: removes any PNG or subdirectory not in `expectedPaths`
 * so deleted, renamed, or newly living entities never leave stale OG cards behind.
 */
async function pruneStaleOgFiles(ogRootDir: string, expectedPaths: ReadonlySet<string>): Promise<void> {
  const walk = async (dirPath: string): Promise<boolean> => {
    let dirents: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try {
      dirents = await readdir(dirPath, { withFileTypes: true });
    } catch {
      return false;
    }
    let keptAny = false;
    for (const entry of dirents) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const childHasFiles = await walk(fullPath);
        if (childHasFiles) {
          keptAny = true;
        } else {
          await rmdir(fullPath).catch(() => undefined);
        }
      } else {
        const resolved = path.resolve(fullPath);
        if (expectedPaths.has(resolved)) {
          keptAny = true;
        } else {
          await rm(fullPath, { force: true }).catch(() => undefined);
        }
      }
    }
    return keptAny;
  };
  await walk(ogRootDir);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function loadStaticReadingsBundle(distDir: string, cwd: string): Promise<ReadingsBundle | null> {
  const candidates = [
    path.join(distDir, 'data', 'readings.json'),
    path.join(cwd, 'public', 'data', 'readings.json'),
  ];
  for (const candidate of candidates) {
    if (!(await fileExists(candidate))) {
      continue;
    }
    try {
      const raw: unknown = JSON.parse(await readFile(candidate, 'utf8'));
      const parsed = ReadingsBundleSchema.safeParse(raw);
      if (parsed.success) {
        return parsed.data;
      }
    } catch {
      // Ignore unreadable or malformed readings.json and try next candidate.
    }
  }
  return null;
}

/**
 * Normalizes a static archive base path (`/` or `/kinloom/`) with leading and trailing slashes
 * and zero duplicate slashes.
 */
export function normalizeStaticBaseUrl(raw?: string): string {
  return normalizePwaBaseUrl(raw);
}

/**
 * Validates that a person, place, or story slug/ID is safe to use as a single filesystem directory/file segment
 * under `dist/` without path traversal or directory escape.
 */
export function assertSafeStaticRouteSegment(
  segment: string,
  kind: 'person' | 'place' | 'story' | 'recipe' | 'episode' | 'reading'
): string {
  const trimmed = segment.trim();
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    /%2f|%5c|%00/i.test(trimmed)
  ) {
    throw new CliValidationError(
      `Unsafe ${kind} route segment '${segment}' cannot be pre-rendered into static dist/ paths.`
    );
  }
  return trimmed;
}

interface DirContainment {
  readonly rootDir: string;
  readonly rootPrefix: string;
  readonly assertWithin: (targetPath: string) => string;
  readonly joinWithin: (...segments: readonly string[]) => string;
}

function isFastSafeRelativeSuffix(suffix: string): boolean {
  const len = suffix.length;
  if (len === 0) {
    return false;
  }
  if (suffix.charCodeAt(0) === 46 || suffix.charCodeAt(len - 1) === 47) {
    return false;
  }
  if (suffix.includes('\0') || suffix.includes('\\') || suffix.includes('//') || suffix.includes('/.')) {
    return false;
  }
  return true;
}

function createDirContainment(rootDir: string): DirContainment {
  const resolvedRoot = path.resolve(rootDir);
  const rootPrefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  const isPosixSep = path.sep === '/';

  const assertWithin = (targetPath: string): string => {
    if (targetPath.includes('\0')) {
      throw new CliValidationError(`Refusing to write outside target directory: ${targetPath}`);
    }
    if (isPosixSep && targetPath.startsWith(rootPrefix)) {
      const suffix = targetPath.slice(rootPrefix.length);
      if (isFastSafeRelativeSuffix(suffix)) {
        return targetPath;
      }
    }
    const resolvedTarget = path.resolve(targetPath);
    if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(rootPrefix)) {
      throw new CliValidationError(`Refusing to write outside target directory: ${resolvedTarget}`);
    }
    return resolvedTarget;
  };

  const joinWithin = (...segments: readonly string[]): string => {
    if (isPosixSep && segments.length > 0) {
      let fast = true;
      for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i];
        if (
          !seg ||
          seg.charCodeAt(0) === 47 ||
          seg.charCodeAt(0) === 46 ||
          seg.charCodeAt(seg.length - 1) === 47 ||
          seg.includes('\0') ||
          seg.includes('\\') ||
          seg.includes('//') ||
          seg.includes('/.')
        ) {
          fast = false;
          break;
        }
      }
      if (fast) {
        return `${rootPrefix}${segments.join('/')}`;
      }
    }
    return assertWithin(path.resolve(resolvedRoot, ...segments));
  };

  return { rootDir: resolvedRoot, rootPrefix, assertWithin, joinWithin };
}

function resolveContainedRelativePath(dir: DirContainment, relPath: string): string | null {
  if (relPath.includes('\0')) {
    return null;
  }
  if (path.sep === '/' && relPath.charCodeAt(0) !== 47 && isFastSafeRelativeSuffix(relPath)) {
    return `${dir.rootPrefix}${relPath}`;
  }
  const candidate = path.resolve(dir.rootDir, relPath);
  if (candidate !== dir.rootDir && !candidate.startsWith(dir.rootPrefix)) {
    return null;
  }
  return candidate;
}

/**
 * Validates that `targetPath` resolves strictly inside `rootDir` (or equals `rootDir`),
 * rejecting `..` escapes, null bytes, and sibling prefix collisions such as `/tmp/out2` vs `/tmp/out`.
 */
export function assertPathWithinDir(rootDir: string, targetPath: string): string {
  return createDirContainment(rootDir).assertWithin(targetPath);
}

function normalizeCanonicalOrigin(raw?: string | null, strict = false): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0) {
      return parsed.origin;
    }
  } catch {
    // Handled below.
  }
  if (strict) {
    throw new CliValidationError(
      `Invalid --canonical-origin '${trimmed}'. Expected an http:// or https:// origin such as https://archive.example.com.`
    );
  }
  return null;
}

/**
 * Builds a normalized URL for a static route or OG image path without duplicate slashes.
 */
export function buildStaticCanonicalUrl(
  canonicalOrigin: string | null,
  baseUrl: string,
  routeOrAssetPath: string
): string {
  const trimmed = routeOrAssetPath.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const normalizedBase = normalizeStaticBaseUrl(baseUrl);
  const cleanPath = trimmed.replace(/^\/+/, '');
  const joined = cleanPath ? joinPwaBasePath(normalizedBase, cleanPath) : normalizedBase;
  return canonicalOrigin ? `${canonicalOrigin}${joined}` : joined;
}

function hasExactSvgAttr(openTag: string, attrName: string, expectedValue: string): boolean {
  const needle = `${attrName}=`;
  let idx = openTag.indexOf(needle, 4);
  while (idx !== -1) {
    const prev = openTag.charCodeAt(idx - 1);
    if (prev === 32 || prev === 9 || prev === 10 || prev === 13) {
      const quote = openTag.charCodeAt(idx + needle.length);
      if (quote === 34 || quote === 39) {
        const valStart = idx + needle.length + 1;
        const valEnd = valStart + expectedValue.length;
        if (openTag.charCodeAt(valEnd) === quote && openTag.startsWith(expectedValue, valStart)) {
          return true;
        }
      }
    }
    idx = openTag.indexOf(needle, idx + needle.length);
  }
  return false;
}

function svgHasExactNativeDimensions(svgMarkup: string, width: number, height: number): boolean {
  const trimmed = svgMarkup.trimStart();
  const afterSvg = trimmed.charCodeAt(4);
  if (
    !trimmed.startsWith('<svg') ||
    (afterSvg !== 32 && afterSvg !== 9 && afterSvg !== 10 && afterSvg !== 13 && afterSvg !== 62)
  ) {
    return false;
  }
  const svgEnd = trimmed.indexOf('>', 4);
  if (svgEnd === -1) {
    return false;
  }
  const openTag = trimmed.slice(0, svgEnd + 1);
  return (
    hasExactSvgAttr(openTag, 'width', String(width)) && hasExactSvgAttr(openTag, 'height', String(height))
  );
}

let activeSharpScopedRuns = 0;
let savedSharpConcurrency: number | null = null;

async function withSharpSingleThreadPerJob<T>(
  enabled: boolean,
  fn: (prepareSharp: () => Promise<void>) => Promise<T>
): Promise<T> {
  if (!enabled) {
    return fn(async () => undefined);
  }
  let acquired = false;
  let acquiring: Promise<void> | null = null;
  const prepareSharp = (): Promise<void> => {
    if (acquired) {
      return Promise.resolve();
    }
    if (acquiring !== null) {
      return acquiring;
    }
    acquiring = (async () => {
      const sharp = await getSharp();
      if (activeSharpScopedRuns === 0) {
        const current = sharp.concurrency();
        if (current !== 1) {
          savedSharpConcurrency = current;
          sharp.concurrency(1);
        } else {
          savedSharpConcurrency = null;
        }
      }
      activeSharpScopedRuns += 1;
      acquired = true;
    })();
    return acquiring;
  };
  try {
    return await fn(prepareSharp);
  } finally {
    if (acquired) {
      activeSharpScopedRuns -= 1;
      if (activeSharpScopedRuns === 0 && savedSharpConcurrency !== null) {
        const restore = savedSharpConcurrency;
        savedSharpConcurrency = null;
        const sharp = await getSharp();
        sharp.concurrency(restore);
      }
    }
  }
}

/**
 * Rasterizes an OG SVG card into a PNG buffer at native 72 DPI with fast PNG compression
 * (level 3, adaptive filtering disabled) so libpng does not trial all 5 scanline filters
 * per row. Skips redundant resizing when the `<svg>` root already declares exact `width`
 * and `height` matching the requested pixel dimensions.
 */
export async function defaultRasterizeSvgToPng(
  svgMarkup: string,
  width: number,
  height: number
): Promise<Buffer> {
  const sharp = await getSharp();
  let pipeline = sharp(Buffer.from(svgMarkup, 'utf8'), { density: 72 });
  if (!svgHasExactNativeDimensions(svgMarkup, width, height)) {
    pipeline = pipeline.resize(width, height, { fit: 'fill' });
  }
  return pipeline.png({ compressionLevel: 3, adaptiveFiltering: false }).toBuffer();
}

type VignettePromiseCache = Map<string, Promise<string | null>>;

const MAX_STORY_VIGNETTE_BYTES = 2 * 1024 * 1024;

function isJpegOrPngMagicBytes(buf: Buffer): boolean {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return true;
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return true;
  }
  return false;
}

function encodeStaticMediaKeyPath(mediaKey: string): string {
  return mediaKey
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

async function resolveStaticAudioByteSize(
  mediaKey: string,
  searchDirs: readonly DirContainment[]
): Promise<number | null> {
  const variants = normalizeStaticMediaKeyVariants(mediaKey);
  for (const dir of searchDirs) {
    for (const relPath of variants) {
      const candidate = resolveContainedRelativePath(dir, relPath);
      if (!candidate) {
        continue;
      }
      try {
        const info = await stat(candidate);
        if (info.isFile() && info.size > 0) {
          return info.size;
        }
      } catch {
        // Continue searching remaining directories/variants.
      }
    }
  }
  return null;
}

function normalizeStaticMediaKeyVariants(rawPath: string | null | undefined): readonly string[] {
  const trimmed = rawPath?.trim();
  if (
    !trimmed ||
    trimmed.includes('://') ||
    trimmed.startsWith('//') ||
    trimmed.includes(':') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return [];
  }
  const normalized = trimmed.replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    return [];
  }
  return normalized.startsWith('media/') || normalized.startsWith('sources/')
    ? [normalized]
    : [`media/${normalized}`, normalized];
}

async function loadLocalVignetteDataUri(
  mediaPath: string | null | undefined,
  searchDirs: readonly DirContainment[],
  position: 'north' | 'attention',
  cache: VignettePromiseCache,
  validation?: { readonly maxBytes?: number; readonly allowedRasterOnly?: boolean }
): Promise<string | null> {
  const trimmed = mediaPath?.trim();
  if (
    !trimmed ||
    /^https?:\/\//i.test(trimmed) ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('//') ||
    trimmed.includes(':') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return null;
  }
  const normalizedRel = trimmed.replace(/^\/+/, '');
  if (!normalizedRel || normalizedRel.includes('..') || normalizedRel.includes('\0')) {
    return null;
  }

  for (const dir of searchDirs) {
    const candidate = resolveContainedRelativePath(dir, normalizedRel);
    if (!candidate) {
      continue;
    }
    const validationKey = `${validation?.maxBytes ?? ''}:${validation?.allowedRasterOnly ? '1' : '0'}`;
    const cacheKey = `${candidate}\0${position}\0${validationKey}`;
    const cachedBeforeAccess = cache.get(cacheKey);
    if (cachedBeforeAccess) {
      return cachedBeforeAccess;
    }
    if (!(await fileExists(candidate))) {
      continue;
    }
    const cachedAfterAccess = cache.get(cacheKey);
    if (cachedAfterAccess) {
      return cachedAfterAccess;
    }
    const loadPromise = (async (): Promise<string | null> => {
      try {
        const raw = await readFile(candidate);
        if (
          validation?.maxBytes !== undefined &&
          (raw.byteLength <= 0 || raw.byteLength > validation.maxBytes)
        ) {
          return null;
        }
        if (validation?.allowedRasterOnly && !isJpegOrPngMagicBytes(raw)) {
          return null;
        }
        const sharp = await getSharp();
        const compressed = await sharp(raw)
          .rotate()
          .resize(VIGNETTE_WIDTH, VIGNETTE_HEIGHT, { fit: 'cover', position })
          .jpeg({ quality: VIGNETTE_JPEG_QUALITY })
          .toBuffer();
        return `data:image/jpeg;base64,${compressed.toString('base64')}`;
      } catch {
        return null;
      }
    })();
    if (cache.size >= MAX_VIGNETTE_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(cacheKey, loadPromise);
    return loadPromise;
  }
  return null;
}

async function loadFirstLocalVignetteDataUri(
  candidates: readonly (string | null | undefined)[],
  searchDirs: readonly DirContainment[],
  position: 'north' | 'attention',
  cache: VignettePromiseCache,
  validation?: { readonly maxBytes?: number; readonly allowedRasterOnly?: boolean }
): Promise<string | null> {
  const seen = new Set<string>();
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    const loaded = await loadLocalVignetteDataUri(trimmed, searchDirs, position, cache, validation);
    if (loaded) {
      return loaded;
    }
  }
  return null;
}

type VignetteStatCache = Map<string, Promise<string | null>>;

function hashOgInput(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function statFileFingerprint(candidate: string, statCache: VignetteStatCache): Promise<string | null> {
  const existing = statCache.get(candidate);
  if (existing) {
    return existing;
  }
  const promise = (async (): Promise<string | null> => {
    try {
      const info = await stat(candidate, { bigint: true });
      if (!info.isFile()) {
        return null;
      }
      return `${candidate}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}`;
    } catch {
      return null;
    }
  })();
  statCache.set(candidate, promise);
  return promise;
}

async function fingerprintLocalVignetteCandidate(
  mediaPath: string | null | undefined,
  searchDirs: readonly DirContainment[],
  statCache: VignetteStatCache,
  validation?: { readonly maxBytes?: number; readonly allowedRasterOnly?: boolean }
): Promise<string | null> {
  const trimmed = mediaPath?.trim();
  if (
    !trimmed ||
    /^https?:\/\//i.test(trimmed) ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('//') ||
    trimmed.includes(':') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return null;
  }
  const normalizedRel = trimmed.replace(/^\/+/, '');
  if (!normalizedRel || normalizedRel.includes('..') || normalizedRel.includes('\0')) {
    return null;
  }
  const validationTag = `${validation?.maxBytes ?? ''}:${validation?.allowedRasterOnly ? '1' : '0'}`;
  for (const dir of searchDirs) {
    const candidate = resolveContainedRelativePath(dir, normalizedRel);
    if (!candidate) {
      continue;
    }
    const fp = await statFileFingerprint(candidate, statCache);
    if (fp !== null) {
      return `${fp}:${validationTag}`;
    }
  }
  return null;
}

async function fingerprintFirstLocalVignette(
  candidates: readonly (string | null | undefined)[],
  searchDirs: readonly DirContainment[],
  statCache: VignetteStatCache,
  validation?: { readonly maxBytes?: number; readonly allowedRasterOnly?: boolean }
): Promise<readonly string[]> {
  const seen = new Set<string>();
  const fingerprints: string[] = [];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    const fp = await fingerprintLocalVignetteCandidate(trimmed, searchDirs, statCache, validation);
    if (fp !== null) {
      fingerprints.push(fp);
    }
  }
  return fingerprints;
}

async function resolveSiteConfig(
  cwd: string,
  explicitConfigPath: string | undefined,
  dataDir: string | undefined
): Promise<KinloomSiteConfig> {
  const candidates: string[] = [];
  if (explicitConfigPath?.trim()) {
    const resolved = path.resolve(cwd, explicitConfigPath.trim());
    if (!(await fileExists(resolved))) {
      throw new CliValidationError(`Config file not found at ${resolved}.`);
    }
    candidates.push(resolved);
  } else {
    candidates.push(path.resolve(cwd, 'kinloom.config.yaml'));
    if (dataDir) {
      candidates.push(path.resolve(cwd, dataDir, 'kinloom.config.yaml'));
    }
    candidates.push(path.resolve(cwd, 'data', 'kinloom.config.yaml'));
  }

  for (const candidate of candidates) {
    if (await fileExists(candidate)) {
      const rawYaml = await readFile(candidate, 'utf8');
      try {
        return parseKinloomConfigYaml(rawYaml);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new CliValidationError(`Invalid kinloom.config.yaml at ${candidate}: ${msg}`);
      }
    }
  }

  throw new CliValidationError(
    `Could not locate kinloom.config.yaml. Pass --config <path> or place kinloom.config.yaml in ${cwd}.`
  );
}

interface LoadedPublicEntities {
  readonly source: 'bundle' | 'yaml';
  readonly people: readonly (Person | RawPerson)[];
  readonly privacyPeople: readonly (Person | RawPerson)[];
  readonly places: readonly Place[];
  readonly events: readonly RawEvent[];
  readonly narratives: readonly Narrative[];
  readonly media: readonly MediaItem[];
  /** Raw media list in YAML mode (and compiled bundle media in bundle mode) for fail-closed living-link redaction. */
  readonly privacyMedia: readonly MediaItem[];
}

async function loadPublicArchiveEntities(params: {
  readonly cwd: string;
  readonly distDir: string;
  readonly dataDir: string | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear: number;
}): Promise<LoadedPublicEntities> {
  const { cwd, distDir, dataDir, siteConfig, referenceYear } = params;
  const bundlePath = path.join(distDir, 'data', 'archive.json');
  const explicitDataDir = dataDir?.trim() ? path.resolve(cwd, dataDir.trim()) : null;

  if (!explicitDataDir && (await fileExists(bundlePath))) {
    const rawJson = await readFile(bundlePath, 'utf8');
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJson);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new CliValidationError(`Failed to parse compiled bundle at ${bundlePath}: ${msg}`);
    }
    const bundle = tryValidateArchiveBundle(parsedJson) ?? ArchiveBundleSchema.parse(parsedJson);
    const filtered = applyPrivacyFilter(bundle.people, [], [], 'public', {
      privacy: siteConfig.privacy,
      referenceYear,
    });
    return {
      source: 'bundle',
      people: filtered.people,
      privacyPeople: bundle.people,
      places: bundle.places,
      events: bundle.events,
      narratives: bundle.narratives ?? [],
      media: bundle.media ?? [],
      privacyMedia: bundle.media ?? [],
    };
  }

  const resolvedDataDir = explicitDataDir ?? path.resolve(cwd, 'data');
  if (!(await fileExists(resolvedDataDir))) {
    throw new CliValidationError(
      `No compiled bundle at ${bundlePath} and no YAML data directory at ${resolvedDataDir}. Pass --data <dir> or build dist/data/archive.json first.`
    );
  }

  const rawArchive = await loadArchiveDataDir(resolvedDataDir);
  const compiled = compileArchive({
    people: rawArchive.people,
    events: rawArchive.events,
    places: rawArchive.places,
    sources: rawArchive.sources,
    kinship: rawArchive.kinship,
    media: rawArchive.media,
    narratives: rawArchive.narratives,
    siteConfig,
    mode: 'public',
    referenceYear,
  });
  const filtered = applyPrivacyFilter(compiled.bundle.people, [], [], 'public', {
    privacy: siteConfig.privacy,
    referenceYear,
    cloneInputs: false,
  });
  return {
    source: 'yaml',
    people: filtered.people,
    privacyPeople: rawArchive.people,
    places: rawArchive.places,
    events: rawArchive.events,
    narratives: rawArchive.narratives,
    media: compiled.bundle.media ?? [],
    privacyMedia: rawArchive.media,
  };
}

function renderSiteCardSvg(spec: ResolvedBrandSpec): string {
  return renderOgCardSvg({
    kicker: 'FAMILY ARCHIVE',
    title: spec.title,
    subtitle: spec.subtitle,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

function formatStaticPlaceTypeBadge(placeType: Place['place_type']): string {
  switch (placeType) {
    case 'country':
      return 'Country';
    case 'state':
      return 'State';
    case 'county':
      return 'County';
    case 'town':
      return 'Town & Settlement';
    case 'homestead':
      return 'Homestead';
  }
}

function normalizeConcurrency(raw: number | undefined): number {
  if (raw === undefined || Number.isNaN(raw)) {
    return DEFAULT_CONCURRENCY;
  }
  return Math.max(1, Math.min(MAX_CONCURRENCY, Math.floor(raw)));
}

interface SharedAbortState {
  aborted: boolean;
  firstError: unknown;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  sharedAbort?: SharedAbortState
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  const limit = Math.max(1, Math.min(normalizeConcurrency(concurrency), items.length));
  const state: SharedAbortState = sharedAbort ?? { aborted: false, firstError: undefined };
  let cursor = 0;
  const runners: Promise<void>[] = [];
  for (let i = 0; i < limit; i += 1) {
    runners.push(
      (async () => {
        while (!state.aborted && cursor < items.length) {
          const idx = cursor;
          cursor += 1;
          const item = items[idx];
          if (item !== undefined) {
            try {
              await worker(item, idx);
            } catch (err: unknown) {
              if (!state.aborted) {
                state.aborted = true;
                state.firstError = err;
              }
              return;
            }
          }
        }
      })()
    );
  }
  await Promise.all(runners);
  if (!sharedAbort && state.aborted) {
    throw state.firstError;
  }
}

async function pruneStaleManagedSubdirFiles(
  rootDir: string,
  expectedPaths: ReadonlySet<string>
): Promise<void> {
  const walk = async (dirPath: string): Promise<boolean> => {
    let dirents: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try {
      dirents = await readdir(dirPath, { withFileTypes: true });
    } catch {
      return false;
    }
    let keptAny = false;
    for (const entry of dirents) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const childHasFiles = await walk(fullPath);
        if (childHasFiles) {
          keptAny = true;
        } else {
          await rmdir(fullPath).catch(() => undefined);
        }
      } else {
        const resolved = path.resolve(fullPath);
        if (expectedPaths.has(resolved)) {
          keptAny = true;
        } else {
          await rm(fullPath, { force: true }).catch(() => undefined);
        }
      }
    }
    return keptAny;
  };
  const keptRoot = await walk(rootDir);
  if (!keptRoot) {
    await rmdir(rootDir).catch(() => undefined);
  }
}

async function pruneStaleSharedPrerenderHtmlDir(
  distContainment: DirContainment,
  subdirName: 'books' | 'stories' | 'recipes',
  cleanChildSubdirs: boolean,
  expectedPaths: ReadonlySet<string>
): Promise<void> {
  const dirPath = distContainment.joinWithin(subdirName);
  let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }
  const dirContainment = createDirContainment(dirPath);
  const indexPath = dirContainment.joinWithin('index.html');
  if (!expectedPaths.has(path.resolve(indexPath))) {
    await rm(indexPath, { force: true });
  }
  if (!cleanChildSubdirs) {
    return;
  }
  const childDirs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  await runWithConcurrency(childDirs, DEFAULT_FS_CONCURRENCY, async (childName) => {
    const childDir = dirContainment.joinWithin(childName);
    const childIndex = createDirContainment(childDir).joinWithin('index.html');
    if (!expectedPaths.has(path.resolve(childIndex))) {
      await rm(childIndex, { force: true });
      try {
        await rmdir(childDir);
      } catch {
        // Preserve non-empty subdirectories that contain compiled data or media assets.
      }
    }
  });
}

async function discoverCompiledStories(distDir: string, cwd: string): Promise<readonly SpecialtyStory[]> {
  const candidateDirs = [path.join(distDir, 'stories'), path.resolve(cwd, 'public', 'stories')];
  const storiesBySlug = new Map<string, SpecialtyStory>();
  const seenDirs = new Set<string>();

  for (const dir of candidateDirs) {
    const resolvedDir = path.resolve(dir);
    if (seenDirs.has(resolvedDir) || !(await fileExists(resolvedDir))) {
      continue;
    }
    seenDirs.add(resolvedDir);
    const dirContainment = createDirContainment(resolvedDir);
    const entries = await readdir(resolvedDir, { withFileTypes: true });
    const jsonFiles = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.story.json'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    const parsedByIndex = new Array<SpecialtyStory | null>(jsonFiles.length).fill(null);
    await runWithConcurrency(jsonFiles, DEFAULT_FS_CONCURRENCY, async (fileName, idx) => {
      const filePath = dirContainment.joinWithin(fileName);
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(await readFile(filePath, 'utf8'));
      } catch {
        return;
      }
      const parsed = SpecialtyStorySchema.safeParse(parsedJson);
      if (parsed.success) {
        parsedByIndex[idx] = parsed.data;
      }
    });

    for (const story of parsedByIndex) {
      if (story && !storiesBySlug.has(story.slug)) {
        storiesBySlug.set(story.slug, story);
      }
    }
  }

  return Array.from(storiesBySlug.values()).sort((a, b) => a.slug.localeCompare(b.slug));
}

interface StaticDiscoveredRecipe {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly ingredients: readonly SeoRecipeIngredientInput[];
  readonly steps: readonly SeoRecipeStepInput[];
  readonly prepMinutes: number | null;
  readonly cookMinutes: number | null;
  readonly servings: string;
  readonly course: string;
  readonly tags: readonly string[];
  readonly sourceEra: string;
  readonly attributedPersonId: string | null;
  readonly attributedPersonName: string | null;
  readonly coverPhotoUrl: string | null;
}

function asNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asNullableFiniteMinutes(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function parseStaticRecipeRecord(raw: unknown): StaticDiscoveredRecipe | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const slug = asNonEmptyString(rec['slug']);
  const title = asNonEmptyString(rec['title']);
  if (!slug || !title) {
    return null;
  }

  const ingredients: SeoRecipeIngredientInput[] = [];
  if (Array.isArray(rec['ingredients'])) {
    for (const entry of rec['ingredients']) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed) {
          ingredients.push(trimmed);
        }
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const ing = entry as Record<string, unknown>;
        const item = asNonEmptyString(ing['item']);
        if (item) {
          ingredients.push({
            quantity: asNonEmptyString(ing['quantity']),
            unit: asNonEmptyString(ing['unit']),
            item,
            note: asNonEmptyString(ing['note']),
            group: asNonEmptyString(ing['group']),
          });
        }
      }
    }
  }

  const steps: SeoRecipeStepInput[] = [];
  if (Array.isArray(rec['steps'])) {
    for (const entry of rec['steps']) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed) {
          steps.push(trimmed);
        }
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const step = entry as Record<string, unknown>;
        const instruction = asNonEmptyString(step['instruction']);
        if (instruction) {
          steps.push({
            instruction,
            note: asNonEmptyString(step['note']),
          });
        }
      }
    }
  }

  const tags: string[] = [];
  if (Array.isArray(rec['tags'])) {
    for (const tag of rec['tags']) {
      const clean = asNonEmptyString(tag);
      if (clean) {
        tags.push(clean);
      }
    }
  }

  const attributedObj =
    rec['attributed_person'] &&
    typeof rec['attributed_person'] === 'object' &&
    !Array.isArray(rec['attributed_person'])
      ? (rec['attributed_person'] as Record<string, unknown>)
      : null;
  const attributedPersonId =
    asNonEmptyString(rec['attributed_person_id']) || asNonEmptyString(attributedObj?.['id']) || null;
  const attributedPersonName =
    asNonEmptyString(attributedObj?.['full_name']) || asNonEmptyString(rec['attributed_person_name']) || null;

  return {
    slug,
    title,
    summary: asNonEmptyString(rec['summary']),
    ingredients,
    steps,
    prepMinutes: asNullableFiniteMinutes(rec['prep_minutes'] ?? rec['prepMinutes']),
    cookMinutes: asNullableFiniteMinutes(rec['cook_minutes'] ?? rec['cookMinutes']),
    servings: asNonEmptyString(rec['servings']),
    course: asNonEmptyString(rec['course']) || 'other',
    tags,
    sourceEra: asNonEmptyString(rec['source_era'] ?? rec['sourceEra']),
    attributedPersonId,
    attributedPersonName,
    coverPhotoUrl: asNonEmptyString(rec['cover_photo_url'] ?? rec['coverPhotoUrl']) || null,
  };
}

async function discoverStaticRecipes(
  distDir: string,
  cwd: string
): Promise<readonly StaticDiscoveredRecipe[]> {
  const recipesBySlug = new Map<string, StaticDiscoveredRecipe>();
  const addRecipe = (raw: unknown): void => {
    const parsed = parseStaticRecipeRecord(raw);
    if (parsed && !recipesBySlug.has(parsed.slug)) {
      recipesBySlug.set(parsed.slug, parsed);
    }
  };

  const catalogFiles = [
    path.join(distDir, 'recipes', 'catalog.json'),
    path.resolve(cwd, 'public', 'recipes', 'catalog.json'),
    path.join(distDir, 'data', 'recipes.json'),
    path.resolve(cwd, 'public', 'data', 'recipes.json'),
  ];
  const uniqueCatalogFiles: string[] = [];
  const seenFiles = new Set<string>();
  for (const filePath of catalogFiles) {
    const resolved = path.resolve(filePath);
    if (!seenFiles.has(resolved)) {
      seenFiles.add(resolved);
      uniqueCatalogFiles.push(resolved);
    }
  }
  const parsedCatalogs = await Promise.all(
    uniqueCatalogFiles.map(async (resolved): Promise<unknown> => {
      try {
        return JSON.parse(await readFile(resolved, 'utf8'));
      } catch {
        return null;
      }
    })
  );
  for (const parsedJson of parsedCatalogs) {
    if (Array.isArray(parsedJson)) {
      for (const item of parsedJson) {
        addRecipe(item);
      }
    } else if (parsedJson && typeof parsedJson === 'object') {
      const list = (parsedJson as Record<string, unknown>)['recipes'];
      if (Array.isArray(list)) {
        for (const item of list) {
          addRecipe(item);
        }
      }
    }
  }

  const candidateDirs = [path.join(distDir, 'recipes'), path.resolve(cwd, 'public', 'recipes')];
  const seenDirs = new Set<string>();
  for (const dir of candidateDirs) {
    const resolvedDir = path.resolve(dir);
    if (seenDirs.has(resolvedDir) || !(await fileExists(resolvedDir))) {
      continue;
    }
    seenDirs.add(resolvedDir);
    const dirContainment = createDirContainment(resolvedDir);
    const entries = await readdir(resolvedDir, { withFileTypes: true });
    const jsonFiles = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.recipe.json'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
    const parsedByIndex = new Array<unknown>(jsonFiles.length).fill(null);
    await runWithConcurrency(jsonFiles, DEFAULT_FS_CONCURRENCY, async (fileName, idx) => {
      const filePath = dirContainment.joinWithin(fileName);
      try {
        parsedByIndex[idx] = JSON.parse(await readFile(filePath, 'utf8'));
      } catch {
        // Ignore malformed static recipe files.
      }
    });
    for (const raw of parsedByIndex) {
      if (raw !== null) {
        addRecipe(raw);
      }
    }
  }

  return Array.from(recipesBySlug.values()).sort((a, b) => a.slug.localeCompare(b.slug));
}

async function isStaticRasterArtworkFile(
  mediaPath: string | null | undefined,
  searchDirs: readonly DirContainment[]
): Promise<boolean> {
  const trimmed = mediaPath?.trim();
  if (
    !trimmed ||
    /^https?:\/\//i.test(trimmed) ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('//') ||
    trimmed.includes(':') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return false;
  }
  const normalizedRel = trimmed.replace(/^\/+/, '');
  if (!normalizedRel || normalizedRel.includes('..') || normalizedRel.includes('\0')) {
    return false;
  }
  const candidates = normalizedRel.startsWith('media/')
    ? [normalizedRel]
    : [`media/${normalizedRel}`, normalizedRel];
  for (const dir of searchDirs) {
    for (const relCandidate of candidates) {
      const candidate = resolveContainedRelativePath(dir, relCandidate);
      if (!candidate) {
        continue;
      }
      if (!(await fileExists(candidate))) {
        continue;
      }
      try {
        const raw = await readFile(candidate);
        return raw.byteLength > 0 && raw.byteLength <= MAX_STORY_VIGNETTE_BYTES && isJpegOrPngMagicBytes(raw);
      } catch {
        return false;
      }
    }
  }
  return false;
}

async function loadStaticPublicBookManifest(
  distContainment: DirContainment
): Promise<BookPublishedManifest | null> {
  const manifestPath = distContainment.joinWithin('books', 'manifest.json');
  if (!(await fileExists(manifestPath))) {
    return null;
  }
  try {
    const raw: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
    const parsed = BookPublishedManifestSchema.safeParse(raw);
    if (!parsed.success || parsed.data.edition !== 'public' || parsed.data.artifacts.length === 0) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

interface HtmlWriteJob {
  readonly kind: 'html';
  readonly targetPath: string;
  readonly dirPath: string;
  readonly routePath: string;
  readonly route: SeoRouteDescriptor;
  readonly metadata: RouteOgMetadata;
  readonly person?: RawPerson | null | undefined;
  readonly place?: Place | null | undefined;
  readonly recipe?: SeoRecipeJsonLdInput | null | undefined;
  readonly story?: SeoStoryJsonLdInput | null | undefined;
  readonly book?: SeoBookJsonLdInput | null | undefined;
  readonly readingDocument?: SeoReadingDocumentJsonLdInput | null | undefined;
}

interface OgRenderJob {
  readonly kind: 'og';
  readonly outputPath: string;
  readonly dirPath: string;
  readonly renderSvg: () => Promise<{ svg: string; fallbackSvg: (() => string) | null }>;
  readonly preHashKey?: (() => Promise<string>) | undefined;
}

/**
 * Pre-renders per-route static SPA HTML shells (using canonical slugs) and 1200x630 PNG
 * Open Graph preview cards into `dist/` for static GitHub Pages deployments while wiping
 * stale prerendered outputs and failing closed on living people and living-only places.
 *
 * Living-person privacy state: inputs are always filtered through `applyPrivacyFilter(..., 'public')`,
 * and any person failing `isPersonLivingPublic` or returning `redacted: true` from
 * `resolveRouteOgMetadata` produces zero HTML or PNG files.
 */
export async function runPrerenderStaticCommand(
  options: PrerenderStaticCommandOptions = {}
): Promise<PrerenderStaticCommandResult> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const distDir = path.resolve(cwd, options.distDir?.trim() || 'dist');
  const distContainment = createDirContainment(distDir);
  const ogDir = distContainment.joinWithin('og');
  const ogContainment = createDirContainment(ogDir);
  const indexHtmlPath = distContainment.joinWithin('index.html');

  const templateHtmlPromise = readFile(indexHtmlPath, 'utf8').catch(() => null);
  const siteConfigPromise = resolveSiteConfig(cwd, options.configPath, options.dataDir).then(
    (config) => ({ ok: true as const, config }),
    (error: unknown) => ({ ok: false as const, error })
  );

  const templateHtml = await templateHtmlPromise;
  if (templateHtml === null) {
    throw new CliValidationError(
      `Missing built SPA entry at ${indexHtmlPath}. Run \`vite build\` before \`kinloom prerender-static\`.`
    );
  }

  const siteConfigOutcome = await siteConfigPromise;
  if (!siteConfigOutcome.ok) {
    throw siteConfigOutcome.error;
  }
  const siteConfig = siteConfigOutcome.config;
  const effectiveSiteConfig: KinloomSiteConfig = parseKinloomConfig({
    ...siteConfig,
    brand: {
      ...siteConfig.brand,
      dynamicOg: true,
    },
  });
  const spec = resolveBrandSpec(effectiveSiteConfig);

  let parsedCanonical: URL | null = null;
  if (spec.canonicalUrl && normalizeCanonicalOrigin(spec.canonicalUrl, false)) {
    try {
      parsedCanonical = new URL(spec.canonicalUrl);
    } catch {
      parsedCanonical = null;
    }
  }
  const canonicalUrlOrigin = parsedCanonical?.origin ?? null;
  const canonicalUrlBase = parsedCanonical ? normalizeStaticBaseUrl(parsedCanonical.pathname) : null;

  const explicitOrigin =
    options.canonicalOrigin !== undefined
      ? normalizeCanonicalOrigin(options.canonicalOrigin, true)
      : normalizeCanonicalOrigin(process.env['VITE_CANONICAL_ORIGIN'], false);
  const canonicalOrigin = explicitOrigin ?? canonicalUrlOrigin;

  const envBasePath = process.env['VITE_BASE_PATH']?.trim();
  const rawBaseUrl =
    options.baseUrl !== undefined ? options.baseUrl : envBasePath ? envBasePath : (canonicalUrlBase ?? '/');
  const baseUrl = normalizeStaticBaseUrl(rawBaseUrl);

  const referenceYear =
    options.referenceYear ?? siteConfig.privacy.referenceYear ?? new Date().getUTCFullYear();

  const { source, people, privacyPeople, places, events, narratives, media, privacyMedia } =
    await loadPublicArchiveEntities({
      cwd,
      distDir,
      dataDir: options.dataDir,
      siteConfig,
      referenceYear,
    });

  const buildCanonicalUrl = (routeOrAssetPath: string): string => {
    const trimmed = routeOrAssetPath.trim();
    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }
    const cleanPath = trimmed.replace(/^\/+/, '');
    const joined = cleanPath ? joinPwaBasePath(baseUrl, cleanPath) : baseUrl;
    return canonicalOrigin ? `${canonicalOrigin}${joined}` : joined;
  };

  const rewriteTemplateHead = compileHtmlHeadOgRewriter(templateHtml);
  const rasterizeSvg = options.rasterizeSvg ?? defaultRasterizeSvgToPng;
  const mediaSearchDirs = [
    ...(options.mediaDir?.trim() ? [path.resolve(cwd, options.mediaDir.trim())] : []),
    distDir,
    path.resolve(cwd, 'public'),
  ].map(createDirContainment);

  // Active HTML files are overwritten in place and any stale files or directories
  // (from deleted, renamed, or newly living entities) are pruned fail-closed against
  // `expectedHtmlPaths` and `expectedOgPaths` after route planning.
  const wipePromise = Promise.resolve();
  let wipeSettled = false;

  try {
    const ensuredDirSet = new Set<string>([distDir]);
    const ensuredDirsInFlight = new Map<string, Promise<void>>();
    const ensureDir = (dirPath: string): Promise<void> | undefined => {
      if (ensuredDirSet.has(dirPath)) {
        return undefined;
      }
      const existing = ensuredDirsInFlight.get(dirPath);
      if (existing) {
        return existing;
      }
      const created = mkdir(dirPath, { recursive: true }).then(() => {
        ensuredDirSet.add(dirPath);
        ensuredDirsInFlight.delete(dirPath);
      });
      ensuredDirsInFlight.set(dirPath, created);
      return created;
    };

    const vignetteCache: VignettePromiseCache = new Map();
    const vignetteStatCache: VignetteStatCache = new Map();
    const htmlJobsByPath = new Map<string, HtmlWriteJob>();
    const enqueueRouteHtml = (
      targetPath: string,
      routePath: string,
      route: SeoRouteDescriptor,
      metadata: RouteOgMetadata,
      entity?: {
        readonly person?: RawPerson | null | undefined;
        readonly place?: Place | null | undefined;
        readonly recipe?: SeoRecipeJsonLdInput | null | undefined;
        readonly story?: SeoStoryJsonLdInput | null | undefined;
        readonly book?: SeoBookJsonLdInput | null | undefined;
        readonly readingDocument?: SeoReadingDocumentJsonLdInput | null | undefined;
      },
      precomputedDirPath?: string
    ): void => {
      const safeTarget = distContainment.assertWithin(targetPath);
      htmlJobsByPath.set(safeTarget, {
        kind: 'html',
        targetPath: safeTarget,
        dirPath: precomputedDirPath ?? path.dirname(safeTarget),
        routePath,
        route,
        metadata,
        ...(entity?.person !== undefined ? { person: entity.person } : {}),
        ...(entity?.place !== undefined ? { place: entity.place } : {}),
        ...(entity?.recipe !== undefined ? { recipe: entity.recipe } : {}),
        ...(entity?.story !== undefined ? { story: entity.story } : {}),
        ...(entity?.book !== undefined ? { book: entity.book } : {}),
        ...(entity?.readingDocument !== undefined ? { readingDocument: entity.readingDocument } : {}),
      });
    };

    let secondaryRoutesWritten = 0;
    let storyRoutesWritten = 0;
    let recipeRoutesWritten = 0;
    let readingRoutesWritten = 0;
    let personRoutesWritten = 0;
    let placeRoutesWritten = 0;
    let skippedLivingPeople = 0;
    let vignetteFallbacks = 0;

    const ogJobsByPath = new Map<string, OgRenderJob>();
    const enqueueOgJob = (
      outputPath: string,
      renderSvg: () => Promise<{ svg: string; fallbackSvg: (() => string) | null }>,
      precomputedDirPath?: string,
      preHashKey?: () => Promise<string>
    ): void => {
      const safeOutputPath = ogContainment.assertWithin(outputPath);
      ogJobsByPath.set(safeOutputPath, {
        kind: 'og',
        outputPath: safeOutputPath,
        dirPath: precomputedDirPath ?? path.dirname(safeOutputPath),
        renderSvg,
        ...(preHashKey ? { preHashKey } : {}),
      });
    };

    const ogPersonDir = ogContainment.joinWithin('person');
    const ogPlaceDir = ogContainment.joinWithin('place');
    const ogStoryDir = ogContainment.joinWithin('story');
    const ogRecipeDir = ogContainment.joinWithin('recipe');

    // 1. Site root (dist/index.html & dist/404.html) + dist/og/site.png
    const siteMeta = resolveRouteOgMetadata({
      siteConfig: effectiveSiteConfig,
      route: { kind: 'site' },
      referenceYear,
    });
    enqueueRouteHtml(indexHtmlPath, '', { kind: 'site' }, siteMeta, undefined, distDir);
    enqueueRouteHtml(
      distContainment.joinWithin('404.html'),
      '',
      { kind: 'site' },
      siteMeta,
      undefined,
      distDir
    );
    enqueueOgJob(
      ogContainment.joinWithin('site.png'),
      async () => ({
        svg: renderSiteCardSvg(spec),
        fallbackSvg: null,
      }),
      ogDir
    );

    // 2. Discover read-only compiled static sidecars in parallel with the directory wipe
    const [hasBooksManifestFile, discoveredRecipes, discoveredStories, readingsBundle] = await Promise.all([
      fileExists(distContainment.joinWithin('books', 'manifest.json')),
      discoverStaticRecipes(distDir, cwd),
      discoverCompiledStories(distDir, cwd),
      loadStaticReadingsBundle(distDir, cwd),
    ]);
    const shouldPrerenderBooks =
      Boolean(siteConfig.book) ||
      Boolean(siteConfig.plugins?.includes(BOOK_PUBLISHING_PLUGIN_ID)) ||
      hasBooksManifestFile;
    const staticBookManifest = shouldPrerenderBooks
      ? await loadStaticPublicBookManifest(distContainment)
      : null;
    const shouldPrerenderRecipes =
      Boolean(siteConfig.plugins?.includes(RECIPES_PLUGIN_ID)) || discoveredRecipes.length > 0;

    const viewRoutes: Array<{
      readonly kind:
        | 'tree'
        | 'map'
        | 'kinship'
        | 'places'
        | 'time'
        | 'evidence'
        | 'stories'
        | 'books'
        | 'recipes';
      readonly title: string;
      readonly subtitle: string;
    }> = [
      {
        kind: 'tree',
        title: 'Family Tree',
        subtitle: 'Interactive pedigree and lineage explorer',
      },
      {
        kind: 'map',
        title: 'Migration Map',
        subtitle: 'Geographic places and family journeys',
      },
      {
        kind: 'kinship',
        title: 'Kinship Finder',
        subtitle: 'Explore family relationships and shared ancestry',
      },
      {
        kind: 'places',
        title: 'Places',
        subtitle: 'Geographic gazetteer and historical places',
      },
      {
        kind: 'time',
        title: 'Historical Snapshot',
        subtitle: 'Explore family history across time',
      },
      {
        kind: 'evidence',
        title: 'Evidence Registry',
        subtitle: 'Original sources, preserved discrepancies, and archival scans',
      },
      {
        kind: 'stories',
        title: 'Family Stories',
        subtitle: 'Illustrated narratives and family stories',
      },
    ];

    if (shouldPrerenderRecipes) {
      viewRoutes.push({
        kind: 'recipes',
        title: 'Family Recipes',
        subtitle: 'Heirloom family recipes, handwritten cards, and kitchen stories',
      });
    }

    for (const view of viewRoutes) {
      const route: SeoRouteDescriptor = { kind: view.kind };
      const meta = resolveRouteOgMetadata({
        siteConfig: effectiveSiteConfig,
        route,
        referenceYear,
      });
      const viewDir = distContainment.joinWithin(view.kind);
      enqueueRouteHtml(
        distContainment.joinWithin(view.kind, 'index.html'),
        view.kind,
        route,
        meta,
        undefined,
        viewDir
      );
      secondaryRoutesWritten += 1;
      enqueueOgJob(
        ogContainment.joinWithin(`${view.kind}.png`),
        async () => ({
          svg: renderOgCardSvg({
            kicker: spec.title,
            title: view.title,
            subtitle: view.subtitle,
            metadataLine: spec.metadataLine,
            footerCredit: spec.footerCredit,
            surface: spec.surface,
            accent: spec.accent,
          }),
          fallbackSvg: null,
        }),
        ogDir
      );
    }

    if (shouldPrerenderBooks) {
      const booksRoute: SeoRouteDescriptor = { kind: 'books' };
      const booksCanonicalUrl = buildCanonicalUrl('books');
      const derivedBook = staticBookManifest
        ? buildBookOgAndJsonLdFromManifest({
            manifest: staticBookManifest,
            siteTitle: spec.title,
            canonicalBooksUrl: booksCanonicalUrl,
          })
        : null;
      const booksMeta = resolveRouteOgMetadata({
        siteConfig: effectiveSiteConfig,
        route: booksRoute,
        book: derivedBook?.bookMetadata ?? null,
        referenceYear,
      });
      const booksDir = distContainment.joinWithin('books');
      enqueueRouteHtml(
        distContainment.joinWithin('books', 'index.html'),
        'books',
        booksRoute,
        booksMeta,
        { book: derivedBook?.bookJsonLd ?? null },
        booksDir
      );
      secondaryRoutesWritten += 1;

      const bookMeta = derivedBook?.bookMetadata ?? null;
      const bookSubtitle =
        bookMeta?.formats && bookMeta.formats.length > 0
          ? bookMeta.formats.map((entry) => entry.label).join(' · ')
          : 'Read or download archival family book editions';
      let bookMetadataLine = spec.metadataLine;
      if (bookMeta) {
        const countParts: string[] = [];
        if (bookMeta.totalVolumes > 0) {
          countParts.push(`${bookMeta.totalVolumes} ${bookMeta.totalVolumes === 1 ? 'volume' : 'volumes'}`);
        }
        if (bookMeta.totalPeople > 0) {
          countParts.push(`${bookMeta.totalPeople} ${bookMeta.totalPeople === 1 ? 'ancestor' : 'ancestors'}`);
        }
        if (bookMeta.pageCount && bookMeta.pageCount > 0) {
          countParts.push(`${bookMeta.pageCount} pages`);
        }
        if (countParts.length > 0) {
          bookMetadataLine = countParts.join(' · ');
        }
      }
      const safeCoverCandidate =
        derivedBook?.coverPreviewUrl &&
        isSafeSameOriginRelativePath(derivedBook.coverPreviewUrl) &&
        derivedBook.coverPreviewUrl.replace(/^\/+/, '').startsWith('books/')
          ? derivedBook.coverPreviewUrl
          : null;
      const baseBookCardOptions = {
        kicker: spec.title,
        title: 'Family Book',
        subtitle: bookSubtitle,
        metadataLine: bookMetadataLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
        vignetteAlign: 'center' as const,
      };
      enqueueOgJob(
        ogContainment.joinWithin('books.png'),
        async () => {
          const vignetteDataUri = safeCoverCandidate
            ? await loadLocalVignetteDataUri(
                safeCoverCandidate,
                mediaSearchDirs,
                'attention',
                vignetteCache,
                {
                  maxBytes: MAX_STORY_VIGNETTE_BYTES,
                  allowedRasterOnly: true,
                }
              )
            : null;
          return {
            svg: renderOgCardSvg({
              ...baseBookCardOptions,
              ...(vignetteDataUri ? { vignetteDataUri } : {}),
            }),
            fallbackSvg: vignetteDataUri ? () => renderOgCardSvg(baseBookCardOptions) : null,
          };
        },
        ogDir,
        async () =>
          hashOgInput([
            'books',
            baseBookCardOptions,
            safeCoverCandidate
              ? await fingerprintLocalVignetteCandidate(
                  safeCoverCandidate,
                  mediaSearchDirs,
                  vignetteStatCache,
                  {
                    maxBytes: MAX_STORY_VIGNETTE_BYTES,
                    allowedRasterOnly: true,
                  }
                )
              : null,
          ])
      );
    }

    const publicPlaces = filterPublicIndexablePlaces({
      places,
      people: privacyPeople,
      events,
      narratives,
      privacyConfig: siteConfig.privacy,
      referenceYear,
    });
    const publicPlacesById = new Map(publicPlaces.map((place) => [place.id, place]));

    const livingPersonIds = new Set<string>();
    const effectiveLivingPeople: RawPerson[] = [];
    const peopleById = new Map<string, Person | RawPerson>();
    const peopleBySlug = new Map<string, Person | RawPerson>();
    for (const person of privacyPeople) {
      peopleById.set(person.id, person);
      const trimmedSlug = person.slug?.trim();
      if (trimmedSlug) {
        peopleBySlug.set(trimmedSlug, person);
      }
      const isLiving = isPersonLivingPublic({
        explicitLiving: person.is_living,
        hasDeathOrBurial: Boolean(person.death_edtf),
        birthYear: edtfYear(person.birth_edtf),
        earliestEventYear: null,
        referenceYear,
        livingCutoffYears: siteConfig.privacy.livingCutoffYears,
      });
      if (person.is_living || isLiving) {
        livingPersonIds.add(person.id);
        if (trimmedSlug) {
          livingPersonIds.add(trimmedSlug);
        }
        effectiveLivingPeople.push({ ...person, is_living: true });
      }
    }
    const livingNames = effectiveLivingPeople.length > 0 ? collectLivingNames(effectiveLivingPeople) : [];
    const livingNamePattern = livingNames.length > 0 ? compileLivingNamePattern(livingNames) : null;
    const livingSlugNeedles = livingNames
      .map((name) =>
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim()
      )
      .filter((normalized) => normalized.length >= 3)
      .map((normalized) => ` ${normalized} `);

    const portraitMediaUrlsByPersonId = new Map<string, string[]>();
    const livingLinkedMediaKeys = new Set<string>();
    const addLivingMediaVariants = (rawPath: string | null | undefined): void => {
      for (const variant of normalizeStaticMediaKeyVariants(rawPath)) {
        livingLinkedMediaKeys.add(variant);
      }
    };
    for (const person of effectiveLivingPeople) {
      addLivingMediaVariants(person.portrait_url);
      addLivingMediaVariants(person.thumb_url);
    }
    for (const event of events) {
      for (const url of collectLivingEventMediaUrls(event, livingPersonIds)) {
        addLivingMediaVariants(url);
      }
    }
    for (const item of privacyMedia) {
      const personIds = getMediaPersonIds(item);
      if (personIds.some((pid) => livingPersonIds.has(pid))) {
        addLivingMediaVariants(item.file);
        addLivingMediaVariants(item.thumb_file);
        addLivingMediaVariants(item.poster_url);
      }
    }
    for (const item of media) {
      const personIds = getMediaPersonIds(item);
      if (personIds.some((pid) => livingPersonIds.has(pid)) || item.kind !== 'portrait') {
        continue;
      }
      for (const pid of personIds) {
        const list = portraitMediaUrlsByPersonId.get(pid) ?? [];
        if (item.thumb_file) {
          list.push(item.thumb_file);
        }
        if (item.file) {
          list.push(item.file);
        }
        portraitMediaUrlsByPersonId.set(pid, list);
      }
    }

    const birthPlaceByPersonId = new Map<string, Place>();
    for (const event of events) {
      if (!event.place_id) {
        continue;
      }
      const category = event.category?.trim().toLowerCase() ?? '';
      const isBirthEvent = category === 'birth' || /\bbirth\b/i.test(event.title);
      if (!isBirthEvent) {
        continue;
      }
      const place = publicPlacesById.get(event.place_id);
      if (!place) {
        continue;
      }
      for (const participant of event.participants) {
        if (!livingPersonIds.has(participant.person_id) && !birthPlaceByPersonId.has(participant.person_id)) {
          birthPlaceByPersonId.set(participant.person_id, place);
        }
      }
    }

    // 3. Confirmed-deceased people emitted at canonical slugs (fail-closed privacy)
    for (const person of people) {
      if (person.is_living || livingPersonIds.has(person.id)) {
        skippedLivingPeople += 1;
        continue;
      }
      const rawMeta = resolveRouteOgMetadata({
        siteConfig: effectiveSiteConfig,
        route: { kind: 'person', id: person.id },
        person,
        referenceYear,
      });
      if (rawMeta.redacted) {
        skippedLivingPeople += 1;
        continue;
      }

      const safeSegment = assertSafeStaticRouteSegment(person.slug?.trim() || person.id, 'person');
      const personOgImagePath =
        buildOgCardImagePathForDescriptor({ kind: 'person', id: safeSegment }, { delivery: 'static' }) ??
        `/og/person/${encodeURIComponent(safeSegment)}.png`;
      const meta: RouteOgMetadata = {
        ...rawMeta,
        imagePath: personOgImagePath,
      };
      const personDir = distContainment.joinWithin('person', safeSegment);
      enqueueRouteHtml(
        distContainment.joinWithin('person', safeSegment, 'index.html'),
        `person/${safeSegment}`,
        { kind: 'person', id: person.id },
        meta,
        { person },
        personDir
      );
      personRoutesWritten += 1;

      const lifespan = formatDeceasedLifespan(person);
      const portraitCandidates = [
        person.thumb_url,
        person.portrait_url,
        ...(portraitMediaUrlsByPersonId.get(person.id) ?? []),
      ];
      const birthPlace =
        birthPlaceByPersonId.get(person.id) ??
        ('primary_place_id' in person && person.primary_place_id
          ? publicPlacesById.get(person.primary_place_id)
          : undefined);
      const personContextLine = birthPlace
        ? birthPlace.full_name.trim() || birthPlace.name.trim()
        : spec.metadataLine;
      const baseCardOptions = {
        kicker: spec.title,
        title: person.full_name.trim() || 'Historical Person',
        subtitle: lifespan,
        metadataLine: personContextLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
        vignetteAlign: 'top' as const,
      };

      enqueueOgJob(
        ogContainment.joinWithin('person', `${safeSegment}.png`),
        async () => {
          const vignetteDataUri = await loadFirstLocalVignetteDataUri(
            portraitCandidates,
            mediaSearchDirs,
            'north',
            vignetteCache
          );
          return {
            svg: renderOgCardSvg({
              ...baseCardOptions,
              ...(vignetteDataUri ? { vignetteDataUri } : {}),
            }),
            fallbackSvg: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
          };
        },
        ogPersonDir,
        async () =>
          hashOgInput([
            'person',
            baseCardOptions,
            await fingerprintFirstLocalVignette(portraitCandidates, mediaSearchDirs, vignetteStatCache),
          ])
      );
    }

    // 4. Non-living-only places emitted at canonical slugs
    for (const place of publicPlaces) {
      const safeSegment = assertSafeStaticRouteSegment(place.slug?.trim() || place.id, 'place');
      const scrubbedSummary =
        place.summary && livingNamePattern
          ? scrubLivingNames(place.summary, livingNamePattern)
          : place.summary;
      const safePlace: Place =
        scrubbedSummary === place.summary ? place : { ...place, summary: scrubbedSummary };
      const rawMeta = resolveRouteOgMetadata({
        siteConfig: effectiveSiteConfig,
        route: { kind: 'place', id: safeSegment },
        place: safePlace,
        referenceYear,
      });
      const placeOgImagePath =
        buildOgCardImagePathForDescriptor({ kind: 'place', id: safeSegment }, { delivery: 'static' }) ??
        `/og/place/${encodeURIComponent(safeSegment)}.png`;
      const meta: RouteOgMetadata = {
        ...rawMeta,
        imagePath: placeOgImagePath,
      };
      const placeDir = distContainment.joinWithin('place', safeSegment);
      enqueueRouteHtml(
        distContainment.joinWithin('place', safeSegment, 'index.html'),
        `place/${safeSegment}`,
        { kind: 'place', id: safeSegment },
        meta,
        { place: safePlace },
        placeDir
      );
      placeRoutesWritten += 1;

      const placeName = safePlace.full_name.trim() || safePlace.name.trim() || 'Historical Place';
      const hasSummary = Boolean(safePlace.summary?.trim());
      const subtitle = safePlace.summary?.trim() || `${safePlace.place_type} in ${spec.title}`;
      const photoCandidate = safePlace.photo_url?.trim() || null;
      const baseCardOptions = {
        kicker: spec.title,
        title: placeName,
        subtitle,
        metadataLine: hasSummary ? formatStaticPlaceTypeBadge(place.place_type) : spec.metadataLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
        vignetteAlign: 'center' as const,
      };

      enqueueOgJob(
        ogContainment.joinWithin('place', `${safeSegment}.png`),
        async () => {
          const vignetteDataUri = await loadLocalVignetteDataUri(
            photoCandidate,
            mediaSearchDirs,
            'attention',
            vignetteCache
          );
          return {
            svg: renderOgCardSvg({
              ...baseCardOptions,
              ...(vignetteDataUri ? { vignetteDataUri } : {}),
            }),
            fallbackSvg: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
          };
        },
        ogPlaceDir,
        async () =>
          hashOgInput([
            'place',
            baseCardOptions,
            await fingerprintLocalVignetteCandidate(photoCandidate, mediaSearchDirs, vignetteStatCache),
          ])
      );
    }

    // 5. Public compiled stories (/stories/:slug) discovered from dist/stories/ or public/stories/
    const narrativesById = new Map<string, Narrative>();
    const narrativesBySlug = new Map<string, Narrative>();
    for (const narrative of narratives) {
      narrativesById.set(narrative.id, narrative);
      const trimmedSlug = narrative.slug?.trim();
      if (trimmedSlug) {
        narrativesBySlug.set(trimmedSlug, narrative);
      }
    }

    const publicStorySlugs: string[] = [];
    const caseInsensitiveLivingPattern = livingNamePattern
      ? new RegExp(livingNamePattern.source, 'giu')
      : null;
    const isStoryEligibleForPublic = (
      story: (typeof discoveredStories)[number],
      safeSegment: string
    ): boolean => {
      const matchingNarrative = narrativesById.get(story.id) ?? narrativesBySlug.get(safeSegment) ?? null;
      if (
        matchingNarrative &&
        ((matchingNarrative.subject_person_id && livingPersonIds.has(matchingNarrative.subject_person_id)) ||
          isLivingOnlyNarrative(matchingNarrative, livingPersonIds) ||
          matchingNarrative.person_ids.some((pid) => livingPersonIds.has(pid)))
      ) {
        return false;
      }

      const storyPerson = peopleById.get(story.personId) ?? peopleBySlug.get(story.personId) ?? null;
      if (
        livingPersonIds.has(story.personId) ||
        (storyPerson &&
          (livingPersonIds.has(storyPerson.id) ||
            isOgPersonRedacted(storyPerson, siteConfig.privacy, referenceYear)))
      ) {
        return false;
      }

      const safeTitle = story.title.trim();
      if (livingSlugNeedles.length > 0) {
        const normalizedSlug = ` ${safeSegment
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim()} `;
        if (livingSlugNeedles.some((needle) => normalizedSlug.includes(needle))) {
          return false;
        }
      }
      if (
        caseInsensitiveLivingPattern &&
        scrubLivingNames(safeTitle, caseInsensitiveLivingPattern) !== safeTitle
      ) {
        return false;
      }
      return true;
    };
    const eligibleDocumentarySlugs = new Set<string>();

    for (const story of discoveredStories) {
      const safeSegment = assertSafeStaticRouteSegment(story.slug, 'story');
      if (!isStoryEligibleForPublic(story, safeSegment)) {
        continue;
      }
      const storyPerson = peopleById.get(story.personId) ?? peopleBySlug.get(story.personId) ?? null;
      const safeTitle = story.title.trim();
      let safeSummary = story.summary.trim();
      if (caseInsensitiveLivingPattern) {
        safeSummary = scrubLivingNames(safeSummary, caseInsensitiveLivingPattern).trim();
      }

      let safeAuthor: string | null = story.author?.trim() || null;
      if (safeAuthor && safeAuthor.toLowerCase() === 'living') {
        safeAuthor = null;
      }
      if (
        safeAuthor &&
        caseInsensitiveLivingPattern &&
        scrubLivingNames(safeAuthor, caseInsensitiveLivingPattern) !== safeAuthor
      ) {
        safeAuthor = null;
      }

      const storyRoute: SeoRouteDescriptor = { kind: 'story', slug: safeSegment };
      const rawStoryMeta = resolveRouteOgMetadata({
        siteConfig: effectiveSiteConfig,
        route: storyRoute,
        story: {
          slug: safeSegment,
          title: safeTitle,
          summary: safeSummary,
          personId: story.personId,
          person: storyPerson,
          publishedAt: story.publishedAt?.trim() || null,
          author: safeAuthor,
        },
        referenceYear,
      });
      if (rawStoryMeta.redacted) {
        continue;
      }
      if (story.format === 'documentary') {
        eligibleDocumentarySlugs.add(safeSegment);
      }

      const storyOgImagePath =
        buildOgCardImagePathForDescriptor({ kind: 'story', slug: safeSegment }, { delivery: 'static' }) ??
        `/og/story/${encodeURIComponent(safeSegment)}.png`;
      const storyMeta: RouteOgMetadata = {
        ...rawStoryMeta,
        imagePath: storyOgImagePath,
      };
      const storyJsonLd: SeoStoryJsonLdInput = {
        title: safeTitle,
        description: safeSummary || null,
        publishedAt: story.publishedAt?.trim() || null,
        author: safeAuthor,
        subjectPerson: storyPerson,
      };
      const storyDir = distContainment.joinWithin('stories', safeSegment);
      enqueueRouteHtml(
        distContainment.joinWithin('stories', safeSegment, 'index.html'),
        `stories/${safeSegment}`,
        storyRoute,
        storyMeta,
        { story: storyJsonLd },
        storyDir
      );
      publicStorySlugs.push(safeSegment);
      storyRoutesWritten += 1;

      const cardSubtitle = safeSummary || 'Illustrated family narrative';
      const beatMediaCandidates: string[] = [];
      for (const beat of story.beats) {
        const asset = beat.media?.asset?.trim();
        if (!asset) {
          continue;
        }
        const variants = normalizeStaticMediaKeyVariants(asset);
        if (variants.length === 0 || variants.some((variant) => livingLinkedMediaKeys.has(variant))) {
          continue;
        }
        beatMediaCandidates.push(asset);
      }
      const storyPortraitCandidates = storyPerson
        ? [
            storyPerson.thumb_url,
            storyPerson.portrait_url,
            ...(portraitMediaUrlsByPersonId.get(storyPerson.id) ?? []),
          ]
        : [];
      enqueueOgJob(
        ogContainment.joinWithin('story', `${safeSegment}.png`),
        async () => {
          let vignetteDataUri = await loadFirstLocalVignetteDataUri(
            beatMediaCandidates,
            mediaSearchDirs,
            'attention',
            vignetteCache,
            { maxBytes: MAX_STORY_VIGNETTE_BYTES, allowedRasterOnly: true }
          );
          let vignetteAlign: 'top' | 'center' = 'center';
          if (!vignetteDataUri && storyPortraitCandidates.length > 0) {
            vignetteDataUri = await loadFirstLocalVignetteDataUri(
              storyPortraitCandidates,
              mediaSearchDirs,
              'north',
              vignetteCache
            );
            if (vignetteDataUri) {
              vignetteAlign = 'top';
            }
          }
          const baseCardOptions = {
            kicker: `${spec.title} · Story`,
            title: safeTitle,
            subtitle: cardSubtitle,
            metadataLine: spec.metadataLine,
            footerCredit: spec.footerCredit,
            surface: spec.surface,
            accent: spec.accent,
            vignetteAlign,
          };
          return {
            svg: renderOgCardSvg({
              ...baseCardOptions,
              ...(vignetteDataUri ? { vignetteDataUri } : {}),
            }),
            fallbackSvg: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
          };
        },
        ogStoryDir,
        async () =>
          hashOgInput([
            'story',
            spec.title,
            safeTitle,
            cardSubtitle,
            spec.metadataLine,
            spec.footerCredit,
            spec.surface,
            spec.accent,
            await fingerprintFirstLocalVignette(beatMediaCandidates, mediaSearchDirs, vignetteStatCache, {
              maxBytes: MAX_STORY_VIGNETTE_BYTES,
              allowedRasterOnly: true,
            }),
            await fingerprintFirstLocalVignette(storyPortraitCandidates, mediaSearchDirs, vignetteStatCache),
          ])
      );
    }

    // 5b. Public static heirloom recipes (/recipes/:slug) discovered from dist/recipes/ or public/recipes/
    const publicRecipeSlugs: string[] = [];
    // compileLivingNamePattern is case-sensitive ('gu'); derive a case-insensitive matcher for lowercase slugs.
    const caseInsensitiveLivingNamePattern = livingNamePattern
      ? new RegExp(livingNamePattern.source, 'giu')
      : null;
    for (const staticRecipe of discoveredRecipes) {
      const safeSegment = assertSafeStaticRouteSegment(staticRecipe.slug, 'recipe');
      const scrubText = (value: string): string =>
        livingNamePattern ? scrubLivingNames(value, livingNamePattern).trim() : value.trim();

      const scrubbedTitle = scrubText(staticRecipe.title);
      if (!scrubbedTitle) {
        continue;
      }
      const scrubbedSummary = staticRecipe.summary ? scrubText(staticRecipe.summary) : '';
      const titleContainedLivingName = scrubbedTitle !== staticRecipe.title.trim();

      const attributedLookup = staticRecipe.attributedPersonId
        ? (peopleById.get(staticRecipe.attributedPersonId) ??
          peopleBySlug.get(staticRecipe.attributedPersonId) ??
          null)
        : null;
      let attributedPersonRedacted = titleContainedLivingName;
      let safeAttributedPerson: RawPerson | null = null;
      let safeAttributedName: string | null = null;

      if (staticRecipe.attributedPersonId) {
        if (
          livingPersonIds.has(staticRecipe.attributedPersonId) ||
          (attributedLookup &&
            (livingPersonIds.has(attributedLookup.id) ||
              isOgPersonRedacted(attributedLookup, siteConfig.privacy, referenceYear)))
        ) {
          attributedPersonRedacted = true;
        } else if (attributedLookup) {
          safeAttributedPerson = attributedLookup;
          safeAttributedName = attributedLookup.full_name.trim() || null;
        }
      }

      const scrubbedIngredients: SeoRecipeIngredientInput[] = staticRecipe.ingredients
        .map((ing): SeoRecipeIngredientInput | null => {
          if (typeof ing === 'string') {
            const clean = scrubText(ing);
            return clean || null;
          }
          const cleanItem = scrubText(ing.item);
          if (!cleanItem) {
            return null;
          }
          return {
            quantity: scrubText(ing.quantity ?? ''),
            unit: scrubText(ing.unit ?? ''),
            item: cleanItem,
            note: scrubText(ing.note ?? ''),
            group: scrubText(ing.group ?? ''),
          };
        })
        .filter((ing): ing is SeoRecipeIngredientInput => ing !== null);

      const scrubbedSteps: SeoRecipeStepInput[] = staticRecipe.steps
        .map((step): SeoRecipeStepInput | null => {
          if (typeof step === 'string') {
            const clean = scrubText(step);
            return clean || null;
          }
          const cleanInstruction = scrubText(step.instruction);
          if (!cleanInstruction) {
            return null;
          }
          return {
            instruction: cleanInstruction,
            note: scrubText(step.note ?? ''),
          };
        })
        .filter((step): step is SeoRecipeStepInput => step !== null);

      const scrubbedServings = staticRecipe.servings ? scrubText(staticRecipe.servings) : null;
      const scrubbedTags = staticRecipe.tags.map((tag) => scrubText(tag)).filter((tag) => tag.length > 0);

      const recipeJsonLd: SeoRecipeJsonLdInput = {
        title: scrubbedTitle,
        description: scrubbedSummary || null,
        ingredients: scrubbedIngredients,
        steps: scrubbedSteps,
        prepMinutes: staticRecipe.prepMinutes,
        cookMinutes: staticRecipe.cookMinutes,
        servings: scrubbedServings,
        course: staticRecipe.course,
        tags: scrubbedTags,
        authorPerson: attributedPersonRedacted ? null : safeAttributedPerson,
        authorName: attributedPersonRedacted ? null : safeAttributedName,
        authorRedacted: attributedPersonRedacted,
      };

      const recipeRoute: SeoRouteDescriptor = { kind: 'recipe', slug: safeSegment };
      const rawRecipeMeta = resolveRouteOgMetadata({
        siteConfig: effectiveSiteConfig,
        route: recipeRoute,
        recipe: {
          slug: safeSegment,
          title: scrubbedTitle,
          summary: scrubbedSummary || null,
          attributedPersonName: attributedPersonRedacted ? null : safeAttributedName,
          attributedPerson: attributedPersonRedacted ? null : safeAttributedPerson,
          attributedPersonRedacted,
          sourceEra: staticRecipe.sourceEra || null,
          course: staticRecipe.course || null,
        },
        referenceYear,
      });
      const recipeOgImagePath =
        buildOgCardImagePathForDescriptor({ kind: 'recipe', slug: safeSegment }, { delivery: 'static' }) ??
        `/og/recipe/${encodeURIComponent(safeSegment)}.png`;
      const recipeMeta: RouteOgMetadata = rawRecipeMeta.redacted
        ? rawRecipeMeta
        : {
            ...rawRecipeMeta,
            imagePath: recipeOgImagePath,
          };
      const recipeDir = distContainment.joinWithin('recipes', safeSegment);
      enqueueRouteHtml(
        distContainment.joinWithin('recipes', safeSegment, 'index.html'),
        `recipes/${safeSegment}`,
        recipeRoute,
        recipeMeta,
        { recipe: recipeJsonLd },
        recipeDir
      );
      const slugSpaced = safeSegment.replaceAll(/[-_]+/g, ' ');
      let slugContainedLivingName = false;
      if (caseInsensitiveLivingNamePattern) {
        caseInsensitiveLivingNamePattern.lastIndex = 0;
        slugContainedLivingName = caseInsensitiveLivingNamePattern.test(slugSpaced);
      }
      if (!attributedPersonRedacted && !slugContainedLivingName) {
        publicRecipeSlugs.push(safeSegment);
      }
      recipeRoutesWritten += 1;

      if (!rawRecipeMeta.redacted) {
        const cardSubtitle = scrubbedSummary || 'Heirloom family recipe';
        const baseCardOptions = {
          kicker: `${spec.title} · Recipe`,
          title: scrubbedTitle,
          subtitle: cardSubtitle,
          metadataLine: safeAttributedName ? `From ${safeAttributedName}` : spec.metadataLine,
          footerCredit: spec.footerCredit,
          surface: spec.surface,
          accent: spec.accent,
          vignetteAlign: 'center' as const,
        };
        const coverCandidate = staticRecipe.coverPhotoUrl;
        enqueueOgJob(
          ogContainment.joinWithin('recipe', `${safeSegment}.png`),
          async () => {
            const vignetteDataUri = await loadLocalVignetteDataUri(
              coverCandidate,
              mediaSearchDirs,
              'attention',
              vignetteCache
            );
            return {
              svg: renderOgCardSvg({
                ...baseCardOptions,
                ...(vignetteDataUri ? { vignetteDataUri } : {}),
              }),
              fallbackSvg: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
            };
          },
          ogRecipeDir,
          async () =>
            hashOgInput([
              'recipe',
              baseCardOptions,
              await fingerprintLocalVignetteCandidate(coverCandidate, mediaSearchDirs, vignetteStatCache),
            ])
        );
      }
    }

    // 5c. Extract privacy-safe static calendar milestones & podcast episodes before HTML rendering
    // so public HTML pages can include `<link rel="alternate" type="application/rss+xml">` when a
    // canonical static podcast feed will be emitted.
    // Privacy state (raw vs. pre-filtered contract): passes raw `privacyPeople`, `events`, `narratives`,
    // and discovered documentary stories to `extractCalendarMilestones` / `extractPodcastEpisodes` before
    // redaction so living relatives' names are scrubbed and living records are excluded fail-closed.
    const staticSiteOrigin = canonicalOrigin ? buildCanonicalUrl('').replace(/\/+$/, '') : null;
    const calendarMilestones = canonicalOrigin
      ? extractCalendarMilestones({
          people: privacyPeople,
          events,
          privacy: siteConfig.privacy,
          referenceYear,
        })
      : [];

    let podcastEpisodes: readonly PodcastEpisode[] = [];
    let podcastChaptersByEpisodeId = new Map<string, readonly PodcastChapterRecord[]>();
    let podcastTranscriptsByEpisodeId = new Map<string, PodcastTranscriptRecord>();

    {
      const documentaryStories: readonly DocumentaryStory[] = discoveredStories.filter(
        (story): story is DocumentaryStory =>
          story.format === 'documentary' &&
          eligibleDocumentarySlugs.has(assertSafeStaticRouteSegment(story.slug, 'story'))
      );
      const podcastExtractInput = {
        people: privacyPeople,
        narratives,
        stories: documentaryStories,
        privacy: siteConfig.privacy,
        referenceYear,
      };
      const rawEpisodes = extractPodcastEpisodes(podcastExtractInput);
      const extractedExtras = canonicalOrigin
        ? extractPodcastChaptersAndTranscripts(podcastExtractInput)
        : null;

      const isStaticKeyBlockedOrInvalid = (mediaKey: string): boolean => {
        const variants = normalizeStaticMediaKeyVariants(mediaKey);
        return variants.length === 0 || variants.some((variant) => livingLinkedMediaKeys.has(variant));
      };

      const hydratedByIndex = new Array<PodcastEpisode | null>(rawEpisodes.length).fill(null);
      await runWithConcurrency(rawEpisodes, DEFAULT_FS_CONCURRENCY, async (ep, idx) => {
        // Fail closed if the audio enclosure key itself is empty/unsafe or linked to a living person.
        if (isStaticKeyBlockedOrInvalid(ep.mediaKey)) {
          return;
        }
        let sizeBytes = ep.sizeBytes;
        if (sizeBytes <= 0) {
          const resolvedSize = await resolveStaticAudioByteSize(ep.mediaKey, mediaSearchDirs);
          if (resolvedSize === null || resolvedSize <= 0) {
            return;
          }
          sizeBytes = resolvedSize;
        }
        const stripArtwork =
          ep.artworkMediaKey !== null &&
          ep.artworkMediaKey !== undefined &&
          (isStaticKeyBlockedOrInvalid(ep.artworkMediaKey) ||
            !(await isStaticRasterArtworkFile(ep.artworkMediaKey, mediaSearchDirs)));
        hydratedByIndex[idx] = {
          ...ep,
          sizeBytes,
          ...(stripArtwork ? { artworkMediaKey: null } : {}),
        };
      });
      const hydratedEpisodes: PodcastEpisode[] = hydratedByIndex.filter(
        (ep): ep is PodcastEpisode => ep !== null
      );

      const survivingIds = new Set(hydratedEpisodes.map((ep) => ep.narrativeId));
      const safeChaptersMap = new Map<string, readonly PodcastChapterRecord[]>();
      if (extractedExtras) {
        const chapterEntries = Array.from(extractedExtras.chaptersByEpisodeId.entries()).filter(
          ([episodeId]) => survivingIds.has(episodeId)
        );
        const checkedByIndex = new Array<readonly [string, readonly PodcastChapterRecord[]]>(
          chapterEntries.length
        );
        await runWithConcurrency(
          chapterEntries,
          DEFAULT_FS_CONCURRENCY,
          async ([episodeId, chapters], idx) => {
            const safeChapters = await Promise.all(
              chapters.map(async (chapter): Promise<PodcastChapterRecord> => {
                if (
                  chapter.imgMediaKey &&
                  (isStaticKeyBlockedOrInvalid(chapter.imgMediaKey) ||
                    !(await isStaticRasterArtworkFile(chapter.imgMediaKey, mediaSearchDirs)))
                ) {
                  return { startTime: chapter.startTime, title: chapter.title };
                }
                return chapter;
              })
            );
            checkedByIndex[idx] = [episodeId, safeChapters];
          }
        );
        for (const entry of checkedByIndex) {
          if (entry) {
            safeChaptersMap.set(entry[0], entry[1]);
          }
        }
      }

      const safeTranscriptsMap = new Map<string, PodcastTranscriptRecord>();
      if (extractedExtras) {
        for (const [episodeId, transcript] of extractedExtras.transcriptsByEpisodeId) {
          if (survivingIds.has(episodeId)) {
            safeTranscriptsMap.set(episodeId, transcript);
          }
        }
      }

      podcastEpisodes = hydratedEpisodes.map((ep) => ({
        ...ep,
        hasChapters: safeChaptersMap.has(ep.narrativeId),
        transcriptFormat: safeTranscriptsMap.get(ep.narrativeId)?.format ?? null,
      }));
      podcastChaptersByEpisodeId = safeChaptersMap;
      podcastTranscriptsByEpisodeId = safeTranscriptsMap;
    }

    if (podcastEpisodes.length > 0) {
      const podcastRoute: SeoRouteDescriptor = { kind: 'podcast' };
      const podcastMeta = resolveRouteOgMetadata({
        siteConfig: effectiveSiteConfig,
        route: podcastRoute,
        referenceYear,
      });
      const podcastDir = distContainment.joinWithin('podcast');
      enqueueRouteHtml(
        distContainment.joinWithin('podcast', 'index.html'),
        'podcast',
        podcastRoute,
        podcastMeta,
        undefined,
        podcastDir
      );
      secondaryRoutesWritten += 1;
      enqueueOgJob(
        ogContainment.joinWithin('podcast.png'),
        async () => ({
          svg: renderOgCardSvg({
            kicker: spec.title,
            title: 'Family Podcast',
            subtitle: 'Narrated biographies and family stories',
            metadataLine: spec.metadataLine,
            footerCredit: spec.footerCredit,
            surface: spec.surface,
            accent: spec.accent,
          }),
          fallbackSvg: null,
        }),
        ogDir
      );
    }

    const staticRssFeedLink: RssFeedDiscoveryLink | null =
      canonicalOrigin && podcastEpisodes.length > 0
        ? {
            href: buildCanonicalUrl('podcast.xml'),
            title: `${effectiveSiteConfig.site.title.trim() || spec.siteName} Podcast`,
          }
        : null;

    // 5c. Public reading documents from data/readings.json (bounded: 1 canonical route + card per document)
    const publicReadingRoutes: string[] = [];
    if (readingsBundle) {
      const livingLinkedSourceIds = new Set<string>();
      for (const ev of events) {
        if (!ev.participants.some((participant) => livingPersonIds.has(participant.person_id))) {
          continue;
        }
        for (const citation of ev.sources) {
          livingLinkedSourceIds.add(citation.source_id);
        }
        const mappedSources = readingsBundle.event_page_map[ev.id];
        if (mappedSources) {
          for (const sourceId of Object.keys(mappedSources)) {
            livingLinkedSourceIds.add(sourceId);
          }
        }
      }
      for (const item of privacyMedia) {
        if (!item.source_id) {
          continue;
        }
        const hasLiving =
          Boolean(item.person_id && livingPersonIds.has(item.person_id)) ||
          (item.person_ids?.some((pid) => livingPersonIds.has(pid)) ?? false);
        if (hasLiving) {
          livingLinkedSourceIds.add(item.source_id);
        }
      }
      for (const item of narratives) {
        if (item.source_ids.length === 0) {
          continue;
        }
        const hasLiving =
          Boolean(item.subject_person_id && livingPersonIds.has(item.subject_person_id)) ||
          isLivingOnlyNarrative(item, livingPersonIds) ||
          item.person_ids.some((pid) => livingPersonIds.has(pid));
        if (hasLiving) {
          for (const sourceId of item.source_ids) {
            livingLinkedSourceIds.add(sourceId);
          }
        }
      }

      const readingDocs = Object.values(readingsBundle.documents).toSorted((a, b) =>
        a.source_id.localeCompare(b.source_id)
      );
      for (const doc of readingDocs) {
        const primaryPage = doc.pages[0];
        if (!primaryPage) {
          continue;
        }
        const safeSegment = assertSafeStaticRouteSegment(doc.source_id, 'reading');
        if (!sanitizeReadingSourceId(safeSegment)) {
          continue;
        }

        if (livingLinkedSourceIds.has(doc.source_id)) {
          continue;
        }

        if (livingSlugNeedles.length > 0) {
          const normalizedSegment = ` ${safeSegment
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()} `;
          if (livingSlugNeedles.some((needle) => normalizedSegment.includes(needle))) {
            continue;
          }
        }

        const safeTitle = doc.title.trim();
        const safePageLabel = primaryPage.label.trim();
        let safeAuthor: string | null = doc.author.trim() || null;
        let safeProvenance: string | null = doc.provenance.trim() || null;
        let safeText = primaryPage.text;
        if (safeAuthor && safeAuthor.toLowerCase() === 'living') {
          safeAuthor = null;
        }
        if (caseInsensitiveLivingPattern) {
          const normalizedDocSourceId = doc.source_id.replaceAll(/[-_.:]+/g, ' ');
          if (
            scrubLivingNames(normalizedDocSourceId, caseInsensitiveLivingPattern) !== normalizedDocSourceId ||
            scrubLivingNames(safeTitle, caseInsensitiveLivingPattern) !== safeTitle ||
            scrubLivingNames(safePageLabel, caseInsensitiveLivingPattern) !== safePageLabel
          ) {
            continue;
          }
          if (safeAuthor && scrubLivingNames(safeAuthor, caseInsensitiveLivingPattern) !== safeAuthor) {
            safeAuthor = null;
          }
          if (
            safeProvenance &&
            scrubLivingNames(safeProvenance, caseInsensitiveLivingPattern) !== safeProvenance
          ) {
            safeProvenance = null;
          }
          safeText = scrubLivingNames(safeText, caseInsensitiveLivingPattern);
        }

        const safeExcerpt = extractReadingExcerpt(safeText, 180) || null;
        const readingDocument: OgReadingDocumentMetadataInput = {
          sourceId: doc.source_id,
          title: safeTitle,
          author: safeAuthor,
          provenance: safeProvenance,
          page: primaryPage.page,
          pageLabel: safePageLabel,
          totalPages: doc.pages.length,
          excerpt: safeExcerpt,
          imageUrl: primaryPage.image_url?.trim() || null,
        };
        const readingRoute: SeoRouteDescriptor = {
          kind: 'evidence',
          read: doc.source_id,
          page: primaryPage.page,
        };
        const rawReadingMeta = resolveRouteOgMetadata({
          siteConfig: effectiveSiteConfig,
          route: readingRoute,
          readingDocument,
          referenceYear,
        });
        if (rawReadingMeta.redacted) {
          continue;
        }

        const readingOgImagePath =
          buildOgCardImagePathForDescriptor(
            { kind: 'evidence', read: safeSegment, page: primaryPage.page },
            { delivery: 'static' }
          ) ?? `/og/evidence-${encodeURIComponent(safeSegment)}.png`;
        const readingMeta: RouteOgMetadata = {
          ...rawReadingMeta,
          imagePath: readingOgImagePath,
        };
        const readingCanonicalPath = buildReadingDocumentPath({ sourceId: safeSegment });
        const readingJsonLd: SeoReadingDocumentJsonLdInput = {
          sourceId: doc.source_id,
          title: safeTitle,
          description: safeExcerpt || safeProvenance,
          author: safeAuthor,
          provenance: safeProvenance,
          page: primaryPage.page,
          pageLabel: safePageLabel,
          totalPages: doc.pages.length,
        };
        const readingDir = distContainment.joinWithin('evidence', safeSegment);
        enqueueRouteHtml(
          distContainment.joinWithin('evidence', safeSegment, 'index.html'),
          readingCanonicalPath.slice(1),
          readingRoute,
          readingMeta,
          { readingDocument: readingJsonLd },
          readingDir
        );
        publicReadingRoutes.push(readingCanonicalPath);
        readingRoutesWritten += 1;

        const scanCandidate = primaryPage.image_url?.trim() || null;
        const scanBlocked =
          scanCandidate !== null &&
          (() => {
            const variants = normalizeStaticMediaKeyVariants(scanCandidate);
            return variants.length === 0 || variants.some((variant) => livingLinkedMediaKeys.has(variant));
          })();
        const safeScanCandidate = scanBlocked ? null : scanCandidate;

        const pageCountBadge = `${doc.pages.length} ${doc.pages.length === 1 ? 'page' : 'pages'}`;
        const metadataLine =
          [safePageLabel || null, safeAuthor, pageCountBadge].filter(Boolean).join(' · ') ||
          spec.metadataLine;
        const baseCardOptions = {
          kicker: spec.title,
          title: safeTitle || 'Original Source',
          subtitle: safeExcerpt || safeProvenance || 'Archival manuscript and verified transcript',
          metadataLine,
          footerCredit: spec.footerCredit,
          surface: spec.surface,
          accent: spec.accent,
          vignetteAlign: 'center' as const,
        };
        enqueueOgJob(
          ogContainment.joinWithin(`evidence-${safeSegment}.png`),
          async () => {
            const vignetteDataUri = safeScanCandidate
              ? await loadLocalVignetteDataUri(
                  safeScanCandidate,
                  mediaSearchDirs,
                  'attention',
                  vignetteCache,
                  {
                    maxBytes: MAX_STORY_VIGNETTE_BYTES,
                    allowedRasterOnly: true,
                  }
                )
              : null;
            return {
              svg: renderOgCardSvg({
                ...baseCardOptions,
                ...(vignetteDataUri ? { vignetteDataUri } : {}),
              }),
              fallbackSvg: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
            };
          },
          ogDir,
          async () =>
            hashOgInput([
              'reading',
              baseCardOptions,
              safeScanCandidate
                ? await fingerprintLocalVignetteCandidate(
                    safeScanCandidate,
                    mediaSearchDirs,
                    vignetteStatCache,
                    {
                      maxBytes: MAX_STORY_VIGNETTE_BYTES,
                      allowedRasterOnly: true,
                    }
                  )
                : null,
            ])
        );
      }
    }

    // Wait for stale output cleanup to complete before creating fresh directories or writing files.
    await wipePromise;
    wipeSettled = true;

    // 6. Write all HTML shells and rasterize 1200x630 OG PNG cards concurrently with bounded pools.
    // Active HTML files are overwritten in place and stale HTML/OG outputs from deleted, renamed,
    // or newly living entities are pruned fail-closed against expected path sets.
    const htmlJobs = Array.from(htmlJobsByPath.values());
    const ogJobs = Array.from(ogJobsByPath.values());
    const ogConcurrency = normalizeConcurrency(options.concurrency);
    const htmlConcurrency = Math.min(MAX_CONCURRENCY, Math.max(ogConcurrency, DEFAULT_FS_CONCURRENCY));
    const podcastFeedUrl = canonicalOrigin ? buildCanonicalUrl('podcast.xml') : null;
    const sharedAbort: SharedAbortState = { aborted: false, firstError: undefined };
    const useScopedSharp = options.rasterizeSvg === undefined && ogJobs.length > 1 && ogConcurrency > 1;
    const ogCachePath = resolveOgCachePath(distDir);
    const rasterizerKey = resolveRasterizerCacheKey(options.rasterizeSvg);
    const expectedOgPaths = new Set(ogJobs.map((job) => path.resolve(job.outputPath)));
    const expectedHtmlPaths = new Set(htmlJobs.map((job) => path.resolve(job.targetPath)));
    const [prevOgCache] = await Promise.all([
      loadOgRasterCache(ogCachePath),
      pruneStaleOgFiles(distContainment.joinWithin('og'), expectedOgPaths),
      // Fail-closed cleanup of `dist/podcast/` when no public podcast episodes exist, or of
      // stale podcast sidecars when canonical feeds will not emit them.
      podcastEpisodes.length === 0
        ? rm(distContainment.joinWithin('podcast'), { recursive: true, force: true })
        : Promise.all([
            !(canonicalOrigin && staticSiteOrigin)
              ? rm(distContainment.joinWithin('podcast', 'artwork.png'), { force: true })
              : Promise.resolve(),
            rm(distContainment.joinWithin('podcast', 'chapters'), { recursive: true, force: true }),
            rm(distContainment.joinWithin('podcast', 'transcripts'), { recursive: true, force: true }),
            !expectedHtmlPaths.has(path.resolve(distContainment.joinWithin('podcast', 'index.html')))
              ? rm(distContainment.joinWithin('podcast', 'index.html'), { force: true })
              : Promise.resolve(),
          ]),
      !(canonicalOrigin && staticSiteOrigin)
        ? Promise.all([
            rm(distContainment.joinWithin('sitemap.xml'), { force: true }),
            rm(distContainment.joinWithin('robots.txt'), { force: true }),
            rm(distContainment.joinWithin('calendar.ics'), { force: true }),
            rm(distContainment.joinWithin('podcast.xml'), { force: true }),
          ])
        : Promise.all([
            calendarMilestones.length === 0
              ? rm(distContainment.joinWithin('calendar.ics'), { force: true })
              : Promise.resolve(),
            podcastEpisodes.length === 0
              ? rm(distContainment.joinWithin('podcast.xml'), { force: true })
              : Promise.resolve(),
          ]),
    ]);
    const nextOgCache = new Map<string, OgRasterCacheEntry>();

    await withSharpSingleThreadPerJob(useScopedSharp, async (prepareSharp) => {
      await Promise.all([
        (async () => {
          await runWithConcurrency(
            htmlJobs,
            htmlConcurrency,
            async (job) => {
              const dirPromise = ensureDir(job.dirPath);
              if (dirPromise) {
                await dirPromise;
              }
              const canonicalUrl = buildCanonicalUrl(job.routePath);
              const absoluteImageUrl = buildCanonicalUrl(job.metadata.imagePath);
              const jsonLd = buildRouteJsonLd({
                siteConfig: effectiveSiteConfig,
                route: job.route,
                canonicalUrl,
                person: job.person,
                place: job.place,
                recipe: job.recipe,
                story: job.story,
                book: job.book,
                readingDocument: job.readingDocument,
                ...(job.route.kind === 'podcast' && podcastEpisodes.length > 0
                  ? {
                      podcastEpisodes,
                      ...(podcastFeedUrl ? { podcastWebFeedUrl: podcastFeedUrl } : {}),
                    }
                  : {}),
                referenceYear,
                imageUrl: absoluteImageUrl,
              });
              const headTags = renderRouteOgHeadTags({
                metadata: job.metadata,
                siteName: spec.siteName,
                canonicalUrl,
                absoluteImageUrl,
                rssFeed: job.metadata.redacted ? null : staticRssFeedLink,
                jsonLd,
                prerenderedStaticOg: true,
              });
              const rewritten = rewriteTemplateHead(headTags);
              await writeFile(job.targetPath, rewritten, 'utf8');
            },
            sharedAbort
          );
          if (!sharedAbort.aborted) {
            await Promise.all([
              ...MANAGED_PRERENDER_SUBDIRS.map((subdir) =>
                pruneStaleManagedSubdirFiles(distContainment.joinWithin(subdir), expectedHtmlPaths)
              ),
              pruneStaleSharedPrerenderHtmlDir(distContainment, 'books', false, expectedHtmlPaths),
              pruneStaleSharedPrerenderHtmlDir(distContainment, 'stories', true, expectedHtmlPaths),
              pruneStaleSharedPrerenderHtmlDir(distContainment, 'recipes', true, expectedHtmlPaths),
            ]);
          }
        })(),
        runWithConcurrency(
          ogJobs,
          ogConcurrency,
          async (job) => {
            const relKey = path.relative(distDir, job.outputPath).replaceAll('\\', '/');
            const cached = prevOgCache.get(relKey);
            const inputHash = job.preHashKey ? await job.preHashKey() : undefined;
            if (
              cached &&
              inputHash !== undefined &&
              cached.inputHash === inputHash &&
              cached.rasterizerKey === rasterizerKey &&
              (await fileExists(job.outputPath))
            ) {
              if (cached.vignetteFallback) {
                vignetteFallbacks += 1;
              }
              nextOgCache.set(relKey, cached);
              return;
            }
            const { svg, fallbackSvg } = await job.renderSvg();
            const svgHash = createHash('sha256')
              .update(svg)
              .update(fallbackSvg ? '\0f' : '\0n')
              .digest('hex');
            if (
              cached &&
              cached.svgHash === svgHash &&
              cached.rasterizerKey === rasterizerKey &&
              (await fileExists(job.outputPath))
            ) {
              if (cached.vignetteFallback) {
                vignetteFallbacks += 1;
              }
              nextOgCache.set(relKey, inputHash !== undefined ? { ...cached, inputHash } : cached);
              return;
            }
            const dirPromise = ensureDir(job.dirPath);
            if (dirPromise) {
              await dirPromise;
            }
            await prepareSharp();
            let png = await rasterizeSvg(svg, KINLOOM_OG_DIMENSIONS.width, KINLOOM_OG_DIMENSIONS.height);
            let usedFallback = false;
            if (png.byteLength > KINLOOM_OG_DIMENSIONS.recommendedMaxBytes && fallbackSvg) {
              png = await rasterizeSvg(
                fallbackSvg(),
                KINLOOM_OG_DIMENSIONS.width,
                KINLOOM_OG_DIMENSIONS.height
              );
              vignetteFallbacks += 1;
              usedFallback = true;
            }
            await writeFile(job.outputPath, png);
            nextOgCache.set(relKey, {
              svgHash,
              rasterizerKey,
              vignetteFallback: usedFallback,
              ...(inputHash !== undefined ? { inputHash } : {}),
            });
          },
          sharedAbort
        ),
      ]);
    });
    if (sharedAbort.aborted) {
      throw sharedAbort.firstError;
    }

    // 7. Write sitemap.xml, robots.txt, and canonical static feeds (/calendar.ics, /podcast.xml)
    // concurrently when a valid http(s) canonical origin is configured
    let sitemapWritten = false;
    let robotsWritten = false;
    let calendarFeedWritten = false;
    let podcastFeedWritten = false;
    if (canonicalOrigin && staticSiteOrigin) {
      const shouldIncludePodcast = podcastEpisodes.length > 0;
      const publicRoutes = [
        ...DEFAULT_PUBLIC_SITEMAP_ROUTES,
        '/stories',
        ...(shouldPrerenderBooks ? ['/books'] : []),
        ...(shouldPrerenderRecipes ? ['/recipes'] : []),
        ...(shouldIncludePodcast ? ['/podcast'] : []),
        ...publicStorySlugs.map((slug) => `/stories/${encodeURIComponent(slug)}`),
        ...publicRecipeSlugs.map((slug) => `/recipes/${encodeURIComponent(slug)}`),
        ...publicReadingRoutes,
      ];
      const sitemapXml = buildSitemapXml({
        siteConfig: effectiveSiteConfig,
        canonicalOrigin: staticSiteOrigin,
        publicRoutes,
        includeBooksRoute: shouldPrerenderBooks,
        includePodcastRoute: shouldIncludePodcast,
        people: privacyPeople,
        places,
        events,
        narratives,
        privacyConfig: siteConfig.privacy,
        referenceYear,
      });
      const sitemapPath = distContainment.joinWithin('sitemap.xml');
      const sitemapUrl = buildCanonicalUrl('sitemap.xml');
      const robotsPath = distContainment.joinWithin('robots.txt');

      const feedTasks: Promise<void>[] = [
        writeFile(sitemapPath, sitemapXml, 'utf8').then(() => {
          sitemapWritten = true;
        }),
        writeFile(robotsPath, `User-agent: *\nAllow: /\nSitemap: ${sitemapUrl}\n`, 'utf8').then(() => {
          robotsWritten = true;
        }),
      ];

      if (calendarMilestones.length > 0) {
        const calendarName = `${effectiveSiteConfig.site.title} Milestones`;
        const calendarDescription =
          effectiveSiteConfig.site.description?.trim() ||
          `Recurring historical birthdays, anniversaries, and memorials from ${effectiveSiteConfig.site.title}.`;
        const icsBody = serializeMilestonesToIcs(calendarMilestones, {
          calendarName,
          calendarDescription,
          siteOrigin: staticSiteOrigin,
        });
        const calendarPath = distContainment.joinWithin('calendar.ics');
        feedTasks.push(
          writeFile(calendarPath, icsBody, 'utf8').then(() => {
            calendarFeedWritten = true;
          })
        );
      }

      if (podcastEpisodes.length > 0) {
        feedTasks.push(
          (async () => {
            const podcastArtworkDir = distContainment.joinWithin('podcast');
            const podcastDirContainment = createDirContainment(podcastArtworkDir);
            const podcastDirPromise = ensureDir(podcastArtworkDir);
            if (podcastDirPromise) {
              await podcastDirPromise;
            }

            const buildStaticMediaUrl = ({ mediaKey }: { readonly mediaKey: string }): string =>
              buildCanonicalUrl(`media/${encodeStaticMediaKeyPath(mediaKey)}`);

            const artworkSvg = renderPodcastArtworkSvg({
              title: spec.title,
              subtitle: spec.subtitle,
              surface: spec.surface,
              accent: spec.accent,
            });
            const podcastTitle = `${effectiveSiteConfig.site.title} Podcast`;
            const podcastDescription =
              effectiveSiteConfig.site.description?.trim() ||
              `Narrated family biographies and stories from ${effectiveSiteConfig.site.title}.`;
            const rssXml = serializePodcastFeedXml(podcastEpisodes, {
              title: podcastTitle,
              description: podcastDescription,
              siteOrigin: staticSiteOrigin,
              selfFeedUrl: buildCanonicalUrl('podcast.xml'),
              artworkUrl: buildCanonicalUrl('podcast/artwork.png'),
              author: effectiveSiteConfig.site.title,
              urlBuilders: {
                buildEnclosureUrl: buildStaticMediaUrl,
                buildEpisodeArtworkUrl: buildStaticMediaUrl,
                buildChaptersUrl: ({ episodeId }) =>
                  buildCanonicalUrl(`podcast/chapters/${encodeURIComponent(episodeId.trim())}.json`),
                buildTranscriptUrl: ({ episodeId, format }) =>
                  buildCanonicalUrl(
                    `podcast/transcripts/${encodeURIComponent(episodeId.trim())}.${format === 'vtt' ? 'vtt' : 'txt'}`
                  ),
              },
            });

            const artworkPath = podcastDirContainment.joinWithin('artwork.png');
            const artworkRelKey = path.relative(distDir, artworkPath).replaceAll('\\', '/');
            const artworkSvgHash = createHash('sha256').update(artworkSvg).digest('hex');
            const cachedArtwork = prevOgCache.get(artworkRelKey);
            const writeArtworkTask = (async () => {
              if (
                cachedArtwork &&
                cachedArtwork.svgHash === artworkSvgHash &&
                cachedArtwork.rasterizerKey === rasterizerKey &&
                (await fileExists(artworkPath))
              ) {
                nextOgCache.set(artworkRelKey, cachedArtwork);
                return;
              }
              const artworkPng = await rasterizeSvg(
                artworkSvg,
                KINLOOM_PODCAST_ARTWORK_SIZE,
                KINLOOM_PODCAST_ARTWORK_SIZE
              );
              await writeFile(artworkPath, artworkPng);
              nextOgCache.set(artworkRelKey, {
                svgHash: artworkSvgHash,
                rasterizerKey,
                vignetteFallback: false,
              });
            })();

            const podcastTasks: Promise<void>[] = [
              writeArtworkTask,
              writeFile(distContainment.joinWithin('podcast.xml'), rssXml, 'utf8'),
            ];

            if (podcastChaptersByEpisodeId.size > 0) {
              const chaptersDir = podcastDirContainment.joinWithin('chapters');
              const chaptersContainment = createDirContainment(chaptersDir);
              const chapterEntries = Array.from(podcastChaptersByEpisodeId.entries());
              podcastTasks.push(
                (async () => {
                  const dirP = ensureDir(chaptersDir);
                  if (dirP) {
                    await dirP;
                  }
                  await runWithConcurrency(
                    chapterEntries,
                    DEFAULT_FS_CONCURRENCY,
                    async ([episodeId, chapters]) => {
                      const safeEpisodeId = assertSafeStaticRouteSegment(episodeId, 'episode');
                      const chaptersDoc = serializePodcastChaptersJson(chapters, {
                        siteOrigin: staticSiteOrigin,
                        buildEpisodeArtworkUrl: buildStaticMediaUrl,
                      });
                      const chaptersPath = chaptersContainment.joinWithin(`${safeEpisodeId}.json`);
                      await writeFile(chaptersPath, JSON.stringify(chaptersDoc, null, 2), 'utf8');
                    }
                  );
                })()
              );
            }

            if (podcastTranscriptsByEpisodeId.size > 0) {
              const transcriptsDir = podcastDirContainment.joinWithin('transcripts');
              const transcriptsContainment = createDirContainment(transcriptsDir);
              const transcriptEntries = Array.from(podcastTranscriptsByEpisodeId.entries());
              podcastTasks.push(
                (async () => {
                  const dirP = ensureDir(transcriptsDir);
                  if (dirP) {
                    await dirP;
                  }
                  await runWithConcurrency(
                    transcriptEntries,
                    DEFAULT_FS_CONCURRENCY,
                    async ([episodeId, transcript]) => {
                      const safeEpisodeId = assertSafeStaticRouteSegment(episodeId, 'episode');
                      const ext = transcript.format === 'vtt' ? 'vtt' : 'txt';
                      const transcriptPath = transcriptsContainment.joinWithin(`${safeEpisodeId}.${ext}`);
                      await writeFile(transcriptPath, transcript.content, 'utf8');
                    }
                  );
                })()
              );
            }

            await Promise.all(podcastTasks);
            podcastFeedWritten = true;
          })()
        );
      }

      await Promise.all(feedTasks);
    }

    await saveOgRasterCache(ogCachePath, nextOgCache);

    return {
      distDir,
      baseUrl,
      canonicalOrigin,
      source,
      htmlFilesWritten: htmlJobs.length,
      ogImagesWritten: ogJobs.length,
      secondaryRoutesWritten,
      storyRoutesWritten,
      recipeRoutesWritten,
      readingRoutesWritten,
      personRoutesWritten,
      placeRoutesWritten,
      skippedLivingPeople,
      vignetteFallbacks,
      sitemapWritten,
      robotsWritten,
      calendarFeedWritten,
      podcastFeedWritten,
    };
  } finally {
    if (!wipeSettled) {
      await wipePromise.catch(() => undefined);
    }
  }
}
