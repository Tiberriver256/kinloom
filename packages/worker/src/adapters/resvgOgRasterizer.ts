import { KINLOOM_OG_DIMENSIONS, type OgImageRasterizer } from '@kinloom/core';
import { type InitInput, initWasm, Resvg } from '@resvg/resvg-wasm';

export interface ResvgOgImageRasterizerOptions {
  readonly wasmModule?: InitInput | (() => Promise<InitInput> | InitInput);
  readonly fontBuffers?: readonly Uint8Array[] | (() => Promise<readonly Uint8Array[]>);
}

const BUNDLED_FONT_FILES = [
  'newsreader-500.ttf',
  'newsreader-700.ttf',
  'ibm-plex-mono-500.ttf',
  'ibm-plex-mono-600.ttf',
] as const;

let wasmInitPromise: Promise<void> | null = null;
let defaultFontsPromise: Promise<readonly Uint8Array[]> | null = null;

interface NodeProcessWithBuiltin {
  getBuiltinModule?: (id: string) => unknown;
}

interface NodeFsBuiltin {
  readFileSync(path: string): Uint8Array;
}

interface NodeModuleBuiltin {
  createRequire(url: string): { resolve(specifier: string): string };
}

interface NodeUrlBuiltin {
  fileURLToPath(url: URL): string;
}

function getNodeBuiltin<T>(id: string): T | null {
  const proc = (globalThis as { process?: NodeProcessWithBuiltin }).process;
  const mod = proc?.getBuiltinModule?.(id);
  return (mod as T | undefined) ?? null;
}

async function loadDefaultWasmBytes(): Promise<Uint8Array> {
  const fsMod = getNodeBuiltin<NodeFsBuiltin>('node:fs');
  const moduleMod = getNodeBuiltin<NodeModuleBuiltin>('node:module');
  if (!fsMod || !moduleMod) {
    throw new Error(
      'Default @resvg/resvg-wasm binary requires an explicit wasmModule option in edge Worker runtimes.'
    );
  }
  const req = moduleMod.createRequire(import.meta.url);
  const wasmPath = req.resolve('@resvg/resvg-wasm/index_bg.wasm');
  return new Uint8Array(fsMod.readFileSync(wasmPath));
}

async function loadDefaultBundledFonts(): Promise<readonly Uint8Array[]> {
  try {
    const fsMod = getNodeBuiltin<NodeFsBuiltin>('node:fs');
    const urlMod = getNodeBuiltin<NodeUrlBuiltin>('node:url');
    if (!fsMod || !urlMod) {
      return [];
    }
    const fontBuffers: Uint8Array[] = [];
    for (const fileName of BUNDLED_FONT_FILES) {
      const url = new URL(`../../assets/fonts/${fileName}`, import.meta.url);
      fontBuffers.push(new Uint8Array(fsMod.readFileSync(urlMod.fileURLToPath(url))));
    }
    return fontBuffers;
  } catch {
    return [];
  }
}

async function ensureWasmInitialized(
  wasmModule?: ResvgOgImageRasterizerOptions['wasmModule']
): Promise<void> {
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      const input =
        typeof wasmModule === 'function'
          ? await wasmModule()
          : wasmModule !== undefined
            ? wasmModule
            : await loadDefaultWasmBytes();
      await initWasm(input);
    })().catch((err: unknown) => {
      wasmInitPromise = null;
      throw err;
    });
  }
  await wasmInitPromise;
}

async function resolveFontBuffers(
  fontBuffersOption?: ResvgOgImageRasterizerOptions['fontBuffers']
): Promise<readonly Uint8Array[]> {
  if (typeof fontBuffersOption === 'function') {
    return fontBuffersOption();
  }
  if (fontBuffersOption !== undefined) {
    return fontBuffersOption;
  }
  defaultFontsPromise ??= loadDefaultBundledFonts();
  return defaultFontsPromise;
}

/**
 * Cloudflare Workers / WASM OgImageRasterizer adapter backed by @resvg/resvg-wasm
 * with lazily initialized WASM and bundled Newsreader + IBM Plex Mono font subsets.
 */
export function createResvgOgImageRasterizer(options?: ResvgOgImageRasterizerOptions): OgImageRasterizer {
  return {
    adapterKind: 'resvg-wasm',
    async rasterizeSvgToPng(svg, renderOptions) {
      await ensureWasmInitialized(options?.wasmModule);
      const fontBuffers = await resolveFontBuffers(options?.fontBuffers);
      const targetWidth = renderOptions?.width ?? KINLOOM_OG_DIMENSIONS.width;
      const resvg = new Resvg(svg, {
        fitTo: {
          mode: 'width',
          value: targetWidth,
        },
        font: {
          fontBuffers: [...fontBuffers],
          defaultFontFamily: 'Newsreader',
          serifFamily: 'Newsreader',
          monospaceFamily: 'IBM Plex Mono',
        },
      });
      try {
        const rendered = resvg.render();
        try {
          return new Uint8Array(rendered.asPng());
        } finally {
          rendered.free();
        }
      } finally {
        resvg.free();
      }
    },
  };
}
