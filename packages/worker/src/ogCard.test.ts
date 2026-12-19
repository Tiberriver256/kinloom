import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KINLOOM_PODCAST_ARTWORK_SIZE,
  parseKinloomConfig,
  type RawPerson,
  renderOgCardSvg,
  renderPodcastArtworkSvg,
} from '@kinloom/core';
import { handleDynamicOgRequest, signOgPreviewKey } from '@kinloom/server';
import { build as esbuildBuild } from 'esbuild';
import type { Miniflare } from 'miniflare';
import { describe, expect, it, vi } from 'vitest';
import { createCloudflareOgImageCache } from './adapters/cloudflareOgCache.js';
import { createResvgOgImageRasterizer } from './adapters/resvgOgRasterizer.js';
import { createMiniflareWorker } from './testing/createMiniflareWorker.js';
import type { D1Database, R2Bucket, R2ObjectBody } from './types.js';

const THIS_DIR = fileURLToPath(new URL('.', import.meta.url));
const WORKER_PKG_DIR = resolve(THIS_DIR, '..');
const nodeRequire = createRequire(import.meta.url);

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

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

describe('worker dynamic OG WASM PNG rasterizer and cache', () => {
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
    async getHeadRevisionId() {
      return 7 as never;
    },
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

  it('rasterizes 1200x630 PNG with bundled Newsreader and IBM Plex Mono fonts via @resvg/resvg-wasm', async () => {
    const rasterizer = createResvgOgImageRasterizer();
    const svg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE',
      title: 'Arthur Alder',
      subtitle: '1842–1918',
      metadataLine: 'BUILT WITH KINLOOM',
      footerCredit: 'Built with Kinloom',
      accent: '#2F5245',
    });

    const png = await rasterizer.rasterizeSvgToPng(svg, { width: 1200, height: 630 });
    expect(PNG_MAGIC.every((b, idx) => png[idx] === b)).toBe(true);
    expect(readPngDimensions(png)).toEqual({ width: 1200, height: 630 });
    expect(png.byteLength).toBeGreaterThan(5_000);
  });

  it('rasterizes 1400x1400 podcast cover artwork PNG via @resvg/resvg-wasm', async () => {
    const rasterizer = createResvgOgImageRasterizer();
    const svg = renderPodcastArtworkSvg({
      title: 'Alder Family Archive',
      subtitle: 'Narratives, oral histories, and documentaries',
      accent: '#2F5245',
    });

    const png = await rasterizer.rasterizeSvgToPng(svg, {
      width: KINLOOM_PODCAST_ARTWORK_SIZE,
      height: KINLOOM_PODCAST_ARTWORK_SIZE,
    });
    expect(PNG_MAGIC.every((b, idx) => png[idx] === b)).toBe(true);
    expect(readPngDimensions(png)).toEqual({ width: 1400, height: 1400 });
    expect(png.byteLength).toBeGreaterThan(10_000);
  });

  it('serves /og/site.png, /og/person/:id.png, and caches public PNGs without re-running WASM', async () => {
    const baseRasterizer = createResvgOgImageRasterizer();
    const rasterizeSpy = vi.fn((svg: string, opts?: { width?: number; height?: number }) =>
      baseRasterizer.rasterizeSvgToPng(svg, opts)
    );
    const edgeStore = new Map<string, Response>();
    const r2Store = new Map<string, Uint8Array>();

    const mockBucket = {
      async head() {
        return null;
      },
      async get(key: string) {
        const bytes = r2Store.get(key);
        if (!bytes) {
          return null;
        }
        return {
          key,
          size: bytes.byteLength,
          etag: '"r2"',
          uploaded: new Date(),
          body: new ReadableStream(),
          bodyUsed: false,
          async arrayBuffer() {
            return new Uint8Array(bytes).buffer;
          },
          async text() {
            return '';
          },
        } as R2ObjectBody;
      },
      async put(key: string, value: ArrayBuffer) {
        r2Store.set(key, new Uint8Array(value));
        return null;
      },
      async delete() {},
    } as unknown as R2Bucket;

    const ogCache = createCloudflareOgImageCache({
      bucket: mockBucket,
      edgeCache: {
        async match(req) {
          const stored = edgeStore.get(req.url);
          return stored ? stored.clone() : undefined;
        },
        async put(req, res) {
          edgeStore.set(req.url, res.clone());
        },
      },
    });

    const siteRes = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig: makeSiteConfig(),
      repository: mockRepo,
      ogImageRasterizer: { rasterizeSvgToPng: rasterizeSpy },
      ogImageCache: ogCache,
    });
    expect(siteRes?.status).toBe(200);
    expect(siteRes?.headers.get('content-type')).toBe('image/png');
    expect(siteRes?.headers.get('x-kinloom-og-cache')).toBe('miss');
    const siteBytes = new Uint8Array(await siteRes!.arrayBuffer());
    expect(readPngDimensions(siteBytes)).toEqual({ width: 1200, height: 630 });
    expect(rasterizeSpy).toHaveBeenCalledTimes(1);

    // Second request hits edge cache without calling WASM rasterizer again
    const cachedSiteRes = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig: makeSiteConfig(),
      repository: mockRepo,
      ogImageRasterizer: { rasterizeSvgToPng: rasterizeSpy },
      ogImageCache: ogCache,
    });
    expect(cachedSiteRes?.status).toBe(200);
    expect(cachedSiteRes?.headers.get('x-kinloom-og-cache')).toBe('hit');
    expect(rasterizeSpy).toHaveBeenCalledTimes(1);

    // Clearing edge cache still hits R2 tier without calling WASM rasterizer
    edgeStore.clear();
    const r2HitRes = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig: makeSiteConfig(),
      repository: mockRepo,
      ogImageRasterizer: { rasterizeSvgToPng: rasterizeSpy },
      ogImageCache: ogCache,
    });
    expect(r2HitRes?.status).toBe(200);
    expect(r2HitRes?.headers.get('x-kinloom-og-cache')).toBe('hit');
    expect(rasterizeSpy).toHaveBeenCalledTimes(1);

    // Private mode blocks unauthenticated deceased person card with 403
    const privateBlocked = await handleDynamicOgRequest({
      pathname: `/og/person/${deceased.id}.png`,
      headOnly: false,
      isSecure: true,
      mode: 'private',
      siteConfig: makeSiteConfig(),
      repository: mockRepo,
      ogImageRasterizer: { rasterizeSvgToPng: rasterizeSpy },
      ogImageCache: ogCache,
    });
    expect(privateBlocked?.status).toBe(403);
    expect(privateBlocked?.headers.get('cache-control')).toBe('private, no-store');
  });

  it('covers CloudflareOgImageCache error fallthrough, waitUntil, empty buffers, and no-backend branches', async () => {
    // No edgeCache and no bucket -> get returns null, put is a no-op
    const noopCache = createCloudflareOgImageCache({ edgeCache: null });
    expect(await noopCache.get('/leading-slash-key')).toBeNull();
    await expect(noopCache.put('/leading-slash-key', new Uint8Array([1, 2, 3]))).resolves.toBeUndefined();

    // Default edgeCache resolution (when edgeCache option is omitted)
    const defaultEdgeCache = createCloudflareOgImageCache();
    expect(await defaultEdgeCache.get('miss-key')).toBeNull();

    // Throwing edgeCache & throwing R2 bucket gracefully fall through
    const waitUntilCalls: Promise<unknown>[] = [];
    const failingBucket = {
      async head() {
        return null;
      },
      async get() {
        throw new Error('R2 read failure');
      },
      async put() {
        throw new Error('R2 write failure');
      },
      async delete() {},
    } as unknown as R2Bucket;

    const resilientCache = createCloudflareOgImageCache({
      bucket: failingBucket,
      edgeCache: {
        async match() {
          throw new Error('Cache API read failure');
        },
        async put() {
          throw new Error('Cache API write failure');
        },
      },
    });

    expect(await resilientCache.get('og/error-key')).toBeNull();
    await resilientCache.put('og/error-key', new Uint8Array([0x89, 0x50]), {
      waitUntil(promise) {
        waitUntilCalls.push(promise);
      },
    });
    expect(waitUntilCalls).toHaveLength(1);
    await expect(waitUntilCalls[0]).resolves.toBeDefined();

    // Empty R2 body and non-ok edge cache response return null
    const emptyBucket = {
      async head() {
        return null;
      },
      async get(key: string) {
        return {
          key,
          size: 0,
          etag: '"empty"',
          uploaded: new Date(),
          body: new ReadableStream(),
          bodyUsed: false,
          async arrayBuffer() {
            return new ArrayBuffer(0);
          },
          async text() {
            return '';
          },
        } as R2ObjectBody;
      },
      async put() {
        return null;
      },
      async delete() {},
    } as unknown as R2Bucket;

    const emptyCache = createCloudflareOgImageCache({
      bucket: emptyBucket,
      edgeCache: {
        async match() {
          return new Response(new Uint8Array(0), { status: 200 });
        },
        async put() {},
      },
    });
    expect(await emptyCache.get('og/empty')).toBeNull();

    // Exercise globalThis.caches.default resolution branches (valid, incomplete, null default)
    const originalCaches = Reflect.get(globalThis, 'caches') as unknown;
    try {
      const globalStore = new Map<string, Response>();
      Object.defineProperty(globalThis, 'caches', {
        configurable: true,
        writable: true,
        value: {
          default: {
            async match(req: Request) {
              return globalStore.get(req.url)?.clone();
            },
            async put(req: Request, res: Response) {
              globalStore.set(req.url, res.clone());
            },
          },
        },
      });
      const fromGlobal = createCloudflareOgImageCache();
      await fromGlobal.put('og/global-hit', new Uint8Array(PNG_MAGIC));
      expect(await fromGlobal.get('og/global-hit')).toEqual(new Uint8Array(PNG_MAGIC));

      Object.defineProperty(globalThis, 'caches', {
        configurable: true,
        writable: true,
        value: { default: {} },
      });
      expect(await createCloudflareOgImageCache().get('og/invalid-default')).toBeNull();

      Object.defineProperty(globalThis, 'caches', {
        configurable: true,
        writable: true,
        value: { default: null },
      });
      expect(await createCloudflareOgImageCache().get('og/null-default')).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'caches', {
        configurable: true,
        writable: true,
        value: originalCaches,
      });
    }

    // Exercise default width in createResvgOgImageRasterizer (renderOptions omitted)
    const defaultWidthRasterizer = createResvgOgImageRasterizer();
    const defaultPng = await defaultWidthRasterizer.rasterizeSvgToPng(
      renderOgCardSvg({
        title: 'Default Width',
        subtitle: 'Site Card',
        metadataLine: 'BUILT WITH KINLOOM',
      })
    );
    expect(readPngDimensions(defaultPng)).toEqual({ width: 1200, height: 630 });
    // Returned Uint8Array must be an independent owned copy, not a view over WASM linear memory
    expect(defaultPng.byteOffset).toBe(0);
    expect(defaultPng.buffer.byteLength).toBe(defaultPng.byteLength);
  });

  it('registers R2-hit edge cache backfill with waitUntil when provided and awaits cleanly otherwise', async () => {
    const r2Bytes = new Uint8Array(PNG_MAGIC);
    const mockBucket = {
      async head() {
        return null;
      },
      async get(key: string) {
        return {
          key,
          size: r2Bytes.byteLength,
          etag: '"r2-hit"',
          uploaded: new Date(),
          body: new ReadableStream(),
          bodyUsed: false,
          async arrayBuffer() {
            return r2Bytes.buffer.slice(0);
          },
          async text() {
            return '';
          },
        } as R2ObjectBody;
      },
      async put() {
        return null;
      },
      async delete() {},
    } as unknown as R2Bucket;

    let backfillSettled = false;
    let resolveBackfill!: () => void;
    const deferredBackfill = new Promise<void>((resolve) => {
      resolveBackfill = () => {
        backfillSettled = true;
        resolve();
      };
    });

    const cacheWithWaitUntil = createCloudflareOgImageCache({
      bucket: mockBucket,
      edgeCache: {
        async match() {
          return undefined;
        },
        async put() {
          await deferredBackfill;
        },
      },
    });

    const scheduledPromises: Promise<unknown>[] = [];
    const hitBytes = await cacheWithWaitUntil.get('og/v1/site/r1.png', {
      waitUntil(promise) {
        scheduledPromises.push(promise);
      },
    });
    expect(hitBytes).toEqual(r2Bytes);
    expect(scheduledPromises).toHaveLength(1);
    expect(backfillSettled).toBe(false);
    resolveBackfill();
    await scheduledPromises[0];
    expect(backfillSettled).toBe(true);

    // Without waitUntil, get() awaits edge backfill before returning
    let awaitedPutFinished = false;
    const cacheWithoutWaitUntil = createCloudflareOgImageCache({
      bucket: mockBucket,
      edgeCache: {
        async match() {
          return undefined;
        },
        async put() {
          await Promise.resolve();
          awaitedPutFinished = true;
        },
      },
    });
    const hitWithoutWaitUntil = await cacheWithoutWaitUntil.get('og/v1/site/r1.png');
    expect(hitWithoutWaitUntil).toEqual(r2Bytes);
    expect(awaitedPutFinished).toBe(true);
  });

  it('stores bundled OG fonts in alphanumeric-only hex encoding without / or + word-boundary delimiters', async () => {
    const { readFileSync } = await import('node:fs');
    const { getBundledOgFontBuffers } = await import('./adapters/ogFontData.js');
    const sourceText = readFileSync(resolve(WORKER_PKG_DIR, 'src/adapters/ogFontData.ts'), 'utf8');
    const hexLiterals = [...sourceText.matchAll(/'([0-9a-f]{1000,})'/g)];
    expect(hexLiterals).toHaveLength(3);
    for (const match of hexLiterals) {
      expect(match[1]).not.toMatch(/[^0-9a-f]/);
    }
    const buffers = getBundledOgFontBuffers();
    expect(buffers).toHaveLength(3);
    for (const buf of buffers) {
      // Standard TrueType sfnt version 0x00010000
      expect(Array.from(buf.slice(0, 4))).toEqual([0x00, 0x01, 0x00, 0x00]);
    }
  });

  it('normalizes r2Prefix, cacheOrigin, and cacheKey in linear time without ReDoS', async () => {
    const seenR2Keys: string[] = [];
    const seenEdgeUrls: string[] = [];
    const mockBucket = {
      async head() {
        return null;
      },
      async get(key: string) {
        seenR2Keys.push(key);
        return null;
      },
      async put(key: string) {
        seenR2Keys.push(key);
        return null;
      },
      async delete() {},
    } as unknown as R2Bucket;

    const t0 = performance.now();
    const adversarialCache = createCloudflareOgImageCache({
      bucket: mockBucket,
      r2Prefix: `${'/'.repeat(40_000)}prefix///`,
      cacheOrigin: `https://og-cache.example.test/${'/'.repeat(40_000)}`,
      edgeCache: {
        async match(req) {
          seenEdgeUrls.push(req.url);
          return undefined;
        },
        async put() {},
      },
    });
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(500);

    await adversarialCache.get('///og/site.png');
    expect(seenEdgeUrls[0]).toBe('https://og-cache.example.test/og/site.png');
    expect(seenR2Keys[0]).toBe(`${'/'.repeat(40_000)}prefix/og/site.png`);
  });

  it('rasterizes /og/site.png and /og/person/:id.png end-to-end inside real Miniflare workerd via static WASM import without Node fs fallback', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'kinloom-og-wasm-mf-'));
    let mf: Miniflare | null = null;
    try {
      const wasmSrcPath = nodeRequire.resolve('@resvg/resvg-wasm/index_bg.wasm');
      const wasmFilename = 'resvg_index_bg.wasm';
      copyFileSync(wasmSrcPath, join(tmpDir, wasmFilename));

      const workerEntryPath = join(tmpDir, 'worker-entry.mjs');
      const workerBundlePath = join(tmpDir, 'worker-bundle.mjs');
      const coreDistEntry = resolve(WORKER_PKG_DIR, '../core/dist/index.js');
      const workerDistEntry = resolve(WORKER_PKG_DIR, 'dist/index.js');
      const workerOgResvgEntry = resolve(WORKER_PKG_DIR, 'dist/ogResvgEntry.js');

      writeFileSync(
        workerEntryPath,
        [
          `import { parseKinloomConfig } from ${JSON.stringify(coreDistEntry)};`,
          `import { createCloudflareWorker } from ${JSON.stringify(workerDistEntry)};`,
          `import { createResvgOgImageRasterizer } from ${JSON.stringify(workerOgResvgEntry)};`,
          `const siteConfig = parseKinloomConfig({`,
          `  schemaVersion: 1,`,
          `  site: {`,
          `    title: 'Alder Family Archive',`,
          `    familyName: 'Alder',`,
          `    gedcomSourceName: 'ALDER_ARCHIVE',`,
          `    footerCredit: 'Built with Kinloom',`,
          `  },`,
          `  theme: { accent: '#2F5245' },`,
          `  brand: { dynamicOg: true },`,
          `  privacy: { livingCutoffYears: 101, referenceYear: 2026 },`,
          `});`,
          `export default createCloudflareWorker({`,
          `  siteConfig,`,
          `  autoBootstrapD1: true,`,
          `  ogImageRasterizer: createResvgOgImageRasterizer(),`,
          `});`,
        ].join('\n'),
        'utf8'
      );

      await esbuildBuild({
        entryPoints: [workerEntryPath],
        outfile: workerBundlePath,
        bundle: true,
        format: 'esm',
        platform: 'neutral',
        mainFields: ['module', 'main'],
        conditions: ['worker', 'browser', 'import'],
        target: 'es2022',
        treeShaking: true,
        minifySyntax: true,
        minifyWhitespace: true,
        external: ['cloudflare:*', 'node:*'],
        plugins: [
          {
            name: 'cloudflare-compiled-wasm',
            setup(build) {
              build.onResolve({ filter: /\.wasm$/ }, () => ({
                path: `./${wasmFilename}`,
                external: true,
              }));
            },
          },
        ],
        logLevel: 'silent',
      });

      // Boot inside real Miniflare workerd with NO nodejs_compat (no node:fs / node:module fallback).
      mf = createMiniflareWorker({
        name: 'og-wasm-e2e',
        compatibilityDate: '2026-03-24',
        mainModule: 'worker-bundle.mjs',
        script: readFileSync(workerBundlePath, 'utf8'),
        extraModules: {
          [wasmFilename]: {
            type: 'wasm',
            contents: new Uint8Array(readFileSync(join(tmpDir, wasmFilename))),
          },
        },
        d1Databases: { DB: 'og-wasm-e2e-db' },
        r2Buckets: ['MEDIA_BUCKET'],
        bindings: {
          SESSION_SECRET: 'miniflare-og-wasm-e2e-session-secret-32chars',
          ARCHIVE_MODE: 'public',
        },
      });

      // 1. Site OG PNG card rendered inside workerd using static WebAssembly.Module import
      const siteRes = await mf.dispatchFetch('https://archive.example.test/og/site.png');
      expect(siteRes.status).toBe(200);
      expect(siteRes.headers.get('content-type')).toBe('image/png');
      expect(siteRes.headers.get('x-kinloom-og-cache')).toBe('miss');
      const siteBytes = new Uint8Array(await siteRes.arrayBuffer());
      expect(PNG_MAGIC.every((b, idx) => siteBytes[idx] === b)).toBe(true);
      expect(readPngDimensions(siteBytes)).toEqual({ width: 1200, height: 630 });
      expect(siteBytes.byteLength).toBeGreaterThan(5_000);

      // 2. Second request hits Cloudflare cache without re-rasterizing
      const cachedSiteRes = await mf.dispatchFetch('https://archive.example.test/og/site.png');
      expect(cachedSiteRes.status).toBe(200);
      expect(cachedSiteRes.headers.get('content-type')).toBe('image/png');
      expect(cachedSiteRes.headers.get('x-kinloom-og-cache')).toBe('hit');
      const cachedSiteBytes = new Uint8Array(await cachedSiteRes.arrayBuffer());
      expect(cachedSiteBytes).toEqual(siteBytes);

      // 3. Seed a deceased ancestor in D1 and render /og/person/:id.png inside workerd
      const db = (await mf.getD1Database('DB')) as unknown as D1Database;
      await db
        .prepare(
          `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
           VALUES (?, ?, ?, ?, 1, 1, NULL, '2026-01-01T00:00:00Z')`
        )
        .bind('person', deceased.id, deceased.slug, JSON.stringify(deceased))
        .run();

      const personRes = await mf.dispatchFetch(`https://archive.example.test/og/person/${deceased.id}.png`);
      expect(personRes.status).toBe(200);
      expect(personRes.headers.get('content-type')).toBe('image/png');
      const personBytes = new Uint8Array(await personRes.arrayBuffer());
      expect(PNG_MAGIC.every((b, idx) => personBytes[idx] === b)).toBe(true);
      expect(readPngDimensions(personBytes)).toEqual({ width: 1200, height: 630 });
      expect(personBytes.byteLength).toBeGreaterThan(5_000);

      // 4. Verify D1 listPortraitMediaForPerson resolves linked portrait media via person_id and person_ids[]
      const { createD1ArchiveRepository } = await import('./adapters/d1Repository.js');
      const d1Repo = createD1ArchiveRepository(db);
      const commitRes = await d1Repo.commitAtomicMutations({
        batch_id: null,
        author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
        nowIso: '2026-01-01T00:00:00Z',
        operations: [
          {
            action: 'create',
            entity_type: 'media',
            entity_id: 'med_arthur_portrait_direct',
            expected_parent_revision_id: null,
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_arthur_portrait_direct',
              kind: 'portrait',
              person_id: deceased.id,
              file: '/media/arthur-direct.jpg',
              caption: 'Direct portrait',
            },
            summary: 'Add direct portrait media',
          },
          {
            action: 'create',
            entity_type: 'media',
            entity_id: 'med_arthur_portrait_array',
            expected_parent_revision_id: null,
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_arthur_portrait_array',
              kind: 'portrait',
              person_ids: [deceased.id],
              file: '/media/arthur-array.jpg',
              caption: 'Array-linked portrait',
            },
            summary: 'Add array-linked portrait media',
          },
        ],
      });
      expect(commitRes.kind).toBe('committed');
      const linkedPortraits = await d1Repo.listPortraitMediaForPerson?.(deceased.id);
      expect(linkedPortraits?.map((m) => m.id)).toEqual([
        'med_arthur_portrait_array',
        'med_arthur_portrait_direct',
      ]);
    } finally {
      if (mf) {
        await mf.dispose();
      }
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps default @kinloom/worker entry completely free of @resvg/resvg-wasm and bundled OG font data', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'kinloom-og-default-bundle-'));
    try {
      const workerEntryPath = join(tmpDir, 'default-entry.mjs');
      const workerBundlePath = join(tmpDir, 'default-bundle.mjs');
      const coreDistEntry = resolve(WORKER_PKG_DIR, '../core/dist/index.js');
      const workerDistEntry = resolve(WORKER_PKG_DIR, 'dist/index.js');

      writeFileSync(
        workerEntryPath,
        [
          `import { parseKinloomConfig } from ${JSON.stringify(coreDistEntry)};`,
          `import { createCloudflareWorker } from ${JSON.stringify(workerDistEntry)};`,
          `const siteConfig = parseKinloomConfig({`,
          `  schemaVersion: 1,`,
          `  site: { title: 'Lean Archive', familyName: 'Lean', gedcomSourceName: 'LEAN_ARCHIVE' },`,
          `});`,
          `export default createCloudflareWorker({ siteConfig });`,
        ].join('\n'),
        'utf8'
      );

      await esbuildBuild({
        entryPoints: [workerEntryPath],
        outfile: workerBundlePath,
        bundle: true,
        format: 'esm',
        platform: 'neutral',
        mainFields: ['module', 'main'],
        conditions: ['worker', 'browser', 'import'],
        target: 'es2022',
        treeShaking: true,
        minifySyntax: true,
        minifyWhitespace: true,
        external: ['cloudflare:*', 'node:*'],
        logLevel: 'silent',
      });

      const bundleCode = readFileSync(workerBundlePath, 'utf8');
      expect(bundleCode).not.toContain('resvg-wasm');
      expect(bundleCode).not.toContain('index_bg.wasm');
      expect(bundleCode).not.toContain('getBundledOgFontBuffers');
      expect(bundleCode).not.toContain('NEWSREADER_500_BASE64');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects unauthenticated person cards without querying repository in private mode', async () => {
    const getEntity = vi.fn(mockRepo.getEntity);
    const pngRes = await handleDynamicOgRequest({
      pathname: '/og/person/per_arthur_alder.png',
      headOnly: false,
      isSecure: true,
      siteConfig: makeSiteConfig(),
      repository: { getEntity },
      mode: 'private',
    });
    expect(pngRes?.status).toBe(403);
    expect(pngRes?.headers.get('cache-control')).toBe('private, no-store');
    expect(getEntity).not.toHaveBeenCalled();

    const svgRes = await handleDynamicOgRequest({
      pathname: '/og/person/per_arthur_alder.svg',
      headOnly: false,
      isSecure: true,
      siteConfig: makeSiteConfig(),
      repository: { getEntity },
      mode: 'private',
    });
    expect(svgRes?.status).toBe(404);
    expect(svgRes?.headers.get('cache-control')).toBe('private, no-store');
    expect(getEntity).not.toHaveBeenCalled();
  });

  it('fails closed to private mode when mode is omitted', async () => {
    const getEntity = vi.fn(mockRepo.getEntity);
    const pngRes = await handleDynamicOgRequest({
      pathname: '/og/person/per_arthur_alder.png',
      headOnly: false,
      isSecure: true,
      siteConfig: makeSiteConfig(),
      repository: { getEntity },
    });
    expect(pngRes?.status).toBe(403);
    expect(pngRes?.headers.get('cache-control')).toBe('private, no-store');
    expect(getEntity).not.toHaveBeenCalled();

    const svgRes = await handleDynamicOgRequest({
      pathname: '/og/person/per_arthur_alder.svg',
      headOnly: false,
      isSecure: true,
      siteConfig: makeSiteConfig(),
      repository: { getEntity },
    });
    expect(svgRes?.status).toBe(404);
    expect(svgRes?.headers.get('cache-control')).toBe('private, no-store');
    expect(getEntity).not.toHaveBeenCalled();
  });

  it('serves a raster 1200x630 PNG via resvg WASM on private archives ONLY for a valid signed deceased-person ?og= key', async () => {
    const rasterizer = createResvgOgImageRasterizer();
    const secret = 'worker-og-preview-secret-0123456789';
    const validKey = await signOgPreviewKey({ kind: 'person', id: deceased.id }, secret);
    const livingKey = await signOgPreviewKey({ kind: 'person', id: living.id }, secret);

    const allowedRes = await handleDynamicOgRequest({
      pathname: `/og/person/${deceased.id}.png`,
      headOnly: false,
      isSecure: true,
      mode: 'private',
      ogPreviewKey: validKey,
      sessionSecret: secret,
      siteConfig: makeSiteConfig(),
      repository: mockRepo,
      ogImageRasterizer: rasterizer,
    });
    expect(allowedRes?.status).toBe(200);
    expect(allowedRes?.headers.get('content-type')).toBe('image/png');
    expect(allowedRes?.headers.get('cache-control')).toBe('private, no-store');
    const allowedBytes = new Uint8Array(await allowedRes!.arrayBuffer());
    expect(PNG_MAGIC.every((b, idx) => allowedBytes[idx] === b)).toBe(true);
    expect(readPngDimensions(allowedBytes)).toEqual({ width: 1200, height: 630 });

    const livingRes = await handleDynamicOgRequest({
      pathname: `/og/person/${living.id}.png`,
      headOnly: false,
      isSecure: true,
      mode: 'private',
      ogPreviewKey: livingKey,
      sessionSecret: secret,
      siteConfig: makeSiteConfig(),
      repository: mockRepo,
      ogImageRasterizer: rasterizer,
    });
    expect(livingRes?.status).toBe(403);

    const mismatchedRes = await handleDynamicOgRequest({
      pathname: `/og/person/${deceased.id}.png`,
      headOnly: false,
      isSecure: true,
      mode: 'private',
      ogPreviewKey: livingKey,
      sessionSecret: secret,
      siteConfig: makeSiteConfig(),
      repository: mockRepo,
      ogImageRasterizer: rasterizer,
    });
    expect(mismatchedRes?.status).toBe(403);
  });
});
