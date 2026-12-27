import {
  formatEvidenceTabLabel,
  type OgRouteDescriptor,
  type OgRouteKind,
  resolveAllowedOgBranch,
  resolveAllowedOgEra,
  sanitizeOgAudioTimestamp,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
} from './brandkit.js';
import { LIGHTBOX_CALLOUT_QUERY_PARAM, LIGHTBOX_ITEM_QUERY_PARAM } from './lightboxDeepLink.js';
import { joinPwaBasePath } from './pwa.js';
import { parseReadingDocumentRoute, sanitizeReadingPage, sanitizeReadingSourceId } from './readingRoute.js';
import type { KinloomSiteConfig } from './schemas/config.js';

export const KINLOOM_PRERENDERED_OG_META_NAME = 'kinloom-prerendered-og' as const;
export const KINLOOM_PRERENDERED_OG_META_CONTENT_STATIC = 'static' as const;

export type OgCardDeliveryMode = 'dynamic' | 'static';

export type OgEntityRoutePrefix = 'person' | 'place' | 'story' | 'stories' | 'recipes' | 'media' | 'evidence';

export type OgEntityRouteKind = 'person' | 'place' | 'story' | 'recipe' | 'media' | 'evidence';

export const OG_STATIC_ROUTE_TO_KIND: Readonly<Record<string, OgRouteKind>> = {
  '/': 'site',
  '/tree': 'tree',
  '/map': 'map',
  '/kinship': 'kinship',
  '/time': 'time',
  '/evidence': 'evidence',
  '/places': 'places',
  '/stories': 'stories',
  '/recipes': 'recipes',
  '/books': 'books',
  '/podcast': 'podcast',
};

export const OG_ENTITY_PREFIX_TO_KIND: Readonly<Record<OgEntityRoutePrefix, OgEntityRouteKind>> = {
  person: 'person',
  place: 'place',
  story: 'story',
  stories: 'story',
  recipes: 'recipe',
  media: 'media',
  evidence: 'evidence',
};

export const OG_ALLOWLISTED_QUERY_PARAMS_BY_KIND: Readonly<Partial<Record<OgRouteKind, readonly string[]>>> =
  {
    tree: ['surface', 'anchor', 'branch', 'focus'],
    map: ['era', 'person', 'place', 'year'],
    kinship: ['from', 'to'],
    time: ['era', 'year'],
    evidence: ['read', 'page', 'tab'],
    media: [LIGHTBOX_CALLOUT_QUERY_PARAM],
    books: ['format', 'volume'],
    podcast: ['audio', 't'],
  };

const MAX_OG_SEGMENT_LENGTH = 128;
const MAX_RAW_OG_SEGMENT_LENGTH = 256;
const SAFE_OG_YEAR_PATTERN = /^\d{1,4}$/;

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Strictly validates an OG path segment. Rejects empty or whitespace-padded values, encoded
 * slashes/backslashes/nulls, malformed percent-encoding, path traversal segments, path separators,
 * decoded `?` / `#` characters, and ASCII control characters.
 */
export function sanitizeOgPathSegment(raw: string): string | null {
  if (!raw || raw.length > MAX_RAW_OG_SEGMENT_LENGTH || /%2f|%5c|%00/i.test(raw)) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const trimmed = decoded.trim();
  if (
    !trimmed ||
    trimmed !== decoded ||
    trimmed.length > MAX_OG_SEGMENT_LENGTH ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    hasAsciiControlChar(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

/**
 * Strictly validates an OG query parameter value. Rejects empty strings, values longer than
 * 128 characters, and values containing ASCII control characters.
 */
export function sanitizeOgRouteQueryValue(raw: string | null | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_OG_SEGMENT_LENGTH || hasAsciiControlChar(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function sanitizeOgRouteYearValue(raw: string | null | undefined): string | undefined {
  const cleaned = sanitizeOgRouteQueryValue(raw);
  if (!cleaned || !SAFE_OG_YEAR_PATTERN.test(cleaned)) {
    return undefined;
  }
  const numericYear = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(numericYear) || numericYear < 1 || numericYear > 2999) {
    return undefined;
  }
  return cleaned;
}

export function sanitizeOgRouteEvidenceTab(raw: string | null | undefined): string | undefined {
  const cleaned = sanitizeOgRouteQueryValue(raw)?.toLowerCase();
  if (!cleaned || !formatEvidenceTabLabel(cleaned)) {
    return undefined;
  }
  return cleaned;
}

export function sanitizeOgRouteTreeSurface(
  surfaceRaw: string | null | undefined,
  viewRaw?: string | null | undefined
): 'fan' | undefined {
  const surface = sanitizeOgRouteQueryValue(surfaceRaw)?.toLowerCase();
  const view = sanitizeOgRouteQueryValue(viewRaw)?.toLowerCase();
  return surface === 'fan' || view === 'fan' ? 'fan' : undefined;
}

export function stripOgBasePrefixFromPathname(pathname: string, baseUrl?: string): string {
  const trimmed = baseUrl?.trim();
  if (!trimmed || trimmed === '/') {
    return pathname;
  }
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  let end = withLeadingSlash.length;
  while (end > 0 && withLeadingSlash.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  const prefix = withLeadingSlash.slice(0, end);
  if (!prefix) {
    return pathname;
  }
  if (pathname === prefix || pathname === `${prefix}/`) {
    return '/';
  }
  if (pathname.startsWith(`${prefix}/`)) {
    return pathname.slice(prefix.length);
  }
  return pathname;
}

function normalizeLenientPathname(pathname: string): string {
  let clean = pathname;
  if (clean.length > 1) {
    let end = clean.length;
    while (end > 1 && clean.charCodeAt(end - 1) === 47) {
      end -= 1;
    }
    clean = clean.slice(0, end);
  }
  return clean;
}

function normalizeStrictPathname(rawPath: string): string | null {
  if (
    !rawPath.startsWith('/') ||
    rawPath.startsWith('//') ||
    rawPath.includes('\\') ||
    hasAsciiControlChar(rawPath)
  ) {
    return null;
  }
  if (rawPath.includes('//')) {
    return null;
  }
  const rawSegments = rawPath.slice(1).split('/');
  if (rawSegments.some((segment) => segment === '.' || segment === '..')) {
    return null;
  }
  if (rawPath.length > 1 && rawPath.endsWith('/')) {
    return rawPath.slice(0, -1);
  }
  return rawPath;
}

function safeDecodeLenientSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export interface ParseOgRouteOptions {
  readonly baseUrl?: string | undefined;
  readonly siteConfig?: Pick<KinloomSiteConfig, 'branches' | 'migrationEras'> | undefined;
  /**
   * When true (default), strictly rejects traversal segments, duplicate slashes, backslashes,
   * encoded slashes/nulls, control chars, and malformed percent-encoding.
   * Set to false only for HTML head rewrite route matching (`parseOgHtmlRoute`) where trailing
   * slashes are collapsed and malformed entity segments pass through to store 404 checks.
   */
  readonly strict?: boolean | undefined;
  /**
   * When true (default), accepts legacy `/story/:slug` alias alongside `/stories/:slug`.
   */
  readonly allowLegacyStoryPrefix?: boolean | undefined;
  /**
   * When true (default), accepts standalone `/media/:id` entity routes.
   * Set to false for HTML head rewrite route matching (`parseOgHtmlRoute`) so standalone
   * `/media/:id` falls back to generic site OG tags with a clean canonical URL.
   */
  readonly allowMediaPrefix?: boolean | undefined;
}

export interface ParsedOgRouteTarget {
  readonly descriptor: OgRouteDescriptor;
  readonly source: 'static' | 'entity';
  readonly matchedPrefix?: OgEntityRoutePrefix | undefined;
  readonly pathname: string;
}

/**
 * Pure shared parser for Kinloom archive routes and allowlisted OG query parameters.
 * Produces a canonical {@link OgRouteDescriptor} shared across UI, server, and static builds.
 *
 * Living-person privacy state: pure syntactic route parser (no entity store access). Callers must
 * enforce living-person redaction before emitting or fetching route-specific OG cards.
 */
export function parseOgRouteTarget(
  targetPathOrPathname: string,
  explicitSearchParams?: URLSearchParams | null,
  options?: ParseOgRouteOptions
): ParsedOgRouteTarget | null {
  const strict = options?.strict ?? true;
  const allowLegacyStoryPrefix = options?.allowLegacyStoryPrefix ?? true;
  const allowMediaPrefix = options?.allowMediaPrefix ?? true;

  let pathnameInput: string;
  let searchParams: URLSearchParams | undefined = explicitSearchParams ?? undefined;

  if (explicitSearchParams !== undefined && explicitSearchParams !== null) {
    pathnameInput = targetPathOrPathname;
  } else {
    const rawPathOnly = targetPathOrPathname.split(/[?#]/, 1)[0] ?? '';
    if (strict && !normalizeStrictPathname(rawPathOnly)) {
      return null;
    }
    if (!targetPathOrPathname.startsWith('/') && strict) {
      return null;
    }
    try {
      const parsedUrl = new URL(targetPathOrPathname, 'https://kinloom.local');
      pathnameInput = parsedUrl.pathname;
      searchParams = parsedUrl.searchParams;
    } catch {
      return null;
    }
  }

  let cleanPath: string;
  if (strict) {
    const normalized = normalizeStrictPathname(pathnameInput);
    if (!normalized) {
      return null;
    }
    cleanPath = stripOgBasePrefixFromPathname(normalized, options?.baseUrl);
    if (cleanPath.length > 1 && cleanPath.endsWith('/')) {
      cleanPath = cleanPath.slice(0, -1);
    }
  } else {
    cleanPath = normalizeLenientPathname(stripOgBasePrefixFromPathname(pathnameInput, options?.baseUrl));
  }

  if (cleanPath === '/' || cleanPath === '') {
    return { descriptor: { kind: 'site' }, source: 'static', pathname: '/' };
  }

  const staticKind = OG_STATIC_ROUTE_TO_KIND[cleanPath];
  if (staticKind) {
    const descriptor = parseStaticRouteDescriptor(staticKind, searchParams, options?.siteConfig);
    return { descriptor, source: 'static', pathname: cleanPath };
  }

  const segments = strict ? cleanPath.slice(1).split('/') : cleanPath.split('/').filter(Boolean);
  if (segments.length !== 2) {
    return null;
  }
  const rawPrefix = segments[0];
  const rawId = segments[1];
  if (!rawPrefix || !rawId) {
    return null;
  }
  if (!Object.hasOwn(OG_ENTITY_PREFIX_TO_KIND, rawPrefix)) {
    return null;
  }
  const prefix = rawPrefix as OgEntityRoutePrefix;
  if (prefix === 'story' && !allowLegacyStoryPrefix) {
    return null;
  }
  if (prefix === 'media' && !allowMediaPrefix) {
    return null;
  }

  if (prefix === 'evidence') {
    const parsedReading = parseReadingDocumentRoute(cleanPath, searchParams);
    if (!parsedReading || parsedReading.source !== 'path') {
      return null;
    }
    if (strict && !sanitizeOgPathSegment(rawId)) {
      return null;
    }
    return {
      descriptor: {
        kind: 'evidence',
        read: parsedReading.sourceId,
        ...(parsedReading.page !== undefined ? { page: parsedReading.page } : {}),
      },
      source: 'entity',
      matchedPrefix: 'evidence',
      pathname: cleanPath,
    };
  }

  const decodedId = strict ? sanitizeOgPathSegment(rawId) : safeDecodeLenientSegment(rawId);
  if (!decodedId) {
    return null;
  }

  const entityKind = OG_ENTITY_PREFIX_TO_KIND[prefix];
  if (entityKind === 'evidence') {
    return null;
  }
  const descriptor = parseEntityRouteDescriptor(entityKind, decodedId, searchParams);
  return {
    descriptor,
    source: 'entity',
    matchedPrefix: prefix,
    pathname: cleanPath,
  };
}

function parseStaticRouteDescriptor(
  kind: OgRouteKind,
  searchParams: URLSearchParams | undefined,
  siteConfig?: Pick<KinloomSiteConfig, 'branches' | 'migrationEras'>
): OgRouteDescriptor {
  if (kind === 'tree') {
    const surface = sanitizeOgRouteTreeSurface(searchParams?.get('surface'), searchParams?.get('view'));
    const anchor = sanitizeOgRouteQueryValue(searchParams?.get('anchor'));
    const focus = sanitizeOgRouteQueryValue(searchParams?.get('focus'));
    const rawBranch = sanitizeOgRouteQueryValue(searchParams?.get('branch'));
    const branch = siteConfig && rawBranch ? resolveAllowedOgBranch(rawBranch, siteConfig)?.id : rawBranch;
    return {
      kind: 'tree',
      ...(surface ? { surface } : {}),
      ...(anchor ? { anchor } : {}),
      ...(focus ? { focus } : {}),
      ...(branch ? { branch } : {}),
    };
  }
  if (kind === 'map') {
    const person = sanitizeOgRouteQueryValue(searchParams?.get('person'));
    const place = sanitizeOgRouteQueryValue(searchParams?.get('place'));
    const rawEra = sanitizeOgRouteQueryValue(searchParams?.get('era'));
    const era = siteConfig && rawEra ? resolveAllowedOgEra(rawEra, siteConfig)?.id : rawEra;
    const year = sanitizeOgRouteYearValue(searchParams?.get('year'));
    return {
      kind: 'map',
      ...(person ? { person } : {}),
      ...(place ? { place } : {}),
      ...(era ? { era } : {}),
      ...(year ? { year } : {}),
    };
  }
  if (kind === 'kinship') {
    const from = sanitizeOgRouteQueryValue(searchParams?.get('from'));
    const to = sanitizeOgRouteQueryValue(searchParams?.get('to'));
    return {
      kind: 'kinship',
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  }
  if (kind === 'time') {
    const year = sanitizeOgRouteYearValue(searchParams?.get('year'));
    const rawEra = sanitizeOgRouteQueryValue(searchParams?.get('era'));
    const era = siteConfig && rawEra ? resolveAllowedOgEra(rawEra, siteConfig)?.id : rawEra;
    return {
      kind: 'time',
      ...(year ? { year } : {}),
      ...(era ? { era } : {}),
    };
  }
  if (kind === 'evidence') {
    const tab = sanitizeOgRouteEvidenceTab(searchParams?.get('tab'));
    const item = sanitizeOgRouteQueryValue(searchParams?.get(LIGHTBOX_ITEM_QUERY_PARAM));
    const callout = item
      ? sanitizeOgRouteQueryValue(searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM))
      : undefined;
    const read = sanitizeReadingSourceId(searchParams?.get('read'));
    const page = read ? sanitizeReadingPage(searchParams?.get('page')) : undefined;
    return {
      kind: 'evidence',
      ...(tab ? { tab } : {}),
      ...(item ? { item } : {}),
      ...(callout ? { callout } : {}),
      ...(read ? { read } : {}),
      ...(page !== undefined ? { page } : {}),
    };
  }
  if (kind === 'books') {
    const format = sanitizeOgBookFormat(searchParams?.get('format'));
    const volume = sanitizeOgBookVolume(searchParams?.get('volume'));
    return {
      kind: 'books',
      ...(format ? { format } : {}),
      ...(volume !== undefined ? { volume } : {}),
    };
  }
  if (kind === 'podcast') {
    const audio = sanitizeOgRouteQueryValue(searchParams?.get('audio'));
    const t = audio ? sanitizeOgAudioTimestamp(searchParams?.get('t')) : undefined;
    return {
      kind: 'podcast',
      ...(audio ? { audio } : {}),
      ...(t !== undefined ? { t } : {}),
    };
  }
  return { kind } as OgRouteDescriptor;
}

function parseEntityRouteDescriptor(
  kind: Exclude<OgEntityRouteKind, 'evidence'>,
  decodedId: string,
  searchParams: URLSearchParams | undefined
): OgRouteDescriptor {
  if (kind === 'person') {
    const item = sanitizeOgRouteQueryValue(searchParams?.get(LIGHTBOX_ITEM_QUERY_PARAM));
    const callout = item
      ? sanitizeOgRouteQueryValue(searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM))
      : undefined;
    const audio = sanitizeOgRouteQueryValue(searchParams?.get('audio'));
    const t = audio ? sanitizeOgAudioTimestamp(searchParams?.get('t')) : undefined;
    return {
      kind: 'person',
      id: decodedId,
      ...(item ? { item } : {}),
      ...(callout ? { callout } : {}),
      ...(audio ? { audio } : {}),
      ...(t !== undefined ? { t } : {}),
    };
  }
  if (kind === 'place') {
    return { kind: 'place', id: decodedId };
  }
  if (kind === 'story') {
    const audio = sanitizeOgRouteQueryValue(searchParams?.get('audio'));
    const t = audio ? sanitizeOgAudioTimestamp(searchParams?.get('t')) : undefined;
    return {
      kind: 'story',
      slug: decodedId,
      ...(audio ? { audio } : {}),
      ...(t !== undefined ? { t } : {}),
    };
  }
  if (kind === 'recipe') {
    const item = sanitizeOgRouteQueryValue(searchParams?.get(LIGHTBOX_ITEM_QUERY_PARAM));
    const callout = item
      ? sanitizeOgRouteQueryValue(searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM))
      : undefined;
    return {
      kind: 'recipe',
      slug: decodedId,
      ...(item ? { item } : {}),
      ...(callout ? { callout } : {}),
    };
  }
  const callout = sanitizeOgRouteQueryValue(searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM));
  return {
    kind: 'media',
    id: decodedId,
    ...(callout ? { callout } : {}),
  };
}

function appendQueryParams(basePath: string, params: URLSearchParams): string {
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function buildAudioPodcastOgImagePath(audio: string, t?: number | undefined): string {
  const params = new URLSearchParams();
  params.set('audio', audio);
  const safeT = sanitizeOgAudioTimestamp(t);
  if (safeT !== undefined) {
    params.set('t', String(safeT));
  }
  return appendQueryParams('/og/podcast.png', params);
}

function buildMediaOgImagePath(itemId: string, callout?: string | undefined): string | null {
  const safeItemId = sanitizeOgPathSegment(itemId);
  if (!safeItemId) {
    return null;
  }
  const params = new URLSearchParams();
  const safeCallout = sanitizeOgRouteQueryValue(callout);
  if (safeCallout) {
    params.set(LIGHTBOX_CALLOUT_QUERY_PARAM, safeCallout);
  }
  return appendQueryParams(`/og/media/${encodeURIComponent(safeItemId)}.png`, params);
}

/**
 * Maps a canonical {@link OgRouteDescriptor} to its `/og/...` image path for either
 * `'dynamic'` (server/worker) or `'static'` (`kinloom prerender-static`) delivery.
 *
 * Living-person privacy state: pure URL mapper. Callers must check living-person status
 * before calling and substitute `/og/site.png` for living subjects.
 */
export function buildOgCardImagePathForDescriptor(
  descriptor: OgRouteDescriptor,
  options?: {
    readonly delivery?: OgCardDeliveryMode | undefined;
    readonly baseUrl?: string | undefined;
  }
): string | null {
  const delivery: OgCardDeliveryMode = options?.delivery ?? 'dynamic';
  const baseUrl = options?.baseUrl;

  let ogPath: string | null = null;

  switch (descriptor.kind) {
    case 'site':
      ogPath = '/og/site.png';
      break;
    case 'places':
    case 'stories':
    case 'recipes':
      ogPath = `/og/${descriptor.kind}.png`;
      break;
    case 'tree': {
      const params = new URLSearchParams();
      if (delivery === 'dynamic') {
        if (descriptor.surface === 'fan') params.set('surface', 'fan');
        if (descriptor.anchor) params.set('anchor', descriptor.anchor);
        if (descriptor.branch) params.set('branch', descriptor.branch);
        if (descriptor.focus) params.set('focus', descriptor.focus);
      }
      ogPath = appendQueryParams('/og/tree.png', params);
      break;
    }
    case 'map': {
      const params = new URLSearchParams();
      if (delivery === 'dynamic') {
        if (descriptor.era) params.set('era', descriptor.era);
        if (descriptor.person) params.set('person', descriptor.person);
        if (descriptor.place) params.set('place', descriptor.place);
        if (descriptor.year) params.set('year', descriptor.year);
      }
      ogPath = appendQueryParams('/og/map.png', params);
      break;
    }
    case 'kinship': {
      const params = new URLSearchParams();
      if (delivery === 'dynamic') {
        if (descriptor.from) params.set('from', descriptor.from);
        if (descriptor.to) params.set('to', descriptor.to);
      }
      ogPath = appendQueryParams('/og/kinship.png', params);
      break;
    }
    case 'time': {
      const params = new URLSearchParams();
      if (delivery === 'dynamic') {
        if (descriptor.era) params.set('era', descriptor.era);
        if (descriptor.year) params.set('year', descriptor.year);
      }
      ogPath = appendQueryParams('/og/time.png', params);
      break;
    }
    case 'books': {
      const params = new URLSearchParams();
      if (delivery === 'dynamic') {
        if (descriptor.format) params.set('format', descriptor.format);
        if (descriptor.volume !== undefined) params.set('volume', String(descriptor.volume));
      }
      ogPath = appendQueryParams('/og/books.png', params);
      break;
    }
    case 'podcast': {
      if (delivery === 'dynamic' && descriptor.audio) {
        ogPath = buildAudioPodcastOgImagePath(descriptor.audio, descriptor.t);
      } else {
        ogPath = '/og/podcast.png';
      }
      break;
    }
    case 'evidence': {
      if (delivery === 'dynamic' && descriptor.item) {
        ogPath = buildMediaOgImagePath(descriptor.item, descriptor.callout);
        break;
      }
      if (descriptor.read) {
        const safeSourceId = sanitizeReadingSourceId(descriptor.read);
        if (!safeSourceId) {
          return null;
        }
        if (delivery === 'static') {
          ogPath = `/og/evidence-${encodeURIComponent(safeSourceId)}.png`;
        } else {
          const params = new URLSearchParams();
          params.set('read', safeSourceId);
          if (descriptor.page !== undefined) {
            params.set('page', String(descriptor.page));
          }
          if (descriptor.tab) {
            params.set('tab', descriptor.tab);
          }
          ogPath = appendQueryParams('/og/evidence.png', params);
        }
        break;
      }
      const params = new URLSearchParams();
      if (delivery === 'dynamic' && descriptor.tab) {
        params.set('tab', descriptor.tab);
      }
      ogPath = appendQueryParams('/og/evidence.png', params);
      break;
    }
    case 'person': {
      if (delivery === 'dynamic' && descriptor.item) {
        ogPath = buildMediaOgImagePath(descriptor.item, descriptor.callout);
        break;
      }
      if (delivery === 'dynamic' && descriptor.audio) {
        ogPath = buildAudioPodcastOgImagePath(descriptor.audio, descriptor.t);
        break;
      }
      if (!descriptor.id) {
        return null;
      }
      ogPath = `/og/person/${encodeURIComponent(descriptor.id)}.png`;
      break;
    }
    case 'place': {
      if (!descriptor.id) {
        return null;
      }
      ogPath = `/og/place/${encodeURIComponent(descriptor.id)}.png`;
      break;
    }
    case 'story': {
      if (delivery === 'dynamic' && descriptor.audio) {
        ogPath = buildAudioPodcastOgImagePath(descriptor.audio, descriptor.t);
        break;
      }
      if (!descriptor.slug) {
        return null;
      }
      ogPath = `/og/story/${encodeURIComponent(descriptor.slug)}.png`;
      break;
    }
    case 'recipe': {
      if (delivery === 'dynamic' && descriptor.item) {
        ogPath = buildMediaOgImagePath(descriptor.item, descriptor.callout);
        break;
      }
      if (!descriptor.slug) {
        return null;
      }
      ogPath = `/og/recipe/${encodeURIComponent(descriptor.slug)}.png`;
      break;
    }
    case 'media': {
      if (delivery === 'static' || !descriptor.id) {
        return null;
      }
      ogPath = buildMediaOgImagePath(descriptor.id, descriptor.callout);
      break;
    }
  }

  if (!ogPath) {
    return null;
  }
  return baseUrl ? joinPwaBasePath(baseUrl, ogPath) : ogPath;
}

/**
 * Returns `true` when the given archive route resolves to an audio episode OG card
 * (`?audio=<slug>` on `/podcast`, `/person/:slug`, or `/stories/:slug`, without `?item=` overriding it).
 */
export function isAudioEpisodeOgRoutePath(targetPath?: string, baseUrl?: string): boolean {
  if (!targetPath) {
    return false;
  }
  const parsed = parseOgRouteTarget(targetPath, undefined, { baseUrl, strict: true });
  if (!parsed) {
    return false;
  }
  const { descriptor } = parsed;
  if (descriptor.kind === 'podcast') {
    return Boolean(descriptor.audio);
  }
  if (descriptor.kind === 'person') {
    return !descriptor.item && Boolean(descriptor.audio);
  }
  if (descriptor.kind === 'story') {
    return Boolean(descriptor.audio);
  }
  return false;
}

/**
 * Returns `true` when a route path is eligible for per-page signed `?og=` preview key minting.
 * Excludes the root `/` path and `/media/:id` standalone routes, while including all secondary
 * archive views and `person`, `place`, `stories`, `recipes`, and `evidence` entity routes.
 */
export function isOgPreviewableRoutePath(targetPath?: string, baseUrl?: string): boolean {
  if (!targetPath) {
    return false;
  }
  const parsed = parseOgRouteTarget(targetPath, undefined, {
    baseUrl,
    strict: true,
    allowLegacyStoryPrefix: false,
  });
  if (!parsed) {
    return false;
  }
  if (parsed.descriptor.kind === 'site') {
    return false;
  }
  if (parsed.matchedPrefix === 'media') {
    return false;
  }
  return true;
}

/**
 * Maps a supported Kinloom archive route to its canonical `/og/*.png` image path,
 * forwarding only allowlisted query parameters and supporting both dynamic servers
 * and static prerendered builds.
 *
 * Living-person privacy state: fail-closed. When `mode === 'archive'` or `isLiving` is true,
 * always resolves to `/og/site.png` and never exposes entity identifiers or query parameters.
 */
export function resolveOgCardImagePathFromRoute(params: {
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly dynamicOg?: boolean | undefined;
  readonly prerenderedStaticOg?: boolean | undefined;
  readonly isLiving?: boolean | undefined;
}): string | null {
  const hasOgCards = Boolean(params.dynamicOg || params.prerenderedStaticOg);
  if (!hasOgCards) {
    return null;
  }
  const baseUrl = params.baseUrl ?? '/';
  if (params.mode === 'archive' || params.isLiving) {
    return joinPwaBasePath(baseUrl, '/og/site.png');
  }

  const targetPath = params.targetPath ?? '/';
  const parsed = parseOgRouteTarget(targetPath, undefined, {
    baseUrl,
    strict: true,
    allowLegacyStoryPrefix: true,
  });
  if (!parsed) {
    return null;
  }

  const delivery: OgCardDeliveryMode = params.dynamicOg ? 'dynamic' : 'static';
  return buildOgCardImagePathForDescriptor(parsed.descriptor, { delivery, baseUrl });
}
