import { KINLOOM_OG_DIMENSIONS } from '@kinloom/core';
import type { OgImageRasterizeOptions, OgImageRasterizer } from '../http/pluginLifecycle.js';

interface SharpPipeline {
  resize(width: number, height: number, options?: { fit?: 'fill' | 'cover' | 'contain' }): SharpPipeline;
  png(options?: { compressionLevel?: number }): SharpPipeline;
  toBuffer(): Promise<Uint8Array>;
}

type SharpFactory = (input: Uint8Array, options?: { density?: number }) => SharpPipeline;

const UTF8_ENCODER = new TextEncoder();

interface NodeProcessWithBuiltin {
  readonly versions?: { readonly node?: string };
  readonly getBuiltinModule?: (id: string) => unknown;
}

function loadSharpFactory(): SharpFactory {
  const proc = (globalThis as { readonly process?: NodeProcessWithBuiltin }).process;
  if (!proc?.versions?.node || typeof proc.getBuiltinModule !== 'function') {
    throw new Error('Sharp OG image rasterizer requires Node.js.');
  }
  const nodeModule = proc.getBuiltinModule('node:module') as
    | { createRequire: (url: string) => (id: string) => unknown }
    | undefined;
  if (!nodeModule || typeof nodeModule.createRequire !== 'function') {
    throw new Error('Unable to access node:module createRequire for sharp.');
  }
  const require = nodeModule.createRequire(import.meta.url);
  const mod = require('sharp') as { default?: SharpFactory } | SharpFactory;
  if (typeof mod === 'function') {
    return mod;
  }
  if (typeof mod.default === 'function') {
    return mod.default;
  }
  throw new Error('Unable to load sharp SVG rasterizer.');
}

/**
 * Node.js fallback SVG-to-PNG rasterizer powered by `sharp` for self-hosted and test runtimes.
 * Loads `sharp` lazily via `process.getBuiltinModule('node:module')` so Cloudflare Workers
 * and Miniflare bundles never encounter native addons or dynamic `import()` specifiers.
 */
export function createSharpOgImageRasterizer(): OgImageRasterizer {
  let cachedSharp: SharpFactory | null = null;

  return {
    async rasterizeSvgToPng(svg: string, options?: OgImageRasterizeOptions): Promise<Uint8Array> {
      if (!cachedSharp) {
        cachedSharp = loadSharpFactory();
      }
      const width = options?.width ?? KINLOOM_OG_DIMENSIONS.width;
      const height = options?.height ?? KINLOOM_OG_DIMENSIONS.height;
      const svgBytes = UTF8_ENCODER.encode(svg);
      const output = await cachedSharp(svgBytes, { density: 144 })
        .resize(width, height, { fit: 'fill' })
        .png({ compressionLevel: 9 })
        .toBuffer();
      return new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
    },
  };
}
