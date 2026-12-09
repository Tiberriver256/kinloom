import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseKinloomConfig, type RawPerson, renderOgCardSvg } from '@kinloom/core';
import { handleDynamicOgRequest } from '@kinloom/server';
import { Miniflare } from 'miniflare';
import { describe, expect, it, vi } from 'vitest';
import { getBundledOgFontBuffers } from './adapters/ogFontData.js';
import { createResvgOgImageRasterizer } from './adapters/resvgOgRasterizer.js';

function makeSiteConfig() {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
    theme: { accent: '#2F5245' },
    brand: {
      dynamicOg: true,
    },
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });
}

describe('worker dynamic OG SVG handler', () => {
  const deceased: RawPerson = {
    id: 'per_arthur_alder',
    slug: 'arthur-alder',
    full_name: 'Arthur Alder',
    given_name: 'Arthur',
    surname: 'Alder',
    alt_names: [],
    sex: 'M',
    birth_edtf: '1842',
    death_edtf: '1918',
    is_living: false,
    lineage_group: 'ancestor',
    branch: 'alder',
    has_primary_source: true,
    portrait_url: null,
    thumb_url: null,
  };

  const living: RawPerson = {
    id: 'per_jordan_alder',
    slug: 'jordan-alder',
    full_name: 'Jordan Alder',
    given_name: 'Jordan',
    surname: 'Alder',
    alt_names: [],
    sex: 'U',
    birth_edtf: '1990-06-15',
    death_edtf: '',
    is_living: true,
    lineage_group: 'descendant',
    branch: 'alder',
    has_primary_source: false,
    portrait_url: null,
    thumb_url: null,
  };

  const mockRepo = {
    async getEntity(_type: string, id: string) {
      if (id === deceased.id) {
        return { data: deceased, deleted_at: null } as never;
      }
      if (id === living.id) {
        return { data: living, deleted_at: null } as never;
      }
      return null;
    },
  };

  it('renders site OG SVG for /og/site.svg', async () => {
    const res = await handleDynamicOgRequest({
      pathname: '/og/site.svg',
      headOnly: false,
      isSecure: true,
      siteConfig: makeSiteConfig(),
      repository: mockRepo,
    });
    expect(res).not.toBeNull();
    expect(res?.status).toBe(200);
    expect(res?.headers.get('content-type')).toContain('image/svg+xml');
    const body = await res?.text();
    expect(body).toContain('Alder Family Archive');
    expect(body).toContain('viewBox="0 0 1200 630"');
  });

  it('renders deceased ancestor card for /og/person/:id.svg in public mode', async () => {
    const res = await handleDynamicOgRequest({
      pathname: '/og/person/per_arthur_alder.svg',
      headOnly: false,
      isSecure: true,
      siteConfig: makeSiteConfig(),
      repository: mockRepo,
      mode: 'public',
    });
    expect(res?.status).toBe(200);
    expect(res?.headers.get('cache-control')).toBe('public, max-age=3600');
    const body = await res?.text();
    expect(body).toContain('Arthur Alder');
    expect(body).toContain('1842–1918');
  });

  it('strictly redacts living person OG card and falls back to generic site card in public mode', async () => {
    const res = await handleDynamicOgRequest({
      pathname: '/og/person/per_jordan_alder.svg',
      headOnly: false,
      isSecure: true,
      siteConfig: makeSiteConfig(),
      repository: mockRepo,
      mode: 'public',
    });
    expect(res?.status).toBe(200);
    expect(res?.headers.get('cache-control')).toBe('public, max-age=3600');
    const body = await res?.text();
    expect(body).toContain('Alder Family Archive');
    expect(body).not.toContain('Jordan');
    expect(body).not.toContain('1990');
  });

  it('rasterizes private invite OG SVG to a valid 1200x630 PNG with bundled Newsreader and IBM Plex Mono fonts via @resvg/resvg-wasm', async () => {
    const rasterizer = createResvgOgImageRasterizer();
    const svg = renderOgCardSvg({
      kicker: 'Stout Family Archive',
      title: 'Arthur Stout',
      subtitle: '1878–1949',
      metadataLine: 'Shared by Father-in-Law · Private Invite',
      footerCredit: 'Built with Kinloom',
      privateInvite: true,
    });
    const png = await rasterizer.rasterizeSvgToPng(svg, { width: 1200, height: 630 });
    expect(png.byteLength).toBeGreaterThan(5000);
    // Verify PNG signature and 1200x630 IHDR dimensions
    expect(png.slice(0, 8)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    expect(view.getUint32(16, false)).toBe(1200);
    expect(view.getUint32(20, false)).toBe(630);

    // Exercise explicit fontBuffers array, async fontBuffers loader, and default width fallback
    const pngWithArray = await createResvgOgImageRasterizer({ fontBuffers: [] }).rasterizeSvgToPng(svg);
    expect(pngWithArray.byteLength).toBeGreaterThan(1000);
    const pngWithLoader = await createResvgOgImageRasterizer({
      fontBuffers: async () => [],
    }).rasterizeSvgToPng(svg);
    expect(pngWithLoader.byteLength).toBeGreaterThan(1000);
  });

  it('decodes and caches bundled Newsreader and IBM Plex Mono TTF fonts without node:fs', () => {
    const fontsA = getBundledOgFontBuffers();
    const fontsB = getBundledOgFontBuffers();
    expect(fontsA).toBe(fontsB);
    expect(fontsA).toHaveLength(4);
    for (const buf of fontsA) {
      expect(buf.byteLength).toBeGreaterThan(50_000);
      // TrueType sfnt version 0x00010000
      expect(Array.from(buf.slice(0, 4))).toEqual([0x00, 0x01, 0x00, 0x00]);
    }
  });

  it('keeps @resvg/resvg-wasm out of default worker entrypoint and rasterizes inside real Miniflare workerd via opt-in subpath', async () => {
    const workerIndexSource = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(workerIndexSource).not.toContain('@resvg/resvg-wasm');
    expect(workerIndexSource).not.toContain('resvgOgRasterizer');

    const req = createRequire(import.meta.url);
    const wasmPath = req.resolve('@resvg/resvg-wasm/index_bg.wasm');
    const wasmBytes = readFileSync(wasmPath);

    // Build an isolated bundle of the opt-in @kinloom/worker/og-rasterizer subpath with esbuild
    // (keeping @resvg/resvg-wasm/index_bg.wasm as an external CompiledWasm module just like Wrangler)
    const esbuild = req('esbuild') as typeof import('esbuild');
    const built = await esbuild.build({
      stdin: {
        contents: `
          import { renderOgCardSvg } from '@kinloom/core';
          import { createWorkersResvgOgImageRasterizer } from './ogRasterizerEntry.ts';
          const rasterizer = createWorkersResvgOgImageRasterizer();
          export default {
            async fetch() {
              const svg = renderOgCardSvg({
                kicker: 'Stout Family Archive',
                title: 'Arthur Stout',
                subtitle: '1878–1949',
                metadataLine: 'Shared by Archivist · Private Invite',
                footerCredit: 'Built with Kinloom',
                privateInvite: true,
              });
              const png = await rasterizer.rasterizeSvgToPng(svg, { width: 1200, height: 630 });
              return new Response(png, { headers: { 'content-type': 'image/png' } });
            },
          };
        `,
        resolveDir: new URL('.', import.meta.url).pathname,
        loader: 'ts',
      },
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      mainFields: ['module', 'main'],
      conditions: ['workerd', 'worker', 'browser', 'import'],
      external: ['@resvg/resvg-wasm/index_bg.wasm'],
      write: false,
    });
    const workerCode = built.outputFiles[0]?.text ?? '';
    expect(workerCode.length).toBeGreaterThan(0);

    const mf = new Miniflare({
      compatibilityDate: '2026-03-24',
      modules: [
        {
          type: 'ESModule',
          path: 'index.mjs',
          contents: workerCode.replaceAll('@resvg/resvg-wasm/index_bg.wasm', './resvg.wasm'),
        },
        {
          type: 'CompiledWasm',
          path: 'resvg.wasm',
          contents: wasmBytes,
        },
      ],
    });
    try {
      const res = await mf.dispatchFetch('https://archive.example/test');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      const png = new Uint8Array(await res.arrayBuffer());
      // Must be substantially larger than a blank/fontless render (> 15 KB with Newsreader + IBM Plex Mono)
      expect(png.byteLength).toBeGreaterThan(15_000);
      expect(png.slice(0, 8)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
      expect(view.getUint32(16, false)).toBe(1200);
      expect(view.getUint32(20, false)).toBe(630);
    } finally {
      await mf.dispose();
    }
  });

  it('returns generic site card without querying repository in private mode', async () => {
    const getEntity = vi.fn(mockRepo.getEntity);
    const res = await handleDynamicOgRequest({
      pathname: '/og/person/per_arthur_alder.svg',
      headOnly: false,
      isSecure: true,
      siteConfig: makeSiteConfig(),
      repository: { getEntity },
      mode: 'private',
    });
    expect(res?.status).toBe(200);
    expect(res?.headers.get('cache-control')).toBe('private, no-store');
    expect(getEntity).not.toHaveBeenCalled();
    const body = await res?.text();
    expect(body).toContain('Alder Family Archive');
    expect(body).not.toContain('Arthur Alder');
    expect(body).not.toContain('1842');
    expect(body).not.toContain('1918');
  });

  it('fails closed to private mode when mode is omitted', async () => {
    const getEntity = vi.fn(mockRepo.getEntity);
    const res = await handleDynamicOgRequest({
      pathname: '/og/person/per_arthur_alder.svg',
      headOnly: false,
      isSecure: true,
      siteConfig: makeSiteConfig(),
      repository: { getEntity },
    });
    expect(res?.status).toBe(200);
    expect(res?.headers.get('cache-control')).toBe('private, no-store');
    expect(getEntity).not.toHaveBeenCalled();
    const body = await res?.text();
    expect(body).toContain('Alder Family Archive');
    expect(body).not.toContain('Arthur Alder');
    expect(body).not.toContain('1842');
    expect(body).not.toContain('1918');
  });
});
