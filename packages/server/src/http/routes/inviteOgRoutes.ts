import type { AssetHandler } from '@kinloom/core';
import type { InvitePreviewService } from '../../services/invitePreviewService.js';
import type { HttpRouteHandler } from '../httpPrimitives.js';

export interface InviteOgRouteHandlerDeps {
  readonly invitePreviewService: InvitePreviewService;
  readonly assetHandler?: AssetHandler | undefined;
}

const PRIVATE_NO_STORE_HEADERS = {
  'cache-control': 'private, no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
} as const;

async function serveDefaultOgFallback(
  origin: string,
  headOnly: boolean,
  assetHandler?: AssetHandler
): Promise<Response> {
  if (assetHandler) {
    try {
      const assetRes = await assetHandler.fetch(new Request(`${origin}/og-default.png`, { method: 'GET' }));
      const contentType = assetRes.headers.get('content-type')?.toLowerCase() ?? '';
      if (assetRes.ok && contentType.includes('image/')) {
        return new Response(headOnly ? null : assetRes.body, {
          status: 200,
          headers: {
            ...PRIVATE_NO_STORE_HEADERS,
            'content-type': contentType,
          },
        });
      }
    } catch {
      // Fall through to redirect below
    }
  }
  return new Response(null, {
    status: 302,
    headers: {
      ...PRIVATE_NO_STORE_HEADERS,
      location: '/og-default.png',
    },
  });
}

export function createInviteOgRouteHandler(deps: InviteOgRouteHandlerDeps): HttpRouteHandler {
  const { invitePreviewService, assetHandler } = deps;

  return async ({ url, pathname, method }) => {
    if ((method !== 'GET' && method !== 'HEAD') || pathname !== '/api/og/invite-card.png') {
      return null;
    }

    const headOnly = method === 'HEAD';
    const cap = url.searchParams.get('cap')?.trim() ?? '';
    if (!cap) {
      return new Response(headOnly ? null : 'Invite preview is unavailable.', {
        status: 403,
        headers: {
          ...PRIVATE_NO_STORE_HEADERS,
          'content-type': 'text/plain; charset=utf-8',
        },
      });
    }

    const result = await invitePreviewService.renderCapabilityCardPng(cap);
    if (result.status === 'invalid') {
      return new Response(headOnly ? null : 'Invite preview is unavailable.', {
        status: 403,
        headers: {
          ...PRIVATE_NO_STORE_HEADERS,
          'content-type': 'text/plain; charset=utf-8',
        },
      });
    }

    if (result.status === 'fallback_default') {
      return serveDefaultOgFallback(url.origin, headOnly, assetHandler);
    }

    const bodyBytes = new Uint8Array(result.png);
    return new Response(headOnly ? null : bodyBytes, {
      status: 200,
      headers: {
        ...PRIVATE_NO_STORE_HEADERS,
        'content-type': 'image/png',
        'content-length': String(bodyBytes.byteLength),
      },
    });
  };
}
