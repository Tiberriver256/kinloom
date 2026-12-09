import type { OgImageRasterizer } from '@kinloom/core';
import resvgWasmModule from '@resvg/resvg-wasm/index_bg.wasm';
import { createResvgOgImageRasterizer } from './resvgOgImageRasterizer.js';

/**
 * Cloudflare Workers adapter that statically imports `@resvg/resvg-wasm/index_bg.wasm`
 * so Wrangler compiles and bundles it as a `WebAssembly.Module` without dynamic Wasm codegen.
 */
export function createCloudflareResvgOgImageRasterizer(): OgImageRasterizer {
  return createResvgOgImageRasterizer({ wasmInput: resvgWasmModule });
}
