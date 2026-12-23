import type { AssetHandler, CallerPrincipal, Clock, KinloomSiteConfig } from '@kinloom/core';
import { z } from 'zod';
import { KinloomHttpError } from '../../../errors.js';
import { sanitizeNextPath } from '../../../services/authService.js';
import { enforceCsrfOrigin, requireMinRole } from '../../authMiddleware.js';
import { type HttpRouteHandler, jsonResponse, readJsonBody } from '../../httpPrimitives.js';
import type { OgEntityStore } from '../../ogContentResolvers.js';
import { hasPrivateArchiveViewerAccess } from '../../ogHeadRewrite.js';
import {
  isWellFormedOgPreviewKey,
  OG_PREVIEW_QUERY_PARAM,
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
      media: resolved.media,
      mediaVignetteCandidates: resolved.mediaVignetteCandidates,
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
