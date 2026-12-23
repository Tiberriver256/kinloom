import {
  type AssetHandler,
  type CallerPrincipal,
  type Clock,
  collectLivingEventMediaUrls,
  type EntityReadStore,
  formatBookOgFormatLabel,
  formatDeceasedLifespan,
  formatEvidenceTabLabel,
  getMediaPersonIds,
  isOgPersonRedacted,
  isSafeSameOriginRelativePath,
  KINLOOM_OG_DIMENSIONS,
  type KinloomSiteConfig,
  type MediaItem,
  type MediaStore,
  type OgStoryMetadataInput,
  type Place,
  type RawPerson,
  renderOgCardSvg,
  resolveAllowedOgBranch,
  resolveAllowedOgEra,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  safeParseEntityPayload,
} from '@kinloom/core';
import { z } from 'zod';
import { KinloomHttpError } from '../../errors.js';
import { sanitizeNextPath } from '../../services/authService.js';
import {
  computeOgBrandConfigHash,
  DEFAULT_OG_RASTERIZE_TIMEOUT_MS,
  fnv1aHex64,
  MAX_OG_VIGNETTE_BYTES,
  normalizeBoundedCacheSegment,
  normalizeVignetteCandidateKeys,
  resolveAssetVignetteDataUri,
  resolveFirstValidVignetteFromCandidates,
  resolveVignetteDataUri,
} from '../../services/ogImageHelpers.js';
import { enforceCsrfOrigin, requireMinRole } from '../authMiddleware.js';
import type { ServerPrivacyDisclosure } from '../documentContributions.js';
import { type HttpRouteHandler, jsonResponse, readJsonBody } from '../httpPrimitives.js';
import {
  lookupOgPersonEntity,
  lookupOgPlaceEntity,
  type OgEntityStore,
  resolvePluginOgContentForRoute,
  resolveSafeStoryForOg,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
  sanitizeOgBranchValue,
  sanitizeOgEraValue,
  sanitizeOgEvidenceTab,
  sanitizeOgQueryValue,
  sanitizeOgYearValue,
} from '../ogContentResolvers.js';
import { hasPrivateArchiveViewerAccess } from '../ogHeadRewrite.js';
import {
  isWellFormedOgPreviewKey,
  OG_PREVIEW_QUERY_PARAM,
  ogPreviewTargetToSearchParams,
  resolveOgPreviewTargetForPath,
  signOgPreviewKey,
  verifyOgPreviewKey,
} from '../ogPreviewKey.js';
import type {
  KinloomServerPlugin,
  KinloomServerPorts,
  OgImageCache,
  OgImageRasterizer,
  ResolvedPluginOgContent,
} from '../pluginLifecycle.js';
import { applySecurityHeaders } from '../securityHeaders.js';
import { createPrivacyRouteHandler } from './privacyRoutes.js';

export const PUBLIC_OG_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';
export const PRIVATE_OG_CACHE_CONTROL = 'private, no-store';

type ParsedDynamicOgPath =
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
  | { readonly kind: 'person'; readonly id: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'place'; readonly id: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'story'; readonly slug: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'recipe'; readonly slug: string; readonly ext: 'png' | 'svg' };

type ResolvedOgCardSvg = {
  readonly svg: string;
  readonly renderSvgWithoutVignette: (() => string) | null;
};

type PrefetchedOgEntities = {
  readonly person?: RawPerson | null | undefined;
  readonly place?: Place | null | undefined;
  readonly story?: OgStoryMetadataInput | null | undefined;
  readonly recipe?: ResolvedPluginOgContent | null | undefined;
  readonly book?: ResolvedPluginOgContent | null | undefined;
};

type DynamicOgAuthorizationResult =
  | { readonly ok: false; readonly response: Response }
  | {
      readonly ok: true;
      readonly effectiveSearchParams: URLSearchParams | undefined;
      readonly prefetched: PrefetchedOgEntities;
    };

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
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
};

function parseDynamicOgPath(pathname: string): ParsedDynamicOgPath | null {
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

  return null;
}

function toCanonicalPngPath(parsed: ParsedDynamicOgPath): string {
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
    case 'person':
      return `/og/person/${encodeURIComponent(parsed.id)}.png`;
    case 'place':
      return `/og/place/${encodeURIComponent(parsed.id)}.png`;
    case 'story':
      return `/og/story/${encodeURIComponent(parsed.slug)}.png`;
    case 'recipe':
      return `/og/recipe/${encodeURIComponent(parsed.slug)}.png`;
  }
}

function computeNormalizedOgQueryHash(
  kind: ParsedDynamicOgPath['kind'],
  siteConfig: KinloomSiteConfig,
  searchParams?: URLSearchParams
): string | null {
  if (!searchParams) {
    return null;
  }
  const entries: Array<readonly [string, string]> = [];
  if (kind === 'tree') {
    const branch = sanitizeOgBranchValue(searchParams.get('branch'), siteConfig);
    const focus = sanitizeOgQueryValue(searchParams.get('focus'));
    if (branch) entries.push(['branch', branch]);
    if (focus) entries.push(['focus', focus]);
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
    const tab = sanitizeOgEvidenceTab(searchParams.get('tab'));
    if (tab) entries.push(['tab', tab]);
  } else if (kind === 'books') {
    const format = sanitizeOgBookFormat(searchParams.get('format'));
    const volume = sanitizeOgBookVolume(searchParams.get('volume'));
    if (format) entries.push(['format', format]);
    if (volume !== undefined) entries.push(['volume', String(volume)]);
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

async function listSafePortraitMediaForDeceasedPerson(
  personId: string,
  repository: OgEntityStore
): Promise<readonly MediaItem[]> {
  let rawMedia: readonly MediaItem[] = [];
  if (typeof repository.listPortraitMediaForPerson === 'function') {
    rawMedia = await repository.listPortraitMediaForPerson(personId);
  } else if (typeof repository.loadActiveSnapshot === 'function') {
    const snapshot = await repository.loadActiveSnapshot();
    const matched: MediaItem[] = [];
    for (const row of snapshot.entities) {
      if (row.entity_type !== 'media' || row.deleted_at !== null) {
        continue;
      }
      const parsed = safeParseEntityPayload('media', row.data);
      if (
        parsed.success &&
        parsed.data.kind === 'portrait' &&
        getMediaPersonIds(parsed.data).includes(personId)
      ) {
        matched.push(parsed.data);
      }
    }
    rawMedia = matched;
  }

  if (rawMedia.length === 0) {
    return [];
  }

  const livingIds =
    typeof repository.getLivingPersonIds === 'function' ? await repository.getLivingPersonIds() : null;
  if (!livingIds || livingIds.size === 0) {
    return rawMedia;
  }

  return rawMedia.filter((item) => !getMediaPersonIds(item).some((pid) => livingIds.has(pid)));
}

/**
 * Resolves the first resvg-decodable portrait vignette for a confirmed-deceased person across
 * `[person.thumb_url, person.portrait_url, ...linkedPortraitMediaUrls]` (deduplicated).
 */
async function resolvePersonPortraitVignetteDataUri(
  person: RawPerson,
  repository: OgEntityStore,
  mediaStore?: MediaStore,
  maxBytes: number = MAX_OG_VIGNETTE_BYTES
): Promise<string | undefined> {
  if (!mediaStore) {
    return undefined;
  }

  const tried = new Set<string>();
  const collectCandidateKeySets = (
    rawCandidates: readonly (string | null | undefined)[]
  ): Array<readonly string[]> => {
    const keySets: Array<readonly string[]> = [];
    for (const rawCandidate of rawCandidates) {
      const trimmed = rawCandidate?.trim();
      if (!trimmed || tried.has(trimmed)) {
        continue;
      }
      tried.add(trimmed);
      const keys = normalizeVignetteCandidateKeys(trimmed);
      if (keys) {
        keySets.push(keys);
      }
    }
    return keySets;
  };

  const directKeySets = collectCandidateKeySets([person.thumb_url, person.portrait_url]);
  if (directKeySets.length > 0) {
    const resolvedDirect = await resolveFirstValidVignetteFromCandidates(directKeySets, mediaStore, maxBytes);
    if (resolvedDirect) {
      return resolvedDirect;
    }
  }

  const linkedMedia = await listSafePortraitMediaForDeceasedPerson(person.id, repository);
  const linkedRawCandidates: Array<string | null | undefined> = [];
  for (const item of linkedMedia) {
    linkedRawCandidates.push(item.thumb_file, item.file);
  }
  const linkedKeySets = collectCandidateKeySets(linkedRawCandidates);
  if (linkedKeySets.length > 0) {
    return resolveFirstValidVignetteFromCandidates(linkedKeySets, mediaStore, maxBytes);
  }

  return undefined;
}

function formatPlaceTypeBadge(placeType: Place['place_type']): string {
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

async function rasterizeSvgWithTimeout(
  rasterizer: OgImageRasterizer,
  svg: string,
  timeoutMs: number
): Promise<Uint8Array> {
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_OG_RASTERIZE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`OG image rasterization timed out after ${effectiveTimeoutMs}ms`));
    }, effectiveTimeoutMs);
  });
  try {
    return await Promise.race([
      rasterizer.rasterizeSvgToPng(svg, {
        width: KINLOOM_OG_DIMENSIONS.width,
        height: KINLOOM_OG_DIMENSIONS.height,
      }),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function buildPngResponse(params: {
  bytes: Uint8Array;
  headOnly: boolean;
  isSecure: boolean;
  cacheControl: string;
  cacheHeader?: 'hit' | 'miss' | 'bypass';
}): Response {
  const headers: Record<string, string> = {
    'content-type': 'image/png',
    'content-length': String(params.bytes.byteLength),
    'cache-control': params.cacheControl,
    'referrer-policy': 'same-origin',
  };
  if (params.cacheHeader) {
    headers['x-kinloom-og-cache'] = params.cacheHeader;
  }
  const body = params.headOnly ? null : new Uint8Array(params.bytes).buffer;
  return applySecurityHeaders(
    new Response(body, {
      status: 200,
      headers,
    }),
    { isSecure: params.isSecure }
  );
}

function buildPrivateForbiddenOgResponse(headOnly: boolean, isSecure: boolean): Response {
  return applySecurityHeaders(
    new Response(
      headOnly ? null : JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Authentication required.' } }),
      {
        status: 403,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': PRIVATE_OG_CACHE_CONTROL,
          'referrer-policy': 'same-origin',
        },
      }
    ),
    { isSecure }
  );
}

function buildLegacySvgOgResponse(params: {
  parsed: ParsedDynamicOgPath;
  mode: 'private' | 'public';
  headOnly: boolean;
  isSecure: boolean;
}): Response {
  if (params.mode === 'public') {
    return applySecurityHeaders(
      new Response(null, {
        status: 301,
        headers: {
          location: toCanonicalPngPath(params.parsed),
          'cache-control': 'public, max-age=3600',
          'referrer-policy': 'same-origin',
        },
      }),
      { isSecure: params.isSecure }
    );
  }
  return applySecurityHeaders(
    new Response(params.headOnly ? null : 'Not Found', {
      status: 404,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': PRIVATE_OG_CACHE_CONTROL,
        'referrer-policy': 'same-origin',
      },
    }),
    { isSecure: params.isSecure }
  );
}

async function buildFallbackOgPngResponse(params: {
  assetHandler?: AssetHandler | undefined;
  origin: string;
  headOnly: boolean;
  isSecure: boolean;
  cacheControl: string;
  fallbackReason?: string | undefined;
}): Promise<Response> {
  if (params.assetHandler) {
    try {
      const assetUrl = new URL('/og-default.png', params.origin);
      const assetRes = await params.assetHandler.fetch(
        new Request(assetUrl.toString(), { method: params.headOnly ? 'HEAD' : 'GET' })
      );
      const contentType = assetRes.headers.get('content-type')?.toLowerCase() ?? '';
      if (assetRes.ok && contentType.includes('image/png')) {
        const headers = new Headers(assetRes.headers);
        headers.set('content-type', 'image/png');
        headers.set('cache-control', params.cacheControl);
        headers.set('referrer-policy', 'same-origin');
        if (params.fallbackReason) {
          headers.set('x-kinloom-og-fallback', params.fallbackReason);
        }
        return applySecurityHeaders(
          new Response(params.headOnly ? null : assetRes.body, {
            status: 200,
            headers,
          }),
          { isSecure: params.isSecure }
        );
      }
      await assetRes.body?.cancel().catch(() => undefined);
    } catch {
      // Fall through to redirect fallback below.
    }
  }

  return applySecurityHeaders(
    new Response(null, {
      status: 302,
      headers: {
        location: '/og-default.png',
        'cache-control': 'no-store',
        'referrer-policy': 'same-origin',
        ...(params.fallbackReason ? { 'x-kinloom-og-fallback': params.fallbackReason } : {}),
      },
    }),
    { isSecure: params.isSecure }
  );
}

function renderSiteCardSvg(siteConfig: KinloomSiteConfig): string {
  const spec = resolveBrandSpec(siteConfig);
  return renderOgCardSvg({
    title: spec.title,
    subtitle: spec.subtitle,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

function renderGenericRecipesCardSvg(siteConfig: KinloomSiteConfig): string {
  const spec = resolveBrandSpec(siteConfig);
  return renderOgCardSvg({
    kicker: spec.title,
    title: 'Family Recipes',
    subtitle: 'Heirloom family recipes and kitchen stories',
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

function toOgTargetPathname(parsed: Exclude<ParsedDynamicOgPath, { readonly kind: 'site' }>): string {
  switch (parsed.kind) {
    case 'person':
      return `/person/${encodeURIComponent(parsed.id)}`;
    case 'place':
      return `/place/${encodeURIComponent(parsed.id)}`;
    case 'story':
      return `/stories/${encodeURIComponent(parsed.slug)}`;
    case 'recipe':
      return `/recipes/${encodeURIComponent(parsed.slug)}`;
    case 'tree':
    case 'map':
    case 'kinship':
    case 'time':
    case 'evidence':
    case 'places':
    case 'stories':
    case 'recipes':
    case 'books':
      return `/${parsed.kind}`;
  }
}

function formatOgBranchCardTitle(label: string): string {
  return /\bbranch$/i.test(label) ? label : `${label} Branch`;
}

async function authorizePrivateDynamicOgRequest(params: {
  parsed: Exclude<ParsedDynamicOgPath, { readonly kind: 'site' }>;
  options: DynamicOgRequestOptions;
  mode: 'private' | 'public';
  origin: string;
}): Promise<DynamicOgAuthorizationResult> {
  const { parsed, options, mode, origin } = params;
  const principal: CallerPrincipal = options.principal ?? { kind: 'anonymous' };
  if (hasPrivateArchiveViewerAccess(principal)) {
    return {
      ok: true,
      effectiveSearchParams: options.searchParams,
      prefetched: {},
    };
  }

  const secret = options.sessionSecret;
  if (!secret || !isWellFormedOgPreviewKey(options.ogPreviewKey)) {
    return {
      ok: false,
      response: buildPrivateForbiddenOgResponse(options.headOnly, options.isSecure),
    };
  }

  const resolved = await resolveOgPreviewTargetForPath({
    pathname: toOgTargetPathname(parsed),
    searchParams: options.searchParams,
    entityStore: options.repository,
    siteConfig: options.siteConfig,
    clock: options.clock,
    assetHandler: options.assetHandler,
    origin,
    plugins: options.plugins,
    ports: options.ports,
    mode,
  });
  if (resolved.status !== 'eligible') {
    return {
      ok: false,
      response: buildPrivateForbiddenOgResponse(options.headOnly, options.isSecure),
    };
  }

  const valid = await verifyOgPreviewKey({
    key: options.ogPreviewKey,
    target: resolved.target,
    sessionSecret: secret,
    previousSessionSecret: options.previousSessionSecret,
  });
  if (!valid) {
    return {
      ok: false,
      response: buildPrivateForbiddenOgResponse(options.headOnly, options.isSecure),
    };
  }

  // Signed private preview keys scope strictly to verified canonical target fields, never raw request params.
  return {
    ok: true,
    effectiveSearchParams: ogPreviewTargetToSearchParams(resolved.target),
    prefetched: {
      person: resolved.person,
      place: resolved.place,
      story: resolved.story,
      recipe: resolved.pluginRecipe,
      book: resolved.pluginBook,
    },
  };
}

function buildOgCacheKey(params: {
  parsed: ParsedDynamicOgPath;
  headRev: number;
  siteConfig: KinloomSiteConfig;
  effectiveSearchParams?: URLSearchParams | undefined;
}): string {
  const { parsed, headRev, siteConfig, effectiveSearchParams } = params;
  const brandHash = computeOgBrandConfigHash(siteConfig);
  const routeSegment =
    parsed.kind === 'person' || parsed.kind === 'place'
      ? `${parsed.kind}/${normalizeBoundedCacheSegment(parsed.id)}`
      : parsed.kind === 'story' || parsed.kind === 'recipe'
        ? `${parsed.kind}/${normalizeBoundedCacheSegment(parsed.slug)}`
        : parsed.kind;
  const queryHash = computeNormalizedOgQueryHash(parsed.kind, siteConfig, effectiveSearchParams);
  const querySuffix = queryHash ? `-${queryHash}` : '';
  return `og/v1/${routeSegment}/r${headRev}-${brandHash}${querySuffix}.png`;
}

async function tryReadOgImageCache(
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

async function tryWriteOgImageCache(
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

async function renderTreeOgCardSvg(params: {
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  effectiveSearchParams?: URLSearchParams | undefined;
  refYear?: number | undefined;
}): Promise<string> {
  const { siteConfig, repository, effectiveSearchParams, refYear } = params;
  const spec = resolveBrandSpec(siteConfig);
  const defaultMetaLine = spec.metadataLine;
  const focusParam = sanitizeOgQueryValue(effectiveSearchParams?.get('focus'));
  const allowedBranch = resolveAllowedOgBranch(effectiveSearchParams?.get('branch'), siteConfig);
  const focusPerson = focusParam ? await lookupOgPersonEntity(repository, focusParam) : null;
  const focusRedacted = Boolean(focusPerson && isOgPersonRedacted(focusPerson, siteConfig.privacy, refYear));
  if (focusPerson && !focusRedacted) {
    const displayName = focusPerson.full_name.trim() || 'Historical Person';
    const lifespan = formatDeceasedLifespan(focusPerson);
    const subtitle = allowedBranch
      ? `${lifespan} · ${allowedBranch.label} branch`
      : `${lifespan} · Interactive family pedigree`;
    return renderOgCardSvg({
      kicker: `${spec.title} · Family Tree`,
      title: displayName,
      subtitle,
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  if (allowedBranch && !focusRedacted) {
    return renderOgCardSvg({
      kicker: spec.title,
      title: formatOgBranchCardTitle(allowedBranch.label),
      subtitle: 'Interactive pedigree and lineage explorer',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  return renderOgCardSvg({
    kicker: spec.title,
    title: 'Family Tree',
    subtitle: 'Interactive pedigree and lineage explorer',
    metadataLine: defaultMetaLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

async function renderMapOgCardSvg(params: {
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  effectiveSearchParams?: URLSearchParams | undefined;
  refYear?: number | undefined;
}): Promise<string> {
  const { siteConfig, repository, effectiveSearchParams, refYear } = params;
  const spec = resolveBrandSpec(siteConfig);
  const defaultMetaLine = spec.metadataLine;
  const personParam = sanitizeOgQueryValue(effectiveSearchParams?.get('person'));
  const placeParam = sanitizeOgQueryValue(effectiveSearchParams?.get('place'));
  const allowedEra = resolveAllowedOgEra(effectiveSearchParams?.get('era'), siteConfig);
  const yearParam = sanitizeOgYearValue(effectiveSearchParams?.get('year'));
  const [mapPerson, mapPlace] = await Promise.all([
    personParam ? lookupOgPersonEntity(repository, personParam) : Promise.resolve(null),
    placeParam ? lookupOgPlaceEntity(repository, placeParam) : Promise.resolve(null),
  ]);
  const personRedacted = Boolean(mapPerson && isOgPersonRedacted(mapPerson, siteConfig.privacy, refYear));
  if (personRedacted) {
    return renderOgCardSvg({
      kicker: spec.title,
      title: 'Migration Map',
      subtitle: 'Geographic places and family journeys',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  if (mapPerson) {
    const displayName = mapPerson.full_name.trim() || 'Historical Person';
    const detailParts = [yearParam, allowedEra?.label].filter(Boolean).join(' · ');
    return renderOgCardSvg({
      kicker: `${spec.title} · Migration Map`,
      title: displayName,
      subtitle: detailParts
        ? `Geographic journey · ${detailParts}`
        : 'Geographic places and recorded journeys',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  if (mapPlace) {
    const placeName = mapPlace.full_name.trim() || mapPlace.name.trim() || 'Historical Place';
    return renderOgCardSvg({
      kicker: `${spec.title} · Migration Map`,
      title: placeName,
      subtitle: mapPlace.summary?.trim() || 'Geographic places and surrounding settlements',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  if (yearParam || allowedEra) {
    const filterLabel = [yearParam, allowedEra?.label].filter(Boolean).join(' · ');
    return renderOgCardSvg({
      kicker: spec.title,
      title: `Migration Map · ${filterLabel}`,
      subtitle: 'Geographic places and family journeys',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  return renderOgCardSvg({
    kicker: spec.title,
    title: 'Migration Map',
    subtitle: 'Geographic places and family journeys',
    metadataLine: defaultMetaLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

async function renderKinshipOgCardSvg(params: {
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  effectiveSearchParams?: URLSearchParams | undefined;
  refYear?: number | undefined;
}): Promise<string> {
  const { siteConfig, repository, effectiveSearchParams, refYear } = params;
  const spec = resolveBrandSpec(siteConfig);
  const defaultMetaLine = spec.metadataLine;
  const fromParam = sanitizeOgQueryValue(effectiveSearchParams?.get('from'));
  const toParam = sanitizeOgQueryValue(effectiveSearchParams?.get('to'));
  const [fromPerson, toPerson] = await Promise.all([
    fromParam ? lookupOgPersonEntity(repository, fromParam) : Promise.resolve(null),
    toParam ? lookupOgPersonEntity(repository, toParam) : Promise.resolve(null),
  ]);
  const anyRedacted = Boolean(
    (fromPerson && isOgPersonRedacted(fromPerson, siteConfig.privacy, refYear)) ||
      (toPerson && isOgPersonRedacted(toPerson, siteConfig.privacy, refYear))
  );
  if (!anyRedacted && fromPerson && toPerson) {
    const fromName = fromPerson.full_name.trim() || 'Historical Person';
    const toName = toPerson.full_name.trim() || 'Historical Person';
    return renderOgCardSvg({
      kicker: `${spec.title} · Kinship Finder`,
      title: `${fromName} & ${toName}`,
      subtitle: 'Shared ancestry and family relationship path',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  return renderOgCardSvg({
    kicker: spec.title,
    title: 'Kinship Finder',
    subtitle: 'Explore family relationships and shared ancestry',
    metadataLine: defaultMetaLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

function renderTimeOgCardSvg(siteConfig: KinloomSiteConfig, effectiveSearchParams?: URLSearchParams): string {
  const spec = resolveBrandSpec(siteConfig);
  const yearParam = sanitizeOgYearValue(effectiveSearchParams?.get('year'));
  const allowedEra = resolveAllowedOgEra(effectiveSearchParams?.get('era'), siteConfig);
  const title = yearParam
    ? `Historical Snapshot ${yearParam}`
    : allowedEra
      ? `Historical Snapshot · ${allowedEra.label}`
      : 'Historical Snapshot';
  const subtitle = yearParam
    ? `Family archive snapshot for the year ${yearParam}`
    : allowedEra
      ? `Family archive snapshot for ${allowedEra.label}`
      : 'Explore family history across time';
  return renderOgCardSvg({
    kicker: spec.title,
    title,
    subtitle,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

function renderEvidenceOgCardSvg(
  siteConfig: KinloomSiteConfig,
  effectiveSearchParams?: URLSearchParams
): string {
  const spec = resolveBrandSpec(siteConfig);
  const tabParam = sanitizeOgEvidenceTab(effectiveSearchParams?.get('tab'));
  const tabLabel = formatEvidenceTabLabel(tabParam);
  return renderOgCardSvg({
    kicker: spec.title,
    title: tabLabel ? `Evidence Registry · ${tabLabel}` : 'Evidence Registry',
    subtitle: tabLabel
      ? `${tabLabel} in the archival evidence registry`
      : 'Original sources, preserved discrepancies, and archival scans',
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

async function loadLivingLinkedMediaKeySet(
  repository: OgEntityStore,
  livingIds: ReadonlySet<string>
): Promise<ReadonlySet<string>> {
  if (livingIds.size === 0) {
    return new Set<string>();
  }
  const loaded =
    typeof repository.loadActiveEntitiesByTypes === 'function'
      ? await repository.loadActiveEntitiesByTypes(['person', 'media', 'event'])
      : typeof repository.loadActiveSnapshot === 'function'
        ? await repository.loadActiveSnapshot()
        : null;
  if (!loaded) {
    return new Set<string>();
  }

  const blocked = new Set<string>();
  const addBlockedPaths = (rawPaths: readonly (string | null | undefined)[]): void => {
    for (const rawPath of rawPaths) {
      const keys = normalizeVignetteCandidateKeys(rawPath);
      if (keys) {
        for (const key of keys) {
          blocked.add(key);
        }
      }
    }
  };

  for (const row of loaded.entities) {
    if (row.deleted_at !== null) {
      continue;
    }
    if (row.entity_type === 'person' && livingIds.has(row.entity_id)) {
      const portraitUrl = typeof row.data['portrait_url'] === 'string' ? row.data['portrait_url'] : null;
      const thumbUrl = typeof row.data['thumb_url'] === 'string' ? row.data['thumb_url'] : null;
      addBlockedPaths([portraitUrl, thumbUrl]);
      continue;
    }
    if (row.entity_type === 'event') {
      addBlockedPaths(collectLivingEventMediaUrls(row.data, livingIds));
      continue;
    }
    if (row.entity_type !== 'media') {
      continue;
    }
    const parsed = safeParseEntityPayload('media', row.data);
    if (!parsed.success) {
      continue;
    }
    if (!getMediaPersonIds(parsed.data).some((pid) => livingIds.has(pid))) {
      continue;
    }
    addBlockedPaths([parsed.data.file, parsed.data.thumb_file, parsed.data.poster_url]);
  }
  return blocked;
}

async function resolveStoryVignetteDataUri(params: {
  story: OgStoryMetadataInput;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
  refYear?: number | undefined;
}): Promise<{ readonly dataUri: string; readonly align: 'top' | 'center' } | null> {
  const { story, siteConfig, repository, mediaStore, assetHandler, origin, refYear } = params;
  const coverCandidates = story.coverMediaCandidates ?? [];

  if (coverCandidates.length > 0 && (mediaStore || assetHandler)) {
    const livingIds =
      typeof repository.getLivingPersonIds === 'function' ? await repository.getLivingPersonIds() : null;
    let cachedLivingMediaKeys: ReadonlySet<string> | null = null;

    const isCandidateLinkedToLiving = async (
      candidate: string,
      candidateKeys: readonly string[]
    ): Promise<boolean> => {
      if (typeof repository.isMediaUrlLinkedToLiving === 'function') {
        return repository.isMediaUrlLinkedToLiving(candidate);
      }
      if (
        typeof repository.isMediaUrlLinkedToLivingPerson === 'function' &&
        livingIds &&
        livingIds.size > 0
      ) {
        return repository.isMediaUrlLinkedToLivingPerson(candidate, livingIds);
      }
      if (livingIds && livingIds.size > 0) {
        if (cachedLivingMediaKeys === null) {
          cachedLivingMediaKeys = await loadLivingLinkedMediaKeySet(repository, livingIds);
        }
        return candidateKeys.some((key) => cachedLivingMediaKeys?.has(key) === true);
      }
      return false;
    };

    for (const candidate of coverCandidates) {
      const candidateKeys = normalizeVignetteCandidateKeys(candidate);
      if (!candidateKeys) {
        continue;
      }
      if (await isCandidateLinkedToLiving(candidate, candidateKeys)) {
        continue;
      }
      if (mediaStore) {
        const fromMediaStore = await resolveFirstValidVignetteFromCandidates(
          [candidateKeys],
          mediaStore,
          MAX_OG_VIGNETTE_BYTES
        );
        if (fromMediaStore) {
          return { dataUri: fromMediaStore, align: 'center' };
        }
      }
      if (assetHandler) {
        const fromAsset = await resolveAssetVignetteDataUri(
          candidate,
          assetHandler,
          origin,
          MAX_OG_VIGNETTE_BYTES
        );
        if (fromAsset) {
          return { dataUri: fromAsset, align: 'center' };
        }
      }
    }
  }

  if (story.person && !isOgPersonRedacted(story.person, siteConfig.privacy, refYear)) {
    const portraitDataUri = await resolvePersonPortraitVignetteDataUri(story.person, repository, mediaStore);
    if (portraitDataUri) {
      return { dataUri: portraitDataUri, align: 'top' };
    }
  }

  return null;
}

async function renderStoryOgCardSvg(params: {
  slug: string;
  prefetchedStory?: OgStoryMetadataInput | null | undefined;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
  refYear?: number | undefined;
}): Promise<ResolvedOgCardSvg> {
  const { slug, prefetchedStory, siteConfig, repository, mediaStore, assetHandler, origin, refYear } = params;
  const story =
    prefetchedStory !== undefined
      ? prefetchedStory
      : await (async () => {
          const resolvedStory = await resolveSafeStoryForOg({
            slug,
            assetHandler,
            origin,
            entityStore: repository,
            siteConfig,
            referenceYear: refYear,
          });
          return resolvedStory.status === 'ok' ? resolvedStory.story : null;
        })();
  if (!story) {
    return { svg: renderSiteCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }
  const spec = resolveBrandSpec(siteConfig);
  const storyTitle = story.title.trim() || 'Family Story';
  const subtitle = story.summary?.trim() || 'Illustrated family narrative';
  const vignette = await resolveStoryVignetteDataUri({
    story,
    siteConfig,
    repository,
    mediaStore,
    assetHandler,
    origin,
    refYear,
  });
  const baseCardOptions = {
    kicker: `${spec.title} · Story`,
    title: storyTitle,
    subtitle,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: vignette?.align ?? ('center' as const),
  };
  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignette ? { vignetteDataUri: vignette.dataUri } : {}),
    }),
    renderSvgWithoutVignette: vignette ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

async function renderRecipeOgCardSvg(params: {
  slug: string;
  prefetchedRecipe?: ResolvedPluginOgContent | null | undefined;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  plugins?: readonly KinloomServerPlugin[] | undefined;
  ports?: KinloomServerPorts | undefined;
  mode: 'private' | 'public';
  clock?: Clock | undefined;
  refYear?: number | undefined;
}): Promise<ResolvedOgCardSvg> {
  const { slug, prefetchedRecipe, siteConfig, repository, mediaStore, plugins, ports, mode, clock, refYear } =
    params;
  const resolvedRecipe =
    prefetchedRecipe !== undefined
      ? prefetchedRecipe
      : await resolvePluginOgContentForRoute({
          kind: 'recipe',
          slug,
          plugins,
          ports,
          siteConfig,
          mode,
          clock,
        });
  if (!resolvedRecipe || resolvedRecipe.attributedPersonRedacted) {
    return { svg: renderGenericRecipesCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }

  let attributedPersonRedacted = false;
  let safeAttribution = resolvedRecipe.attributedPersonName?.trim() || null;
  const attributedPerson =
    resolvedRecipe.attributedPerson ??
    (resolvedRecipe.attributedPersonId
      ? await lookupOgPersonEntity(repository, resolvedRecipe.attributedPersonId)
      : null);
  if (attributedPerson && isOgPersonRedacted(attributedPerson, siteConfig.privacy, refYear)) {
    attributedPersonRedacted = true;
    safeAttribution = null;
  }
  if (attributedPersonRedacted) {
    return { svg: renderGenericRecipesCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }

  const spec = resolveBrandSpec(siteConfig);
  const recipeTitle = resolvedRecipe.title.trim() || 'Family Recipe';
  const summary = resolvedRecipe.summary?.trim();
  const subtitle = summary
    ? summary
    : safeAttribution
      ? `Heirloom recipe from ${safeAttribution}`
      : 'Heirloom family recipe';
  const vignetteDataUri = await resolveVignetteDataUri(resolvedRecipe.coverMediaKey, mediaStore);
  const recipeMeta =
    [
      summary && safeAttribution ? `From ${safeAttribution}` : null,
      resolvedRecipe.sourceEra?.trim() || null,
      resolvedRecipe.course?.trim() || null,
    ]
      .filter(Boolean)
      .join(' · ') || spec.metadataLine;
  const baseCardOptions = {
    kicker: `${spec.title} · Family Recipe`,
    title: recipeTitle,
    subtitle,
    metadataLine: recipeMeta,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: 'center' as const,
  };
  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignetteDataUri ? { vignetteDataUri } : {}),
    }),
    renderSvgWithoutVignette: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

async function renderPlaceOgCardSvg(params: {
  id: string;
  prefetchedPlace?: Place | null | undefined;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
}): Promise<ResolvedOgCardSvg> {
  const { id, prefetchedPlace, siteConfig, repository, mediaStore } = params;
  const place = prefetchedPlace !== undefined ? prefetchedPlace : await lookupOgPlaceEntity(repository, id);
  if (!place) {
    return { svg: renderSiteCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }
  const spec = resolveBrandSpec(siteConfig);
  const placeName = place.full_name.trim() || place.name.trim() || 'Historical Place';
  const hasSummary = Boolean(place.summary?.trim());
  const subtitle = place.summary?.trim() || `${place.place_type} in ${spec.title}`;
  const vignetteDataUri = await resolveVignetteDataUri(place.photo_url, mediaStore);
  const baseCardOptions = {
    kicker: spec.title,
    title: placeName,
    subtitle,
    metadataLine: hasSummary ? formatPlaceTypeBadge(place.place_type) : spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: 'center' as const,
  };
  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignetteDataUri ? { vignetteDataUri } : {}),
    }),
    renderSvgWithoutVignette: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

async function renderPersonOgCardSvg(params: {
  id: string;
  prefetchedPerson?: RawPerson | null | undefined;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  refYear?: number | undefined;
}): Promise<ResolvedOgCardSvg> {
  const { id, prefetchedPerson, siteConfig, repository, mediaStore, refYear } = params;
  const person =
    prefetchedPerson !== undefined ? prefetchedPerson : await lookupOgPersonEntity(repository, id);
  const ogMeta = resolveRouteOgMetadata({
    siteConfig,
    route: { kind: 'person', id },
    person,
    ...(refYear !== undefined ? { referenceYear: refYear } : {}),
  });

  // Living or missing people strictly render the generic site-level OG card without portraits
  if (!person || ogMeta.redacted) {
    return { svg: renderSiteCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }

  const spec = resolveBrandSpec(siteConfig);
  const lifespan = formatDeceasedLifespan(person);
  const vignetteDataUri = await resolvePersonPortraitVignetteDataUri(person, repository, mediaStore);
  const baseCardOptions = {
    kicker: spec.title,
    title: person.full_name.trim() || 'Historical Person',
    subtitle: lifespan,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: 'top' as const,
  };
  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignetteDataUri ? { vignetteDataUri } : {}),
    }),
    renderSvgWithoutVignette: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

async function resolveBookCoverVignetteDataUri(params: {
  coverPreviewUrl: string | null | undefined;
  mediaStore?: MediaStore | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
}): Promise<string | undefined> {
  const { coverPreviewUrl, mediaStore, assetHandler, origin } = params;
  const trimmed = coverPreviewUrl?.trim();
  if (!trimmed || !isSafeSameOriginRelativePath(trimmed)) {
    return undefined;
  }
  if (mediaStore) {
    const candidateKeys = normalizeVignetteCandidateKeys(trimmed);
    if (candidateKeys) {
      const fromMediaStore = await resolveFirstValidVignetteFromCandidates(
        [candidateKeys],
        mediaStore,
        MAX_OG_VIGNETTE_BYTES
      );
      if (fromMediaStore) {
        return fromMediaStore;
      }
    }
  }
  if (assetHandler) {
    const fromAsset = await resolveAssetVignetteDataUri(trimmed, assetHandler, origin, MAX_OG_VIGNETTE_BYTES);
    if (fromAsset) {
      return fromAsset;
    }
  }
  return undefined;
}

async function renderBooksOgCardSvg(params: {
  prefetchedBook?: ResolvedPluginOgContent | null | undefined;
  effectiveSearchParams?: URLSearchParams | undefined;
  siteConfig: KinloomSiteConfig;
  mediaStore?: MediaStore | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
  plugins?: readonly KinloomServerPlugin[] | undefined;
  ports?: KinloomServerPorts | undefined;
  mode: 'private' | 'public';
  clock?: Clock | undefined;
}): Promise<ResolvedOgCardSvg> {
  const {
    prefetchedBook,
    effectiveSearchParams,
    siteConfig,
    mediaStore,
    assetHandler,
    origin,
    plugins,
    ports,
    mode,
    clock,
  } = params;

  const spec = resolveBrandSpec(siteConfig);
  const format = sanitizeOgBookFormat(effectiveSearchParams?.get('format'));
  const rawVolume = sanitizeOgBookVolume(effectiveSearchParams?.get('volume'));

  const resolvedBook =
    prefetchedBook !== undefined
      ? prefetchedBook
      : mode === 'public'
        ? await resolvePluginOgContentForRoute({
            kind: 'books',
            slug: 'books',
            format,
            volume: rawVolume,
            canonicalUrl: `${origin}/books`,
            plugins,
            ports,
            siteConfig,
            mode,
            clock,
          })
        : null;

  const bookMeta =
    resolvedBook?.bookMetadata && resolvedBook.bookMetadata.edition !== 'private'
      ? resolvedBook.bookMetadata
      : null;

  const maxBound = bookMeta
    ? (bookMeta.selectedFormatTotalVolumes ??
      (format === 'epub' ? (bookMeta.epubTotalVolumes ?? bookMeta.totalVolumes) : bookMeta.totalVolumes))
    : undefined;
  const volume = sanitizeOgBookVolume(rawVolume, maxBound);
  const formatLabel = formatBookOgFormatLabel(format);

  let title = 'Family Book';
  let subtitle = 'Read or download archival family book editions';
  if (formatLabel && volume !== undefined) {
    title = `Family Book · Volume ${volume}`;
    subtitle = `${formatLabel} edition`;
  } else if (formatLabel) {
    title = `Family Book · ${formatLabel}`;
    subtitle = `Read or download the ${formatLabel} edition`;
  } else if (volume !== undefined) {
    title = `Family Book · Volume ${volume}`;
    subtitle = `Read or download Volume ${volume} of ${spec.title}`;
  }

  let metadataLine = spec.metadataLine;
  let vignetteDataUri: string | undefined;

  if (bookMeta) {
    const countParts: string[] = [];
    const displayVolumes =
      format === 'epub'
        ? (bookMeta.epubTotalVolumes ?? bookMeta.selectedFormatTotalVolumes ?? bookMeta.totalVolumes)
        : (bookMeta.selectedFormatTotalVolumes ?? bookMeta.totalVolumes);
    if (displayVolumes > 0) {
      countParts.push(`${displayVolumes} ${displayVolumes === 1 ? 'volume' : 'volumes'}`);
    }
    if (bookMeta.totalPeople > 0) {
      countParts.push(`${bookMeta.totalPeople} ${bookMeta.totalPeople === 1 ? 'ancestor' : 'ancestors'}`);
    }
    const pages = bookMeta.selectedVolumePageCount ?? bookMeta.pageCount;
    if (pages && pages > 0) {
      countParts.push(`${pages} pages`);
    }
    if (countParts.length > 0) {
      metadataLine = countParts.join(' · ');
    }
    if (!formatLabel && bookMeta.formats && bookMeta.formats.length > 0) {
      subtitle = bookMeta.formats.map((entry) => entry.label).join(' · ');
    }
    const coverCandidate = resolvedBook?.coverPreviewUrl ?? bookMeta.coverPreviewUrl;
    vignetteDataUri = await resolveBookCoverVignetteDataUri({
      coverPreviewUrl: coverCandidate,
      mediaStore,
      assetHandler,
      origin,
    });
  }

  const baseCardOptions = {
    kicker: spec.title,
    title,
    subtitle,
    metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: 'center' as const,
  };

  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignetteDataUri ? { vignetteDataUri } : {}),
    }),
    renderSvgWithoutVignette: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

async function resolveDynamicOgCardSvg(params: {
  parsed: ParsedDynamicOgPath;
  options: DynamicOgRequestOptions;
  mode: 'private' | 'public';
  origin: string;
  effectiveSearchParams?: URLSearchParams | undefined;
  prefetched: PrefetchedOgEntities;
}): Promise<ResolvedOgCardSvg> {
  const { parsed, options, mode, origin, effectiveSearchParams, prefetched } = params;
  const { siteConfig, repository, mediaStore, assetHandler, plugins, ports, clock } = options;
  const spec = resolveBrandSpec(siteConfig);
  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();

  switch (parsed.kind) {
    case 'site':
      return { svg: renderSiteCardSvg(siteConfig), renderSvgWithoutVignette: null };
    case 'tree':
      return {
        svg: await renderTreeOgCardSvg({ siteConfig, repository, effectiveSearchParams, refYear }),
        renderSvgWithoutVignette: null,
      };
    case 'map':
      return {
        svg: await renderMapOgCardSvg({ siteConfig, repository, effectiveSearchParams, refYear }),
        renderSvgWithoutVignette: null,
      };
    case 'kinship':
      return {
        svg: await renderKinshipOgCardSvg({ siteConfig, repository, effectiveSearchParams, refYear }),
        renderSvgWithoutVignette: null,
      };
    case 'time':
      return {
        svg: renderTimeOgCardSvg(siteConfig, effectiveSearchParams),
        renderSvgWithoutVignette: null,
      };
    case 'evidence':
      return {
        svg: renderEvidenceOgCardSvg(siteConfig, effectiveSearchParams),
        renderSvgWithoutVignette: null,
      };
    case 'places':
      return {
        svg: renderOgCardSvg({
          kicker: spec.title,
          title: 'Places',
          subtitle: 'Geographic gazetteer and historical places',
          metadataLine: spec.metadataLine,
          footerCredit: spec.footerCredit,
          surface: spec.surface,
          accent: spec.accent,
        }),
        renderSvgWithoutVignette: null,
      };
    case 'stories':
      return {
        svg: renderOgCardSvg({
          kicker: spec.title,
          title: 'Family Stories',
          subtitle: 'Illustrated narratives and family stories',
          metadataLine: spec.metadataLine,
          footerCredit: spec.footerCredit,
          surface: spec.surface,
          accent: spec.accent,
        }),
        renderSvgWithoutVignette: null,
      };
    case 'story':
      return renderStoryOgCardSvg({
        slug: parsed.slug,
        prefetchedStory: prefetched.story,
        siteConfig,
        repository,
        mediaStore,
        assetHandler,
        origin,
        refYear,
      });
    case 'recipes':
      return { svg: renderGenericRecipesCardSvg(siteConfig), renderSvgWithoutVignette: null };
    case 'books':
      return renderBooksOgCardSvg({
        prefetchedBook: prefetched.book,
        effectiveSearchParams,
        siteConfig,
        mediaStore,
        assetHandler,
        origin,
        plugins,
        ports,
        mode,
        clock,
      });
    case 'recipe':
      return renderRecipeOgCardSvg({
        slug: parsed.slug,
        prefetchedRecipe: prefetched.recipe,
        siteConfig,
        repository,
        mediaStore,
        plugins,
        ports,
        mode,
        clock,
        refYear,
      });
    case 'place':
      return renderPlaceOgCardSvg({
        id: parsed.id,
        prefetchedPlace: prefetched.place,
        siteConfig,
        repository,
        mediaStore,
      });
    case 'person':
      return renderPersonOgCardSvg({
        id: parsed.id,
        prefetchedPerson: prefetched.person,
        siteConfig,
        repository,
        mediaStore,
        refYear,
      });
  }
}

async function rasterizeOgCardWithFallback(params: {
  rasterizer: OgImageRasterizer;
  card: ResolvedOgCardSvg;
  rasterizeTimeoutMs: number;
  assetHandler?: AssetHandler | undefined;
  origin: string;
  headOnly: boolean;
  isSecure: boolean;
  cacheControl: string;
}): Promise<
  { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly response: Response }
> {
  const { rasterizer, card, rasterizeTimeoutMs, assetHandler, origin, headOnly, isSecure, cacheControl } =
    params;
  try {
    let pngBytes = await rasterizeSvgWithTimeout(rasterizer, card.svg, rasterizeTimeoutMs);
    if (pngBytes.byteLength > KINLOOM_OG_DIMENSIONS.recommendedMaxBytes && card.renderSvgWithoutVignette) {
      pngBytes = await rasterizeSvgWithTimeout(
        rasterizer,
        card.renderSvgWithoutVignette(),
        rasterizeTimeoutMs
      );
    }
    return { ok: true, bytes: pngBytes };
  } catch {
    return {
      ok: false,
      response: await buildFallbackOgPngResponse({
        assetHandler,
        origin,
        headOnly,
        isSecure,
        cacheControl,
      }),
    };
  }
}

/**
 * Renders privacy-safe dynamic 1200x630 Open Graph PNG cards for:
 *   - GET /og/site.png (public even on private archives)
 *   - GET /og/person/:id.png (strictly falls back to site OG card if living or not found; gated on private archives)
 *   - GET /og/place/:id.png, /og/places.png (gated on private archives)
 *   - GET /og/story/:slug.png, /og/stories.png (redacts living-person stories to site card; gated on private archives)
 *   - GET /og/recipe/:slug.png, /og/recipes.png (redacts living attribution, embeds local cover vignette; gated on private archives)
 *   - GET /og/time.png, /og/evidence.png, /og/tree.png, /og/map.png, /og/kinship.png (with allowlisted query params; gated on private archives)
 *
 * Legacy `/og/*.svg` requests redirect (301) to `.png` only when `mode === 'public'` and return `404`
 * when `mode === 'private'` so legacy bookmarks cannot bypass the private gate.
 *
 * Returns null if the pathname does not match an OG route.
 */
export async function handleDynamicOgRequest(options: DynamicOgRequestOptions): Promise<Response | null> {
  const {
    pathname,
    searchParams,
    headOnly,
    isSecure,
    siteConfig,
    repository,
    assetHandler,
    ogImageRasterizer,
    ogImageCache,
    waitUntil,
    rasterizeTimeoutMs = DEFAULT_OG_RASTERIZE_TIMEOUT_MS,
  } = options;
  const mode = options.mode ?? 'private';
  const origin = options.origin ?? 'https://archive.example.test';
  const parsed = parseDynamicOgPath(pathname);
  if (!parsed) {
    return null;
  }

  // Legacy .svg compatibility: redirect only on public archives, 404 on private archives.
  if (parsed.ext === 'svg') {
    return buildLegacySvgOgResponse({ parsed, mode, headOnly, isSecure });
  }

  const isPrivateModeNonSite = mode === 'private' && parsed.kind !== 'site';
  let effectiveSearchParams = searchParams;
  let prefetched: PrefetchedOgEntities = {};

  if (mode === 'private' && parsed.kind !== 'site') {
    const authResult = await authorizePrivateDynamicOgRequest({
      parsed,
      options,
      mode,
      origin,
    });
    if (!authResult.ok) {
      return authResult.response;
    }
    effectiveSearchParams = authResult.effectiveSearchParams;
    prefetched = authResult.prefetched;
  }

  const cacheControl = isPrivateModeNonSite ? PRIVATE_OG_CACHE_CONTROL : PUBLIC_OG_CACHE_CONTROL;
  const canUseSharedCache = !isPrivateModeNonSite && Boolean(ogImageCache);

  let cacheKey: string | null = null;
  if (canUseSharedCache && ogImageCache) {
    const headRev = repository.getHeadRevisionId ? await repository.getHeadRevisionId() : 0;
    cacheKey = buildOgCacheKey({ parsed, headRev, siteConfig, effectiveSearchParams });
    const cached = await tryReadOgImageCache(ogImageCache, cacheKey, waitUntil);
    if (cached) {
      return buildPngResponse({
        bytes: cached,
        headOnly,
        isSecure,
        cacheControl,
        cacheHeader: 'hit',
      });
    }
  }

  if (!ogImageRasterizer) {
    return buildFallbackOgPngResponse({
      assetHandler,
      origin,
      headOnly,
      isSecure,
      cacheControl,
      fallbackReason: 'missing-rasterizer',
    });
  }

  const card = await resolveDynamicOgCardSvg({
    parsed,
    options,
    mode,
    origin,
    effectiveSearchParams,
    prefetched,
  });

  const rasterized = await rasterizeOgCardWithFallback({
    rasterizer: ogImageRasterizer,
    card,
    rasterizeTimeoutMs,
    assetHandler,
    origin,
    headOnly,
    isSecure,
    cacheControl,
  });
  if (!rasterized.ok) {
    return rasterized.response;
  }

  if (canUseSharedCache && ogImageCache && cacheKey) {
    await tryWriteOgImageCache(ogImageCache, cacheKey, rasterized.bytes, waitUntil);
  }

  return buildPngResponse({
    bytes: rasterized.bytes,
    headOnly,
    isSecure,
    cacheControl,
    cacheHeader: canUseSharedCache ? 'miss' : 'bypass',
  });
}

export interface PrivacyAndOgRouteHandlerDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly entityStore: OgEntityStore & Partial<Pick<EntityReadStore, 'getHeadRevisionId'>>;
  readonly clock: Clock;
  readonly mode?: 'private' | 'public' | undefined;
  readonly mediaStore?: MediaStore | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly ogImageCache?: OgImageCache | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly privacyDisclosures?: readonly ServerPrivacyDisclosure[] | undefined;
}

export type PublicSiteOgRouteHandlerDeps = Omit<PrivacyAndOgRouteHandlerDeps, 'privacyDisclosures'>;

/**
 * Pre-authentication handler serving public `/og/site.png` (plus public-mode `/og/site.svg`
 * redirect). All entity and explorer-view `/og/*` routes are handled after `resolveCallerPrincipal`
 * by {@link createDynamicOgRouteHandler}.
 */
export function createPublicSiteOgRouteHandler(
  deps: PublicSiteOgRouteHandlerDeps
): (params: {
  pathname: string;
  origin?: string | undefined;
  method: string;
  isSecure: boolean;
  waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}) => Promise<Response | null> {
  const {
    siteConfig,
    entityStore,
    clock,
    mode = 'private',
    mediaStore,
    assetHandler,
    ogImageRasterizer,
    ogImageCache,
  } = deps;

  return async ({ pathname, origin, method, isSecure, waitUntil }) => {
    if (method !== 'GET' && method !== 'HEAD') {
      return null;
    }

    if (siteConfig.brand?.dynamicOg && (pathname === '/og/site.png' || pathname === '/og/site.svg')) {
      return handleDynamicOgRequest({
        pathname,
        origin,
        headOnly: method === 'HEAD',
        isSecure,
        mode,
        siteConfig,
        repository: entityStore,
        mediaStore,
        assetHandler,
        ogImageRasterizer,
        ogImageCache,
        waitUntil,
        clock,
      });
    }

    return null;
  };
}

/**
 * Pre-authentication handler serving `/privacy` and public `/og/site.png`
 * (plus public-mode `/og/site.svg` redirect). All entity and explorer-view
 * `/og/*` routes are handled after `resolveCallerPrincipal` by
 * {@link createDynamicOgRouteHandler}.
 */
export function createPrivacyAndOgRouteHandler(
  deps: PrivacyAndOgRouteHandlerDeps
): (params: {
  pathname: string;
  origin?: string | undefined;
  method: string;
  isSecure: boolean;
  waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}) => Promise<Response | null> {
  const handlePrivacy = createPrivacyRouteHandler({
    siteConfig: deps.siteConfig,
    mode: deps.mode,
    privacyDisclosures: deps.privacyDisclosures,
  });
  const handlePublicSiteOg = createPublicSiteOgRouteHandler(deps);

  return async ({ pathname, origin, method, isSecure, waitUntil }) => {
    const privacyResponse = handlePrivacy({ pathname, method });
    if (privacyResponse !== null) {
      return privacyResponse;
    }
    return handlePublicSiteOg({ pathname, origin, method, isSecure, waitUntil });
  };
}

export interface DynamicOgRouteHandlerDeps extends Omit<PrivacyAndOgRouteHandlerDeps, 'privacyDisclosures'> {
  readonly sessionSecret?: string | undefined;
  readonly previousSessionSecret?: string | undefined;
}

/**
 * Post-authentication handler for dynamic `/og/*` entity and explorer-view routes
 * (`/og/person/:id.png`, `/og/place/:id.png`, `/og/tree.png`, `/og/map.png`, `/og/kinship.png`,
 * and legacy `/og/*.svg`). Enforces the private-mode viewer gate or signed `?og=` preview key
 * after `resolveCallerPrincipal`.
 */
export function createDynamicOgRouteHandler(deps: DynamicOgRouteHandlerDeps): HttpRouteHandler {
  const {
    siteConfig,
    entityStore,
    clock,
    mode = 'private',
    mediaStore,
    assetHandler,
    ogImageRasterizer,
    ogImageCache,
    plugins,
    ports,
    sessionSecret,
    previousSessionSecret,
  } = deps;

  return async (ctx) => {
    if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
      return null;
    }
    if (!siteConfig.brand?.dynamicOg || !ctx.pathname.startsWith('/og/')) {
      return null;
    }

    return handleDynamicOgRequest({
      pathname: ctx.pathname,
      searchParams: ctx.url.searchParams,
      origin: ctx.url.origin,
      headOnly: ctx.method === 'HEAD',
      isSecure: ctx.isSecure,
      mode,
      principal: ctx.auth.principal,
      ogPreviewKey: ctx.url.searchParams.get(OG_PREVIEW_QUERY_PARAM),
      sessionSecret,
      previousSessionSecret,
      siteConfig,
      repository: entityStore,
      mediaStore,
      assetHandler,
      ogImageRasterizer,
      ogImageCache,
      plugins,
      ports,
      waitUntil: ctx.waitUntil,
      clock,
    });
  };
}

const OgPreviewKeyBodySchema = z.object({
  path: z.string().trim().min(1).max(500),
});

export interface OgPreviewKeyRouteHandlerDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly entityStore: OgEntityStore;
  readonly clock: Clock;
  readonly mode?: 'private' | 'public' | undefined;
  readonly sessionSecret: string;
  readonly assetHandler?: AssetHandler | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
}

/**
 * Mints a signed, single-target `?og=` preview key for a non-living entity, secondary route, or
 * filtered explorer route on private archives so direct share links unfurl cleanly in messaging
 * apps without bypassing auth.
 */
export function createOgPreviewKeyRouteHandler(deps: OgPreviewKeyRouteHandlerDeps): HttpRouteHandler {
  const {
    siteConfig,
    entityStore,
    clock,
    mode = 'private',
    sessionSecret,
    assetHandler,
    plugins,
    ports,
  } = deps;

  return async ({ request, url, pathname, method, auth, telemetry }) => {
    if (pathname !== '/api/og/preview-key' || method !== 'POST') {
      return null;
    }

    requireMinRole(auth.principal, 'viewer', {
      allowAgentScopes: [],
      telemetry,
      bearerRejected: auth.bearerRejected,
    });
    enforceCsrfOrigin(request, url, auth.authMethod, telemetry);

    const parsed = OgPreviewKeyBodySchema.parse(await readJsonBody(request));

    if (mode === 'public') {
      return jsonResponse({ key: null, query_param: OG_PREVIEW_QUERY_PARAM }, 200, {
        'cache-control': PRIVATE_OG_CACHE_CONTROL,
      });
    }

    const safePath = sanitizeNextPath(parsed.path);
    const targetUrl = new URL(safePath, 'https://kinloom.local');
    const resolved = await resolveOgPreviewTargetForPath({
      pathname: targetUrl.pathname,
      searchParams: targetUrl.searchParams,
      entityStore,
      siteConfig,
      clock,
      assetHandler,
      origin: url.origin,
      plugins,
      ports,
      mode,
    });

    if (resolved.status === 'living') {
      throw new KinloomHttpError(403, 'FORBIDDEN', 'OG preview keys cannot be created for living people.');
    }

    if (resolved.status !== 'eligible') {
      return jsonResponse({ key: null, query_param: OG_PREVIEW_QUERY_PARAM }, 200, {
        'cache-control': PRIVATE_OG_CACHE_CONTROL,
      });
    }

    const key = await signOgPreviewKey(resolved.target, sessionSecret);
    return jsonResponse({ key, query_param: OG_PREVIEW_QUERY_PARAM }, 200, {
      'cache-control': PRIVATE_OG_CACHE_CONTROL,
    });
  };
}
