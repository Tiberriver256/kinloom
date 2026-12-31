import { KINLOOM_OG_DIMENSIONS } from '@kinloom/core';
import type { OgImageRasterizeOptions, OgImageRasterizer } from '@kinloom/server';
import { type InitInput, initWasm, Resvg } from '@resvg/resvg-wasm';
import { getBundledOgFontBuffers } from './ogFontData.js';

export interface ResvgOgImageRasterizerOptions {
  /**
   * Optional pre-compiled `WebAssembly.Module`, WASM bytes, or async loader.
   * When omitted in Node.js runtimes, the adapter resolves `@resvg/resvg-wasm/index_bg.wasm`
   * from `node_modules` automatically.
   */
  readonly wasmModule?: InitInput | (() => Promise<InitInput>) | undefined;
  readonly fontBuffers?: readonly Uint8Array[] | undefined;
}

let wasmInitialized = false;

interface NodeProcessWithBuiltin {
  readonly versions?: { readonly node?: string };
  readonly getBuiltinModule?: (id: string) => unknown;
}

async function loadDefaultResvgWasmInput(): Promise<InitInput> {
  const proc = (globalThis as { readonly process?: NodeProcessWithBuiltin }).process;
  if (proc?.versions?.node && typeof proc.getBuiltinModule === 'function') {
    const nodeModule = proc.getBuiltinModule('node:module') as
      | { createRequire: (url: string) => { resolve: (id: string) => string } }
      | undefined;
    const nodeFs = proc.getBuiltinModule('node:fs') as
      | { readFileSync: (path: string) => Uint8Array }
      | undefined;
    if (nodeModule && nodeFs) {
      const require = nodeModule.createRequire(import.meta.url);
      const wasmPath = require.resolve('@resvg/resvg-wasm/index_bg.wasm');
      const bytes = nodeFs.readFileSync(wasmPath);
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
  }

  throw new Error(
    'Resvg WASM module must be provided via wasmModule option when running outside Node.js (import createResvgOgImageRasterizer from "@kinloom/worker/og-resvg" on Cloudflare Workers).'
  );
}

async function ensureResvgWasmInitialized(
  wasmModule?: InitInput | (() => Promise<InitInput>)
): Promise<void> {
  if (wasmInitialized) {
    return;
  }
  const input =
    typeof wasmModule === 'function'
      ? await wasmModule()
      : wasmModule !== undefined
        ? wasmModule
        : await loadDefaultResvgWasmInput();
  if (wasmInitialized) {
    return;
  }
  try {
    await initWasm(input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('Already initialized')) {
      throw error;
    }
  }
  wasmInitialized = true;
}

const SVG_TEXT_TAG_RE = /<text/i;

/**
 * Cloudflare Workers-compatible on-demand SVG-to-PNG rasterizer powered by `@resvg/resvg-wasm`
 * with bundled subsetted Newsreader and IBM Plex Mono TrueType fonts.
 */
export function createResvgOgImageRasterizer(options?: ResvgOgImageRasterizerOptions): OgImageRasterizer {
  return {
    async rasterizeSvgToPng(svg: string, renderOptions?: OgImageRasterizeOptions): Promise<Uint8Array> {
      await ensureResvgWasmInitialized(options?.wasmModule);
      const width = renderOptions?.width ?? KINLOOM_OG_DIMENSIONS.width;
      const hasText = SVG_TEXT_TAG_RE.test(svg);
      const fonts = hasText ? (options?.fontBuffers ?? getBundledOgFontBuffers()) : undefined;
      const resvg = new Resvg(svg, {
        fitTo: {
          mode: 'width',
          value: width,
        },
        ...(fonts
          ? {
              font: {
                fontBuffers: [...fonts],
                defaultFontFamily: 'Newsreader',
                serifFamily: 'Newsreader',
                monospaceFamily: 'IBM Plex Mono SemiBold',
              },
            }
          : {}),
      });
      try {
        const rendered = resvg.render();
        try {
          const png = rendered.asPng();
          return new Uint8Array(png);
        } finally {
          rendered.free();
        }
      } finally {
        resvg.free();
      }
    },
  };
}
