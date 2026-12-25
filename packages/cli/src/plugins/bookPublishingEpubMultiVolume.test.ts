import fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  type BookPublishingBackend,
  compileArchive,
  evaluateBookBackendChangeCheck,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import {
  BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE,
  BOOK_PUBLISHING_PREBUILT_ROUTE,
  buildShelfCoverSvg,
  compileBookIr,
  createBookPublishingServerPlugin,
  createInMemoryServerPorts,
  createKinloomServer,
  getSessionCookieName,
  signSessionToken,
  validateEpubPackageAsync,
} from '@kinloom/server';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { EXIT_OK } from '../errors.js';
import {
  createSharpEpubSvgPlateRasterizer,
  EPUB_DEFAULT_IMAGE_MAX_EDGE_PX,
  EPUB_PAPER_FLATTEN_BG,
  PRINT_DPI_MAX_EDGE_PX,
  rasterizeEpubShelfCoverJpeg,
  resolveLocalArchiveMediaSearchDirs,
  resolveLocalArchiveMediaSourcePath,
  runBookPublishSubcommand,
  stageOptimizedEpubMediaBytes,
} from './bookPublishingPublish.js';

function makeNoisyRgbaBuffer(width: number, height: number, seed: number): Buffer {
  const buf = Buffer.alloc(width * height * 4);
  let x = seed >>> 0;
  for (let i = 0; i < buf.length; i += 4) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    buf[i] = x & 0xff;
    buf[i + 1] = (x >>> 8) & 0xff;
    buf[i + 2] = (x >>> 16) & 0xff;
    buf[i + 3] = 255;
  }
  return buf;
}

function readZipEntryNames(zipBytes: Uint8Array): string[] {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  const names: string[] = [];
  let offset = 0;
  while (offset + 30 <= zipBytes.byteLength && view.getUint32(offset, true) === 0x04034b50) {
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    names.push(decoder.decode(zipBytes.subarray(offset + 30, offset + 30 + nameLen)));
    offset = offset + 30 + nameLen + extraLen + compSize;
  }
  return names;
}

function makeFakeBackend(): BookPublishingBackend {
  return {
    id: 'fake-cli-epub-backend',
    kind: 'github-actions',
    displayName: 'GitHub Actions (Test)',
    version: '0.175.0',
    capabilities: {
      supportsLiveHealth: true,
      supportsSchedule: true,
      supportsManualTrigger: true,
      supportsDeploymentSync: true,
    },
    async checkForChanges(ctx) {
      return evaluateBookBackendChangeCheck(ctx, true);
    },
    async triggerBuild(ctx) {
      return {
        accepted: true,
        status: 'queued',
        runId: 'run-1',
        runUrl: null,
        triggeredAt: ctx.nowIso,
        message: 'ok',
      };
    },
    async getSchedule() {
      return {
        supported: true,
        enabled: true,
        cron: '0 6 * * *',
        timezone: 'UTC',
        description: 'Daily',
        lastRunAt: null,
        nextRunAt: null,
        source: '.github/workflows/kinloom-book-publish.yml',
      };
    },
    async updateSchedule(_ctx, u) {
      return {
        supported: true,
        enabled: u.enabled,
        cron: u.cron,
        timezone: u.timezone ?? 'UTC',
        description: 'Updated',
        lastRunAt: null,
        nextRunAt: null,
        source: '.github/workflows/kinloom-book-publish.yml',
      };
    },
    async getHealth(ctx) {
      return {
        backendId: 'fake-cli-epub-backend',
        backendKind: 'github-actions',
        status: 'healthy',
        monitored: true,
        summary: 'ok',
        checkedAt: ctx.nowIso,
        lastBuildAt: ctx.lastBuildAt,
        lastBuildStatus: ctx.lastBuildStatus,
        contentHashDrift: false,
        pluginVersionDrift: false,
        deployedPluginVersion: ctx.pluginVersion,
        expectedPluginVersion: ctx.pluginVersion,
        checks: [],
      };
    },
    async inspectSetup(ctx) {
      return {
        backendId: 'fake-cli-epub-backend',
        backendKind: 'github-actions',
        ready: true,
        summary: 'ok',
        checkedAt: ctx.nowIso,
        checks: [],
      };
    },
    async syncDeployment(ctx, req) {
      return {
        updated: true,
        targetVersion: req.targetVersion,
        previousVersion: ctx.syncedPluginVersion,
        targetResource: '.github/workflows/kinloom-book-publish.yml',
        summary: 'synced',
        syncedAt: ctx.nowIso,
      };
    },
  };
}

describe('Phase B CLI Sharp e-reader optimizer, archive-media resolution, and multi-volume EPUB publish', () => {
  it('transcodes WebP, transparent PNG, and large JPEG to baseline sRGB JPEG <= 1000px flattened onto #FCF9F2 with zero WebP output', async () => {
    // 1. Large 2200x1600 JPEG
    const bigJpeg = await sharp({
      create: { width: 2200, height: 1600, channels: 3, background: { r: 120, g: 90, b: 60 } },
    })
      .jpeg({ quality: 95, progressive: true })
      .toBuffer();
    const optJpeg = await stageOptimizedEpubMediaBytes(new Uint8Array(bigJpeg), '.jpg');
    expect(optJpeg.skipped).toBe(false);
    expect(optJpeg.converted).toBe(true);
    expect(optJpeg.mediaType).toBe('image/jpeg');
    expect(optJpeg.bytes[0]).toBe(0xff);
    expect(optJpeg.bytes[1]).toBe(0xd8);
    const optJpegMeta = await sharp(Buffer.from(optJpeg.bytes)).metadata();
    expect(optJpegMeta.format).toBe('jpeg');
    expect(optJpegMeta.width).toBe(EPUB_DEFAULT_IMAGE_MAX_EDGE_PX);
    expect(optJpegMeta.height).toBeLessThanOrEqual(EPUB_DEFAULT_IMAGE_MAX_EDGE_PX);
    expect(optJpegMeta.isProgressive).toBe(false);
    expect(optJpegMeta.space).toBe('srgb');
    expect(optJpegMeta.exif).toBeUndefined();

    // 2. Transparent RGBA PNG -> flattened onto #FCF9F2 (no alpha channel!)
    const transparentPng = await sharp({
      create: { width: 320, height: 240, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const optPng = await stageOptimizedEpubMediaBytes(new Uint8Array(transparentPng), '.png');
    expect(optPng.skipped).toBe(false);
    expect(optPng.mediaType).toBe('image/jpeg');
    const optPngMeta = await sharp(Buffer.from(optPng.bytes)).metadata();
    expect(optPngMeta.format).toBe('jpeg');
    expect(optPngMeta.channels).toBe(3);
    expect(optPngMeta.hasAlpha).toBe(false);
    const { data: flatPixels } = await sharp(Buffer.from(optPng.bytes))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(Math.abs((flatPixels[0] ?? 0) - EPUB_PAPER_FLATTEN_BG.r)).toBeLessThanOrEqual(6);
    expect(Math.abs((flatPixels[1] ?? 0) - EPUB_PAPER_FLATTEN_BG.g)).toBeLessThanOrEqual(6);
    expect(Math.abs((flatPixels[2] ?? 0) - EPUB_PAPER_FLATTEN_BG.b)).toBeLessThanOrEqual(6);

    // 3. Real WebP -> transcoded to baseline JPEG (zero WebP output!)
    const realWebp = await sharp({
      create: { width: 1400, height: 900, channels: 3, background: { r: 70, g: 100, b: 130 } },
    })
      .webp({ quality: 85 })
      .toBuffer();
    const optWebp = await stageOptimizedEpubMediaBytes(new Uint8Array(realWebp), '.webp', {
      maxEdgePx: 800,
      quality: 72,
    });
    expect(optWebp.skipped).toBe(false);
    expect(optWebp.mediaType).toBe('image/jpeg');
    const optWebpMeta = await sharp(Buffer.from(optWebp.bytes)).metadata();
    expect(optWebpMeta.format).toBe('jpeg');
    expect(optWebpMeta.width).toBe(800);
    expect(optWebpMeta.isProgressive).toBe(false);

    // 4. When Sharp is unavailable, WebP is skipped (never leaked raw into EPUB!)
    const skippedWebp = await stageOptimizedEpubMediaBytes(new Uint8Array(realWebp), '.webp', {
      sharpLoader: async () => null,
    });
    expect(skippedWebp.skipped).toBe(true);
    expect(skippedWebp.bytes.byteLength).toBe(0);

    // 5. Real Sharp SVG plate rasterizer & 1000x1600 shelf cover JPEG rasterizer
    const svgRasterizer = createSharpEpubSvgPlateRasterizer();
    const sampleSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 336 200" width="336" height="200"><rect width="336" height="200" fill="#FCF9F2"/><text x="20" y="60" font-size="18" fill="#1D2D44">Alder Pedigree</text></svg>`;
    const rasterPlate = await svgRasterizer(sampleSvg, 336, 200);
    expect(rasterPlate).not.toBeNull();
    expect((rasterPlate as { mediaType: string }).mediaType).toBe('image/png');
    const plateMeta = await sharp(Buffer.from((rasterPlate as { bytes: Uint8Array }).bytes)).metadata();
    expect(plateMeta.format).toBe('png');
    expect(plateMeta.width).toBeGreaterThanOrEqual(672);

    const coverSiteConfig = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER' },
      branches: [],
    });
    const { bundle: coverBundle } = compileArchive({
      people: [
        {
          id: 'p-1',
          slug: 'sidney-alder',
          full_name: 'Sidney Alder',
          given_name: 'Sidney',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'direct',
          birth_edtf: '1850',
          death_edtf: '1920',
          portrait_url: null,
        },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
      siteConfig: coverSiteConfig,
      mode: 'public',
      generatedAt: '2026-12-20T00:00:00.000Z',
      referenceYear: 2026,
    });
    const coverIr = await compileBookIr({
      bundle: coverBundle,
      siteConfig: coverSiteConfig,
      options: { edition: 'public', generatedAtIso: '2026-12-20T00:00:00.000Z' },
    });
    const coverSvg = buildShelfCoverSvg(coverIr, undefined, {
      volumeNumber: 1,
      totalVolumes: 2,
      yearSpanLabel: '1850-1920',
    });
    const coverAsset = await rasterizeEpubShelfCoverJpeg(coverSvg);
    expect(coverAsset.mediaType).toBe('image/jpeg');
    const coverMeta = await sharp(Buffer.from(coverAsset.bytes)).metadata();
    expect(coverMeta.width).toBe(1000);
    expect(coverMeta.height).toBe(1600);
    expect(coverMeta.isProgressive).toBe(false);
  });

  it('resolves archive-media/media and custom --media-dir layouts in --repo mode while keeping print-DPI staging untouched', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'kinloom-archive-media-repo-'));
    const outDir = path.join(repoDir, 'out');
    try {
      await mkdir(path.join(repoDir, 'data'), { recursive: true });
      // Mirror archive-media layout: repo/media has only audio, while images live under archive-media/media/!
      await mkdir(path.join(repoDir, 'media'), { recursive: true });
      await writeFile(path.join(repoDir, 'media', 'audio-sidney.mp3'), Buffer.from('ID3-audio'));
      await mkdir(path.join(repoDir, 'archive-media', 'media'), { recursive: true });

      const portraitJpg = await sharp({
        create: { width: 1600, height: 1200, channels: 3, background: { r: 85, g: 110, b: 140 } },
      })
        .jpeg({ quality: 92 })
        .toBuffer();
      const scanWebp = await sharp({
        create: { width: 1500, height: 1000, channels: 3, background: { r: 210, g: 200, b: 185 } },
      })
        .webp({ quality: 85 })
        .toBuffer();

      await writeFile(path.join(repoDir, 'archive-media', 'media', 'sidney-portrait.jpg'), portraitJpg);
      await writeFile(path.join(repoDir, 'archive-media', 'media', 'census-1900.webp'), scanWebp);

      // Direct helper check
      const searchDirs = resolveLocalArchiveMediaSearchDirs(repoDir);
      expect(resolveLocalArchiveMediaSourcePath('/media/sidney-portrait.jpg', searchDirs)).toBe(
        path.join(repoDir, 'archive-media', 'media', 'sidney-portrait.jpg')
      );
      expect(resolveLocalArchiveMediaSourcePath('/media/census-1900.webp', searchDirs)).toBe(
        path.join(repoDir, 'archive-media', 'media', 'census-1900.webp')
      );

      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: Alder Archive',
          '  familyName: Alder',
          '  gedcomSourceName: ALDER_ARCHIVE',
          'branches: []',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(repoDir, 'data', 'people.yaml'),
        [
          '- id: p-sidney',
          '  slug: sidney-alder',
          '  full_name: Sidney Alder',
          '  given_name: Sidney',
          '  surname: Alder',
          '  sex: M',
          '  is_living: false',
          '  lineage_group: direct',
          '  birth_edtf: "1860"',
          '  death_edtf: "1930"',
          '  portrait_url: /media/sidney-portrait.jpg',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(repoDir, 'data', 'media.yaml'),
        [
          '- id: m-census',
          '  kind: record_scan',
          '  person_id: p-sidney',
          '  file: /media/census-1900.webp',
          '  caption: 1900 Census Scan',
          '  mime_type: image/webp',
        ].join('\n'),
        'utf8'
      );

      const stdout: string[] = [];
      const code = await runBookPublishSubcommand(
        ['--repo', repoDir, '--out', outDir, '--formats', 'epub', '--json'],
        {
          cwd: repoDir,
          io: { stdout: (l) => stdout.push(l), stderr: () => {} },
        }
      );
      expect(code).toBe(EXIT_OK);

      // Print-DPI staging stays at 1400px in outDir/media/ (WebP transcoded to baseline JPEG for Typst DCTDecode)
      const printPortraitMeta = await sharp(path.join(outDir, 'media', 'sidney-portrait.jpg')).metadata();
      expect(printPortraitMeta.width).toBe(PRINT_DPI_MAX_EDGE_PX);
      const printScanMeta = await sharp(path.join(outDir, 'media', 'census-1900.webp.jpg')).metadata();
      expect(printScanMeta.format).toBe('jpeg');
      expect(printScanMeta.width).toBe(PRINT_DPI_MAX_EDGE_PX);

      // Separate e-reader staging lives in outDir/epub-media/ at <= 1000px baseline JPEG (no WebP!)
      const epubPortraitMeta = await sharp(
        path.join(outDir, 'epub-media', 'media', 'sidney-portrait.jpg')
      ).metadata();
      expect(epubPortraitMeta.width).toBe(EPUB_DEFAULT_IMAGE_MAX_EDGE_PX);
      expect(epubPortraitMeta.isProgressive).toBe(false);
      const epubScanMeta = await sharp(
        path.join(outDir, 'epub-media', 'media', 'census-1900.jpg')
      ).metadata();
      expect(epubScanMeta.format).toBe('jpeg');
      expect(epubScanMeta.width).toBe(EPUB_DEFAULT_IMAGE_MAX_EDGE_PX);

      // Single-volume archive emits book.epub and ZERO .zip files!
      const parsed = JSON.parse(stdout.join('')) as { epubTotalVolumes: number; artifactCount: number };
      expect(parsed.epubTotalVolumes).toBe(1);
      expect(parsed.artifactCount).toBe(1);
      expect(fs.existsSync(path.join(outDir, 'book.epub'))).toBe(true);
      expect(fs.readdirSync(outDir).filter((f) => f.endsWith('.zip'))).toEqual([]);

      const epubBytes = new Uint8Array(fs.readFileSync(path.join(outDir, 'book.epub')));
      const validation = await validateEpubPackageAsync(epubBytes, {
        inflateRaw: (buf) => new Uint8Array(zlib.inflateRawSync(buf)),
      });
      expect(validation.valid).toBe(true);
      expect(validation.webpEntries).toEqual([]);
      expect(validation.brokenLinks).toEqual([]);
      expect(validation.hasTocNcx).toBe(true);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  it('emits N validated EPUB volumes plus a .zip box-set under tight --epub-max-mb and registers all artifacts with KinloomServer', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'kinloom-epub-multivol-'));
    const outDir = path.join(repoDir, 'out');
    try {
      await mkdir(path.join(repoDir, 'data'), { recursive: true });
      await mkdir(path.join(repoDir, 'archive-media', 'media'), { recursive: true });

      const peopleYaml: string[] = [];
      const mediaYaml: string[] = [];
      for (let i = 1; i <= 6; i += 1) {
        const birth = 1790 + i * 18;
        const portraitFile = `ancestor-${i}.webp`;
        // High-entropy 700x700 noise ensures each baseline q75 JPEG is ~120-160 KB (non-compressible)
        const noiseBuf = makeNoisyRgbaBuffer(700, 700, i * 7919 + 17);
        const webpBuf = await sharp(noiseBuf, { raw: { width: 700, height: 700, channels: 4 } })
          .webp({ quality: 90 })
          .toBuffer();
        await writeFile(path.join(repoDir, 'archive-media', 'media', portraitFile), webpBuf);

        peopleYaml.push(
          [
            `- id: p-${i}`,
            `  slug: ancestor-${i}`,
            `  full_name: Ancestor ${i} Alder`,
            `  given_name: Ancestor ${i}`,
            '  surname: Alder',
            `  sex: ${i % 2 === 0 ? 'F' : 'M'}`,
            '  is_living: false',
            '  lineage_group: direct',
            `  birth_edtf: "${birth}"`,
            `  death_edtf: "${birth + 60}"`,
            `  portrait_url: /media/${portraitFile}`,
          ].join('\n')
        );
        mediaYaml.push(
          [
            `- id: m-${i}`,
            '  kind: family_photo',
            `  person_id: p-${i}`,
            `  file: /media/${portraitFile}`,
            `  caption: Archival portrait of Ancestor ${i} Alder`,
            '  mime_type: image/webp',
          ].join('\n')
        );
      }

      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: Alder Multi-Volume Archive',
          '  familyName: Alder',
          '  gedcomSourceName: ALDER_MULTIVOL',
          'branches: []',
        ].join('\n'),
        'utf8'
      );
      await writeFile(path.join(repoDir, 'data', 'people.yaml'), peopleYaml.join('\n'), 'utf8');
      await writeFile(path.join(repoDir, 'data', 'media.yaml'), mediaYaml.join('\n'), 'utf8');

      // Spin up a real KinloomServer to verify full upload & prebuilt manifest registration!
      const sessionSecret = 'test-cli-multivol-secret-at-least-32-chars!!';
      const ciToken = 'cli-multivol-ci-token-987654321';
      const siteConfig: KinloomSiteConfig = parseKinloomConfig({
        site: {
          title: 'Alder Multi-Volume Archive',
          familyName: 'Alder',
          gedcomSourceName: 'ALDER_MULTIVOL',
        },
        branches: [],
      });
      const ports = createInMemoryServerPorts(siteConfig);
      const server = createKinloomServer({
        siteConfig,
        mode: 'public',
        sessionSecret,
        ports: {
          ...ports,
          plugins: [
            createBookPublishingServerPlugin({
              bookBackend: makeFakeBackend(),
              ciPublishToken: ciToken,
            }),
          ],
        },
      });
      await ports.repository.upsertUser({
        email: 'member@example.org',
        display_name: 'Member',
        role: 'editor',
        added_by: 'system',
        added_at: '2026-12-01T00:00:00.000Z',
        last_login_at: '2026-12-01T00:00:00.000Z',
      });
      const memberToken = await signSessionToken({
        secret: sessionSecret,
        clock: ports.clock,
        ttlSeconds: 3600,
        payload: { kind: 'user', email: 'member@example.org', display_name: 'Member', role: 'editor' },
      });
      const memberCookie = `${getSessionCookieName(true)}=${memberToken}`;

      const serverFetch: typeof fetch = async (input, init) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        return server.fetch(req);
      };

      // Use tight 0.65 MiB cap (~681 KB) so 6 noisy 700x700 photos (~1.1 MB total) split cleanly into 2+ volumes!
      const stdout: string[] = [];
      const code = await runBookPublishSubcommand(
        [
          '--repo',
          repoDir,
          '--site-url',
          'https://alder.example',
          '--token',
          ciToken,
          '--out',
          outDir,
          '--formats',
          'epub',
          '--epub-max-mb',
          '0.65',
          '--force',
          '--json',
        ],
        {
          cwd: repoDir,
          io: { stdout: (l) => stdout.push(l), stderr: () => {} },
          fetchImpl: serverFetch,
        }
      );
      expect(code).toBe(EXIT_OK);

      const summary = JSON.parse(stdout.join('')) as {
        uploaded: boolean;
        epubTotalVolumes: number;
        artifactCount: number;
      };
      expect(summary.uploaded).toBe(true);
      expect(summary.epubTotalVolumes).toBeGreaterThanOrEqual(2);
      // N EPUB volumes + 1 .zip box-set
      expect(summary.artifactCount).toBe(summary.epubTotalVolumes + 1);

      const maxBytes = Math.round(0.65 * 1024 * 1024);
      for (let v = 1; v <= summary.epubTotalVolumes; v += 1) {
        const volFile = `book-vol-${String(v).padStart(2, '0')}.epub`;
        const volPath = path.join(outDir, volFile);
        expect(fs.existsSync(volPath)).toBe(true);
        const bytes = new Uint8Array(fs.readFileSync(volPath));
        const val = await validateEpubPackageAsync(bytes, {
          maxBytes,
          inflateRaw: (buf) => new Uint8Array(zlib.inflateRawSync(buf)),
        });
        expect(val.valid).toBe(true);
        expect(val.brokenLinks).toEqual([]);
        expect(val.webpEntries).toEqual([]);
        expect(val.hasTocNcx).toBe(true);
        expect(val.byteLength).toBeLessThanOrEqual(maxBytes);
      }

      // Verify prebuilt manifest & .zip box-set download on real KinloomServer
      const prebuiltRes = await server.fetch(
        new Request(`https://alder.example${BOOK_PUBLISHING_PREBUILT_ROUTE}`, {
          headers: { cookie: memberCookie },
        })
      );
      expect(prebuiltRes.status).toBe(200);
      const prebuiltBody = (await prebuiltRes.json()) as {
        readonly manifest: {
          readonly epubTotalVolumes: number;
          readonly artifacts: readonly {
            readonly artifactId: string;
            readonly format: string;
            readonly kind: string;
            readonly filename: string;
            readonly epubVolumeCount?: number;
            readonly kindleCompatible?: boolean;
          }[];
        };
      };
      expect(prebuiltBody.manifest.epubTotalVolumes).toBe(summary.epubTotalVolumes);
      const bundleEntry = prebuiltBody.manifest.artifacts.find((a) => a.format === 'epub-bundle');
      expect(bundleEntry).toMatchObject({
        artifactId: 'epub-bundle',
        format: 'epub-bundle',
        kind: 'epub-bundle',
        epubVolumeCount: summary.epubTotalVolumes,
        kindleCompatible: true,
      });

      const zipRes = await server.fetch(
        new Request(`https://alder.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub-bundle`, {
          headers: { cookie: memberCookie },
        })
      );
      expect(zipRes.status).toBe(200);
      expect(zipRes.headers.get('content-type')).toBe('application/zip');
      expect(zipRes.headers.get('content-disposition')).toBe(
        `attachment; filename="${bundleEntry?.filename}"`
      );
      const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
      const zipEntries = readZipEntryNames(zipBytes);
      expect(zipEntries).toContain('READ-ME.txt');
      expect(zipEntries).toContain('Volume-01.epub');
      expect(zipEntries).toContain('Volume-02.epub');
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});
