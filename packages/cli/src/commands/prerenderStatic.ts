import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ArchiveBundleSchema,
  applyPrivacyFilter,
  compileArchive,
  edtfYear,
  filterPublicIndexablePlaces,
  formatDeceasedLifespan,
  getMediaPersonIds,
  isPersonLivingPublic,
  joinPwaBasePath,
  KINLOOM_OG_DIMENSIONS,
  type KinloomSiteConfig,
  type MediaItem,
  type Narrative,
  normalizePwaBaseUrl,
  type Person,
  type Place,
  parseKinloomConfig,
  parseKinloomConfigYaml,
  type RawEvent,
  type RawPerson,
  type ResolvedBrandSpec,
  type RouteOgMetadata,
  renderOgCardSvg,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  tryValidateArchiveBundle,
} from '@kinloom/core';
import { compileHtmlHeadOgRewriter, renderRouteOgHeadTags } from '@kinloom/server';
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
  readonly personRoutesWritten: number;
  readonly placeRoutesWritten: number;
  readonly skippedLivingPeople: number;
  readonly vignetteFallbacks: number;
}

const DEFAULT_CONCURRENCY = 6;
const MAX_CONCURRENCY = 16;
const MAX_VIGNETTE_CACHE_ENTRIES = 512;
const VIGNETTE_WIDTH = 330;
const VIGNETTE_HEIGHT = 454;
const VIGNETTE_JPEG_QUALITY = 78;
const MANAGED_PRERENDER_SUBDIRS = ['person', 'place', 'tree', 'map', 'kinship', 'og'] as const;

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Normalizes a static archive base path (`/` or `/kinloom/`) with leading and trailing slashes
 * and zero duplicate slashes.
 */
export function normalizeStaticBaseUrl(raw?: string): string {
  return normalizePwaBaseUrl(raw);
}

/**
 * Validates that a person or place slug/ID is safe to use as a single filesystem directory/file segment
 * under `dist/` without path traversal or directory escape.
 */
export function assertSafeStaticRouteSegment(segment: string, kind: 'person' | 'place'): string {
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

async function loadLocalVignetteDataUri(
  mediaPath: string | null | undefined,
  searchDirs: readonly string[],
  position: 'north' | 'attention',
  cache: VignettePromiseCache
): Promise<string | null> {
  const trimmed = mediaPath?.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed) || trimmed.startsWith('data:')) {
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
    const cacheKey = `${candidate}\0${position}`;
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
  cache: VignettePromiseCache
): Promise<string | null> {
  const seen = new Set<string>();
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    const loaded = await loadLocalVignetteDataUri(trimmed, searchDirs, position, cache);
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
  readonly places: readonly Place[];
  readonly events: readonly RawEvent[];
  readonly narratives: readonly Narrative[];
  readonly media: readonly MediaItem[];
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
      places: bundle.places,
      events: bundle.events,
      narratives: bundle.narratives ?? [],
      media: bundle.media ?? [],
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
    places: rawArchive.places,
    events: rawArchive.events,
    narratives: rawArchive.narratives,
    media: compiled.bundle.media ?? [],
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

interface HtmlWriteJob {
  readonly kind: 'html';
  readonly targetPath: string;
  readonly routePath: string;
  readonly metadata: RouteOgMetadata;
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

  const parsedCanonical = spec.canonicalUrl ? new URL(spec.canonicalUrl) : null;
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

  const { source, people, places, events, narratives, media } = await loadPublicArchiveEntities({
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
  await Promise.all(
    MANAGED_PRERENDER_SUBDIRS.map((subdir) => {
      const safeSubdir = assertPathWithinDir(distDir, path.join(distDir, subdir));
      return rm(safeSubdir, { recursive: true, force: true });
    })
  );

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
  const enqueueRouteHtml = (targetPath: string, routePath: string, metadata: RouteOgMetadata): void => {
    const safeTarget = assertPathWithinDir(distDir, targetPath);
    htmlJobsByPath.set(safeTarget, { kind: 'html', targetPath: safeTarget, routePath, metadata });
  };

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
  enqueueRouteHtml(indexHtmlPath, '', siteMeta);
  enqueueRouteHtml(path.join(distDir, '404.html'), '', siteMeta);
  enqueueOgJob(path.join(distDir, 'og', 'site.png'), async () => ({
    svg: renderSiteCardSvg(spec),
    fallbackSvg: null,
  }));

  // 2. Top-level view routes: /tree, /map, /kinship
  const viewRoutes: ReadonlyArray<{
    readonly kind: 'tree' | 'map' | 'kinship';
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
  ];

  for (const view of viewRoutes) {
    const meta = resolveRouteOgMetadata({
      siteConfig: effectiveSiteConfig,
      route: { kind: view.kind },
      referenceYear,
    });
    enqueueRouteHtml(path.join(distDir, view.kind, 'index.html'), view.kind, meta);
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

  const publicPlaces = filterPublicIndexablePlaces({
    places,
    people,
    events,
    narratives,
    privacyConfig: siteConfig.privacy,
    referenceYear,
  });
  const publicPlacesById = new Map(publicPlaces.map((place) => [place.id, place]));

  const livingPersonIds = new Set<string>();
  for (const person of people) {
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
    }
  }

  const portraitMediaUrlsByPersonId = new Map<string, string[]>();
  for (const item of media) {
    if (item.kind !== 'portrait') {
      continue;
    }
    const personIds = getMediaPersonIds(item);
    if (personIds.some((pid) => livingPersonIds.has(pid))) {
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
    const meta: RouteOgMetadata = {
      ...rawMeta,
      imagePath: `/og/person/${encodeURIComponent(safeSegment)}.png`,
    };
    enqueueRouteHtml(path.join(distDir, 'person', safeSegment, 'index.html'), `person/${safeSegment}`, meta);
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
    const rawMeta = resolveRouteOgMetadata({
      siteConfig: effectiveSiteConfig,
      route: { kind: 'place', id: safeSegment },
      place,
      referenceYear,
    });
    const meta: RouteOgMetadata = {
      ...rawMeta,
      imagePath: `/og/place/${encodeURIComponent(safeSegment)}.png`,
    };
    enqueueRouteHtml(path.join(distDir, 'place', safeSegment, 'index.html'), `place/${safeSegment}`, meta);
    placeRoutesWritten += 1;

    const placeName = place.full_name.trim() || place.name.trim() || 'Historical Place';
    const hasSummary = Boolean(place.summary?.trim());
    const subtitle = place.summary?.trim() || `${place.place_type} in ${spec.title}`;
    const photoCandidate = place.photo_url?.trim() || null;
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

  // 5. Write all HTML shells and rasterize all 1200x630 OG PNG cards within a single bounded worker pool
  const htmlJobs = Array.from(htmlJobsByPath.values());
  const ogJobs = Array.from(ogJobsByPath.values());
  const writeJobs: readonly PrerenderWriteJob[] = [...htmlJobs, ...ogJobs];
  const concurrency = normalizeConcurrency(options.concurrency);
  await runWithConcurrency(writeJobs, concurrency, async (job) => {
    if (job.kind === 'html') {
      await ensureDir(path.dirname(job.targetPath));
      const headTags = renderRouteOgHeadTags({
        metadata: job.metadata,
        siteName: spec.siteName,
        canonicalUrl: buildStaticCanonicalUrl(canonicalOrigin, baseUrl, job.routePath),
        absoluteImageUrl: buildStaticCanonicalUrl(canonicalOrigin, baseUrl, job.metadata.imagePath),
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

  return {
    distDir,
    baseUrl,
    canonicalOrigin,
    source,
    htmlFilesWritten: htmlJobs.length,
    ogImagesWritten: ogJobs.length,
    personRoutesWritten,
    placeRoutesWritten,
    skippedLivingPeople,
    vignetteFallbacks,
  };
}
