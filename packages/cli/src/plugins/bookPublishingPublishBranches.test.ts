import fs from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BookIrGazetteerEntry, BookIrVolume } from '@kinloom/core';
import {
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE,
  BOOK_PUBLISHING_BUILD_CHECK_ROUTE,
  BOOK_PUBLISHING_BUNDLE_ROUTE,
  BOOK_PUBLISHING_CI_MEDIA_ROUTE,
} from '@kinloom/server';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXIT_OK } from '../errors.js';
import {
  BOOK_ARTIFACT_LEGACY_INLINE_MAX_BYTES,
  createSharpEpubSvgPlateRasterizer,
  PRINT_DPI_MAX_EDGE_PX,
  planVolumeImagePixelBudget,
  rasterizeEpubShelfCoverJpeg,
  resolveLocalArchiveMediaSearchDirs,
  resolveLocalArchiveMediaSourcePath,
  runBookPublishSubcommand,
  stageLocalArchiveMedia,
  stageOptimizedEpubMediaBytes,
  stageOptimizedPrintMediaBytes,
} from './bookPublishingPublish.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

const TINY_PNG_BYTES = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP48/MTAAXcAugik9sRAAAAAElFTkSuQmCC',
    'base64'
  )
);

const SYNTHETIC_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>');

function makeSinglePersonBundle(media: readonly Record<string, unknown>[] = []) {
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-09T12:00:00Z',
    people: [
      {
        id: 'p_sidney',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: [],
        sex: 'U',
        birth_edtf: '1850',
        death_edtf: '1920',
        is_living: false,
        lineage_group: 'main',
        primary_place_id: null,
      },
    ],
    events: [],
    places: [],
    sources: [],
    media,
    narratives: [],
    kinship: [],
    residence_spans: [],
  };
}

function makeBuildCheckResponse(overrides: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({
      needsRebuild: true,
      reason: 'never_published',
      currentContentHash: 'sha256:branchtest123',
      publishedContentHash: null,
      engineVersion: '2.0.0',
      ...overrides,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

describe('bookPublishingPublish branch, validation, media, and upload edge cases', () => {
  it('validates --epub-max-mb, --epub-image-max-px, and --epub-image-quality bounds', async () => {
    const workDir = await makeTempDir('kinloom-book-flags-');
    const ctx = { cwd: workDir, io: { stdout: () => {}, stderr: () => {} } };

    for (const bad of ['abc', '0', '0.01', '201']) {
      await expect(runBookPublishSubcommand(['--epub-max-mb', bad], ctx)).rejects.toThrow(
        /Invalid --epub-max-mb/
      );
    }
    for (const bad of ['199', '4001', '500.5']) {
      await expect(runBookPublishSubcommand(['--epub-image-max-px', bad], ctx)).rejects.toThrow(
        /Invalid --epub-image-max-px/
      );
    }
    for (const bad of ['29', '96', '75.2']) {
      await expect(runBookPublishSubcommand(['--epub-image-quality', bad], ctx)).rejects.toThrow(
        /Invalid --epub-image-quality/
      );
    }
  });

  it('handles stageOptimizedEpubMediaBytes non-optimizable, sharp-missing, sharp-error, and multi-pass compression branches', async () => {
    // Non-optimizable SVG passes through unchanged
    const svgRes = await stageOptimizedEpubMediaBytes(new Uint8Array(SYNTHETIC_SVG), '.svg');
    expect(svgRes.converted).toBe(false);
    expect(svgRes.skipped).toBe(false);
    expect(svgRes.mediaType).toBe('image/svg+xml');

    // Sharp unavailable: webp/avif skipped, png/jpg kept
    const noSharp = async () => null;
    const fakeWebp = new Uint8Array(Buffer.from('RIFF0000WEBPVP8 '));
    const webpSkipped = await stageOptimizedEpubMediaBytes(fakeWebp, '.webp', { sharpLoader: noSharp });
    expect(webpSkipped.skipped).toBe(true);
    expect(webpSkipped.bytes.byteLength).toBe(0);

    const pngFallback = await stageOptimizedEpubMediaBytes(TINY_PNG_BYTES, '.png', { sharpLoader: noSharp });
    expect(pngFallback.skipped).toBe(false);
    expect(pngFallback.converted).toBe(false);
    expect(pngFallback.mediaType).toBe('image/png');

    // Sharp throws: avif skipped, png kept
    const throwingSharp = async () =>
      (() => {
        throw new Error('decode boom');
      }) as unknown as typeof sharp;
    const avifSkipped = await stageOptimizedEpubMediaBytes(new Uint8Array([1, 2, 3]), '.avif', {
      sharpLoader: throwingSharp,
    });
    expect(avifSkipped.skipped).toBe(true);

    const pngAfterThrow = await stageOptimizedEpubMediaBytes(TINY_PNG_BYTES, '.png', {
      sharpLoader: throwingSharp,
    });
    expect(pngAfterThrow.skipped).toBe(false);
    expect(pngAfterThrow.converted).toBe(false);

    // Multi-pass size reduction triggers lower quality and compact edge when output exceeds maxImageBytes
    const calls: Array<{ width?: number; quality?: number }> = [];
    const oversized = Buffer.alloc(100_000, 7);
    const small = Buffer.alloc(10_000, 8);
    let callIdx = 0;
    const fakeSharp = (() => {
      let lastWidth = 0;
      let lastQuality = 0;
      const chain = {
        rotate: () => chain,
        resize: (opts: { width: number }) => {
          lastWidth = opts.width;
          return chain;
        },
        flatten: () => chain,
        toColorspace: () => chain,
        jpeg: (opts: { quality: number }) => {
          lastQuality = opts.quality;
          return chain;
        },
        toBuffer: async () => {
          callIdx += 1;
          calls.push({ width: lastWidth, quality: lastQuality });
          return callIdx <= 2 ? oversized : small;
        },
      };
      return chain;
    }) as unknown as typeof sharp;

    const multiPass = await stageOptimizedEpubMediaBytes(TINY_PNG_BYTES, '.png', {
      maxEdgePx: 1200,
      quality: 85,
      maxImageBytes: 64 * 1024,
      sharpLoader: async () => fakeSharp,
    });
    expect(multiPass.converted).toBe(true);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual({ width: 1200, quality: 85 });
    expect(calls[1]).toEqual({ width: 1200, quality: 65 });
    expect(calls[2]).toEqual({ width: 800, quality: 62 });
  });

  it('handles createSharpEpubSvgPlateRasterizer and rasterizeEpubShelfCoverJpeg fallback and success paths', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"></svg>';

    // Sharp unavailable
    expect(await createSharpEpubSvgPlateRasterizer(async () => null)(svg, 40, 40)).toBeNull();
    const coverNoSharp = await rasterizeEpubShelfCoverJpeg(svg, async () => null);
    expect(coverNoSharp.mediaType).toBe('image/png');

    // Sharp throws
    const throwSharp = (async () => {
      throw new Error('sharp boom');
    }) as unknown as () => Promise<typeof sharp | null>;
    expect(await createSharpEpubSvgPlateRasterizer(throwSharp)(svg, 40, 40)).toBeNull();
    const coverThrow = await rasterizeEpubShelfCoverJpeg(svg, throwSharp);
    expect(coverThrow.mediaType).toBe('image/png');

    // Sharp returns invalid bytes (non-PNG for plate, non-JPEG for cover)
    const bogusSharp = (() => {
      const chain = {
        resize: () => chain,
        flatten: () => chain,
        toColorspace: () => chain,
        png: () => chain,
        jpeg: () => chain,
        toBuffer: async () => Buffer.from('not-an-image'),
      };
      return chain;
    }) as unknown as typeof sharp;
    expect(await createSharpEpubSvgPlateRasterizer(async () => bogusSharp)(svg, Number.NaN, 40)).toBeNull();
    const coverBogus = await rasterizeEpubShelfCoverJpeg(svg, async () => bogusSharp);
    expect(coverBogus.mediaType).toBe('image/png');

    // Real Sharp success path
    const plate = await createSharpEpubSvgPlateRasterizer()(svg, 40, 40);
    expect(plate && !(plate instanceof Uint8Array) ? plate.mediaType : null).toBe('image/png');
    const cover = await rasterizeEpubShelfCoverJpeg(svg);
    expect(cover.mediaType).toBe('image/jpeg');
  });

  it('handles stageOptimizedPrintMediaBytes pass-through, rotation, already-sized JPEG, and error fallback', async () => {
    const svgRes = await stageOptimizedPrintMediaBytes(new Uint8Array(SYNTHETIC_SVG), '.svg');
    expect(svgRes.downscaled).toBe(false);
    expect(svgRes.ext).toBe('.svg');

    // Small already-JPEG with orientation 1 returns original bytes without re-encoding
    const smallJpeg = new Uint8Array(
      await sharp({
        create: { width: 64, height: 64, channels: 3, background: { r: 80, g: 90, b: 100 } },
      })
        .jpeg({ quality: 80 })
        .toBuffer()
    );
    const unchanged = await stageOptimizedPrintMediaBytes(smallJpeg, '.jpg');
    expect(unchanged.downscaled).toBe(false);
    expect(unchanged.bytes).toBe(smallJpeg);

    // JPEG with orientation > 1 triggers rotate & re-encode
    const rotatedMetaSharp = ((_buf: Buffer) => {
      const chain = {
        metadata: async () => ({ width: 64, height: 64, orientation: 6 }),
        rotate: () => chain,
        resize: () => chain,
        flatten: () => chain,
        toColorspace: () => chain,
        jpeg: () => chain,
        toBuffer: async () => Buffer.from(smallJpeg),
      };
      return chain;
    }) as unknown as typeof sharp;
    const rotated = await stageOptimizedPrintMediaBytes(smallJpeg, '.jpg', async () => rotatedMetaSharp);
    expect(rotated.downscaled).toBe(true);

    // Sharp throws -> falls back to magic-byte canonical extension
    const failSharp = async () =>
      (() => {
        throw new Error('corrupt');
      }) as unknown as typeof sharp;
    const fallback = await stageOptimizedPrintMediaBytes(smallJpeg, '.png', failSharp);
    expect(fallback.downscaled).toBe(false);
    expect(fallback.ext).toBe('.jpg');
    expect(fallback.formatNormalized).toBe(true);
  });

  it('resolves local media search dirs in priority order and rejects traversal refs', async () => {
    const repoDir = await makeTempDir('kinloom-media-dirs-');
    const overrideDir = path.join(repoDir, 'override');
    const archiveMediaDir = path.join(repoDir, 'archive-media');
    const publicDir = path.join(repoDir, 'public');
    await mkdir(overrideDir, { recursive: true });
    await mkdir(archiveMediaDir, { recursive: true });
    await mkdir(publicDir, { recursive: true });

    const dirs = resolveLocalArchiveMediaSearchDirs(repoDir, overrideDir);
    expect(dirs).toEqual([
      path.resolve(overrideDir),
      path.resolve(archiveMediaDir),
      path.resolve(publicDir),
      path.resolve(repoDir),
    ]);
    // Duplicate explicit dir and missing dir are omitted/deduped
    expect(resolveLocalArchiveMediaSearchDirs(repoDir, path.join(repoDir, 'does-not-exist'))).toEqual([
      path.resolve(archiveMediaDir),
      path.resolve(publicDir),
      path.resolve(repoDir),
    ]);

    const directFile = path.join(archiveMediaDir, 'direct.jpg');
    await writeFile(directFile, 'ok');
    expect(resolveLocalArchiveMediaSourcePath('/media/direct.jpg?v=2#top', dirs)).toBe(
      path.resolve(directFile)
    );
    expect(resolveLocalArchiveMediaSourcePath('media/direct.jpg', dirs)).toBeNull();
    expect(resolveLocalArchiveMediaSourcePath('/media/../secret.jpg', dirs)).toBeNull();
    expect(resolveLocalArchiveMediaSourcePath('/media\\bad.jpg', dirs)).toBeNull();
  });

  it('handles stageLocalArchiveMedia missing files, same-path guard, and SVG/WebP EPUB staging', async () => {
    const dir = await makeTempDir('kinloom-stage-local-');
    await mkdir(path.join(dir, 'media'), { recursive: true });
    await writeFile(path.join(dir, 'media', 'crest.svg'), SYNTHETIC_SVG);
    await writeFile(path.join(dir, 'media', 'photo.webp'), Buffer.from('RIFF0000WEBPVP8 '));

    const printMediaIndex = new Map<string, string>();
    const epubMediaIndex = new Map<
      string,
      { filePath: string; mediaType: string; bytes: number; sha256: string }
    >();
    const bundle = makeSinglePersonBundle([
      { id: 'm1', kind: 'document', person_id: 'p_sidney', file: '/media/crest.svg', caption: 'Crest' },
      { id: 'm2', kind: 'photo', person_id: 'p_sidney', file: '/media/photo.webp', caption: 'WebP' },
      { id: 'm3', kind: 'photo', person_id: 'p_sidney', file: '/media/missing.jpg', caption: 'Missing' },
    ]);

    const summary = await stageLocalArchiveMedia({
      bundle: bundle as unknown as Parameters<typeof stageLocalArchiveMedia>[0]['bundle'],
      searchDirs: [dir],
      outDir: dir, // same path as srcAbs
      printMediaIndex,
      concurrency: 2,
      sharpLoader: async () => null,
      epubMediaDir: path.join(dir, 'epub-media'),
      epubMediaIndex,
    });

    expect(summary.total).toBe(3);
    expect(summary.staged).toBe(2);
    expect(summary.skipped).toBe(1);
    expect(epubMediaIndex.get('/media/crest.svg')?.mediaType).toBe('image/svg+xml');
    expect(epubMediaIndex.has('/media/photo.webp')).toBe(false);
  });

  it('adopts bundle-declared private edition, blocks private override on public bundle, and handles raw bundle meta fallback', async () => {
    const workDir = await makeTempDir('kinloom-book-edition-');
    const makeCtx = () => {
      const stdout: string[] = [];
      const stderr: string[] = [];
      return {
        stdout,
        stderr,
        ctx: {
          cwd: workDir,
          io: { stdout: (l: string) => stdout.push(l), stderr: (l: string) => stderr.push(l) },
        },
      };
    };

    // Private edition requested against public edition returned by /bundle (when /build-check omits edition)
    const { ctx: blockCtx } = makeCtx();
    await expect(
      runBookPublishSubcommand(
        ['--site-url', 'https://archive.example.com', '--token', 'tok', '--edition', 'private'],
        {
          ...blockCtx,
          fetchImpl: vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
            return new Response(JSON.stringify({ bundle: makeSinglePersonBundle(), edition: 'public' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }) as unknown as typeof fetch,
        }
      )
    ).rejects.toThrow(/Refusing to compile a private-edition book/);

    // Bundle auto-adopts private edition when neither --edition nor /build-check declares one
    const autoCtx = makeCtx();
    const code = await runBookPublishSubcommand(
      [
        '--site-url',
        'https://archive.example.com',
        '--token',
        'tok',
        '--formats',
        'epub',
        '--out',
        workDir,
        '--json',
      ],
      {
        ...autoCtx.ctx,
        fetchImpl: vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
          if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
            return new Response(JSON.stringify({ bundle: makeSinglePersonBundle(), edition: 'private' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
            return new Response(JSON.stringify({ ok: true }), { status: 201 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 201 });
        }) as unknown as typeof fetch,
      }
    );
    expect(code).toBe(EXIT_OK);
    expect(JSON.parse(autoCtx.stdout.join(''))).toMatchObject({ edition: 'private' });
  });

  it('retries remote media HTTP 500 and network errors, honors x-kinloom-ci-media 404, skips 0-byte bodies, and rejects 401 on fallback route', async () => {
    const workDir = await makeTempDir('kinloom-book-remote-media-');
    let okAttempts = 0;
    let netAttempts = 0;
    let fallbackHitForTagged404 = false;

    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
      if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
        return new Response(
          JSON.stringify({
            bundle: makeSinglePersonBundle([
              { id: 'm1', kind: 'portrait', person_id: 'p_sidney', file: '/media/ok.png', caption: 'OK' },
              { id: 'm2', kind: 'photo', person_id: 'p_sidney', file: '/media/net.png', caption: 'Net' },
              { id: 'm3', kind: 'photo', person_id: 'p_sidney', file: '/media/empty.png', caption: 'Empty' },
              {
                id: 'm4',
                kind: 'photo',
                person_id: 'p_sidney',
                file: '/media/tagged404.png',
                caption: 'Tagged 404',
              },
            ]),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes(`${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/ok.png`)) {
        okAttempts += 1;
        if (okAttempts === 1) return new Response('transient', { status: 500 });
        return new Response(TINY_PNG_BYTES, { status: 200 });
      }
      if (url.includes(`${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/net.png`)) {
        netAttempts += 1;
        if (netAttempts === 1) throw new Error('ECONNRESET');
        return new Response(TINY_PNG_BYTES, { status: 200 });
      }
      if (url.includes(`${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/empty.png`)) {
        return new Response(new Uint8Array(0), { status: 200 });
      }
      if (url.includes(`${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/tagged404.png`)) {
        return new Response('Missing', { status: 404, headers: { 'x-kinloom-ci-media': '1' } });
      }
      if (url.endsWith('/media/tagged404.png')) {
        fallbackHitForTagged404 = true;
        return new Response('Should not hit', { status: 500 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    }) as unknown as typeof fetch;

    const stdout: string[] = [];
    const code = await runBookPublishSubcommand(
      ['--site-url', 'https://archive.example.com', '--token', 'tok', '--formats', 'epub', '--out', workDir],
      {
        cwd: workDir,
        io: { stdout: (l) => stdout.push(l), stderr: () => {} },
        fetchImpl,
      }
    );
    expect(code).toBe(EXIT_OK);
    expect(okAttempts).toBe(2);
    expect(netAttempts).toBe(2);
    expect(fallbackHitForTagged404).toBe(false);
    expect(stdout.join('\n')).toContain('Staged 2/4 remote image(s)');

    // Fallback route returning 401 after untagged 404 fails closed
    const authFailFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
      if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
        return new Response(
          JSON.stringify({
            bundle: makeSinglePersonBundle([
              { id: 'm1', kind: 'portrait', person_id: 'p_sidney', file: '/media/priv.png', caption: 'Priv' },
            ]),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE)) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response('Unauthorized', { status: 401 });
    }) as unknown as typeof fetch;

    await expect(
      runBookPublishSubcommand(
        [
          '--site-url',
          'https://archive.example.com',
          '--token',
          'tok',
          '--formats',
          'epub',
          '--out',
          workDir,
        ],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: () => {} },
          fetchImpl: authFailFetch,
        }
      )
    ).rejects.toThrow(/Book media download rejected with HTTP 401/);
  });

  it('handles multipart start/part/complete validation failures, aborts cleanly, and rejects oversized legacy inline fallback', async () => {
    const workDir = await makeTempDir('kinloom-book-upload-errors-');
    const makeCtx = () => ({
      cwd: workDir,
      io: { stdout: () => {}, stderr: () => {} },
    });
    const baseCompile = async ({ outputPath }: { outputPath: string }) => {
      await writeFile(outputPath, `%PDF-1.7\n%LargeEnough\n${'x'.repeat(256)}`);
    };

    // Start returns missing uploadId
    await expect(
      runBookPublishSubcommand(
        [
          '--site-url',
          'https://archive.example.com',
          '--token',
          'tok',
          '--formats',
          'portrait-pdf',
          '--out',
          workDir,
        ],
        {
          ...makeCtx(),
          fetchImpl: vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
            if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
              return new Response(JSON.stringify(makeSinglePersonBundle()), { status: 200 });
            }
            if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
              return new Response(JSON.stringify({}), { status: 200 });
            }
            return new Response('err', { status: 500 });
          }) as unknown as typeof fetch,
        },
        { typstCompile: baseCompile, multipartThresholdBytes: 16, uploadMaxAttempts: 1 }
      )
    ).rejects.toThrow(/did not return a valid uploadId/);

    // Part returns missing etag -> triggers abort
    let aborted = false;
    await expect(
      runBookPublishSubcommand(
        [
          '--site-url',
          'https://archive.example.com',
          '--token',
          'tok',
          '--formats',
          'portrait-pdf',
          '--out',
          workDir,
        ],
        {
          ...makeCtx(),
          fetchImpl: vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
            if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
              return new Response(JSON.stringify(makeSinglePersonBundle()), { status: 200 });
            }
            if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
              return new Response(JSON.stringify({ uploadId: 'up-1' }), { status: 200 });
            }
            if (url.includes(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE)) {
              return new Response(JSON.stringify({}), { status: 200 });
            }
            if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE)) {
              aborted = true;
              return new Response(JSON.stringify({ ok: true }), { status: 200 });
            }
            return new Response('err', { status: 500 });
          }) as unknown as typeof fetch,
        },
        {
          typstCompile: baseCompile,
          multipartThresholdBytes: 16,
          multipartChunkBytes: 1024,
          uploadMaxAttempts: 1,
        }
      )
    ).rejects.toThrow(/did not return an etag/);
    expect(aborted).toBe(true);

    // Complete fails with HTTP 500 -> triggers abort
    aborted = false;
    await expect(
      runBookPublishSubcommand(
        [
          '--site-url',
          'https://archive.example.com',
          '--token',
          'tok',
          '--formats',
          'portrait-pdf',
          '--out',
          workDir,
        ],
        {
          ...makeCtx(),
          fetchImpl: vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
            if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
              return new Response(JSON.stringify(makeSinglePersonBundle()), { status: 200 });
            }
            if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
              return new Response(JSON.stringify({ uploadId: 'up-2' }), { status: 200 });
            }
            if (url.includes(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE)) {
              return new Response(JSON.stringify({ etag: '"e1"' }), { status: 200 });
            }
            if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE)) {
              return new Response('complete boom', { status: 500 });
            }
            if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE)) {
              aborted = true;
              return new Response(JSON.stringify({ ok: true }), { status: 200 });
            }
            return new Response('err', { status: 500 });
          }) as unknown as typeof fetch,
        },
        {
          typstCompile: baseCompile,
          multipartThresholdBytes: 16,
          multipartChunkBytes: 1024,
          uploadMaxAttempts: 1,
        }
      )
    ).rejects.toThrow(/completing multipart upload/);
    expect(aborted).toBe(true);

    // 405 on streaming upload with total bytes >= legacy inline limit fails closed
    await expect(
      runBookPublishSubcommand(
        [
          '--site-url',
          'https://archive.example.com',
          '--token',
          'tok',
          '--formats',
          'portrait-pdf',
          '--out',
          workDir,
        ],
        {
          ...makeCtx(),
          fetchImpl: vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
            if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
              return new Response(JSON.stringify(makeSinglePersonBundle()), { status: 200 });
            }
            if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
              return new Response('Method Not Allowed', { status: 405 });
            }
            return new Response('err', { status: 500 });
          }) as unknown as typeof fetch,
        },
        {
          typstCompile: async ({ outputPath }) => {
            await writeFile(outputPath, Buffer.alloc(BOOK_ARTIFACT_LEGACY_INLINE_MAX_BYTES + 1024, 65));
          },
          multipartThresholdBytes: BOOK_ARTIFACT_LEGACY_INLINE_MAX_BYTES * 2,
          uploadMaxAttempts: 1,
        }
      )
    ).rejects.toThrow(/exceeds safe legacy inline limit/);
  });

  it('sets publishedBy=github-actions when GITHUB_ACTIONS=true, propagates /artifacts/publish 500, and cleans up .typst-vol-media on compile error', async () => {
    const workDir = await makeTempDir('kinloom-book-env-cleanup-');
    let publishedBy: unknown;

    const okCode = await runBookPublishSubcommand(
      ['--formats', 'epub', '--out', workDir, '--json'],
      {
        cwd: workDir,
        io: { stdout: () => {}, stderr: () => {} },
        fetchImpl: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
          if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
            return new Response(JSON.stringify(makeSinglePersonBundle()), { status: 200 });
          }
          if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
            const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
            publishedBy = body['publishedBy'];
            return new Response(JSON.stringify({ ok: true }), { status: 201 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 201 });
        }) as unknown as typeof fetch,
      },
      {
        env: {
          KINLOOM_SITE_URL: 'https://archive.example.com/',
          KINLOOM_BOOK_CI_TOKEN: 'env-secret',
          GITHUB_ACTIONS: 'true',
        },
      }
    );
    expect(okCode).toBe(EXIT_OK);
    expect(publishedBy).toBe('github-actions');

    // /artifacts/publish HTTP 500 propagates as CliValidationError
    await expect(
      runBookPublishSubcommand(
        [
          '--site-url',
          'https://archive.example.com',
          '--token',
          'tok',
          '--formats',
          'epub',
          '--out',
          workDir,
        ],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: () => {} },
          fetchImpl: vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
            if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
              return new Response(JSON.stringify(makeSinglePersonBundle()), { status: 200 });
            }
            if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
              return new Response('DB Write Failed', { status: 500 });
            }
            return new Response(JSON.stringify({ ok: true }), { status: 201 });
          }) as unknown as typeof fetch,
        }
      )
    ).rejects.toThrow(/Artifact upload failed with HTTP 500/);

    // typstCompile failure propagates and ensures .typst-vol-media cleanup runs
    const volMediaDir = path.join(workDir, '.typst-vol-media');
    await mkdir(volMediaDir, { recursive: true });
    await expect(
      runBookPublishSubcommand(
        [
          '--site-url',
          'https://archive.example.com',
          '--token',
          'tok',
          '--formats',
          'portrait-pdf',
          '--out',
          workDir,
        ],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: () => {} },
          fetchImpl: vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
            return new Response(JSON.stringify(makeSinglePersonBundle()), { status: 200 });
          }) as unknown as typeof fetch,
        },
        {
          typstCompile: async () => {
            throw new Error('typst crash');
          },
        }
      )
    ).rejects.toThrow(/typst crash/);
    expect(fs.existsSync(volMediaDir)).toBe(false);
  });

  it('plans pixel budgets using default dims for missing sizes, ignores SVGs, and upgrades roles by priority', () => {
    const vol = {
      volumeNumber: 1,
      totalVolumes: 1,
      volumeTitle: 'Volume I',
      estimatedPages: 10,
      photoPlates: [{ file: '/media/vector.svg', caption: 'Crest' }],
      galleryPlates: [],
      chapters: [
        {
          people: [
            {
              portraitFile: '/media/shared.jpg',
              inlineExhibits: [
                { file: '/media/shared.jpg', cropInsets: { top: 0.1, right: 0.1, bottom: 0.1, left: 0.1 } },
                { file: '/media/unknown-dims.jpg' },
              ],
              personExhibitionPlates: [],
            },
          ],
        },
      ],
    } as unknown as BookIrVolume;
    const gazetteer = [{ thumbnailFile: '/media/shared.jpg' }] as unknown as BookIrGazetteerEntry[];

    const plan = planVolumeImagePixelBudget({
      vol,
      gazetteer,
      isFirstVolume: true,
      isFinalVolume: true,
      imageDimensionsByFile: {
        '/media/shared.jpg': { widthPx: 3000, heightPx: 2000 },
      },
      maxDecodedPixels: 1, // clamps to 50_000_000
    });

    expect(plan.roleByFile.get('/media/shared.jpg')).toBe('plate-or-strip');
    expect(plan.targetMaxEdgeByFile.get('/media/shared.jpg')).toBe(PRINT_DPI_MAX_EDGE_PX);
    expect(plan.targetMaxEdgeByFile.has('/media/vector.svg')).toBe(false);
    expect(plan.budgetScale).toBe(1);
    expect(plan.initialPixels).toBeGreaterThan(3000 * 2000);
  });

  it('stops dispatching remaining artifacts on 404/405 legacy inline fallback and settles in-flight multipart parts before aborting on fatal error', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-upload-branches-'));
    try {
      const tinyPdf = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
      const baseCompile = async ({ outputPath }: { readonly outputPath: string }): Promise<void> => {
        await writeFile(outputPath, tinyPdf);
      };

      // Case 1: 405 legacy inline fallback across multiple compiled artifacts stops dispatching remaining artifacts
      // and preserves compiledArtifacts order in the inline /artifacts/publish manifest.
      let uploadPutCount = 0;
      let publishedArtifactIds: string[] = [];
      let allInline = false;
      const legacy405Fetch: typeof fetch = vi.fn(async (input, init) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeSinglePersonBundle()), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
          uploadPutCount += 1;
          return new Response('Method Not Allowed', { status: 405 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            readonly artifacts: Array<{ readonly artifactId: string; readonly contentBase64?: string }>;
          };
          publishedArtifactIds = parsed.artifacts.map((a) => a.artifactId);
          allInline = parsed.artifacts.every(
            (a) => typeof a.contentBase64 === 'string' && a.contentBase64.length > 0
          );
          return new Response(JSON.stringify({ ok: true }), { status: 201 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      const fallbackCode = await runBookPublishSubcommand(
        [
          '--site-url',
          'https://archive.example.com',
          '--token',
          'tok',
          '--formats',
          'portrait-pdf,landscape-pdf,epub',
          '--out',
          path.join(workDir, 'legacy-405'),
        ],
        { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: legacy405Fetch },
        {
          typstCompile: baseCompile,
          uploadConcurrency: 1,
          multipartThresholdBytes: BOOK_ARTIFACT_LEGACY_INLINE_MAX_BYTES,
        }
      );
      expect(fallbackCode).toBe(EXIT_OK);
      // With uploadConcurrency=1 and 5 artifacts (portrait interior+cover, landscape interior+cover, epub),
      // stopping dispatch on first 405 avoids uploading the remaining 4 artifacts.
      expect(uploadPutCount).toBe(1);
      expect(publishedArtifactIds.length).toBeGreaterThanOrEqual(3);
      expect(allInline).toBe(true);

      // Case 2: Multipart fatal error stops scheduling remaining parts and waits for in-flight part before calling abort.
      let part1SettledBeforeAbort = false;
      let abortCalled = false;
      const startedParts: number[] = [];
      let enteredParts = 0;
      let bothPartsEnteredResolve: (() => void) | undefined;
      const bothPartsEntered = new Promise<void>((resolve) => {
        bothPartsEnteredResolve = resolve;
      });
      const waitForBothPartsInFlight = async (): Promise<void> => {
        enteredParts += 1;
        if (enteredParts >= 2) {
          bothPartsEnteredResolve?.();
        }
        await bothPartsEntered;
      };

      const multipartAbortFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) return makeBuildCheckResponse();
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeSinglePersonBundle()), { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
          return new Response(JSON.stringify({ ok: true, uploadId: 'mpu_settle_1' }), { status: 201 });
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE)) {
          const partNumber = Number(new URL(url).searchParams.get('partNumber'));
          startedParts.push(partNumber);
          if (partNumber === 1) {
            await waitForBothPartsInFlight();
            // Yield a microtask turn so part 2's 400 response is processed while part 1 is still in flight
            await new Promise<void>((resolve) => {
              queueMicrotask(() => {
                part1SettledBeforeAbort = !abortCalled;
                resolve();
              });
            });
            return new Response(JSON.stringify({ ok: true, partNumber: 1, etag: 'etag-1' }), { status: 200 });
          }
          if (partNumber === 2) {
            await waitForBothPartsInFlight();
            return new Response('Fatal 400 Part Error', { status: 400 });
          }
          return new Response(JSON.stringify({ ok: true, partNumber, etag: `etag-${partNumber}` }), {
            status: 200,
          });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE)) {
          abortCalled = true;
          return new Response(JSON.stringify({ ok: true, aborted: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          [
            '--site-url',
            'https://archive.example.com',
            '--token',
            'tok',
            '--formats',
            'epub',
            '--out',
            path.join(workDir, 'mp-settle-abort'),
          ],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: multipartAbortFetch },
          {
            multipartThresholdBytes: 256,
            multipartChunkBytes: 256,
            uploadConcurrency: 2,
            uploadMaxAttempts: 1,
            sleepFn: async () => {},
          }
        )
      ).rejects.toThrow(/Artifact upload failed with HTTP 400 on multipart part 2/);

      expect(abortCalled).toBe(true);
      expect(part1SettledBeforeAbort).toBe(true);
      // Only the 2 initial in-flight workers should have dispatched parts; remaining chunks were never scheduled.
      expect(startedParts.slice().sort((a, b) => a - b)).toEqual([1, 2]);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
