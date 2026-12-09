import { KINLOOM_OG_DIMENSIONS, type OgImageRasterizer } from '@kinloom/core';
import { type InitInput, initWasm, Resvg } from '@resvg/resvg-wasm';
import { getBundledOgFontBuffers } from './resvgOgFonts.js';

export type ResvgWasmInput = InitInput;

export interface ResvgOgImageRasterizerOptions {
  /**
   * Pre-compiled `WebAssembly.Module` (Cloudflare Workers static `.wasm` import
   * or `env.OG_RESVG_WASM` binding) or raw WASM bytes. Required on Cloudflare Workers
   * when not using `@kinloom/worker/cloudflare-og-rasterizer`; optional on Node.js.
   */
  readonly wasmInput?: ResvgWasmInput | undefined;
}

interface NodeBuiltinProcess {
  readonly getBuiltinModule?: (id: string) => unknown;
}

let wasmInitPromise: Promise<void> | null = null;

/**
 * Returns true when running under Node.js with `process.getBuiltinModule` available
 * to resolve `@resvg/resvg-wasm/index_bg.wasm` from disk.
 */
export function canLoadDefaultNodeResvgWasm(): boolean {
  const proc = (globalThis as { readonly process?: NodeBuiltinProcess }).process;
  return typeof proc?.getBuiltinModule === 'function';
}

function tryLoadNodeResvgWasm(): Uint8Array | null {
  const proc = (globalThis as { readonly process?: NodeBuiltinProcess }).process;
  const getBuiltin = proc?.getBuiltinModule;
  if (typeof getBuiltin !== 'function') {
    return null;
  }
  const mod = getBuiltin('node:module') as
    | { readonly createRequire?: (url: string) => { readonly resolve: (id: string) => string } }
    | undefined;
  const fs = getBuiltin('node:fs') as { readonly readFileSync?: (path: string) => Uint8Array } | undefined;
  if (!mod?.createRequire || !fs?.readFileSync) {
    return null;
  }
  const req = mod.createRequire(import.meta.url);
  const wasmPath = req.resolve('@resvg/resvg-wasm/index_bg.wasm');
  const buf = fs.readFileSync(wasmPath);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Initializes the `@resvg/resvg-wasm` runtime once per isolate/process.
 * Accepts a pre-compiled `WebAssembly.Module` (Cloudflare Workers) or `Uint8Array`,
 * and automatically resolves `@resvg/resvg-wasm/index_bg.wasm` on Node.js hosts.
 */
export function ensureResvgOgWasmReady(wasmInput?: ResvgWasmInput): Promise<void> {
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      const input = wasmInput ?? tryLoadNodeResvgWasm();
      if (!input) {
        throw new Error(
          'Unable to load @resvg/resvg-wasm binary. Pass a pre-compiled WebAssembly.Module via createCloudflareWorker({ ogResvgWasm }), env.OG_RESVG_WASM, or @kinloom/worker/cloudflare-og-rasterizer.'
        );
      }
      await initWasm(input);
    })().catch((err: unknown) => {
      wasmInitPromise = null;
      throw err;
    });
  }
  return wasmInitPromise;
}

/**
 * Creates a `@resvg/resvg-wasm` implementation of the `OgImageRasterizer` port
 * with bundled Newsreader + IBM Plex Mono Latin font subsets for consistent
 * 1200x630 Paper & Ink OG PNG rendering on both Cloudflare Workers and Node.js.
 */
export function createResvgOgImageRasterizer(options?: ResvgOgImageRasterizerOptions): OgImageRasterizer {
  const wasmInput = options?.wasmInput;

  return {
    adapterKind: 'resvg-wasm',
    async rasterizeSvgToPng(svg: string): Promise<Uint8Array> {
      await ensureResvgOgWasmReady(wasmInput);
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
    },
  };
}
