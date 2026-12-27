import {
  type AssetHandler,
  type Clock,
  type EntityReadStore,
  type KinloomSiteConfig,
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  type MediaStore,
} from '@kinloom/core';
import type { ServerPrivacyDisclosure } from '../documentContributions.js';
import type { HttpRouteHandler } from '../httpPrimitives.js';
import {
  loadCachedReadingsBundleForOg,
  type OgEntityStore,
  resolveSafeReadingDocumentForOg,
  sanitizeOgReadingPage,
  sanitizeOgReadingSourceId,
} from '../ogContentResolvers.js';
import { resolveSafeMediaForOg } from '../ogMediaResolver.js';
import { OG_PREVIEW_QUERY_PARAM } from '../ogPreviewKey.js';
import type {
  KinloomServerPlugin,
  KinloomServerPorts,
  OgImageCache,
  OgImageRasterizer,
} from '../pluginLifecycle.js';
import {
  authorizePrivateDynamicOgRequest,
  createOgPreviewKeyRouteHandler,
  createOgPreviewRouteHandler,
  type OgPreviewKeyRouteHandlerDeps,
  type OgPreviewRouteHandlerDeps,
} from './og/ogAuth.js';
import { resolveDynamicOgCardSvg } from './og/ogEntityCards.js';
import {
  buildOgCacheKey,
  type DynamicOgRequestOptions,
  type ParsedDynamicOgPath,
  PRIVATE_OG_CACHE_CONTROL,
  type PrefetchedOgEntities,
  PUBLIC_OG_CACHE_CONTROL,
  parseDynamicOgPath,
  tryReadOgImageCache,
  tryWriteOgImageCache,
} from './og/ogPathAndCache.js';
import {
  buildFallbackOgPngResponse,
  buildLegacySvgOgResponse,
  buildPngResponse,
  rasterizeOgCardWithFallback,
} from './og/ogRasterizeResponse.js';
import { createPrivacyRouteHandler } from './privacyRoutes.js';

export {
  createOgPreviewKeyRouteHandler,
  createOgPreviewRouteHandler,
  type DynamicOgRequestOptions,
  type OgPreviewKeyRouteHandlerDeps,
  type OgPreviewRouteHandlerDeps,
  PRIVATE_OG_CACHE_CONTROL,
  PUBLIC_OG_CACHE_CONTROL,
};

/**
 * Renders privacy-safe dynamic 1200x630 Open Graph PNG cards for:
 *   - GET /og/site.png (public even on private archives)
 *   - GET /og/person/:id.png (strictly falls back to site OG card if living or not found; gated on private archives)
 *   - GET /og/place/:id.png, /og/places.png (gated on private archives)
 *   - GET /og/story/:slug.png, /og/stories.png (redacts living-person stories to site card; gated on private archives)
 *   - GET /og/recipe/:slug.png, /og/recipes.png (redacts living attribution, embeds local cover vignette; gated on private archives)
 *   - GET /og/media/:id.png (redacts living-linked media to site card, embeds thumbnail vignette and optional callout subtitle; gated on private archives)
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
    rasterizeTimeoutMs,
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
  let canUseSharedCache = !isPrivateModeNonSite && Boolean(ogImageCache);
  const effectiveRefYear =
    siteConfig.privacy.referenceYear ?? options.clock?.currentYear() ?? new Date().getUTCFullYear();

  let cacheKey: string | null = null;
  let cacheParsed: ParsedDynamicOgPath = parsed;
  let cacheChecked = false;
  let readingsVersion: string | undefined;
  if (parsed.kind === 'media' && prefetched.media === undefined) {
    let headRev: number | null = null;
    let initialCacheKey: string | null = null;
    if (canUseSharedCache && ogImageCache) {
      if (typeof repository.getHeadRevisionId === 'function') {
        const resolvedHeadRev = await repository.getHeadRevisionId();
        if (resolvedHeadRev > 0) {
          headRev = resolvedHeadRev;
          initialCacheKey = buildOgCacheKey({
            parsed,
            headRev,
            siteConfig,
            effectiveSearchParams,
            referenceYear: effectiveRefYear,
          });
          const cached = await tryReadOgImageCache(ogImageCache, initialCacheKey, waitUntil);
          cacheChecked = true;
          if (cached) {
            return buildPngResponse({
              bytes: cached,
              headOnly,
              isSecure,
              cacheControl,
              cacheHeader: 'hit',
            });
          }
        } else {
          // Skip shared cache when revision tracking has no committed revisions yet.
          canUseSharedCache = false;
        }
      } else {
        // Skip shared cache on minimal OgEntityStore implementations without revision tracking.
        canUseSharedCache = false;
      }
    }

    const resolvedMedia = await resolveSafeMediaForOg({
      itemId: parsed.id,
      calloutParam: effectiveSearchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM),
      entityStore: repository,
      siteConfig,
      clock: options.clock,
      plugins: options.plugins,
      ports: options.ports,
      mode,
    });
    if (resolvedMedia.status === 'ok') {
      prefetched = {
        ...prefetched,
        media: resolvedMedia.media,
        mediaVignetteCandidates: resolvedMedia.vignetteCandidates,
      };
      cacheParsed = { kind: 'media', id: resolvedMedia.media.id, ext: parsed.ext };
      if (resolvedMedia.calloutKey) {
        const boundedParams = new URLSearchParams();
        boundedParams.set(LIGHTBOX_CALLOUT_QUERY_PARAM, resolvedMedia.calloutKey);
        effectiveSearchParams = boundedParams;
      } else {
        effectiveSearchParams = undefined;
      }
      if (resolvedMedia.media.kind === 'recipe_photo') {
        // Plugin recipe photos live outside core archive revision tracking; never write them
        // into the headRev-keyed shared cache so deletes and living-person edits apply immediately.
        canUseSharedCache = false;
        cacheKey = null;
      } else if (canUseSharedCache && ogImageCache && headRev !== null) {
        const canonicalCacheKey = buildOgCacheKey({
          parsed: cacheParsed,
          headRev,
          siteConfig,
          effectiveSearchParams,
          referenceYear: effectiveRefYear,
        });
        cacheKey = canonicalCacheKey;
        if (canonicalCacheKey !== initialCacheKey) {
          const canonicalCached = await tryReadOgImageCache(ogImageCache, canonicalCacheKey, waitUntil);
          if (canonicalCached) {
            return buildPngResponse({
              bytes: canonicalCached,
              headOnly,
              isSecure,
              cacheControl,
              cacheHeader: 'hit',
            });
          }
        }
      }
    } else {
      // Do not overwrite or pollute the shared `site` cache key on missing/redacted media IDs.
      prefetched = { ...prefetched, media: null, mediaVignetteCandidates: [] };
      canUseSharedCache = false;
      effectiveSearchParams = undefined;
      cacheKey = null;
      if (ogImageCache && headRev !== null) {
        const siteCacheKey = buildOgCacheKey({
          parsed: { kind: 'site', ext: parsed.ext },
          headRev,
          siteConfig,
          referenceYear: effectiveRefYear,
        });
        if (siteCacheKey !== initialCacheKey) {
          const siteCached = await tryReadOgImageCache(ogImageCache, siteCacheKey, waitUntil);
          if (siteCached) {
            return buildPngResponse({
              bytes: siteCached,
              headOnly,
              isSecure,
              cacheControl,
              cacheHeader: 'hit',
            });
          }
        }
      }
    }
  } else if (parsed.kind === 'evidence' && prefetched.readingDocument === undefined) {
    const rawRead = effectiveSearchParams?.get('read');
    if (rawRead !== null && rawRead !== undefined && rawRead.trim().length > 0) {
      const readId = sanitizeOgReadingSourceId(rawRead);
      const readPage = readId ? sanitizeOgReadingPage(effectiveSearchParams?.get('page')) : undefined;
      if (!readId) {
        prefetched = { ...prefetched, readingDocument: null };
        canUseSharedCache = false;
      } else {
        // Load/revalidate the isolate-cached readings.json bundle before reading R2 so static
        // readings.json takedowns or updates immediately bust R2 even when D1 headRev is unchanged,
        // while keeping zero D1 entity queries and zero JSON/Zod re-parsing on warm hits.
        const loadedReadings = await loadCachedReadingsBundleForOg({ assetHandler, origin });
        const rawDoc = loadedReadings?.bundle.documents[readId];
        const rawPage =
          rawDoc && rawDoc.pages.length > 0
            ? readPage !== undefined
              ? (rawDoc.pages.find((entry) => entry.page === readPage) ?? null)
              : (rawDoc.pages[0] ?? null)
            : null;

        if (!loadedReadings || !rawDoc || !rawPage) {
          prefetched = { ...prefetched, readingDocument: null };
          canUseSharedCache = false;
        } else {
          readingsVersion = loadedReadings.versionHash;

          // Cache-first read for versioned stores (`headRev > 0`): avoids D1 entity queries on
          // warm public OG card hits while privacy-scoping the key by `headRev`, `readingsVersion`,
          // `siteConfig.privacy`, and `effectiveRefYear`.
          if (canUseSharedCache && ogImageCache && repository.getHeadRevisionId) {
            const headRev = await repository.getHeadRevisionId();
            if (headRev > 0) {
              cacheKey = buildOgCacheKey({
                parsed: cacheParsed,
                headRev,
                siteConfig,
                effectiveSearchParams,
                referenceYear: effectiveRefYear,
                readingsVersion,
              });
              cacheChecked = true;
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
          }

          const resolvedReading = await resolveSafeReadingDocumentForOg({
            sourceId: readId,
            page: readPage,
            assetHandler,
            origin,
            entityStore: repository,
            siteConfig,
            referenceYear: effectiveRefYear,
            preloadedReadings: loadedReadings,
          });
          if (resolvedReading.status === 'ok') {
            prefetched = { ...prefetched, readingDocument: resolvedReading.document };
          } else {
            // Skip shared cache writes when a requested `?read=` ID is missing or redacted.
            prefetched = { ...prefetched, readingDocument: null };
            canUseSharedCache = false;
          }
        }
      }
    }
  }
  if (canUseSharedCache && ogImageCache && !cacheChecked) {
    const headRev = repository.getHeadRevisionId ? await repository.getHeadRevisionId() : 0;
    cacheKey = buildOgCacheKey({
      parsed: cacheParsed,
      headRev,
      siteConfig,
      effectiveSearchParams,
      referenceYear: effectiveRefYear,
      readingsVersion,
    });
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
 * (`/og/person/:id.png`, `/og/place/:id.png`, `/og/media/:id.png`, `/og/tree.png`, `/og/map.png`,
 * `/og/kinship.png`, and legacy `/og/*.svg`). Enforces the private-mode viewer gate or signed
 * `?og=` preview key after `resolveCallerPrincipal`.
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
