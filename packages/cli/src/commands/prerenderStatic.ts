import { access, mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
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
import { compileHtmlHeadOgRewriter, type RssFeedDiscoveryLink, renderRouteOgHeadTags } from '@kinloom/server';
import sharp from 'sharp';
import { CliValidationError } from '../errors.js';
import { loadArchiveDataDir } from './dataFiles.js';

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

const DEFAULT_CONCURRENCY = 6;
const MAX_CONCURRENCY = 16;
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
  'og',
  'podcast',
] as const;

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

function assertPathWithinDir(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new CliValidationError(`Refusing to write outside target directory: ${resolvedTarget}`);
  }
  return resolvedTarget;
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

function svgHasExactNativeDimensions(svgMarkup: string, width: number, height: number): boolean {
  const trimmed = svgMarkup.trimStart();
  if (!trimmed.startsWith('<svg') || !/[\s>]/.test(trimmed.charAt(4))) {
    return false;
  }
  const svgEnd = trimmed.indexOf('>', 4);
  if (svgEnd === -1) {
    return false;
  }
  const openTag = trimmed.slice(0, svgEnd + 1);
  const widthPattern = new RegExp(`\\swidth=(?:"${width}"|'${width}')`);
  const heightPattern = new RegExp(`\\sheight=(?:"${height}"|'${height}')`);
  return widthPattern.test(openTag) && heightPattern.test(openTag);
}

/**
 * Rasterizes an OG SVG card into a PNG buffer at native 72 DPI with PNG compression level 6.
 * Skips redundant resizing when the `<svg>` root already declares exact `width` and `height`
 * matching the requested pixel dimensions.
 */
export async function defaultRasterizeSvgToPng(
  svgMarkup: string,
  width: number,
  height: number
): Promise<Buffer> {
  let pipeline = sharp(Buffer.from(svgMarkup, 'utf8'), { density: 72 });
  if (!svgHasExactNativeDimensions(svgMarkup, width, height)) {
    pipeline = pipeline.resize(width, height, { fit: 'fill' });
  }
  return pipeline.png({ compressionLevel: 6 }).toBuffer();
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
  searchDirs: readonly string[]
): Promise<number | null> {
  const variants = normalizeStaticMediaKeyVariants(mediaKey);
  for (const dir of searchDirs) {
    const resolvedRoot = path.resolve(dir);
    for (const relPath of variants) {
      const candidate = path.resolve(resolvedRoot, relPath);
      const rel = path.relative(resolvedRoot, candidate);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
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
  searchDirs: readonly string[],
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
    const resolvedRoot = path.resolve(dir);
    const candidate = path.resolve(resolvedRoot, normalizedRel);
    const rel = path.relative(resolvedRoot, candidate);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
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
        const compressed = await sharp(raw)
          .rotate()
          .resize(VIGNETTE_WIDTH, VIGNETTE_HEIGHT, { fit: 'cover', position })
          .jpeg({ quality: VIGNETTE_JPEG_QUALITY, mozjpeg: true })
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
  searchDirs: readonly string[],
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
    const filtered = applyPrivacyFilter(bundle.people, bundle.events, bundle.residence_spans, 'public', {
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
  const filtered = applyPrivacyFilter(
    compiled.bundle.people,
    compiled.bundle.events,
    compiled.bundle.residence_spans,
    'public',
    {
      privacy: siteConfig.privacy,
      referenceYear,
    }
  );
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

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  const limit = Math.max(1, Math.min(normalizeConcurrency(concurrency), items.length || 1));
  let cursor = 0;
  let hasError = false;
  let firstError: unknown;
  const runners: Promise<void>[] = [];
  for (let i = 0; i < limit; i += 1) {
    runners.push(
      (async () => {
        while (!hasError && cursor < items.length) {
          const idx = cursor;
          cursor += 1;
          const item = items[idx];
          if (item !== undefined) {
            try {
              await worker(item);
            } catch (err: unknown) {
              if (!hasError) {
                hasError = true;
                firstError = err;
              }
              return;
            }
          }
        }
      })()
    );
  }
  await Promise.all(runners);
  if (hasError) {
    throw firstError;
  }
}

async function cleanSharedPrerenderHtmlDir(
  distDir: string,
  subdirName: 'books' | 'stories' | 'recipes',
  cleanChildSubdirs: boolean
): Promise<void> {
  const dirPath = assertPathWithinDir(distDir, path.join(distDir, subdirName));
  if (!(await fileExists(dirPath))) {
    return;
  }
  const indexPath = assertPathWithinDir(dirPath, path.join(dirPath, 'index.html'));
  await rm(indexPath, { force: true });
  if (!cleanChildSubdirs) {
    return;
  }
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const childDir = assertPathWithinDir(dirPath, path.join(dirPath, entry.name));
    const childIndex = assertPathWithinDir(childDir, path.join(childDir, 'index.html'));
    await rm(childIndex, { force: true });
    try {
      await rmdir(childDir);
    } catch {
      // Preserve non-empty subdirectories that contain compiled data or media assets.
    }
  }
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
    const entries = await readdir(resolvedDir, { withFileTypes: true });
    const jsonFiles = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.story.json'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of jsonFiles) {
      const filePath = assertPathWithinDir(resolvedDir, path.join(resolvedDir, fileName));
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(await readFile(filePath, 'utf8'));
      } catch {
        continue;
      }
      const parsed = SpecialtyStorySchema.safeParse(parsedJson);
      if (!parsed.success) {
        continue;
      }
      if (!storiesBySlug.has(parsed.data.slug)) {
        storiesBySlug.set(parsed.data.slug, parsed.data);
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
  const seenFiles = new Set<string>();
  for (const filePath of catalogFiles) {
    const resolved = path.resolve(filePath);
    if (seenFiles.has(resolved) || !(await fileExists(resolved))) {
      continue;
    }
    seenFiles.add(resolved);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(await readFile(resolved, 'utf8'));
    } catch {
      continue;
    }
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
    const entries = await readdir(resolvedDir, { withFileTypes: true });
    const jsonFiles = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.recipe.json'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
    for (const fileName of jsonFiles) {
      const filePath = assertPathWithinDir(resolvedDir, path.join(resolvedDir, fileName));
      try {
        addRecipe(JSON.parse(await readFile(filePath, 'utf8')));
      } catch {
        // Ignore malformed static recipe files.
      }
    }
  }

  return Array.from(recipesBySlug.values()).sort((a, b) => a.slug.localeCompare(b.slug));
}

async function isStaticRasterArtworkFile(
  mediaPath: string | null | undefined,
  searchDirs: readonly string[]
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
    const resolvedRoot = path.resolve(dir);
    for (const relCandidate of candidates) {
      const candidate = path.resolve(resolvedRoot, relCandidate);
      const rel = path.relative(resolvedRoot, candidate);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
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

async function loadStaticPublicBookManifest(distDir: string): Promise<BookPublishedManifest | null> {
  const manifestPath = assertPathWithinDir(distDir, path.join(distDir, 'books', 'manifest.json'));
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
  readonly renderSvg: () => Promise<{ svg: string; fallbackSvg: (() => string) | null }>;
}

type PrerenderWriteJob = HtmlWriteJob | OgRenderJob;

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
  const indexHtmlPath = path.join(distDir, 'index.html');

  if (!(await fileExists(indexHtmlPath))) {
    throw new CliValidationError(
      `Missing built SPA entry at ${indexHtmlPath}. Run \`vite build\` before \`kinloom prerender-static\`.`
    );
  }

  const siteConfig = await resolveSiteConfig(cwd, options.configPath, options.dataDir);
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

  const templateHtml = await readFile(indexHtmlPath, 'utf8');
  const rewriteTemplateHead = compileHtmlHeadOgRewriter(templateHtml);
  const rasterizeSvg = options.rasterizeSvg ?? defaultRasterizeSvgToPng;
  const mediaSearchDirs = [
    ...(options.mediaDir?.trim() ? [path.resolve(cwd, options.mediaDir.trim())] : []),
    distDir,
    path.resolve(cwd, 'public'),
  ];

  // Wipe stale prerendered route/OG directories inside dist/ before writing fresh files
  // so deleted, renamed, or newly living entities never leave stale HTML or OG PNGs behind.
  // Shared asset directories (`books/`, `stories/`) only clean prerendered HTML files so
  // compiled data assets (`books/manifest.json`, `stories/*.story.json`) are never deleted.
  await Promise.all([
    ...MANAGED_PRERENDER_SUBDIRS.map((subdir) => {
      const safeSubdir = assertPathWithinDir(distDir, path.join(distDir, subdir));
      return rm(safeSubdir, { recursive: true, force: true });
    }),
    cleanSharedPrerenderHtmlDir(distDir, 'books', false),
    cleanSharedPrerenderHtmlDir(distDir, 'stories', true),
    cleanSharedPrerenderHtmlDir(distDir, 'recipes', true),
    rm(assertPathWithinDir(distDir, path.join(distDir, 'sitemap.xml')), { force: true }),
    rm(assertPathWithinDir(distDir, path.join(distDir, 'robots.txt')), { force: true }),
    rm(assertPathWithinDir(distDir, path.join(distDir, 'calendar.ics')), { force: true }),
    rm(assertPathWithinDir(distDir, path.join(distDir, 'podcast.xml')), { force: true }),
  ]);

  const ensuredDirs = new Map<string, Promise<void>>();
  const ensureDir = (dirPath: string): Promise<void> => {
    const existing = ensuredDirs.get(dirPath);
    if (existing) {
      return existing;
    }
    const created = mkdir(dirPath, { recursive: true }).then(() => undefined);
    ensuredDirs.set(dirPath, created);
    return created;
  };

  const vignetteCache: VignettePromiseCache = new Map();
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
    }
  ): void => {
    const safeTarget = assertPathWithinDir(distDir, targetPath);
    htmlJobsByPath.set(safeTarget, {
      kind: 'html',
      targetPath: safeTarget,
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
    renderSvg: () => Promise<{ svg: string; fallbackSvg: (() => string) | null }>
  ): void => {
    const safeOutputPath = assertPathWithinDir(path.join(distDir, 'og'), outputPath);
    ogJobsByPath.set(safeOutputPath, { kind: 'og', outputPath: safeOutputPath, renderSvg });
  };

  // 1. Site root (dist/index.html & dist/404.html) + dist/og/site.png
  const siteMeta = resolveRouteOgMetadata({
    siteConfig: effectiveSiteConfig,
    route: { kind: 'site' },
    referenceYear,
  });
  enqueueRouteHtml(indexHtmlPath, '', { kind: 'site' }, siteMeta);
  enqueueRouteHtml(path.join(distDir, '404.html'), '', { kind: 'site' }, siteMeta);
  enqueueOgJob(path.join(distDir, 'og', 'site.png'), async () => ({
    svg: renderSiteCardSvg(spec),
    fallbackSvg: null,
  }));

  // 2. Top-level secondary/view routes: /tree, /map, /kinship, /places, /time, /evidence, /stories, and conditional /books, /recipes
  const hasBooksManifestFile = await fileExists(path.join(distDir, 'books', 'manifest.json'));
  const shouldPrerenderBooks =
    Boolean(siteConfig.book) ||
    Boolean(siteConfig.plugins?.includes(BOOK_PUBLISHING_PLUGIN_ID)) ||
    hasBooksManifestFile;
  const staticBookManifest = shouldPrerenderBooks ? await loadStaticPublicBookManifest(distDir) : null;

  const discoveredRecipes = await discoverStaticRecipes(distDir, cwd);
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
    enqueueRouteHtml(path.join(distDir, view.kind, 'index.html'), view.kind, route, meta);
    secondaryRoutesWritten += 1;
    enqueueOgJob(path.join(distDir, 'og', `${view.kind}.png`), async () => ({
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
    }));
  }

  if (shouldPrerenderBooks) {
    const booksRoute: SeoRouteDescriptor = { kind: 'books' };
    const booksCanonicalUrl = buildStaticCanonicalUrl(canonicalOrigin, baseUrl, 'books');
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
    enqueueRouteHtml(path.join(distDir, 'books', 'index.html'), 'books', booksRoute, booksMeta, {
      book: derivedBook?.bookJsonLd ?? null,
    });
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
    enqueueOgJob(path.join(distDir, 'og', 'books.png'), async () => {
      const vignetteDataUri = safeCoverCandidate
        ? await loadLocalVignetteDataUri(safeCoverCandidate, mediaSearchDirs, 'attention', vignetteCache, {
            maxBytes: MAX_STORY_VIGNETTE_BYTES,
            allowedRasterOnly: true,
          })
        : null;
      return {
        svg: renderOgCardSvg({
          ...baseBookCardOptions,
          ...(vignetteDataUri ? { vignetteDataUri } : {}),
        }),
        fallbackSvg: vignetteDataUri ? () => renderOgCardSvg(baseBookCardOptions) : null,
      };
    });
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
    const isLiving = livingPersonIds.has(person.id);
    const rawMeta = resolveRouteOgMetadata({
      siteConfig: effectiveSiteConfig,
      route: { kind: 'person', id: person.id },
      person,
      referenceYear,
    });
    if (person.is_living || isLiving || rawMeta.redacted) {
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
    enqueueRouteHtml(
      path.join(distDir, 'person', safeSegment, 'index.html'),
      `person/${safeSegment}`,
      { kind: 'person', id: person.id },
      meta,
      { person }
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

    enqueueOgJob(path.join(distDir, 'og', 'person', `${safeSegment}.png`), async () => {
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
    });
  }

  // 4. Non-living-only places emitted at canonical slugs
  for (const place of publicPlaces) {
    const safeSegment = assertSafeStaticRouteSegment(place.slug?.trim() || place.id, 'place');
    const scrubbedSummary =
      place.summary && livingNamePattern ? scrubLivingNames(place.summary, livingNamePattern) : place.summary;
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
    enqueueRouteHtml(
      path.join(distDir, 'place', safeSegment, 'index.html'),
      `place/${safeSegment}`,
      { kind: 'place', id: safeSegment },
      meta,
      { place: safePlace }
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

    enqueueOgJob(path.join(distDir, 'og', 'place', `${safeSegment}.png`), async () => {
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
    });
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

  const discoveredStories = await discoverCompiledStories(distDir, cwd);
  const publicStorySlugs: string[] = [];
  const caseInsensitiveLivingPattern = livingNamePattern ? new RegExp(livingNamePattern.source, 'giu') : null;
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
    enqueueRouteHtml(
      path.join(distDir, 'stories', safeSegment, 'index.html'),
      `stories/${safeSegment}`,
      storyRoute,
      storyMeta,
      { story: storyJsonLd }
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
    enqueueOgJob(path.join(distDir, 'og', 'story', `${safeSegment}.png`), async () => {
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
    });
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
    enqueueRouteHtml(
      path.join(distDir, 'recipes', safeSegment, 'index.html'),
      `recipes/${safeSegment}`,
      recipeRoute,
      recipeMeta,
      { recipe: recipeJsonLd }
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
      enqueueOgJob(path.join(distDir, 'og', 'recipe', `${safeSegment}.png`), async () => {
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
      });
    }
  }

  // 5c. Extract privacy-safe static calendar milestones & podcast episodes before HTML rendering
  // so public HTML pages can include `<link rel="alternate" type="application/rss+xml">` when a
  // canonical static podcast feed will be emitted.
  // Privacy state (raw vs. pre-filtered contract): passes raw `privacyPeople`, `events`, `narratives`,
  // and discovered documentary stories to `extractCalendarMilestones` / `extractPodcastEpisodes` before
  // redaction so living relatives' names are scrubbed and living records are excluded fail-closed.
  const staticSiteOrigin = canonicalOrigin
    ? buildStaticCanonicalUrl(canonicalOrigin, baseUrl, '').replace(/\/+$/, '')
    : null;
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

    const hydratedEpisodes: PodcastEpisode[] = [];
    for (const ep of rawEpisodes) {
      // Fail closed if the audio enclosure key itself is empty/unsafe or linked to a living person.
      if (isStaticKeyBlockedOrInvalid(ep.mediaKey)) {
        continue;
      }
      let sizeBytes = ep.sizeBytes;
      if (sizeBytes <= 0) {
        const resolvedSize = await resolveStaticAudioByteSize(ep.mediaKey, mediaSearchDirs);
        if (resolvedSize === null || resolvedSize <= 0) {
          continue;
        }
        sizeBytes = resolvedSize;
      }
      const stripArtwork =
        ep.artworkMediaKey !== null &&
        ep.artworkMediaKey !== undefined &&
        (isStaticKeyBlockedOrInvalid(ep.artworkMediaKey) ||
          !(await isStaticRasterArtworkFile(ep.artworkMediaKey, mediaSearchDirs)));
      hydratedEpisodes.push({
        ...ep,
        sizeBytes,
        ...(stripArtwork ? { artworkMediaKey: null } : {}),
      });
    }

    const survivingIds = new Set(hydratedEpisodes.map((ep) => ep.narrativeId));
    const safeChaptersMap = new Map<string, readonly PodcastChapterRecord[]>();
    if (extractedExtras) {
      for (const [episodeId, chapters] of extractedExtras.chaptersByEpisodeId) {
        if (!survivingIds.has(episodeId)) {
          continue;
        }
        const safeChapters: PodcastChapterRecord[] = [];
        for (const chapter of chapters) {
          if (
            chapter.imgMediaKey &&
            (isStaticKeyBlockedOrInvalid(chapter.imgMediaKey) ||
              !(await isStaticRasterArtworkFile(chapter.imgMediaKey, mediaSearchDirs)))
          ) {
            safeChapters.push({ startTime: chapter.startTime, title: chapter.title });
          } else {
            safeChapters.push(chapter);
          }
        }
        safeChaptersMap.set(episodeId, safeChapters);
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
    enqueueRouteHtml(path.join(distDir, 'podcast', 'index.html'), 'podcast', podcastRoute, podcastMeta);
    secondaryRoutesWritten += 1;
    enqueueOgJob(path.join(distDir, 'og', 'podcast.png'), async () => ({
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
    }));
  }

  const staticRssFeedLink: RssFeedDiscoveryLink | null =
    canonicalOrigin && podcastEpisodes.length > 0
      ? {
          href: buildStaticCanonicalUrl(canonicalOrigin, baseUrl, 'podcast.xml'),
          title: `${effectiveSiteConfig.site.title.trim() || spec.siteName} Podcast`,
        }
      : null;

  // 5c. Public reading documents from data/readings.json (bounded: 1 canonical route + card per document)
  const publicReadingRoutes: string[] = [];
  const readingsBundle = await loadStaticReadingsBundle(distDir, cwd);
  if (readingsBundle) {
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

      const mappedEventIds = new Set<string>();
      for (const [eventId, sourcePages] of Object.entries(readingsBundle.event_page_map)) {
        if (sourcePages && Object.hasOwn(sourcePages, doc.source_id)) {
          mappedEventIds.add(eventId);
        }
      }

      const linkedToLivingEvent = events.some((ev) => {
        const citesSource =
          mappedEventIds.has(ev.id) || ev.sources.some((citation) => citation.source_id === doc.source_id);
        return (
          citesSource && ev.participants.some((participant) => livingPersonIds.has(participant.person_id))
        );
      });
      const linkedToLivingMedia = privacyMedia.some((item) => {
        if (item.source_id !== doc.source_id) {
          return false;
        }
        const linkedIds = [...(item.person_id ? [item.person_id] : []), ...(item.person_ids ?? [])];
        return linkedIds.some((pid) => livingPersonIds.has(pid));
      });
      const linkedToLivingNarrative = narratives.some((item) => {
        if (!item.source_ids.includes(doc.source_id)) {
          return false;
        }
        return (
          Boolean(item.subject_person_id && livingPersonIds.has(item.subject_person_id)) ||
          isLivingOnlyNarrative(item, livingPersonIds) ||
          item.person_ids.some((pid) => livingPersonIds.has(pid))
        );
      });
      if (linkedToLivingEvent || linkedToLivingMedia || linkedToLivingNarrative) {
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
      enqueueRouteHtml(
        path.join(distDir, 'evidence', safeSegment, 'index.html'),
        readingCanonicalPath.slice(1),
        readingRoute,
        readingMeta,
        { readingDocument: readingJsonLd }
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
        [safePageLabel || null, safeAuthor, pageCountBadge].filter(Boolean).join(' · ') || spec.metadataLine;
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
      enqueueOgJob(path.join(distDir, 'og', `evidence-${safeSegment}.png`), async () => {
        const vignetteDataUri = safeScanCandidate
          ? await loadLocalVignetteDataUri(safeScanCandidate, mediaSearchDirs, 'attention', vignetteCache, {
              maxBytes: MAX_STORY_VIGNETTE_BYTES,
              allowedRasterOnly: true,
            })
          : null;
        return {
          svg: renderOgCardSvg({
            ...baseCardOptions,
            ...(vignetteDataUri ? { vignetteDataUri } : {}),
          }),
          fallbackSvg: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
        };
      });
    }
  }

  // 6. Write all HTML shells and rasterize all 1200x630 OG PNG cards within a single bounded worker pool
  const htmlJobs = Array.from(htmlJobsByPath.values());
  const ogJobs = Array.from(ogJobsByPath.values());
  const writeJobs: readonly PrerenderWriteJob[] = [...htmlJobs, ...ogJobs];
  const concurrency = normalizeConcurrency(options.concurrency);
  await runWithConcurrency(writeJobs, concurrency, async (job) => {
    if (job.kind === 'html') {
      await ensureDir(path.dirname(job.targetPath));
      const canonicalUrl = buildStaticCanonicalUrl(canonicalOrigin, baseUrl, job.routePath);
      const absoluteImageUrl = buildStaticCanonicalUrl(canonicalOrigin, baseUrl, job.metadata.imagePath);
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
              ...(canonicalOrigin
                ? { podcastWebFeedUrl: buildStaticCanonicalUrl(canonicalOrigin, baseUrl, 'podcast.xml') }
                : {}),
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
      return;
    }
    await ensureDir(path.dirname(job.outputPath));
    const { svg, fallbackSvg } = await job.renderSvg();
    let png = await rasterizeSvg(svg, KINLOOM_OG_DIMENSIONS.width, KINLOOM_OG_DIMENSIONS.height);
    if (png.byteLength > KINLOOM_OG_DIMENSIONS.recommendedMaxBytes && fallbackSvg) {
      png = await rasterizeSvg(fallbackSvg(), KINLOOM_OG_DIMENSIONS.width, KINLOOM_OG_DIMENSIONS.height);
      vignetteFallbacks += 1;
    }
    await writeFile(job.outputPath, png);
  });

  // 7. Write sitemap.xml, robots.txt, and canonical static feeds (/calendar.ics, /podcast.xml)
  // when a valid http(s) canonical origin is configured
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
    const sitemapPath = assertPathWithinDir(distDir, path.join(distDir, 'sitemap.xml'));
    await writeFile(sitemapPath, sitemapXml, 'utf8');
    sitemapWritten = true;

    const sitemapUrl = buildStaticCanonicalUrl(canonicalOrigin, baseUrl, 'sitemap.xml');
    const robotsPath = assertPathWithinDir(distDir, path.join(distDir, 'robots.txt'));
    await writeFile(robotsPath, `User-agent: *\nAllow: /\nSitemap: ${sitemapUrl}\n`, 'utf8');
    robotsWritten = true;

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
      const calendarPath = assertPathWithinDir(distDir, path.join(distDir, 'calendar.ics'));
      await writeFile(calendarPath, icsBody, 'utf8');
      calendarFeedWritten = true;
    }

    if (podcastEpisodes.length > 0) {
      const podcastArtworkDir = assertPathWithinDir(distDir, path.join(distDir, 'podcast'));
      await ensureDir(podcastArtworkDir);
      const artworkSvg = renderPodcastArtworkSvg({
        title: spec.title,
        subtitle: spec.subtitle,
        surface: spec.surface,
        accent: spec.accent,
      });
      const artworkPng = await rasterizeSvg(
        artworkSvg,
        KINLOOM_PODCAST_ARTWORK_SIZE,
        KINLOOM_PODCAST_ARTWORK_SIZE
      );
      const artworkPath = assertPathWithinDir(podcastArtworkDir, path.join(podcastArtworkDir, 'artwork.png'));
      await writeFile(artworkPath, artworkPng);

      const buildStaticMediaUrl = ({ mediaKey }: { readonly mediaKey: string }): string =>
        buildStaticCanonicalUrl(canonicalOrigin, baseUrl, `media/${encodeStaticMediaKeyPath(mediaKey)}`);

      if (podcastChaptersByEpisodeId.size > 0) {
        const chaptersDir = assertPathWithinDir(podcastArtworkDir, path.join(podcastArtworkDir, 'chapters'));
        await ensureDir(chaptersDir);
        for (const [episodeId, chapters] of podcastChaptersByEpisodeId) {
          const safeEpisodeId = assertSafeStaticRouteSegment(episodeId, 'episode');
          const chaptersDoc = serializePodcastChaptersJson(chapters, {
            siteOrigin: staticSiteOrigin,
            buildEpisodeArtworkUrl: buildStaticMediaUrl,
          });
          const chaptersPath = assertPathWithinDir(
            chaptersDir,
            path.join(chaptersDir, `${safeEpisodeId}.json`)
          );
          await writeFile(chaptersPath, JSON.stringify(chaptersDoc, null, 2), 'utf8');
        }
      }

      if (podcastTranscriptsByEpisodeId.size > 0) {
        const transcriptsDir = assertPathWithinDir(
          podcastArtworkDir,
          path.join(podcastArtworkDir, 'transcripts')
        );
        await ensureDir(transcriptsDir);
        for (const [episodeId, transcript] of podcastTranscriptsByEpisodeId) {
          const safeEpisodeId = assertSafeStaticRouteSegment(episodeId, 'episode');
          const ext = transcript.format === 'vtt' ? 'vtt' : 'txt';
          const transcriptPath = assertPathWithinDir(
            transcriptsDir,
            path.join(transcriptsDir, `${safeEpisodeId}.${ext}`)
          );
          await writeFile(transcriptPath, transcript.content, 'utf8');
        }
      }

      const podcastTitle = `${effectiveSiteConfig.site.title} Podcast`;
      const podcastDescription =
        effectiveSiteConfig.site.description?.trim() ||
        `Narrated family biographies and stories from ${effectiveSiteConfig.site.title}.`;
      const rssXml = serializePodcastFeedXml(podcastEpisodes, {
        title: podcastTitle,
        description: podcastDescription,
        siteOrigin: staticSiteOrigin,
        selfFeedUrl: buildStaticCanonicalUrl(canonicalOrigin, baseUrl, 'podcast.xml'),
        artworkUrl: buildStaticCanonicalUrl(canonicalOrigin, baseUrl, 'podcast/artwork.png'),
        author: effectiveSiteConfig.site.title,
        urlBuilders: {
          buildEnclosureUrl: buildStaticMediaUrl,
          buildEpisodeArtworkUrl: buildStaticMediaUrl,
          buildChaptersUrl: ({ episodeId }) =>
            buildStaticCanonicalUrl(
              canonicalOrigin,
              baseUrl,
              `podcast/chapters/${encodeURIComponent(episodeId.trim())}.json`
            ),
          buildTranscriptUrl: ({ episodeId, format }) =>
            buildStaticCanonicalUrl(
              canonicalOrigin,
              baseUrl,
              `podcast/transcripts/${encodeURIComponent(episodeId.trim())}.${format === 'vtt' ? 'vtt' : 'txt'}`
            ),
        },
      });
      const podcastPath = assertPathWithinDir(distDir, path.join(distDir, 'podcast.xml'));
      await writeFile(podcastPath, rssXml, 'utf8');
      podcastFeedWritten = true;
    }
  }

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
}
