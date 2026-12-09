import { KINLOOM_OG_DIMENSIONS, type MediaStore, type ResolvedBrandSpec } from '@kinloom/core';
import { type InitInput, initWasm, Resvg } from '@resvg/resvg-wasm';
import { readStreamToBytes, sha256Hex } from '../crypto.js';
import { getBundledOgFontBuffers } from './ogFonts.js';

let wasmInitPromise: Promise<void> | null = null;

interface NodeBuiltinProcess {
  readonly getBuiltinModule?: (id: string) => unknown;
}

function loadDefaultResvgWasm(): Uint8Array {
  const proc = (globalThis as { readonly process?: NodeBuiltinProcess }).process;
  const getBuiltin = proc?.getBuiltinModule;
  if (typeof getBuiltin === 'function') {
    const mod = getBuiltin('node:module') as
      | { readonly createRequire?: (url: string) => { readonly resolve: (id: string) => string } }
      | undefined;
    const fs = getBuiltin('node:fs') as { readonly readFileSync?: (path: string) => Uint8Array } | undefined;
    if (mod?.createRequire && fs?.readFileSync) {
      const req = mod.createRequire(import.meta.url);
      const wasmPath = req.resolve('@resvg/resvg-wasm/index_bg.wasm');
      const buf = fs.readFileSync(wasmPath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  }
  throw new Error('resvg WASM module must be supplied via ensureOgPngWasmReady() on non-Node runtimes');
}

/**
 * Initializes the `@resvg/resvg-wasm` runtime once per isolate/process.
 * Cloudflare Worker hosts may pass a statically imported WASM module;
 * Node.js hosts automatically resolve `@resvg/resvg-wasm/index_bg.wasm`.
 */
export function ensureOgPngWasmReady(wasmInput?: InitInput): Promise<void> {
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      const input = wasmInput ?? loadDefaultResvgWasm();
      await initWasm(input);
    })().catch((err: unknown) => {
      wasmInitPromise = null;
      throw err;
    });
  }
  return wasmInitPromise;
}

/**
 * Rasterizes a 1200x630 Open Graph SVG string to PNG bytes using bundled
 * Newsreader and IBM Plex Mono Latin font subsets.
 */
export async function rasterizeOgSvgToPng(
  svg: string,
  options?: { readonly wasmInput?: InitInput }
): Promise<Uint8Array> {
  await ensureOgPngWasmReady(options?.wasmInput);
  const resvg = new Resvg(svg, {
    fitTo: {
      mode: 'width',
      value: KINLOOM_OG_DIMENSIONS.width,
    },
    font: {
      fontBuffers: getBundledOgFontBuffers(),
      defaultFontFamily: 'Newsreader',
      serifFamily: 'Newsreader',
      monospaceFamily: 'IBM Plex Mono',
    },
  });
  let rendered: ReturnType<typeof resvg.render> | null = null;
  try {
    rendered = resvg.render();
    const png = rendered.asPng();
    return new Uint8Array(png);
  } finally {
    rendered?.free();
    resvg.free();
  }
}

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
  readonly rasterize?: ((svg: string) => Promise<Uint8Array>) | undefined;
}

/**
 * Returns cached 1200x630 PNG bytes from R2 / MediaStore when present,
 * otherwise rasterizes the OG SVG, enforces the 300 KiB size budget, and caches the bytes.
 */
export async function renderAndCacheOgPng(params: RenderAndCacheOgPngParams): Promise<Uint8Array> {
  const {
    cacheKey,
    renderSvg,
    renderFallbackSvgWithoutPortrait,
    mediaStore,
    rasterize = rasterizeOgSvgToPng,
  } = params;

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
