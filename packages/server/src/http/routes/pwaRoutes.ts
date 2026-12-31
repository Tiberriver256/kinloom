import {
  type AssetHandler,
  buildWebManifest,
  encodeIcoFromPngs,
  getPublicPwaAssetSpec,
  getPublicPwaRasterIconSpec,
  type KinloomSiteConfig,
  type PublicPwaAssetSpec,
  renderDarkFaviconSvg,
  renderFaviconSvg,
  renderIconSvg,
  renderLightFaviconSvg,
  renderPrivacySafeServiceWorkerScript,
  renderThemeInitScriptSource,
  resolveBrandSpec,
} from '@kinloom/core';
import { computeOgBrandConfigHash, DEFAULT_OG_RASTERIZE_TIMEOUT_MS } from '../../services/ogImageHelpers.js';
import type { OgImageCache, OgImageRasterizer } from '../pluginLifecycle.js';
import { tryReadOgImageCache, tryWriteOgImageCache } from './og/ogPathAndCache.js';

function isHtmlResponse(response: Response): boolean {
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  return contentType.includes('text/html');
}

function isValidPngBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isValidIcoBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 6) {
    return false;
  }
  const frameCount = (bytes[4] ?? 0) | ((bytes[5] ?? 0) << 8);
  return bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00 && frameCount >= 1;
}

async function withBoundedTimeout<T>(work: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_OG_RASTERIZE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${effectiveTimeoutMs}ms`));
    }, effectiveTimeoutMs);
  });
  try {
    return await Promise.race([work, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function isValidPublicPwaAssetResponse(response: Response): boolean {
  return response.status === 304 || (response.ok && !isHtmlResponse(response));
}

export function normalizePublicPwaAssetResponse(
  response: Response,
  spec: PublicPwaAssetSpec,
  headOnly: boolean
): Response {
  const headers = new Headers(response.headers);
  if (spec.serviceWorkerAllowed) {
    headers.set('service-worker-allowed', spec.serviceWorkerAllowed);
    headers.set('cache-control', spec.cacheControl);
  }
  if (response.status === 304) {
    void response.body?.cancel().catch(() => {});
    return new Response(null, {
      status: 304,
      statusText: response.statusText,
      headers,
    });
  }

  headers.set('content-type', spec.contentType);
  if (!headers.has('cache-control')) {
    headers.set('cache-control', spec.cacheControl);
  }

  if (headOnly) {
    void response.body?.cancel().catch(() => {});
  }

  return new Response(headOnly ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function buildPublicPwaFallbackResponse(
  spec: PublicPwaAssetSpec,
  siteConfig?: KinloomSiteConfig | null,
  headOnly = false
): Response | null {
  const accent = siteConfig?.brand?.accent ?? siteConfig?.theme?.accent;
  const accentDark = siteConfig?.theme?.accentDark;
  const label = siteConfig?.site.title ? `${siteConfig.site.title} icon` : undefined;

  let body: string | null = null;
  switch (spec.fallbackKind) {
    case 'manifest':
      body = `${JSON.stringify(buildWebManifest(siteConfig), null, 2)}\n`;
      break;
    case 'service_worker':
      body = renderPrivacySafeServiceWorkerScript({
        ...(siteConfig?.site.title !== undefined ? { siteTitle: siteConfig.site.title } : {}),
        ...(accent !== undefined ? { accent } : {}),
        ...(accentDark !== undefined ? { accentDark } : {}),
      });
      break;
    case 'theme_init':
      body = renderThemeInitScriptSource();
      break;
    case 'favicon_adaptive':
      body = renderFaviconSvg({
        ...(accent !== undefined ? { accent } : {}),
        ...(accentDark !== undefined ? { accentDark } : {}),
        ...(label !== undefined ? { label } : {}),
      });
      break;
    case 'favicon_light':
      body = renderLightFaviconSvg({
        ...(accent !== undefined ? { accent } : {}),
        ...(accentDark !== undefined ? { accentDark } : {}),
        ...(label !== undefined ? { label } : {}),
      });
      break;
    case 'favicon_dark':
      body = renderDarkFaviconSvg({
        ...(accent !== undefined ? { accent } : {}),
        ...(accentDark !== undefined ? { accentDark } : {}),
        ...(label !== undefined ? { label } : {}),
      });
      break;
    case 'icon_192':
    case 'icon_512':
    case 'icon_maskable_512':
    case 'apple_touch_icon':
    case 'favicon_ico':
    case 'none':
      return null;
  }

  const headers = new Headers({
    'content-type': spec.contentType,
    'cache-control': spec.cacheControl,
  });
  if (spec.serviceWorkerAllowed) {
    headers.set('service-worker-allowed', spec.serviceWorkerAllowed);
  }

  return new Response(headOnly ? null : body, {
    status: 200,
    headers,
  });
}

function buildRasterIconResponse(bytes: Uint8Array, spec: PublicPwaAssetSpec, headOnly: boolean): Response {
  const body = headOnly ? null : new Uint8Array(bytes).buffer;
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': spec.contentType,
      'content-length': String(bytes.byteLength),
      'cache-control': spec.cacheControl,
    },
  });
}

async function buildPublicPwaRasterFallbackResponse(params: {
  readonly spec: PublicPwaAssetSpec;
  readonly siteConfig: KinloomSiteConfig;
  readonly headOnly: boolean;
  readonly ogImageRasterizer: OgImageRasterizer;
  readonly ogImageCache?: OgImageCache | undefined;
  readonly rasterizeTimeoutMs?: number | undefined;
  readonly waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}): Promise<Response | null> {
  const { spec, siteConfig, headOnly, ogImageRasterizer, ogImageCache, rasterizeTimeoutMs, waitUntil } =
    params;
  const rasterSpec = getPublicPwaRasterIconSpec(spec.fallbackKind);
  if (!rasterSpec) {
    return null;
  }

  const brandHash = computeOgBrandConfigHash(siteConfig);
  const cacheKey = `pwa/v1/${spec.fallbackKind}-${brandHash}.${rasterSpec.format}`;
  const isValidBytes = rasterSpec.format === 'ico' ? isValidIcoBytes : isValidPngBytes;

  if (ogImageCache) {
    const cached = await tryReadOgImageCache(ogImageCache, cacheKey, waitUntil);
    if (cached && isValidBytes(cached)) {
      return buildRasterIconResponse(cached, spec, headOnly);
    }
  }

  const brandSpec = resolveBrandSpec(siteConfig);
  const timeoutMs = rasterizeTimeoutMs ?? DEFAULT_OG_RASTERIZE_TIMEOUT_MS;

  try {
    let bytes: Uint8Array;
    if (rasterSpec.format === 'png') {
      const svg = renderIconSvg({
        size: rasterSpec.size,
        variant: rasterSpec.variant,
        surface: brandSpec.surface,
        accent: brandSpec.accent,
      });
      bytes = await withBoundedTimeout(
        ogImageRasterizer.rasterizeSvgToPng(svg, {
          width: rasterSpec.size,
          height: rasterSpec.size,
        }),
        timeoutMs,
        `PWA raster icon ${spec.path} rasterization`
      );
      if (!isValidPngBytes(bytes)) {
        return null;
      }
    } else {
      const frames = await withBoundedTimeout(
        (async () => {
          const rendered: Array<{ size: number; png: Uint8Array }> = [];
          for (const size of rasterSpec.sizes) {
            const svg = renderIconSvg({
              size,
              variant: rasterSpec.variant,
              surface: brandSpec.surface,
              accent: brandSpec.accent,
              transparentBackground: false,
            });
            const png = await ogImageRasterizer.rasterizeSvgToPng(svg, {
              width: size,
              height: size,
            });
            if (!isValidPngBytes(png)) {
              return null;
            }
            rendered.push({ size, png });
          }
          return rendered;
        })(),
        timeoutMs,
        `PWA raster icon ${spec.path} rasterization`
      );
      if (!frames) {
        return null;
      }
      bytes = encodeIcoFromPngs(frames);
      if (!isValidIcoBytes(bytes)) {
        return null;
      }
    }

    if (ogImageCache) {
      await tryWriteOgImageCache(ogImageCache, cacheKey, bytes, waitUntil);
    }

    return buildRasterIconResponse(bytes, spec, headOnly);
  } catch {
    return null;
  }
}

export interface PublicPwaRouteHandlerDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly assetHandler?: AssetHandler | undefined;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly ogImageCache?: OgImageCache | undefined;
  readonly rasterizeTimeoutMs?: number | undefined;
}

/**
 * Serves public PWA manifest, service worker, icons, and favicons unauthenticated
 * even when ARCHIVE_MODE=private, normalizing Content-Type and Service-Worker-Allowed
 * headers and falling back to generated manifest/SW/SVG/raster assets when missing from ASSETS.
 */
export function createPublicPwaRouteHandler(
  deps: PublicPwaRouteHandlerDeps
): (params: {
  request: Request;
  pathname: string;
  method: string;
  waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}) => Promise<Response | null> {
  const { siteConfig, assetHandler, ogImageRasterizer, ogImageCache, rasterizeTimeoutMs } = deps;

  return async ({ request, pathname, method, waitUntil }) => {
    if (method === 'POST' && (pathname === '/share-target' || pathname === '/share-target/')) {
      return new Response(null, {
        status: 303,
        headers: {
          location: '/share-target?handoff=server-fallback',
          'cache-control': 'no-store',
        },
      });
    }

    if (method !== 'GET' && method !== 'HEAD') {
      return null;
    }

    const spec = getPublicPwaAssetSpec(pathname);
    if (!spec) {
      return null;
    }

    const headOnly = method === 'HEAD';
    if (assetHandler) {
      const assetResponse = await assetHandler.fetch(request);
      if (isValidPublicPwaAssetResponse(assetResponse)) {
        return normalizePublicPwaAssetResponse(assetResponse, spec, headOnly);
      }
      void assetResponse.body?.cancel().catch(() => {});
    }

    const fallback = buildPublicPwaFallbackResponse(spec, siteConfig, headOnly);
    if (fallback !== null) {
      return fallback;
    }

    if (ogImageRasterizer) {
      const rasterFallback = await buildPublicPwaRasterFallbackResponse({
        spec,
        siteConfig,
        headOnly,
        ogImageRasterizer,
        ogImageCache,
        rasterizeTimeoutMs,
        waitUntil,
      });
      if (rasterFallback !== null) {
        return rasterFallback;
      }
    }

    return new Response(headOnly ? null : 'Not Found', {
      status: 404,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  };
}
