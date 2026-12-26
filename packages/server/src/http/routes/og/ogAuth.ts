import {
  type AssetHandler,
  type CallerPrincipal,
  type Clock,
  type InvitePreviewDestination,
  type InvitePreviewDestinationKind,
  type KinloomSiteConfig,
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  parseReadingDocumentPathSegment,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  scrubLivingNames,
} from '@kinloom/core';
import { z } from 'zod';
import { KinloomHttpError } from '../../../errors.js';
import { sanitizeNextPath } from '../../../services/authService.js';
import { compileLivingNamePatternFromStore } from '../../../services/livingPrivacy.js';
import { enforceCsrfOrigin, requireMinRole } from '../../authMiddleware.js';
import { type HttpRouteHandler, jsonResponse, readJsonBody } from '../../httpPrimitives.js';
import {
  type OgEntityStore,
  sanitizeOgQueryValue,
  sanitizeOgReadingPage,
  sanitizeOgReadingSourceId,
} from '../../ogContentResolvers.js';
import { hasPrivateArchiveViewerAccess } from '../../ogHeadRewrite.js';
import { resolveKinshipOgSummary } from '../../ogKinshipResolver.js';
import {
  appendOgPreviewKeyToUrl,
  isWellFormedOgPreviewKey,
  OG_PREVIEW_QUERY_PARAM,
  type OgPreviewTarget,
  ogPreviewTargetToSearchParams,
  resolveOgPreviewTargetForPath,
  signOgPreviewKey,
  verifyOgPreviewKey,
} from '../../ogPreviewKey.js';
import type { KinloomServerPlugin, KinloomServerPorts } from '../../pluginLifecycle.js';
import { applySecurityHeaders } from '../../securityHeaders.js';
import {
  type DynamicOgRequestOptions,
  type ParsedDynamicOgPath,
  PRIVATE_OG_CACHE_CONTROL,
  type PrefetchedOgEntities,
  toOgTargetPathname,
} from './ogPathAndCache.js';

export type DynamicOgAuthorizationResult =
  | { readonly ok: false; readonly response: Response }
  | {
      readonly ok: true;
      readonly effectiveSearchParams: URLSearchParams | undefined;
      readonly prefetched: PrefetchedOgEntities;
    };

export function buildPrivateForbiddenOgResponse(headOnly: boolean, isSecure: boolean): Response {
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

export async function authorizePrivateDynamicOgRequest(params: {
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

  // Pre-verify HMAC on expensive target kinds before triggering D1 scans, BFS, or asset fetches.
  if (parsed.kind === 'media') {
    const callout = sanitizeOgQueryValue(options.searchParams?.get('callout'));
    const preVerified = await verifyOgPreviewKey({
      key: options.ogPreviewKey,
      target: {
        kind: 'media',
        id: parsed.id,
        ...(callout ? { callout } : {}),
      },
      sessionSecret: secret,
      previousSessionSecret: options.previousSessionSecret,
    });
    if (!preVerified) {
      return {
        ok: false,
        response: buildPrivateForbiddenOgResponse(options.headOnly, options.isSecure),
      };
    }
  } else if (parsed.kind === 'evidence') {
    const rawRead = options.searchParams?.get('read');
    if (rawRead !== null && rawRead !== undefined && rawRead.trim().length > 0) {
      const readId = sanitizeOgReadingSourceId(rawRead);
      const rawPage = options.searchParams?.get('page');
      const hasRawPage = rawPage !== null && rawPage !== undefined && rawPage.trim().length > 0;
      const requestedPage = hasRawPage ? sanitizeOgReadingPage(rawPage) : undefined;
      if (!readId || (hasRawPage && requestedPage === undefined)) {
        return {
          ok: false,
          response: buildPrivateForbiddenOgResponse(options.headOnly, options.isSecure),
        };
      }
      const preVerified = await verifyOgPreviewKey({
        key: options.ogPreviewKey,
        target: {
          kind: 'evidence',
          read: readId,
          ...(requestedPage !== undefined ? { page: requestedPage } : {}),
        },
        sessionSecret: secret,
        previousSessionSecret: options.previousSessionSecret,
      });
      if (!preVerified) {
        return {
          ok: false,
          response: buildPrivateForbiddenOgResponse(options.headOnly, options.isSecure),
        };
      }
    }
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
    skipExpensiveEnrichment: true,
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
      focusPerson: resolved.focusPerson,
      anchorPerson: resolved.anchorPerson,
      fromPerson: resolved.fromPerson,
      toPerson: resolved.toPerson,
      kinship: resolved.kinship,
      story: resolved.story,
      recipe: resolved.pluginRecipe,
      media: resolved.media,
      mediaVignetteCandidates: resolved.mediaVignetteCandidates,
      audioEpisode: resolved.audioEpisode,
      readingDocument: resolved.readingDocument,
      book: resolved.pluginBook,
    },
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
      skipExpensiveEnrichment: true,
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

export interface OgPreviewRouteHandlerDeps extends OgPreviewKeyRouteHandlerDeps {
  readonly previousSessionSecret?: string | undefined;
}

const OG_PREVIEW_RESPONSE_HEADERS = {
  'cache-control': PRIVATE_OG_CACHE_CONTROL,
  'referrer-policy': 'no-referrer',
} as const;

const MAX_OG_PREVIEW_PATH_LENGTH = 500;

function mapOgPreviewKindToDestinationKind(kind: OgPreviewTarget['kind']): InvitePreviewDestinationKind {
  return kind === 'books' ? 'book' : kind;
}

function stripOgSiteTitleSuffix(ogTitle: string, siteTitle: string): string {
  const trimmedTitle = ogTitle.trim();
  const normalizedSiteTitle = siteTitle.trim();
  if (!normalizedSiteTitle) {
    return trimmedTitle;
  }
  const suffix = ` | ${normalizedSiteTitle}`;
  if (trimmedTitle.endsWith(suffix)) {
    return trimmedTitle.slice(0, -suffix.length).trim();
  }
  return trimmedTitle;
}

function decodeSafeMediaSegment(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const trimmed = decoded.trim();
  if (
    !trimmed ||
    trimmed.length > 128 ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return null;
  }
  const sanitized = sanitizeOgQueryValue(trimmed);
  return sanitized === trimmed ? sanitized : null;
}

/**
 * Pre-verifies the `?og=` HMAC for expensive canonical-ID routes (`/media/:id`,
 * `/evidence?item=`, `/evidence?read=`, and `/evidence/:sourceId`) before calling
 * `resolveOgPreviewTargetForPath` so unauthenticated callers with a syntactically valid
 * junk key cannot trigger full D1 scans, living-name compilation, or asset fetches.
 */
async function preVerifyExpensiveOgPreviewRoute(params: {
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly key: string;
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
}): Promise<boolean> {
  const { pathname, searchParams, key, sessionSecret, previousSessionSecret } = params;
  const normalizedPathname = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const segments = normalizedPathname.startsWith('/')
    ? normalizedPathname.slice(1).split('/')
    : normalizedPathname.split('/');

  if (segments.length === 2 && segments[0] === 'media' && segments[1]) {
    const mediaId = decodeSafeMediaSegment(segments[1]);
    if (!mediaId) {
      return false;
    }
    const callout = sanitizeOgQueryValue(searchParams.get(LIGHTBOX_CALLOUT_QUERY_PARAM));
    return verifyOgPreviewKey({
      key,
      target: {
        kind: 'media',
        id: mediaId,
        ...(callout ? { callout } : {}),
      },
      sessionSecret,
      previousSessionSecret,
    });
  }

  if (normalizedPathname === '/evidence') {
    const itemParam = sanitizeOgQueryValue(searchParams.get(LIGHTBOX_ITEM_QUERY_PARAM));
    if (itemParam) {
      const callout = sanitizeOgQueryValue(searchParams.get(LIGHTBOX_CALLOUT_QUERY_PARAM));
      return verifyOgPreviewKey({
        key,
        target: {
          kind: 'media',
          id: itemParam,
          ...(callout ? { callout } : {}),
        },
        sessionSecret,
        previousSessionSecret,
      });
    }

    const rawRead = searchParams.get('read');
    if (rawRead !== null && rawRead.trim().length > 0) {
      const readId = sanitizeOgReadingSourceId(rawRead);
      const rawPage = searchParams.get('page');
      const hasRawPage = rawPage !== null && rawPage.trim().length > 0;
      const requestedPage = hasRawPage ? sanitizeOgReadingPage(rawPage) : undefined;
      if (!readId || (hasRawPage && requestedPage === undefined)) {
        return false;
      }
      return verifyOgPreviewKey({
        key,
        target: {
          kind: 'evidence',
          read: readId,
          ...(requestedPage !== undefined ? { page: requestedPage } : {}),
        },
        sessionSecret,
        previousSessionSecret,
      });
    }
  }

  if (segments.length === 2 && segments[0] === 'evidence' && segments[1]) {
    const sourceId = parseReadingDocumentPathSegment(normalizedPathname);
    const readId = sourceId ? sanitizeOgReadingSourceId(sourceId) : undefined;
    const rawPage = searchParams.get('page');
    const hasRawPage = rawPage !== null && rawPage.trim().length > 0;
    const requestedPage = hasRawPage ? sanitizeOgReadingPage(rawPage) : undefined;
    if (!readId || (hasRawPage && requestedPage === undefined)) {
      return false;
    }
    return verifyOgPreviewKey({
      key,
      target: {
        kind: 'evidence',
        read: readId,
        ...(requestedPage !== undefined ? { page: requestedPage } : {}),
      },
      sessionSecret,
      previousSessionSecret,
    });
  }

  return true;
}

/**
 * Read-only, zero-oracle `GET /api/og/preview` endpoint for signed-out `PrivateArchiveGate`
 * direct private links carrying a verified `?og=` preview key.
 *
 * Living-person privacy invariant (pre-filtered / fail-closed):
 * - Never returns living person names, titles, descriptions, or thumbnails even when presented
 *   with a syntactically valid key.
 * - Returns uniform `200 { destination: null }` with `Cache-Control: private, no-store` and
 *   `Referrer-Policy: no-referrer` for missing entities, redacted living people, invalid or
 *   mismatched `?og=` keys, public-mode requests, and resolution errors.
 * - Never mints a session or guest pass; authentication is still required to access archive data.
 */
export function createOgPreviewRouteHandler(deps: OgPreviewRouteHandlerDeps): HttpRouteHandler {
  const {
    siteConfig,
    entityStore,
    clock,
    mode = 'private',
    sessionSecret,
    previousSessionSecret,
    assetHandler,
    plugins,
    ports,
  } = deps;

  const emptyResponse = (): Response => jsonResponse({ destination: null }, 200, OG_PREVIEW_RESPONSE_HEADERS);

  return async ({ url, pathname, method }) => {
    if (pathname !== '/api/og/preview' || method !== 'GET') {
      return null;
    }

    if (mode === 'public' || !sessionSecret) {
      return emptyResponse();
    }

    const rawPath = url.searchParams.get('path')?.trim() ?? '';
    const rawKey = url.searchParams.get(OG_PREVIEW_QUERY_PARAM);
    if (!rawPath || rawPath.length > MAX_OG_PREVIEW_PATH_LENGTH || !isWellFormedOgPreviewKey(rawKey)) {
      return emptyResponse();
    }

    const safePath = sanitizeNextPath(rawPath);
    if (safePath === '/') {
      return emptyResponse();
    }

    try {
      const targetUrl = new URL(safePath, url.origin);
      const rawPathname = targetUrl.pathname;
      const ogPathname = rawPathname.startsWith('/story/')
        ? `/stories/${rawPathname.slice('/story/'.length)}`
        : rawPathname;

      const preVerified = await preVerifyExpensiveOgPreviewRoute({
        pathname: ogPathname,
        searchParams: targetUrl.searchParams,
        key: rawKey,
        sessionSecret,
        previousSessionSecret,
      });
      if (!preVerified) {
        return emptyResponse();
      }

      const resolved = await resolveOgPreviewTargetForPath({
        pathname: ogPathname,
        searchParams: targetUrl.searchParams,
        entityStore,
        siteConfig,
        clock,
        assetHandler,
        origin: url.origin,
        plugins,
        ports,
        mode,
        skipExpensiveEnrichment: true,
      });

      if (resolved.status !== 'eligible') {
        return emptyResponse();
      }

      const verified = await verifyOgPreviewKey({
        key: rawKey,
        target: resolved.target,
        sessionSecret,
        previousSessionSecret,
      });
      if (!verified) {
        return emptyResponse();
      }

      const referenceYear = siteConfig.privacy.referenceYear ?? clock.currentYear();
      const kinship =
        resolved.target.kind === 'kinship' && resolved.fromPerson && resolved.toPerson
          ? await resolveKinshipOgSummary({
              fromPerson: resolved.fromPerson,
              toPerson: resolved.toPerson,
              entityStore,
              siteConfig,
              refYear: referenceYear,
            })
          : (resolved.kinship ?? null);

      const metadata = resolveRouteOgMetadata({
        siteConfig,
        route: resolved.target,
        person: resolved.person ?? null,
        place: resolved.place ?? null,
        focusPerson: resolved.focusPerson ?? null,
        anchorPerson: resolved.anchorPerson ?? null,
        fromPerson: resolved.fromPerson ?? null,
        toPerson: resolved.toPerson ?? null,
        kinship,
        story: resolved.story ?? null,
        recipe: resolved.recipe ?? null,
        media: resolved.media ?? null,
        audioEpisode: resolved.audioEpisode ?? null,
        readingDocument: resolved.readingDocument ?? null,
        book: resolved.book ?? null,
        referenceYear,
      });

      if (metadata.redacted) {
        return emptyResponse();
      }

      const spec = resolveBrandSpec(siteConfig);
      const kind = mapOgPreviewKindToDestinationKind(resolved.target.kind);
      const title = stripOgSiteTitleSuffix(metadata.title, spec.title);
      if (!title) {
        return emptyResponse();
      }

      const description = metadata.description.trim() || undefined;

      if (resolved.place) {
        if (typeof entityStore.getLivingPersonIds !== 'function') {
          return emptyResponse();
        }
        const livingPattern = await compileLivingNamePatternFromStore(entityStore, siteConfig, referenceYear);
        if (
          livingPattern &&
          (scrubLivingNames(title, livingPattern) !== title ||
            (description !== undefined && scrubLivingNames(description, livingPattern) !== description))
        ) {
          return emptyResponse();
        }
      }

      const rawImagePath = metadata.imagePath.trim();
      const imageUrl = rawImagePath.startsWith('/og/')
        ? rawImagePath === '/og/site.png'
          ? rawImagePath
          : appendOgPreviewKeyToUrl(rawImagePath, rawKey)
        : undefined;

      const destination: InvitePreviewDestination = {
        kind,
        title,
        ...(description ? { description } : {}),
        ...(imageUrl ? { imageUrl } : {}),
      };

      return jsonResponse({ destination }, 200, OG_PREVIEW_RESPONSE_HEADERS);
    } catch {
      return emptyResponse();
    }
  };
}
