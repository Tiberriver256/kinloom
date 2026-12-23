import { type AssetHandler, KINLOOM_OG_DIMENSIONS } from '@kinloom/core';
import { DEFAULT_OG_RASTERIZE_TIMEOUT_MS } from '../../../services/ogImageHelpers.js';
import type { OgImageRasterizer } from '../../pluginLifecycle.js';
import { applySecurityHeaders } from '../../securityHeaders.js';
import {
  type ParsedDynamicOgPath,
  PRIVATE_OG_CACHE_CONTROL,
  type ResolvedOgCardSvg,
  toCanonicalPngPath,
} from './ogPathAndCache.js';

export async function rasterizeSvgWithTimeout(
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

export function buildPngResponse(params: {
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

export function buildLegacySvgOgResponse(params: {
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

export async function buildFallbackOgPngResponse(params: {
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

export async function rasterizeOgCardWithFallback(params: {
  rasterizer: OgImageRasterizer;
  card: ResolvedOgCardSvg;
  rasterizeTimeoutMs?: number | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
  headOnly: boolean;
  isSecure: boolean;
  cacheControl: string;
}): Promise<
  { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly response: Response }
> {
  const {
    rasterizer,
    card,
    rasterizeTimeoutMs = DEFAULT_OG_RASTERIZE_TIMEOUT_MS,
    assetHandler,
    origin,
    headOnly,
    isSecure,
    cacheControl,
  } = params;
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
