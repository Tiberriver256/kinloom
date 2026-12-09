import type { OgImageRasterizer } from '@kinloom/server';
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
import {
  createResvgOgImageRasterizer as createBaseResvgOgImageRasterizer,
  type ResvgOgImageRasterizerOptions,
} from './adapters/resvgOgRasterizer.js';

export type { ResvgOgImageRasterizerOptions };

/**
 * Cloudflare Workers-ready on-demand SVG-to-PNG rasterizer backed by `@resvg/resvg-wasm`
 * with a static `WebAssembly.Module` import (`@resvg/resvg-wasm/index_bg.wasm`) and bundled
 * subsetted Newsreader and IBM Plex Mono TrueType fonts.
 *
 * Opt into this subpath export (`@kinloom/worker/og-resvg`) and pass it to
 * `createCloudflareWorker({ ogImageRasterizer: createResvgOgImageRasterizer() })`
 * when enabling `brand.dynamicOg: true` so archives without dynamic OG cards avoid
 * bundling the ~2.4 MB WASM binary and embedded fonts.
 */
export function createResvgOgImageRasterizer(options?: ResvgOgImageRasterizerOptions): OgImageRasterizer {
  return createBaseResvgOgImageRasterizer({
    ...options,
    wasmModule: options?.wasmModule ?? resvgWasm,
  });
}
