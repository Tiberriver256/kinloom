import { joinPwaBasePath, LIGHTBOX_CALLOUT_QUERY_PARAM, LIGHTBOX_ITEM_QUERY_PARAM } from '@kinloom/core';

type OgCardRouteKind =
  | 'site'
  | 'tree'
  | 'map'
  | 'kinship'
  | 'time'
  | 'evidence'
  | 'places'
  | 'stories'
  | 'recipes'
  | 'books'
  | 'podcast'
  | 'person'
  | 'place'
  | 'story'
  | 'recipe'
  | 'media';

const STATIC_ROUTE_TO_OG_KIND: Readonly<Record<string, OgCardRouteKind>> = {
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

const ENTITY_PREFIX_TO_OG_KIND: Readonly<Record<string, 'person' | 'place' | 'story' | 'recipe' | 'media'>> =
  {
    person: 'person',
    place: 'place',
    story: 'story',
    stories: 'story',
    recipes: 'recipe',
    media: 'media',
  };

const ALLOWLISTED_QUERY_PARAMS_BY_KIND: Readonly<Partial<Record<OgCardRouteKind, readonly string[]>>> = {
  tree: ['surface', 'anchor', 'branch', 'focus'],
  map: ['era', 'person', 'place', 'year'],
  kinship: ['from', 'to'],
  time: ['era', 'year'],
  evidence: ['read', 'page', 'tab'],
  media: [LIGHTBOX_CALLOUT_QUERY_PARAM],
  books: ['format', 'volume'],
};

const MAX_SEGMENT_LENGTH = 128;

function sanitizePathSegment(raw: string): string | null {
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
    decoded.length > MAX_SEGMENT_LENGTH ||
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

function sanitizeQueryParamValue(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SEGMENT_LENGTH) {
    return null;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return null;
    }
  }
  return trimmed;
}

function buildFilteredQueryString(kind: OgCardRouteKind, searchParams: URLSearchParams): string {
  const allowlist = ALLOWLISTED_QUERY_PARAMS_BY_KIND[kind];
  if (!allowlist || allowlist.length === 0) {
    return '';
  }
  const filtered = new URLSearchParams();
  for (const key of allowlist) {
    if (kind === 'tree' && key === 'surface') {
      const surface = sanitizeQueryParamValue(searchParams.get('surface'))?.toLowerCase();
      const legacyView = sanitizeQueryParamValue(searchParams.get('view'))?.toLowerCase();
      if (surface === 'fan' || legacyView === 'fan') {
        filtered.set('surface', 'fan');
      }
      continue;
    }
    const value = sanitizeQueryParamValue(searchParams.get(key));
    if (value) {
      filtered.set(key, value);
    }
  }
  const serialized = filtered.toString();
  return serialized ? `?${serialized}` : '';
}

function matchOgRoute(
  pathname: string,
  searchParams: URLSearchParams
): { readonly kind: OgCardRouteKind; readonly ogPath: string } | null {
  const itemParam = searchParams.get(LIGHTBOX_ITEM_QUERY_PARAM);
  if (itemParam) {
    const safeItemId = sanitizePathSegment(itemParam);
    if (safeItemId) {
      return {
        kind: 'media',
        ogPath: `/og/media/${encodeURIComponent(safeItemId)}.png`,
      };
    }
  }

  let cleanPath = pathname;
  if (cleanPath.length > 1 && cleanPath.endsWith('/')) {
    cleanPath = cleanPath.slice(0, -1);
  }

  const staticKind = STATIC_ROUTE_TO_OG_KIND[cleanPath];
  if (staticKind) {
    return { kind: staticKind, ogPath: `/og/${staticKind}.png` };
  }

  const segments = cleanPath.slice(1).split('/');
  if (segments.length !== 2) {
    return null;
  }
  const prefix = segments[0];
  const rawId = segments[1];
  if (!prefix || !rawId) {
    return null;
  }
  const entityKind = ENTITY_PREFIX_TO_OG_KIND[prefix];
  if (!entityKind) {
    return null;
  }
  const safeId = sanitizePathSegment(rawId);
  if (!safeId) {
    return null;
  }
  return {
    kind: entityKind,
    ogPath: `/og/${entityKind}/${encodeURIComponent(safeId)}.png`,
  };
}

function stripBasePrefixFromPathname(pathname: string, baseUrl: string): string {
  const trimmed = baseUrl.trim();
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

/**
 * Maps a supported Kinloom archive route to its canonical `/og/*.png` image path,
 * forwarding only allowlisted explorer/book/media query parameters.
 * Returns `null` when dynamic OG is disabled or the route has no dynamic OG card.
 */
export function resolveOgCardImagePath(params: {
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly dynamicOg?: boolean | undefined;
  readonly isLiving?: boolean | undefined;
}): string | null {
  if (!params.dynamicOg) {
    return null;
  }
  const baseUrl = params.baseUrl ?? '/';
  if (params.mode === 'archive' || params.isLiving) {
    return joinPwaBasePath(baseUrl, '/og/site.png');
  }

  const targetPath = params.targetPath ?? '/';
  if (!targetPath.startsWith('/') || targetPath.startsWith('//') || targetPath.includes('\\')) {
    return null;
  }
  const rawPathOnly = targetPath.split(/[?#]/, 1)[0] ?? '';
  if (rawPathOnly.includes('//')) {
    return null;
  }
  const rawSegments = rawPathOnly.slice(1).split('/');
  if (rawSegments.some((segment) => segment === '.' || segment === '..')) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(targetPath, 'https://kinloom.local');
  } catch {
    return null;
  }

  const appPathname = stripBasePrefixFromPathname(parsed.pathname, baseUrl);
  const matched = matchOgRoute(appPathname, parsed.searchParams);
  if (!matched) {
    return null;
  }

  const queryString = buildFilteredQueryString(matched.kind, parsed.searchParams);
  return `${joinPwaBasePath(baseUrl, matched.ogPath)}${queryString}`;
}

function slugifyFilenameBase(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return normalized || 'kinloom-archive';
}

/**
 * Builds a descriptive, privacy-safe PNG filename for the exported archival card.
 * Never includes a living person's name in the filename.
 */
export function buildOgCardDownloadFilename(params: {
  readonly mode: 'archive' | 'page';
  readonly pageTitle?: string | undefined;
  readonly archiveTitle: string;
  readonly isLiving?: boolean | undefined;
}): string {
  const rawTitle =
    params.mode === 'page' && !params.isLiving && params.pageTitle?.trim()
      ? params.pageTitle.trim()
      : params.archiveTitle.trim() || 'kinloom-archive';
  return `${slugifyFilenameBase(rawTitle)}-card.png`;
}

/**
 * Builds accurate, privacy-safe alt text for the inline 1200x630 archival preview card.
 */
export function buildOgCardAltText(params: {
  readonly mode: 'archive' | 'page';
  readonly pageTitle?: string | undefined;
  readonly archiveTitle: string;
  readonly isLiving?: boolean | undefined;
}): string {
  const archive = params.archiveTitle.trim() || 'Family Archive';
  if (params.isLiving) {
    return `Archive link preview card for ${archive} (living family details hidden)`;
  }
  if (params.mode === 'page' && params.pageTitle?.trim()) {
    return `Archival link preview card for ${params.pageTitle.trim()}`;
  }
  return `Archival link preview card for ${archive}`;
}
