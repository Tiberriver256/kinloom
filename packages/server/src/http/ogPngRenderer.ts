import { KINLOOM_OG_DIMENSIONS, type MediaStore, type ResolvedBrandSpec } from '@kinloom/core';
import { readStreamToBytes, sha256Hex } from '../crypto.js';

export async function computeBrandOgConfigHash(spec: ResolvedBrandSpec): Promise<string> {
  const digest = await sha256Hex(
    JSON.stringify({
      title: spec.title,
      subtitle: spec.subtitle,
      metadataLine: spec.metadataLine,
      footerCredit: spec.footerCredit,
      accent: spec.accent,
      surface: spec.surface,
    })
  );
  return digest.slice(0, 16);
}

function sanitizeCacheSegment(value: string): string {
  return value.replaceAll(/[^a-zA-Z0-9._-]/g, '_');
}

export function buildPersonOgCacheKey(personId: string, revisionId: number, brandHash: string): string {
  return `og-cache/person/${sanitizeCacheSegment(personId)}/rev-${revisionId}-${sanitizeCacheSegment(brandHash)}.png`;
}

export function buildSiteOgCacheKey(brandHash: string): string {
  return `og-cache/site/${sanitizeCacheSegment(brandHash)}.png`;
}

export interface RenderAndCacheOgPngParams {
  readonly cacheKey: string;
  readonly renderSvg: () => string;
  readonly renderFallbackSvgWithoutPortrait?: () => string;
  readonly mediaStore?: MediaStore | undefined;
  readonly rasterize: (svg: string) => Promise<Uint8Array>;
}

/**
 * Returns cached 1200x630 PNG bytes from R2 / MediaStore when present,
 * otherwise rasterizes the OG SVG via the injected `OgImageRasterizer` port,
 * enforces the 300 KiB size budget, and caches the bytes.
 */
export async function renderAndCacheOgPng(params: RenderAndCacheOgPngParams): Promise<Uint8Array> {
  const { cacheKey, renderSvg, renderFallbackSvgWithoutPortrait, mediaStore, rasterize } = params;

  if (mediaStore) {
    try {
      const cached = await mediaStore.get(cacheKey);
      if (cached) {
        return await readStreamToBytes(cached.body);
      }
    } catch {
      // Cache read failures fall through to fresh rendering.
    }
  }

  let pngBytes = await rasterize(renderSvg());
  if (pngBytes.byteLength > KINLOOM_OG_DIMENSIONS.recommendedMaxBytes && renderFallbackSvgWithoutPortrait) {
    pngBytes = await rasterize(renderFallbackSvgWithoutPortrait());
  }

  if (mediaStore) {
    try {
      const digest = await sha256Hex(pngBytes);
      const copy = new Uint8Array(pngBytes);
      await mediaStore.put({
        key: cacheKey,
        body: copy.buffer,
        contentType: 'image/png',
        sha256: digest,
      });
    } catch {
      // Best-effort cache write; never fail the OG image response.
    }
  }

  return pngBytes;
}
