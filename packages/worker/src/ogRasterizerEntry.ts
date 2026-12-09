import type { OgImageRasterizer } from '@kinloom/core';
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
import { getBundledOgFontBuffers } from './adapters/ogFontData.js';
import {
  createResvgOgImageRasterizer,
  type ResvgOgImageRasterizerOptions,
} from './adapters/resvgOgRasterizer.js';

/**
 * Opt-in Cloudflare Workers OG image rasterizer wired with a static
 * `@resvg/resvg-wasm/index_bg.wasm` import and bundled Newsreader + IBM Plex Mono
 * font buffers so it works natively in `workerd` without `node:fs` or `nodejs_compat`.
 *
 * Import from `@kinloom/worker/og-rasterizer` only when dynamic raster OG cards
 * are enabled so Workers that do not need dynamic OG rasterization avoid the
 * ~2.4 MB WASM bundle and initialization overhead.
 */
export function createWorkersResvgOgImageRasterizer(
  options?: ResvgOgImageRasterizerOptions
): OgImageRasterizer {
  return createResvgOgImageRasterizer({
    wasmModule: options?.wasmModule ?? resvgWasm,
    fontBuffers: options?.fontBuffers ?? getBundledOgFontBuffers,
  });
}

export { getBundledOgFontBuffers } from './adapters/ogFontData.js';
export {
  createResvgOgImageRasterizer,
  type ResvgOgImageRasterizerOptions,
} from './adapters/resvgOgRasterizer.js';
