import {
  type AssetHandler,
  type CallerPrincipal,
  type Clock,
  type EntityReadStore,
  type KinloomSiteConfig,
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  type MediaStore,
  type OgAudioEpisodeMetadataInput,
  type OgKinshipMetadataInput,
  type OgMediaMetadataInput,
  type OgReadingDocumentMetadataInput,
  type OgStoryMetadataInput,
  type Place,
  type RawPerson,
} from '@kinloom/core';
import {
  computeOgBrandConfigHash,
  fnv1aHex64,
  normalizeBoundedCacheSegment,
} from '../../../services/ogImageHelpers.js';
import {
  type OgEntityStore,
  sanitizeOgAudioTimestamp,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
  sanitizeOgBranchValue,
  sanitizeOgEraValue,
  sanitizeOgEvidenceTab,
  sanitizeOgQueryValue,
  sanitizeOgReadingPage,
  sanitizeOgReadingSourceId,
  sanitizeOgTreeSurface,
  sanitizeOgYearValue,
} from '../../ogContentResolvers.js';
import type {
  KinloomServerPlugin,
  KinloomServerPorts,
  OgImageCache,
  OgImageRasterizer,
  ResolvedPluginOgContent,
} from '../../pluginLifecycle.js';

export const PUBLIC_OG_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';
export const PRIVATE_OG_CACHE_CONTROL = 'private, no-store';

export type ParsedDynamicOgPath =
  | { readonly kind: 'site'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'tree'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'map'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'kinship'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'time'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'evidence'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'places'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'stories'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'recipes'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'books'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'podcast'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'person'; readonly id: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'place'; readonly id: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'story'; readonly slug: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'recipe'; readonly slug: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'media'; readonly id: string; readonly ext: 'png' | 'svg' };

export type ResolvedOgCardSvg = {
  readonly svg: string;
  readonly renderSvgWithoutVignette: (() => string) | null;
};

export type PrefetchedOgEntities = {
  readonly person?: RawPerson | null | undefined;
  readonly place?: Place | null | undefined;
  readonly focusPerson?: RawPerson | null | undefined;
  readonly anchorPerson?: RawPerson | null | undefined;
  readonly fromPerson?: RawPerson | null | undefined;
  readonly toPerson?: RawPerson | null | undefined;
  readonly kinship?: OgKinshipMetadataInput | null | undefined;
  readonly story?: OgStoryMetadataInput | null | undefined;
  readonly recipe?: ResolvedPluginOgContent | null | undefined;
  readonly media?: OgMediaMetadataInput | null | undefined;
  readonly mediaVignetteCandidates?: readonly string[] | undefined;
  readonly audioEpisode?: OgAudioEpisodeMetadataInput | null | undefined;
  readonly readingDocument?: OgReadingDocumentMetadataInput | null | undefined;
  readonly book?: ResolvedPluginOgContent | null | undefined;
};

export interface DynamicOgRequestOptions {
  readonly pathname: string;
  readonly searchParams?: URLSearchParams | undefined;
  readonly origin?: string | undefined;
  readonly headOnly: boolean;
  readonly isSecure: boolean;
  readonly mode?: 'private' | 'public' | undefined;
  readonly principal?: CallerPrincipal | undefined;
  readonly ogPreviewKey?: string | null | undefined;
  readonly sessionSecret?: string | undefined;
  readonly previousSessionSecret?: string | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly repository: OgEntityStore & Partial<Pick<EntityReadStore, 'getHeadRevisionId'>>;
  readonly mediaStore?: MediaStore | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly ogImageCache?: OgImageCache | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
  readonly clock?: Clock | undefined;
  readonly rasterizeTimeoutMs?: number | undefined;
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function safeDecodePathSegment(raw: string): string | null {
  if (!raw || raw.length > 256 || /%2f|%5c|%00/i.test(raw)) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (
    !decoded ||
    decoded.length > 128 ||
    decoded === '.' ||
    decoded === '..' ||
    decoded.includes('..') ||
    decoded.includes('/') ||
    decoded.includes('\\')
  ) {
    return null;
  }
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return null;
    }
  }
  return decoded;
}

const STATIC_OG_PATH_MAP: Readonly<Record<string, ParsedDynamicOgPath>> = {
  '/og/site.png': { kind: 'site', ext: 'png' },
  '/og/site.svg': { kind: 'site', ext: 'svg' },
  '/og/tree.png': { kind: 'tree', ext: 'png' },
  '/og/tree.svg': { kind: 'tree', ext: 'svg' },
  '/og/map.png': { kind: 'map', ext: 'png' },
  '/og/map.svg': { kind: 'map', ext: 'svg' },
  '/og/kinship.png': { kind: 'kinship', ext: 'png' },
  '/og/kinship.svg': { kind: 'kinship', ext: 'svg' },
  '/og/time.png': { kind: 'time', ext: 'png' },
  '/og/time.svg': { kind: 'time', ext: 'svg' },
  '/og/evidence.png': { kind: 'evidence', ext: 'png' },
  '/og/evidence.svg': { kind: 'evidence', ext: 'svg' },
  '/og/places.png': { kind: 'places', ext: 'png' },
  '/og/places.svg': { kind: 'places', ext: 'svg' },
  '/og/stories.png': { kind: 'stories', ext: 'png' },
  '/og/stories.svg': { kind: 'stories', ext: 'svg' },
  '/og/recipes.png': { kind: 'recipes', ext: 'png' },
  '/og/recipes.svg': { kind: 'recipes', ext: 'svg' },
  '/og/books.png': { kind: 'books', ext: 'png' },
  '/og/books.svg': { kind: 'books', ext: 'svg' },
  '/og/podcast.png': { kind: 'podcast', ext: 'png' },
  '/og/podcast.svg': { kind: 'podcast', ext: 'svg' },
};

export function parseDynamicOgPath(pathname: string): ParsedDynamicOgPath | null {
  const staticMatch = STATIC_OG_PATH_MAP[pathname];
  if (staticMatch) {
    return staticMatch;
  }

  const personMatch = pathname.match(/^\/og\/person\/([^/]+)\.(png|svg)$/);
  if (personMatch?.[1] && (personMatch[2] === 'png' || personMatch[2] === 'svg')) {
    return { kind: 'person', id: safeDecode(personMatch[1]), ext: personMatch[2] };
  }

  const placeMatch = pathname.match(/^\/og\/place\/([^/]+)\.(png|svg)$/);
  if (placeMatch?.[1] && (placeMatch[2] === 'png' || placeMatch[2] === 'svg')) {
    return { kind: 'place', id: safeDecode(placeMatch[1]), ext: placeMatch[2] };
  }

  const storyMatch = pathname.match(/^\/og\/story\/([^/]+)\.(png|svg)$/);
  if (storyMatch?.[1] && (storyMatch[2] === 'png' || storyMatch[2] === 'svg')) {
    return { kind: 'story', slug: safeDecode(storyMatch[1]), ext: storyMatch[2] };
  }

  const recipeMatch = pathname.match(/^\/og\/recipe\/([^/]+)\.(png|svg)$/);
  if (recipeMatch?.[1] && (recipeMatch[2] === 'png' || recipeMatch[2] === 'svg')) {
    return { kind: 'recipe', slug: safeDecode(recipeMatch[1]), ext: recipeMatch[2] };
  }

  const mediaMatch = pathname.match(/^\/og\/media\/([^/]+)\.(png|svg)$/);
  if (mediaMatch?.[1] && (mediaMatch[2] === 'png' || mediaMatch[2] === 'svg')) {
    const id = safeDecodePathSegment(mediaMatch[1]);
    return id ? { kind: 'media', id, ext: mediaMatch[2] } : null;
  }

  return null;
}

export function toCanonicalPngPath(parsed: ParsedDynamicOgPath): string {
  switch (parsed.kind) {
    case 'site':
      return '/og/site.png';
    case 'tree':
      return '/og/tree.png';
    case 'map':
      return '/og/map.png';
    case 'kinship':
      return '/og/kinship.png';
    case 'time':
      return '/og/time.png';
    case 'evidence':
      return '/og/evidence.png';
    case 'places':
      return '/og/places.png';
    case 'stories':
      return '/og/stories.png';
    case 'recipes':
      return '/og/recipes.png';
    case 'books':
      return '/og/books.png';
    case 'podcast':
      return '/og/podcast.png';
    case 'person':
      return `/og/person/${encodeURIComponent(parsed.id)}.png`;
    case 'place':
      return `/og/place/${encodeURIComponent(parsed.id)}.png`;
    case 'story':
      return `/og/story/${encodeURIComponent(parsed.slug)}.png`;
    case 'recipe':
      return `/og/recipe/${encodeURIComponent(parsed.slug)}.png`;
    case 'media':
      return `/og/media/${encodeURIComponent(parsed.id)}.png`;
  }
}

export function toOgTargetPathname(parsed: Exclude<ParsedDynamicOgPath, { readonly kind: 'site' }>): string {
  switch (parsed.kind) {
    case 'person':
      return `/person/${encodeURIComponent(parsed.id)}`;
    case 'place':
      return `/place/${encodeURIComponent(parsed.id)}`;
    case 'story':
      return `/stories/${encodeURIComponent(parsed.slug)}`;
    case 'recipe':
      return `/recipes/${encodeURIComponent(parsed.slug)}`;
    case 'media':
      return `/media/${encodeURIComponent(parsed.id)}`;
    case 'tree':
    case 'map':
    case 'kinship':
    case 'time':
    case 'evidence':
    case 'places':
    case 'stories':
    case 'recipes':
    case 'books':
    case 'podcast':
      return `/${parsed.kind}`;
  }
}

export function computeNormalizedOgQueryHash(
  kind: ParsedDynamicOgPath['kind'],
  siteConfig: KinloomSiteConfig,
  searchParams?: URLSearchParams
): string | null {
  if (!searchParams) {
    return null;
  }
  const entries: Array<readonly [string, string]> = [];
  if (kind === 'tree') {
    const anchor = sanitizeOgQueryValue(searchParams.get('anchor'));
    const branch = sanitizeOgBranchValue(searchParams.get('branch'), siteConfig);
    const focus = sanitizeOgQueryValue(searchParams.get('focus'));
    const surface = sanitizeOgTreeSurface(searchParams.get('surface'), searchParams.get('view'));
    if (anchor) entries.push(['anchor', anchor]);
    if (branch) entries.push(['branch', branch]);
    if (focus) entries.push(['focus', focus]);
    if (surface) entries.push(['surface', surface]);
  } else if (kind === 'map') {
    const era = sanitizeOgEraValue(searchParams.get('era'), siteConfig);
    const person = sanitizeOgQueryValue(searchParams.get('person'));
    const place = sanitizeOgQueryValue(searchParams.get('place'));
    const year = sanitizeOgYearValue(searchParams.get('year'));
    if (era) entries.push(['era', era]);
    if (person) entries.push(['person', person]);
    if (place) entries.push(['place', place]);
    if (year) entries.push(['year', year]);
  } else if (kind === 'kinship') {
    const from = sanitizeOgQueryValue(searchParams.get('from'));
    const to = sanitizeOgQueryValue(searchParams.get('to'));
    if (from) entries.push(['from', from]);
    if (to) entries.push(['to', to]);
  } else if (kind === 'time') {
    const era = sanitizeOgEraValue(searchParams.get('era'), siteConfig);
    const year = sanitizeOgYearValue(searchParams.get('year'));
    if (era) entries.push(['era', era]);
    if (year) entries.push(['year', year]);
  } else if (kind === 'evidence') {
    const read = sanitizeOgReadingSourceId(searchParams.get('read'));
    const page = read ? sanitizeOgReadingPage(searchParams.get('page')) : undefined;
    const tab = read ? undefined : sanitizeOgEvidenceTab(searchParams.get('tab'));
    if (page !== undefined) entries.push(['page', String(page)]);
    if (read) entries.push(['read', read]);
    if (tab) entries.push(['tab', tab]);
  } else if (kind === 'media') {
    const callout = sanitizeOgQueryValue(searchParams.get(LIGHTBOX_CALLOUT_QUERY_PARAM));
    if (callout) entries.push([LIGHTBOX_CALLOUT_QUERY_PARAM, callout]);
  } else if (kind === 'books') {
    const format = sanitizeOgBookFormat(searchParams.get('format'));
    const volume = sanitizeOgBookVolume(searchParams.get('volume'));
    if (format) entries.push(['format', format]);
    if (volume !== undefined) entries.push(['volume', String(volume)]);
  } else if (kind === 'podcast') {
    const audio = sanitizeOgQueryValue(searchParams.get('audio'));
    const t = audio ? sanitizeOgAudioTimestamp(searchParams.get('t')) : undefined;
    if (audio) entries.push(['audio', audio]);
    if (t !== undefined) entries.push(['t', String(t)]);
  }

  if (entries.length === 0) {
    return null;
  }
  const params = new URLSearchParams();
  for (const [k, v] of entries) {
    params.set(k, v);
  }
  return `q-${fnv1aHex64(params.toString())}`;
}

export function buildOgCacheKey(params: {
  parsed: ParsedDynamicOgPath;
  headRev: number;
  siteConfig: KinloomSiteConfig;
  effectiveSearchParams?: URLSearchParams | undefined;
  referenceYear?: number | undefined;
  readingsVersion?: string | undefined;
}): string {
  const { parsed, headRev, siteConfig, effectiveSearchParams, referenceYear, readingsVersion } = params;
  const brandHash = computeOgBrandConfigHash(siteConfig);
  const routeSegment =
    parsed.kind === 'person' || parsed.kind === 'place' || parsed.kind === 'media'
      ? `${parsed.kind}/${normalizeBoundedCacheSegment(parsed.id)}`
      : parsed.kind === 'story' || parsed.kind === 'recipe'
        ? `${parsed.kind}/${normalizeBoundedCacheSegment(parsed.slug)}`
        : parsed.kind;
  const yearSuffix =
    siteConfig.privacy.referenceYear === undefined && referenceYear !== undefined ? `-y${referenceYear}` : '';
  const queryHash = computeNormalizedOgQueryHash(parsed.kind, siteConfig, effectiveSearchParams);
  const querySuffix = queryHash ? `-${queryHash}` : '';
  const readingsSuffix = readingsVersion ? `-rv${normalizeBoundedCacheSegment(readingsVersion)}` : '';
  return `og/v1/${routeSegment}/r${headRev}-${brandHash}${yearSuffix}${querySuffix}${readingsSuffix}.png`;
}

export async function tryReadOgImageCache(
  ogImageCache: OgImageCache,
  cacheKey: string,
  waitUntil?: (promise: Promise<unknown>) => void
): Promise<Uint8Array | null> {
  try {
    return await ogImageCache.get(cacheKey, waitUntil ? { waitUntil } : undefined);
  } catch {
    // Cache read failure should never fail the OG image response.
    return null;
  }
}

export async function tryWriteOgImageCache(
  ogImageCache: OgImageCache,
  cacheKey: string,
  pngBytes: Uint8Array,
  waitUntil?: (promise: Promise<unknown>) => void
): Promise<void> {
  try {
    await ogImageCache.put(cacheKey, pngBytes, waitUntil ? { waitUntil } : undefined);
  } catch {
    // Cache write failure should never fail the OG image response.
  }
}
