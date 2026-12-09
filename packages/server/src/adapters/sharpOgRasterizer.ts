import { KINLOOM_OG_DIMENSIONS, type OgImageRasterizer } from '@kinloom/core';

interface SharpLikeInstance {
  resize(width: number, height: number, options?: { fit?: 'contain' | 'cover' | 'fill' }): SharpLikeInstance;
  png(options?: { compressionLevel?: number }): SharpLikeInstance;
  toBuffer(): Promise<Uint8Array>;
}

type SharpFactory = (input: Uint8Array, options?: { density?: number }) => SharpLikeInstance;

interface NodeProcessWithBuiltin {
  getBuiltinModule?: (id: string) => unknown;
}

interface NodeModuleBuiltin {
  createRequire(url: string): (specifier: string) => unknown;
}

function loadSharpFactory(): SharpFactory {
  const proc = (globalThis as { process?: NodeProcessWithBuiltin }).process;
  const nodeModule = proc?.getBuiltinModule?.('node:module') as NodeModuleBuiltin | undefined;
  if (!nodeModule) {
    throw new Error('Sharp OG PNG rasterizer is only available in Node.js runtimes.');
  }
  const req = nodeModule.createRequire(import.meta.url);
  const loaded = req('sharp') as SharpFactory | { default?: SharpFactory };
  const factory = typeof loaded === 'function' ? loaded : loaded?.default;
  if (typeof factory !== 'function') {
    throw new Error('Failed to load sharp export for OG PNG rasterization.');
  }
  return factory;
}

/**
 * Node.js OgImageRasterizer adapter backed by sharp.
 * Lazily resolves sharp on first render so portable edge bundles never evaluate native modules.
 */
export function createSharpOgImageRasterizer(): OgImageRasterizer {
  let cachedFactory: SharpFactory | null = null;
  const encoder = new TextEncoder();

  return {
    adapterKind: 'sharp',
    async rasterizeSvgToPng(svg, options) {
      cachedFactory ??= loadSharpFactory();
      const sharp = cachedFactory;
      const width = options?.width ?? KINLOOM_OG_DIMENSIONS.width;
      const height = options?.height ?? KINLOOM_OG_DIMENSIONS.height;
      const input = encoder.encode(svg);
      const buffer = await sharp(input, { density: 72 })
        .resize(width, height, { fit: 'fill' })
        .png({ compressionLevel: 6 })
        .toBuffer();
      return new Uint8Array(buffer);
    },
  };
}
