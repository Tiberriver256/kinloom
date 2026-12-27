import { KinloomHttpError } from '../../errors.js';
import type { PodcastAudioResult, PodcastService } from '../../services/podcastService.js';
import type { HttpRequestContext, HttpRouteHandler } from '../httpPrimitives.js';
import { timeSpan } from '../pluginLifecycle.js';
import { buildConditionalFeedResponse, handleFeedTokenRoutes } from './feedRouteHelpers.js';

export interface PodcastRouteHandlerDeps {
  readonly podcastService: PodcastService;
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new KinloomHttpError(400, 'BAD_REQUEST', 'Malformed podcast path segment.');
  }
}

function buildStreamedMediaResponse(result: PodcastAudioResult, headOnly: boolean): Response {
  const contentLength =
    result.status === 206 && result.object.range
      ? result.object.range.end - result.object.range.start + 1
      : result.object.sizeBytes;
  const headers = new Headers({
    'content-type': result.object.contentType,
    'content-length': String(contentLength),
    'accept-ranges': 'bytes',
    'cache-control': result.isPrivateCache ? 'private, no-store' : 'public, max-age=3600',
    'x-robots-tag': 'noindex, nofollow',
    'referrer-policy': 'no-referrer',
  });
  const rawEtag = result.object.sha256 ?? result.object.etag;
  if (rawEtag) {
    headers.set('etag', rawEtag.startsWith('"') ? rawEtag : `"${rawEtag}"`);
  }
  if (result.status === 206 && result.object.range) {
    const { start, end, total } = result.object.range;
    headers.set('content-range', `bytes ${start}-${end}/${total}`);
  }
  if (headOnly) {
    if (result.object.body instanceof ReadableStream) {
      void result.object.body.cancel().catch(() => {});
    }
    return new Response(null, {
      status: result.status,
      headers,
    });
  }
  return new Response(result.object.body, {
    status: result.status,
    headers,
  });
}

export function createPodcastRouteHandler(deps: PodcastRouteHandlerDeps): HttpRouteHandler {
  const { podcastService } = deps;

  return async (ctx: HttpRequestContext): Promise<Response | null> => {
    const { request, url, pathname, segments, method, auth, telemetry } = ctx;

    const tokenResponse = await handleFeedTokenRoutes(ctx, {
      basePath: '/api/podcast/token',
      feedLabel: 'podcast',
      getToken: (params) => podcastService.getPodcastToken(params),
      rotateToken: (params) => podcastService.rotatePodcastToken(params),
    });
    if (tokenResponse) {
      return tokenResponse;
    }

    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/podcast/feed.xml') {
      const headOnly = method === 'HEAD';
      const authenticatedUserEmail = auth.principal.kind === 'user' ? auth.principal.email : null;
      const feed = await timeSpan(telemetry, 'bundle', () =>
        podcastService.getFeedXml({
          origin: url.origin,
          token: url.searchParams.get('token'),
          authenticatedUserEmail,
          kindsParam: url.searchParams.get('kinds'),
          ifNoneMatch: request.headers.get('if-none-match'),
        })
      );

      return buildConditionalFeedResponse(feed, {
        contentType: 'application/rss+xml; charset=utf-8',
        headOnly,
        includeContentLength: true,
        telemetry,
      });
    }

    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/podcast/artwork.png') {
      const headOnly = method === 'HEAD';
      const authenticatedUserEmail = auth.principal.kind === 'user' ? auth.principal.email : null;
      const artwork = await timeSpan(telemetry, 'bundle', () =>
        podcastService.getArtworkPng({
          origin: url.origin,
          token: url.searchParams.get('token'),
          authenticatedUserEmail,
          headOnly,
        })
      );

      const cacheControl = artwork.isPrivateCache ? 'private, no-store' : 'public, max-age=86400';
      const baseHeaders: Record<string, string> = {
        'cache-control': cacheControl,
        'x-robots-tag': 'noindex, nofollow',
        'referrer-policy': 'no-referrer',
      };

      if (artwork.status === 'png') {
        const bodyBuffer = headOnly ? null : new Uint8Array(artwork.bytes).buffer;
        return new Response(bodyBuffer, {
          status: 200,
          headers: {
            ...baseHeaders,
            'content-type': 'image/png',
            'content-length': String(artwork.bytes.byteLength),
          },
        });
      }

      if (artwork.status === 'stream') {
        const headers = new Headers(artwork.response.headers);
        headers.set('content-type', 'image/png');
        headers.set('cache-control', cacheControl);
        headers.set('x-robots-tag', 'noindex, nofollow');
        headers.set('referrer-policy', 'no-referrer');
        if (headOnly) {
          void artwork.response.body?.cancel().catch(() => {});
        }
        return new Response(headOnly ? null : artwork.response.body, {
          status: 200,
          headers,
        });
      }

      return new Response(null, {
        status: 302,
        headers: {
          ...baseHeaders,
          location: artwork.location,
        },
      });
    }

    if (
      (method === 'GET' || method === 'HEAD') &&
      segments.length >= 4 &&
      segments[0] === 'api' &&
      segments[1] === 'podcast' &&
      segments[2] === 'audio'
    ) {
      const headOnly = method === 'HEAD';
      const authenticatedUserEmail = auth.principal.kind === 'user' ? auth.principal.email : null;
      const key = segments.slice(3).map(decodePathSegment).join('/');
      const result = await timeSpan(telemetry, 'r2', () =>
        podcastService.getAudioEnclosure({
          key,
          origin: url.origin,
          token: url.searchParams.get('token'),
          authenticatedUserEmail,
          rangeHeader: request.headers.get('range'),
        })
      );
      return buildStreamedMediaResponse(result, headOnly);
    }

    if (
      (method === 'GET' || method === 'HEAD') &&
      segments.length >= 4 &&
      segments[0] === 'api' &&
      segments[1] === 'podcast' &&
      segments[2] === 'image'
    ) {
      const headOnly = method === 'HEAD';
      const authenticatedUserEmail = auth.principal.kind === 'user' ? auth.principal.email : null;
      const key = segments.slice(3).map(decodePathSegment).join('/');
      const result = await timeSpan(telemetry, 'r2', () =>
        podcastService.getEpisodeArtwork({
          key,
          origin: url.origin,
          token: url.searchParams.get('token'),
          authenticatedUserEmail,
          rangeHeader: request.headers.get('range'),
        })
      );
      return buildStreamedMediaResponse(result, headOnly);
    }

    if (
      (method === 'GET' || method === 'HEAD') &&
      segments.length === 4 &&
      segments[0] === 'api' &&
      segments[1] === 'podcast' &&
      segments[2] === 'chapters' &&
      segments[3]?.endsWith('.json')
    ) {
      const rawEpisodeSegment = segments[3].slice(0, -'.json'.length);
      if (rawEpisodeSegment.length === 0) {
        return null;
      }
      const headOnly = method === 'HEAD';
      const episodeId = decodePathSegment(rawEpisodeSegment);
      const authenticatedUserEmail = auth.principal.kind === 'user' ? auth.principal.email : null;
      const result = await timeSpan(telemetry, 'bundle', () =>
        podcastService.getEpisodeChapters({
          episodeId,
          origin: url.origin,
          token: url.searchParams.get('token'),
          authenticatedUserEmail,
        })
      );
      const bodyByteLength = new TextEncoder().encode(result.body).byteLength;
      return new Response(headOnly ? null : result.body, {
        status: 200,
        headers: {
          'content-type': 'application/json+chapters; charset=utf-8',
          'content-length': String(bodyByteLength),
          'cache-control': result.isPrivateCache ? 'private, no-store' : 'public, max-age=300',
          vary: 'Cookie, Authorization',
          'x-robots-tag': 'noindex, nofollow',
          'referrer-policy': 'no-referrer',
        },
      });
    }

    if (
      (method === 'GET' || method === 'HEAD') &&
      segments.length === 4 &&
      segments[0] === 'api' &&
      segments[1] === 'podcast' &&
      segments[2] === 'transcript' &&
      (segments[3]?.endsWith('.vtt') || segments[3]?.endsWith('.txt'))
    ) {
      const isVtt = segments[3].endsWith('.vtt');
      const rawEpisodeSegment = segments[3].slice(0, -4);
      if (rawEpisodeSegment.length === 0) {
        return null;
      }
      const headOnly = method === 'HEAD';
      const episodeId = decodePathSegment(rawEpisodeSegment);
      const authenticatedUserEmail = auth.principal.kind === 'user' ? auth.principal.email : null;
      const result = await timeSpan(telemetry, 'bundle', () =>
        podcastService.getEpisodeTranscript({
          episodeId,
          format: isVtt ? 'vtt' : 'plain',
          origin: url.origin,
          token: url.searchParams.get('token'),
          authenticatedUserEmail,
        })
      );
      const bodyByteLength = new TextEncoder().encode(result.body).byteLength;
      return new Response(headOnly ? null : result.body, {
        status: 200,
        headers: {
          'content-type': result.contentType,
          'content-length': String(bodyByteLength),
          'cache-control': result.isPrivateCache ? 'private, no-store' : 'public, max-age=300',
          vary: 'Cookie, Authorization',
          'x-robots-tag': 'noindex, nofollow',
          'referrer-policy': 'no-referrer',
        },
      });
    }

    return null;
  };
}
