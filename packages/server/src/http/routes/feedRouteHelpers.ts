import { KinloomHttpError } from '../../errors.js';
import type { ConditionalFeedResult } from '../../services/feedHelpers.js';
import { enforceCsrfOrigin, requireMinRole } from '../authMiddleware.js';
import { type HttpRequestContext, jsonResponse } from '../httpPrimitives.js';
import { type ServerRequestTelemetryTracker, timeSpan } from '../pluginLifecycle.js';

const FEED_TOKEN_NO_STORE_HEADERS: Record<string, string> = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
};

export function requireSignedInFeedUserEmail(ctx: HttpRequestContext, feedLabel: string): string {
  requireMinRole(ctx.auth.principal, 'viewer', {
    telemetry: ctx.telemetry,
    bearerRejected: ctx.auth.bearerRejected,
  });
  if (ctx.auth.principal.kind !== 'user') {
    throw new KinloomHttpError(
      403,
      'FORBIDDEN',
      `Personal ${feedLabel} tokens require a signed-in user account.`
    );
  }
  return ctx.auth.principal.email;
}

export interface HandleFeedTokenRoutesOptions {
  readonly basePath: string;
  readonly feedLabel: string;
  readonly getToken: (params: { readonly email: string; readonly origin: string }) => Promise<unknown>;
  readonly rotateToken: (params: { readonly email: string; readonly origin: string }) => Promise<unknown>;
}

export async function handleFeedTokenRoutes(
  ctx: HttpRequestContext,
  options: HandleFeedTokenRoutesOptions
): Promise<Response | null> {
  const { request, url, pathname, method, auth, telemetry } = ctx;

  if (method === 'GET' && pathname === options.basePath) {
    const email = requireSignedInFeedUserEmail(ctx, options.feedLabel);
    const result = await timeSpan(telemetry, 'd1', () =>
      options.getToken({
        email,
        origin: url.origin,
      })
    );
    return jsonResponse(result, 200, FEED_TOKEN_NO_STORE_HEADERS);
  }

  if (method === 'POST' && pathname === `${options.basePath}/rotate`) {
    enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
    const email = requireSignedInFeedUserEmail(ctx, options.feedLabel);
    const result = await timeSpan(telemetry, 'd1', () =>
      options.rotateToken({
        email,
        origin: url.origin,
      })
    );
    return jsonResponse(result, 200, FEED_TOKEN_NO_STORE_HEADERS);
  }

  return null;
}

export interface BuildConditionalFeedResponseOptions {
  readonly contentType: string;
  readonly headOnly?: boolean | undefined;
  readonly includeContentLength?: boolean | undefined;
  readonly extraHeaders?: Record<string, string> | undefined;
  readonly telemetry?: ServerRequestTelemetryTracker | undefined;
}

export function buildConditionalFeedResponse(
  feed: ConditionalFeedResult,
  options: BuildConditionalFeedResponseOptions
): Response {
  const headers: Record<string, string> = {
    etag: feed.etag,
    'x-kinloom-revision': String(feed.headRevisionId),
    'cache-control': feed.isPrivateCache ? 'private, no-cache' : 'public, max-age=300, must-revalidate',
    vary: 'Cookie, Authorization',
    'x-robots-tag': 'noindex, nofollow',
    'referrer-policy': 'no-referrer',
  };

  if (feed.status === 'not_modified') {
    options.telemetry?.setCacheStatus('not_modified');
    return new Response(null, { status: 304, headers });
  }

  const okHeaders: Record<string, string> = {
    ...headers,
    'content-type': options.contentType,
    ...options.extraHeaders,
  };
  if (options.includeContentLength) {
    const bodyByteLength = new TextEncoder().encode(feed.body).byteLength;
    okHeaders['content-length'] = String(bodyByteLength);
  }

  options.telemetry?.setCacheStatus('hit');
  return new Response(options.headOnly ? null : feed.body, {
    status: 200,
    headers: okHeaders,
  });
}
