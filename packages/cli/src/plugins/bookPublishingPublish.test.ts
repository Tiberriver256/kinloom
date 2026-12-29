import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { asSha256Hex, parseKinloomConfig } from '@kinloom/core';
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
  BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE,
  createBookPublishingServerPlugin,
  createInMemoryServerPorts,
  createKinloomServer,
  getSessionCookieName,
  inspectPdfPrepress,
  signSessionToken,
} from '@kinloom/server';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { runCli } from '../cli.js';
import { EXIT_OK, EXIT_USAGE } from '../errors.js';
import { createBookPublishingCliPlugin } from './bookPublishing.js';
import {
  DEFAULT_LOCAL_MEDIA_STAGE_CONCURRENCY,
  type ImagePixelDimensions,
  PRINT_DPI_MAX_EDGE_PX,
  PRINT_GAZETTEER_THUMB_MAX_EDGE_PX,
  PRINT_INLINE_EXHIBIT_MAX_EDGE_PX,
  PRINT_PORTRAIT_CAMEO_MAX_EDGE_PX,
  planVolumeImagePixelBudget,
  printStagedRelativePath,
  readImageFileDimensionsHeader,
  runBookPublishSubcommand,
  stageLocalArchiveMedia,
  stageOptimizedEpubMediaBytes,
  stageOptimizedPrintMediaBytes,
  TYPST_VOLUME_MAX_DECODED_PIXELS,
} from './bookPublishingPublish.js';
import {
  buildBoundedTypstCommand,
  runTypstAsync,
  runTypstSync,
  supportsSystemdMemoryScope,
} from './typstRunner.js';

function findTypstBin(): string | null {
  for (const candidate of [
    process.env['KINLOOM_TYPST_BIN'] ?? '',
    'typst',
    path.join(os.homedir(), '.local', 'bin', 'typst'),
    '/usr/local/bin/typst',
  ]) {
    if (!candidate) continue;
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP48/MTAAXcAugik9sRAAAAAElFTkSuQmCC',
  'base64'
);

describe('kinloom book publish (Unified Single-IR -> Typst + EPUB CI publisher)', () => {
  it('skips rebuild cleanly when server /build-check reports up_to_date (both --json and human stdout)', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-skip-'));
    try {
      const stdout: string[] = [];
      const fetchImpl = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/build-check')) {
          return new Response(
            JSON.stringify({
              needsRebuild: false,
              reason: 'up_to_date',
              currentContentHash: 'sha256:abc1234567890def',
              publishedContentHash: 'sha256:abc1234567890def',
              engineVersion: '2.0.0',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      const typstCompile = vi.fn();
      const plugin = createBookPublishingCliPlugin({ typstCompile });
      const cmd = (plugin.commands ?? [])[0]!;
      const code = await cmd.run(
        ['publish', '--site-url', 'https://archive.example', '--token', 'secret-ci-token', '--json'],
        {
          cwd: workDir,
          io: { stdout: (l) => stdout.push(l), stderr: () => {} },
          fetchImpl,
        }
      );

      expect(code).toBe(EXIT_OK);
      expect(typstCompile).not.toHaveBeenCalled();
      expect(JSON.parse(stdout.join(''))).toMatchObject({ skipped: true, reason: 'up_to_date' });

      const humanOut: string[] = [];
      const humanCode = await cmd.run(
        ['publish', '--site-url', 'https://archive.example', '--token', 'secret-ci-token'],
        {
          cwd: workDir,
          io: { stdout: (l) => humanOut.push(l), stderr: () => {} },
          fetchImpl,
        }
      );
      expect(humanCode).toBe(EXIT_OK);
      expect(humanOut.join('\n')).toContain('Books are already up to date');
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('polls /build-check, stages remote raster/SVG media, compiles Portrait + Landscape PDFs and EPUB, and uploads to /artifacts/publish', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-pub-'));
    const stdout: string[] = [];
    let publishedBody: Record<string, unknown> | null = null;

    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/build-check')) {
        return new Response(
          JSON.stringify({
            needsRebuild: true,
            reason: 'never_published',
            currentContentHash: 'sha256:newhash999',
            publishedContentHash: null,
            engineVersion: '2.0.0',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
        return new Response(
          JSON.stringify({
            bundle: {
              schemaVersion: 1,
              generatedAt: '2026-12-09T12:00:00Z',
              people: [
                {
                  id: 'p1',
                  slug: 'p1',
                  full_name: 'Sidney Jones',
                  given_name: 'Sidney',
                  surname: 'Jones',
                  alt_names: [],
                  sex: 'M',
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
              media: [
                {
                  id: 'm-png',
                  kind: 'portrait',
                  person_id: 'p1',
                  file: '/media/sidney.png',
                  caption: 'Sidney Jones portrait',
                },
                {
                  id: 'm-svg',
                  kind: 'document',
                  person_id: 'p1',
                  file: '/media/crest.svg',
                  caption: 'Family crest',
                },
                {
                  id: 'm-missing',
                  kind: 'photo',
                  person_id: 'p1',
                  file: '/media/missing.jpg',
                  caption: 'Missing scan',
                },
                {
                  id: 'm-unsafe',
                  kind: 'photo',
                  person_id: 'p1',
                  file: '/media/../secret.jpg',
                  caption: 'Unsafe path',
                },
              ],
              narratives: [],
              kinship: [],
              residence_spans: [],
            },
            siteConfig: {
              site: {
                title: 'Jones Family Archive',
                familyName: 'Jones',
                description: 'Synthetic test archive',
                gedcomSourceName: 'JONES_ARCHIVE',
              },
              branches: [{ id: 'main', label: 'Main Line' }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('/media/sidney.png')) {
        return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.endsWith('/media/crest.svg')) {
        return new Response('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>', {
          status: 200,
          headers: { 'content-type': 'image/svg+xml' },
        });
      }
      if (url.endsWith('/media/missing.jpg')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
        return new Response(JSON.stringify({ ok: true, r2Key: 'books/test/file', byteLength: 10 }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/artifacts/publish')) {
        publishedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ ok: true }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const typstCompile = vi.fn(async ({ outputPath }: { outputPath: string }) => {
      await writeFile(outputPath, '%PDF-1.7\n%MockTypstCompiled\n');
    });

    const plugin = createBookPublishingCliPlugin({ typstCompile });
    const cmd = (plugin.commands ?? [])[0]!;
    const code = await cmd.run(
      [
        'publish',
        '--site-url',
        'https://archive.example',
        '--token',
        'secret-ci-token',
        '--out',
        workDir,
        '--force',
      ],
      {
        cwd: workDir,
        io: { stdout: (l) => stdout.push(l), stderr: () => {} },
        fetchImpl,
      }
    );

    expect(code).toBe(EXIT_OK);
    expect(typstCompile).toHaveBeenCalledTimes(4);
    expect(publishedBody).not.toBeNull();
    expect(publishedBody?.['contentHash']).toBe('sha256:newhash999');
    expect(((publishedBody?.['artifacts'] ?? []) as unknown[]).length).toBe(5);
    expect(stdout.join('\n')).toContain('Published 5 book artifact(s)');
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('runs natively via runCli in a clean directory without extensions/book-publishing/cli.mjs and supports --help', async () => {
    const cleanDir = await mkdtemp(path.join(tmpdir(), 'kinloom-clean-runner-'));
    const helpOut: string[] = [];
    const helpErr: string[] = [];
    const helpCode = await runCli(['book', 'publish', '--help'], {
      cwd: cleanDir,
      io: { stdout: (l) => helpOut.push(l), stderr: (l) => helpErr.push(l) },
    });
    expect(helpCode).toBe(EXIT_OK);
    expect(helpErr).toEqual([]);
    expect(helpOut.join('\n')).toContain('Usage: kinloom book publish [options]');

    const runOut: string[] = [];
    const runErr: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
        return new Response(
          JSON.stringify({
            needsRebuild: false,
            reason: 'up_to_date',
            currentContentHash: 'sha256:cleanhash',
            publishedContentHash: 'sha256:cleanhash',
            engineVersion: '2.0.0',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const code = await runCli(
      ['book', 'publish', '--site-url', 'https://archive.example', '--token', 'ci-secret', '--json'],
      {
        cwd: cleanDir,
        io: { stdout: (l) => runOut.push(l), stderr: (l) => runErr.push(l) },
        fetchImpl,
      }
    );
    expect(code).toBe(EXIT_OK);
    expect(runErr).toEqual([]);
    expect(JSON.parse(runOut.join(''))).toMatchObject({ skipped: true, contentHash: 'sha256:cleanhash' });
    fs.rmSync(cleanDir, { recursive: true, force: true });
  });

  it('falls back to /api/bundle when older server returns 404 on /api/plugins/book-publishing/bundle and validates auth/upload errors', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-fallback-'));
    const requestedUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
        return new Response(
          JSON.stringify({
            needsRebuild: true,
            reason: 'never_published',
            currentContentHash: 'sha256:fallback123',
            publishedContentHash: null,
            engineVersion: '2.0.0',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.endsWith('/api/bundle')) {
        return new Response(
          JSON.stringify({
            meta: { site_title: 'Legacy Server Archive', family_name: 'Alder' },
            schemaVersion: 1,
            generatedAt: '2026-12-09T12:00:00Z',
            people: [],
            events: [],
            places: [],
            sources: [],
            media: [],
            narratives: [],
            kinship: [],
            residence_spans: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const plugin = createBookPublishingCliPlugin();
    const cmd = (plugin.commands ?? [])[0]!;
    const helpOut: string[] = [];
    expect(
      await cmd.run(['publish', '--help'], {
        cwd: workDir,
        io: { stdout: (l) => helpOut.push(l), stderr: () => {} },
      })
    ).toBe(EXIT_OK);
    expect(helpOut.join('\n')).toContain('Usage: kinloom book publish [options]');

    const code = await cmd.run(
      [
        'publish',
        '--site-url',
        'https://archive.example',
        '--token',
        'secret-ci-token',
        '--formats',
        'epub',
        '--out',
        workDir,
        '--json',
      ],
      {
        cwd: workDir,
        io: { stdout: () => {}, stderr: () => {} },
        fetchImpl,
      }
    );
    expect(code).toBe(EXIT_OK);
    expect(requestedUrls).toEqual([
      `https://archive.example${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`,
      `https://archive.example${BOOK_PUBLISHING_BUNDLE_ROUTE}`,
      'https://archive.example/api/bundle',
      `https://archive.example${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?contentHash=sha256%3Afallback123&filename=book.epub`,
      `https://archive.example${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`,
    ]);

    // Missing token error
    const missingTokErr: string[] = [];
    expect(
      await runCli(['book', 'publish', '--site-url', 'https://archive.example'], {
        cwd: workDir,
        io: { stdout: () => {}, stderr: (l) => missingTokErr.push(l) },
      })
    ).toBe(EXIT_USAGE);
    expect(missingTokErr.join('\n')).toContain('requires --token');

    // Build check HTTP 500 error
    const check500Err: string[] = [];
    expect(
      await runCli(['book', 'publish', '--site-url', 'https://archive.example', '--token', 'tok'], {
        cwd: workDir,
        io: { stdout: () => {}, stderr: (l) => check500Err.push(l) },
        fetchImpl: vi.fn(async () => new Response('Server down', { status: 503 })) as unknown as typeof fetch,
      })
    ).toBe(EXIT_USAGE);
    expect(check500Err.join('\n')).toContain('Build check failed with HTTP 503');

    // Bundle HTTP 401 error
    const unauthorizedErr: string[] = [];
    const failCode = await runCli(
      ['book', 'publish', '--site-url', 'https://archive.example', '--token', 'bad-token'],
      {
        cwd: workDir,
        io: { stdout: () => {}, stderr: (l) => unauthorizedErr.push(l) },
        fetchImpl: vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
            return new Response(
              JSON.stringify({
                needsRebuild: true,
                reason: 'never_published',
                currentContentHash: 'sha256:x',
                publishedContentHash: null,
                engineVersion: '2.0.0',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response('Unauthorized', { status: 401 });
        }) as unknown as typeof fetch,
      }
    );
    expect(failCode).toBe(EXIT_USAGE);
    expect(unauthorizedErr.join('\n')).toContain('Failed to fetch archive bundle (HTTP 401)');

    // Upload HTTP 500 error
    const uploadErr: string[] = [];
    expect(
      await runCli(
        [
          'book',
          'publish',
          '--site-url',
          'https://archive.example',
          '--token',
          'tok',
          '--formats',
          'epub',
          '--out',
          workDir,
        ],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: (l) => uploadErr.push(l) },
          fetchImpl: vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
              return new Response(
                JSON.stringify({
                  needsRebuild: true,
                  reason: 'stale',
                  currentContentHash: 'sha256:x',
                  publishedContentHash: null,
                  engineVersion: '2.0.0',
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              );
            }
            if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
              return new Response(
                JSON.stringify({
                  schemaVersion: 1,
                  generatedAt: '2026-12-09T12:00:00Z',
                  people: [],
                  events: [],
                  places: [],
                  sources: [],
                  media: [],
                  narratives: [],
                  kinship: [],
                  residence_spans: [],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response('R2 Bucket Quota Exceeded', { status: 507 });
          }) as unknown as typeof fetch,
        }
      )
    ).toBe(EXIT_USAGE);
    expect(uploadErr.join('\n')).toContain('Artifact upload failed with HTTP 507');
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('compiles a local --repo archive with public/media assets and real 2-pass Typst when installed', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'kinloom-local-book-repo-'));
    const outDir = path.join(repoDir, 'out-books');
    try {
      await mkdir(path.join(repoDir, 'data'), { recursive: true });
      await mkdir(path.join(repoDir, 'public', 'media'), { recursive: true });
      await writeFile(path.join(repoDir, 'public', 'media', 'portrait.png'), TINY_PNG_BYTES);
      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: Local Alder Archive',
          '  familyName: Alder',
          '  description: Local CLI book build test',
          '  gedcomSourceName: ALDER_LOCAL',
          'branches:',
          '  - id: alder',
          '    label: Alder Line',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(repoDir, 'data', 'people.yaml'),
        [
          '  - id: p_clara',
          '    slug: clara-alder',
          '    full_name: Clara Alder',
          '    given_name: Clara',
          '    surname: Alder',
          '    sex: F',
          '    birth_edtf: "1845"',
          '    death_edtf: "1918"',
          '    is_living: false',
          '    lineage_group: ancestor',
          '    branch: alder',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(repoDir, 'data', 'media.yaml'),
        [
          '  - id: m_clara',
          '    kind: portrait',
          '    person_id: p_clara',
          '    file: /media/portrait.png',
          '    caption: Clara Alder studio portrait',
        ].join('\n'),
        'utf8'
      );

      const typstBin = findTypstBin();
      const formats = typstBin ? 'portrait-pdf,epub' : 'epub';
      const args = [
        'publish',
        '--repo',
        repoDir,
        '--out',
        outDir,
        '--edition',
        'private',
        '--formats',
        formats,
        '--json',
        ...(typstBin ? ['--typst-bin', typstBin] : []),
      ];

      const plugin = createBookPublishingCliPlugin();
      const cmd = (plugin.commands ?? [])[0]!;
      const stdout: string[] = [];
      const code = await cmd.run(args, {
        cwd: repoDir,
        io: { stdout: (l) => stdout.push(l), stderr: () => {} },
      });
      expect(code).toBe(EXIT_OK);
      const parsed = JSON.parse(stdout.join('')) as {
        uploaded: boolean;
        totalPeople: number;
        artifactCount: number;
      };
      expect(parsed.uploaded).toBe(false);
      expect(parsed.totalPeople).toBe(1);
      expect(parsed.artifactCount).toBe(typstBin ? 3 : 1);
      expect(fs.existsSync(path.join(outDir, 'book.epub'))).toBe(true);
      const epubBytes = new Uint8Array(fs.readFileSync(path.join(outDir, 'book.epub')));
      const zipView = new DataView(epubBytes.buffer, epubBytes.byteOffset, epubBytes.byteLength);
      const textDecoder = new TextDecoder();
      const { inflateRawSync } = await import('node:zlib');
      const epubEntries = new Map<string, Uint8Array>();
      let zipOff = 0;
      while (zipOff + 30 <= epubBytes.byteLength && zipView.getUint32(zipOff, true) === 0x04034b50) {
        const method = zipView.getUint16(zipOff + 8, true);
        const compSize = zipView.getUint32(zipOff + 18, true);
        const nameLen = zipView.getUint16(zipOff + 26, true);
        const extraLen = zipView.getUint16(zipOff + 28, true);
        const name = textDecoder.decode(epubBytes.subarray(zipOff + 30, zipOff + 30 + nameLen));
        const dataStart = zipOff + 30 + nameLen + extraLen;
        const payload = epubBytes.subarray(dataStart, dataStart + compSize);
        epubEntries.set(name, method === 8 ? new Uint8Array(inflateRawSync(payload)) : payload);
        zipOff = dataStart + compSize;
      }
      const cliOpf = textDecoder.decode(epubEntries.get('OEBPS/content.opf'));
      expect(cliOpf).toContain('<meta name="cover" content="cover-image"/>');
      expect(cliOpf).toContain(
        '<item id="cover-image" href="media/cover.jpg" media-type="image/jpeg" properties="cover-image"/>'
      );
      const cliCoverJpg = epubEntries.get('OEBPS/media/cover.jpg');
      expect(cliCoverJpg).toBeDefined();
      expect(cliCoverJpg?.[0]).toBe(0xff);
      expect(cliCoverJpg?.[1]).toBe(0xd8);
      const coverMeta = await sharp(Buffer.from(cliCoverJpg!)).metadata();
      expect(coverMeta.width).toBe(1000);
      expect(coverMeta.height).toBe(1600);
      expect(coverMeta.isProgressive).toBe(false);
      if (typstBin) {
        expect(fs.existsSync(path.join(outDir, 'book-portrait-v1.pdf'))).toBe(true);
        expect(fs.existsSync(path.join(outDir, 'book-portrait-v1-cover.pdf'))).toBe(true);
      }
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('self-heals spilled dossier openers between Pass 1 and Pass 2 (0.84 then retry to 0.72) from <kinloom-layout-report>', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'kinloom-opener-heal-'));
    const outDir = path.join(repoDir, 'out-books');
    try {
      await mkdir(path.join(repoDir, 'data'), { recursive: true });
      await mkdir(path.join(repoDir, 'public', 'media'), { recursive: true });
      await writeFile(path.join(repoDir, 'public', 'media', 'portrait.png'), TINY_PNG_BYTES);
      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: Synthetic Opener Heal Archive',
          '  familyName: Morgan',
          '  description: Synthetic test for Pass-1 opener spill self-healing',
          '  gedcomSourceName: MORGAN_SYNTH',
          'branches:',
          '  - id: morgan',
          '    label: Morgan Line',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(repoDir, 'data', 'people.yaml'),
        [
          '  - id: p_sidney',
          '    slug: sidney-morgan',
          '    full_name: Sidney Morgan',
          '    given_name: Sidney',
          '    surname: Morgan',
          '    sex: F',
          '    birth_edtf: "1840"',
          '    death_edtf: "1915"',
          '    is_living: false',
          '    lineage_group: ancestor',
          '    branch: morgan',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(repoDir, 'data', 'media.yaml'),
        [
          '  - id: m_sidney',
          '    kind: portrait',
          '    person_id: p_sidney',
          '    file: /media/portrait.png',
          '    caption: Sidney Morgan studio portrait',
        ].join('\n'),
        'utf8'
      );
      const longPara = (prefix: string) =>
        `${prefix} ${'Cedar Valley township archival ledger documented homestead boundaries and probate records across decades. '.repeat(9)}`;
      await writeFile(
        path.join(repoDir, 'data', 'narratives.yaml'),
        [
          '  - id: nar_sidney',
          '    slug: nar-sidney',
          '    subject_person_id: p_sidney',
          '    person_ids: [p_sidney]',
          '    title: Biography of Sidney Morgan',
          '    body_md: |',
          `      ${longPara('First paragraph:')}`,
          '',
          `      ${longPara('Second paragraph:')}`,
          '',
          `      ${longPara('Third paragraph:')}`,
          '',
          `      ${longPara('Fourth paragraph:')}`,
          '',
          `      ${longPara('Fifth paragraph:')}`,
        ].join('\n'),
        'utf8'
      );

      const interiorSources: string[] = [];
      const typstCompile = vi.fn(
        async ({ inputPath, outputPath }: { inputPath: string; outputPath: string }) => {
          if (!inputPath.endsWith('-cover.typ')) {
            interiorSources.push(fs.readFileSync(inputPath, 'utf8'));
          }
          await writeFile(outputPath, '%PDF-1.7\n%MockCompiled\n');
        }
      );

      let introspectCall = 0;
      const typstIntrospect = vi.fn(async () => {
        introspectCall += 1;
        // Call 1 (after Pass 1): report opener spill -> triggers 0.84 tighten
        // Call 2 (after 0.84 heal): still spilling -> triggers retry down to 0.72
        // Call 3 (after 0.72 heal): healed!
        const endPage = introspectCall <= 2 ? 11 : 10;
        return {
          chartFolios: { 'Chart 1': 'v' },
          personPages: { p_sidney: 10 },
          layoutReport: [
            {
              val: { kind: 'dossier-opener-start', id: 'p_sidney', name: 'Sidney Morgan' },
              physPage: 10,
              bodyPage: 10,
              xPt: 72,
              yPt: 72,
            },
            {
              val: { kind: 'dossier-opener-rail-end', id: 'p_sidney' },
              physPage: 10,
              bodyPage: 10,
              xPt: 72,
              yPt: 400,
            },
            {
              val: { kind: 'dossier-opener-main-end', id: 'p_sidney' },
              physPage: endPage,
              bodyPage: endPage,
              xPt: 260,
              yPt: 180,
            },
            {
              val: { kind: 'dossier-end', id: 'p_sidney' },
              physPage: 12,
              bodyPage: 12,
              xPt: 72,
              yPt: 300,
            },
          ],
        };
      });

      const plugin = createBookPublishingCliPlugin({ typstCompile, typstIntrospect });
      const cmd = (plugin.commands ?? [])[0]!;
      const code = await cmd.run(
        ['publish', '--repo', repoDir, '--out', outDir, '--formats', 'portrait-pdf', '--json'],
        {
          cwd: repoDir,
          io: { stdout: () => {}, stderr: () => {} },
        }
      );

      expect(code).toBe(EXIT_OK);
      // Pass 1 (1.0) -> Heal 1 (0.84) -> Heal 2 (0.72) -> Pass 2 (0.72 + resolved page map)
      expect(interiorSources.length).toBe(4);
      expect(typstIntrospect).toHaveBeenCalledTimes(3);

      // Extract the portrait max-height emitted in the dossier opener rail to verify 1.0 -> 0.84 -> 0.72 tightening
      const portraitHeights = interiorSources.map((src) => {
        const start = src.indexOf('dossier-opener-start');
        const end = src.indexOf('dossier-opener-rail-end');
        const railSlice = start >= 0 && end > start ? src.slice(start, end) : '';
        const m = /#kin-tight-art\("\/media\/portrait\.png(?:\.jpg)?",[^,]+,\s*([0-9.]+in)/.exec(railSlice);
        return m?.[1] ?? null;
      });
      expect(portraitHeights[0]).toBe('2.02in');
      expect(portraitHeights[1]).toBe('1.70in');
      expect(portraitHeights[2]).toBe('1.51in');
      expect(portraitHeights[3]).toBe('1.51in');

      // Verify Pass 1 packed more opener text before continuation than tightened 0.72 Pass 2
      const openerChunkLen = (src: string) => {
        const start = src.indexOf('dossier-opener-start');
        const end = src.indexOf('dossier-opener-main-end');
        return start >= 0 && end > start ? end - start : 0;
      };
      expect(openerChunkLen(interiorSources[3] ?? '')).toBeLessThan(openerChunkLen(interiorSources[0] ?? ''));
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('wraps Typst commands with bounded memory scope, job caps, and serialized lock recovery', async () => {
    const capped = buildBoundedTypstCommand('typst', ['compile', 'in.typ', 'out.pdf'], {
      memoryMax: '3G',
      jobs: '2',
      useSystemdScope: true,
    });
    expect(capped.cmd).toBe('systemd-run');
    expect(capped.args).toEqual([
      '--user',
      '--scope',
      '-q',
      '-p',
      'MemoryMax=3G',
      '-p',
      'MemorySwapMax=0',
      '--',
      'typst',
      'compile',
      '-j',
      '2',
      'in.typ',
      'out.pdf',
    ]);

    const direct = buildBoundedTypstCommand('typst', ['eval', '-j', '1', '1+1'], {
      useSystemdScope: false,
    });
    expect(direct.cmd).toBe('typst');
    expect(direct.args).toEqual(['eval', '-j', '1', '1+1']);

    expect(supportsSystemdMemoryScope({ KINLOOM_TYPST_DISABLE_CGROUP: '1' })).toBe(false);

    // Exercise sync + async lock acquisition and stale dead-PID lock cleanup cleanly
    const lockDir = await mkdtemp(path.join(tmpdir(), 'kinloom-lock-test-'));
    const lockPath = path.join(lockDir, 'test.lock');
    try {
      await writeFile(lockPath, '99999999\n0\n', 'utf8');
      const syncOut = runTypstSync(process.execPath, ['-e', 'process.stdout.write("ok-sync")'], {
        lockPath,
        useSystemdScope: false,
      });
      expect(syncOut).toBe('ok-sync');
      expect(fs.existsSync(lockPath)).toBe(false);

      await writeFile(lockPath, '99999999\n0\n', 'utf8');
      const asyncRes = await runTypstAsync(process.execPath, ['-e', 'process.stdout.write("ok-async")'], {
        lockPath,
        useSystemdScope: false,
      });
      expect(asyncRes.stdout).toBe('ok-async');
      expect(fs.existsSync(lockPath)).toBe(false);
    } finally {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }
  });

  it('adopts server-declared private edition automatically on --site-url, strips living portraits, and blocks private builds on public sites', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-priv-adopt-'));
    let publishedBody: Record<string, unknown> | null = null;
    const emittedTypSources: string[] = [];

    const privateFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
        return new Response(
          JSON.stringify({
            needsRebuild: true,
            reason: 'never_published',
            edition: 'private',
            currentContentHash: 'sha256:privhash001',
            publishedContentHash: null,
            engineVersion: '2.3.1',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
        return new Response(
          JSON.stringify({
            edition: 'private',
            bundle: {
              schemaVersion: 1,
              generatedAt: '2026-12-13T00:00:00Z',
              people: [
                {
                  id: 'p_parent',
                  slug: 'p-parent',
                  full_name: 'Sidney Jones',
                  given_name: 'Sidney',
                  surname: 'Jones',
                  alt_names: [],
                  sex: 'M',
                  birth_edtf: '1920',
                  death_edtf: '1995',
                  is_living: false,
                  lineage_group: 'pivot',
                  primary_place_id: null,
                },
                {
                  id: 'p_living_child',
                  slug: 'p-living-child',
                  full_name: 'Alex Jones',
                  given_name: 'Alex',
                  surname: 'Jones',
                  alt_names: [],
                  sex: 'F',
                  birth_edtf: '1952-07-19',
                  death_edtf: '',
                  is_living: true,
                  lineage_group: 'direct',
                  primary_place_id: null,
                  portrait_url: '/media/alex-living.png',
                },
              ],
              events: [],
              places: [],
              sources: [],
              media: [
                {
                  id: 'm_living',
                  kind: 'portrait',
                  person_id: 'p_living_child',
                  person_ids: ['p_living_child'],
                  file: '/media/alex-living.png',
                  caption: 'Secret living portrait',
                },
              ],
              narratives: [],
              kinship: [{ from: 'p_parent', to: 'p_living_child', relation: 'parent' }],
              residence_spans: [],
            },
            siteConfig: {
              site: {
                title: 'Jones Family Archive',
                familyName: 'Jones',
                description: 'Synthetic private test archive',
                gedcomSourceName: 'JONES_ARCHIVE',
              },
              branches: [{ id: 'main', label: 'Main Line' }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('/media/alex-living.png')) {
        return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
        return new Response(JSON.stringify({ ok: true, r2Key: 'books/priv/file', byteLength: 10 }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
        publishedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ ok: true }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const typstCompile = vi.fn(
      async ({ inputPath, outputPath }: { inputPath: string; outputPath: string }) => {
        emittedTypSources.push(fs.readFileSync(inputPath, 'utf8'));
        await writeFile(outputPath, '%PDF-1.7\n%MockTypst\n');
      }
    );

    const plugin = createBookPublishingCliPlugin({ typstCompile });
    const cmd = (plugin.commands ?? [])[0]!;
    const outLines: string[] = [];
    try {
      const code = await cmd.run(
        [
          'publish',
          '--site-url',
          'https://private.example',
          '--token',
          'secret-ci-token',
          '--formats',
          'portrait-pdf,epub',
          '--out',
          workDir,
          '--json',
        ],
        {
          cwd: workDir,
          io: { stdout: (l) => outLines.push(l), stderr: () => {} },
          fetchImpl: privateFetch,
        }
      );

      expect(code).toBe(EXIT_OK);
      expect(publishedBody?.['edition']).toBe('private');
      expect(JSON.parse(outLines.join(''))).toMatchObject({ edition: 'private', totalPeople: 1 });
      const interiorTyp = emittedTypSources[0] ?? '';
      // Minimal living link present (b. 1952), NEVER exact birthdate or living portrait!
      expect(interiorTyp).toContain('Alex Jones');
      expect(interiorTyp).toContain('b. 1952');
      expect(interiorTyp).not.toContain('1952-07-19');
      expect(interiorTyp).not.toContain('alex-living.png');

      // Explicitly passing --edition private against a server declaring edition='public' MUST fail fast
      const publicFetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              needsRebuild: true,
              reason: 'never_published',
              edition: 'public',
              currentContentHash: 'sha256:pubhash001',
              publishedContentHash: null,
              engineVersion: '2.3.1',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      ) as unknown as typeof fetch;

      await expect(
        cmd.run(
          [
            'publish',
            '--site-url',
            'https://public.example',
            '--token',
            'secret-ci-token',
            '--edition',
            'private',
            '--out',
            workDir,
          ],
          {
            cwd: workDir,
            io: { stdout: () => {}, stderr: () => {} },
            fetchImpl: publicFetch,
          }
        )
      ).rejects.toThrow(/Refusing to compile a private-edition book for a public Kinloom archive site/);

      // When /build-check omits edition, adopt edition from /bundle (and still block --edition private on public /bundle)
      const bundleOnlyFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(
            JSON.stringify({
              needsRebuild: true,
              reason: 'never_published',
              currentContentHash: 'sha256:privhash002',
              publishedContentHash: null,
              engineVersion: '2.3.1',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return privateFetch(input, init);
      }) as unknown as typeof fetch;

      const out2: string[] = [];
      const code2 = await cmd.run(
        [
          'publish',
          '--site-url',
          'https://private.example',
          '--token',
          'secret-ci-token',
          '--formats',
          'epub',
          '--out',
          workDir,
          '--json',
        ],
        {
          cwd: workDir,
          io: { stdout: (l) => out2.push(l), stderr: () => {} },
          fetchImpl: bundleOnlyFetch,
        }
      );
      expect(code2).toBe(EXIT_OK);
      expect(JSON.parse(out2.join(''))).toMatchObject({ edition: 'private' });

      const bundlePublicFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(
            JSON.stringify({
              needsRebuild: true,
              reason: 'never_published',
              currentContentHash: 'sha256:pubhash002',
              publishedContentHash: null,
              engineVersion: '2.3.1',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(
            JSON.stringify({
              edition: 'public',
              bundle: {
                schemaVersion: 1,
                generatedAt: '2026-12-13T00:00:00Z',
                people: [],
                events: [],
                places: [],
                sources: [],
                media: [],
                narratives: [],
                kinship: [],
                residence_spans: [],
              },
              siteConfig: {
                site: {
                  title: 'Jones Family Archive',
                  familyName: 'Jones',
                  description: 'Synthetic public test archive',
                  gedcomSourceName: 'JONES_ARCHIVE',
                },
                branches: [{ id: 'main', label: 'Main Line' }],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      await expect(
        cmd.run(
          [
            'publish',
            '--site-url',
            'https://public.example',
            '--token',
            'secret-ci-token',
            '--edition',
            'private',
            '--out',
            workDir,
          ],
          {
            cwd: workDir,
            io: { stdout: () => {}, stderr: () => {} },
            fetchImpl: bundlePublicFetch,
          }
        )
      ).rejects.toThrow(/Refusing to compile a private-edition book for a public Kinloom archive site/);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('downscales large raster scans to <= 1400px print DPI during staging while preserving SVGs, tiny images, and sharp-unavailable fallback', async () => {
    const largeJpeg = new Uint8Array(
      await sharp({
        create: { width: 2400, height: 1600, channels: 3, background: { r: 120, g: 95, b: 70 } },
      })
        .jpeg({ quality: 95 })
        .toBuffer()
    );
    const largePng = new Uint8Array(
      await sharp({
        create: { width: 2000, height: 2600, channels: 4, background: { r: 40, g: 60, b: 90, alpha: 1 } },
      })
        .png({ compressionLevel: 1 })
        .toBuffer()
    );
    const smallPng = new Uint8Array(
      await sharp({
        create: { width: 320, height: 240, channels: 4, background: { r: 200, g: 190, b: 170, alpha: 1 } },
      })
        .png()
        .toBuffer()
    );
    const svgBytes = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>'
    );

    // 1. Direct staging helper assertions
    const stagedJpg = await stageOptimizedPrintMediaBytes(largeJpeg, '.jpg');
    expect(stagedJpg.downscaled).toBe(true);
    const jpgMeta = await sharp(Buffer.from(stagedJpg.bytes)).metadata();
    expect(jpgMeta.width).toBe(PRINT_DPI_MAX_EDGE_PX);
    expect(jpgMeta.height).toBeLessThanOrEqual(PRINT_DPI_MAX_EDGE_PX);

    const stagedPng = await stageOptimizedPrintMediaBytes(largePng, '.png');
    expect(stagedPng.downscaled).toBe(true);
    expect(stagedPng.ext).toBe('.jpg');
    expect(stagedPng.formatNormalized).toBe(true);
    const pngMeta = await sharp(Buffer.from(stagedPng.bytes)).metadata();
    expect(pngMeta.format).toBe('jpeg');
    expect(pngMeta.height).toBe(PRINT_DPI_MAX_EDGE_PX);
    expect(pngMeta.width).toBeLessThanOrEqual(PRINT_DPI_MAX_EDGE_PX);

    const stagedSmallPng = await stageOptimizedPrintMediaBytes(smallPng, '.png');
    expect(stagedSmallPng.downscaled).toBe(false);
    expect(stagedSmallPng.ext).toBe('.jpg');
    expect(stagedSmallPng.formatNormalized).toBe(true);
    const smallPngMeta = await sharp(Buffer.from(stagedSmallPng.bytes)).metadata();
    expect(smallPngMeta.format).toBe('jpeg');
    expect(smallPngMeta.width).toBe(320);
    expect(smallPngMeta.height).toBe(240);

    const smallJpegPass = new Uint8Array(
      await sharp({
        create: { width: 320, height: 240, channels: 3, background: { r: 200, g: 190, b: 170 } },
      })
        .jpeg({ quality: 84 })
        .toBuffer()
    );
    const stagedSmallJpg = await stageOptimizedPrintMediaBytes(smallJpegPass, '.jpg');
    expect(stagedSmallJpg.downscaled).toBe(false);
    expect(stagedSmallJpg.formatNormalized).toBe(false);
    expect(stagedSmallJpg.bytes).toBe(smallJpegPass);

    const stagedSvg = await stageOptimizedPrintMediaBytes(svgBytes, '.svg');
    expect(stagedSvg.downscaled).toBe(false);
    expect(stagedSvg.bytes).toBe(svgBytes);

    // Graceful fallback when sharp is unavailable
    const fallbackRes = await stageOptimizedPrintMediaBytes(largeJpeg, '.jpg', async () => null);
    expect(fallbackRes.downscaled).toBe(false);
    expect(fallbackRes.bytes).toBe(largeJpeg);

    // 2. End-to-end local --repo publish stages downscaled raster copy into outDir/media
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-sharp-stage-'));
    try {
      const repoDir = path.join(workDir, 'repo');
      const dataDir = path.join(repoDir, 'data');
      const pubMediaDir = path.join(repoDir, 'public', 'media');
      const outDir = path.join(workDir, 'out');
      await mkdir(dataDir, { recursive: true });
      await mkdir(pubMediaDir, { recursive: true });

      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: Mercer Family Archive',
          '  familyName: Mercer',
          '  description: Synthetic Mercer family history explorer',
          '  gedcomSourceName: MERCER_ARCHIVE',
          'branches:',
          '  - id: main',
          '    label: Main Line',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'people.yaml'),
        [
          '- id: p_mercer',
          '  slug: p-mercer',
          '  full_name: Hollis Mercer',
          '  given_name: Hollis',
          '  surname: Mercer',
          '  sex: M',
          '  birth_edtf: "1845"',
          '  death_edtf: "1919"',
          '  is_living: false',
          '  lineage_group: main',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'media.yaml'),
        [
          '- id: m_big',
          '  kind: portrait',
          '  person_id: p_mercer',
          '  file: /media/hollis-raw-scan.jpg',
          '  caption: Hollis Mercer portrait',
          '- id: m_svg',
          '  kind: document_scan',
          '  person_id: p_mercer',
          '  file: /media/seal.svg',
          '  caption: County seal',
        ].join('\n'),
        'utf8'
      );
      await writeFile(path.join(pubMediaDir, 'hollis-raw-scan.jpg'), largeJpeg);
      await writeFile(path.join(pubMediaDir, 'seal.svg'), svgBytes);

      const typstCompile = vi.fn(async ({ outputPath }: { outputPath: string }) => {
        await writeFile(outputPath, '%PDF-1.7\n%MockCompiled\n');
      });
      const plugin = createBookPublishingCliPlugin({ typstCompile });
      const cmd = (plugin.commands ?? [])[0]!;
      const exitCode = await cmd.run(
        ['publish', '--repo', repoDir, '--out', outDir, '--formats', 'portrait-pdf'],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: () => {} },
        }
      );
      expect(exitCode).toBe(EXIT_OK);

      const stagedFile = path.join(outDir, 'media', 'hollis-raw-scan.jpg');
      expect(fs.existsSync(stagedFile)).toBe(true);
      const stagedMeta = await sharp(stagedFile).metadata();
      expect(stagedMeta.width).toBe(PRINT_DPI_MAX_EDGE_PX);
      expect(stagedMeta.height).toBeLessThanOrEqual(PRINT_DPI_MAX_EDGE_PX);
      expect(fs.existsSync(path.join(outDir, 'media', 'seal.svg'))).toBe(true);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('publishes real embedded images end-to-end against a real private KinloomServer using ci-media, streaming PUT, and chunked multipart upload while excluding living-person photos', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-real-priv-e2e-'));
    try {
      const ciToken = 'real-private-ci-publish-token-xyz-987654';
      const sessionSecret = 'private-e2e-session-secret-at-least-32-chars!!';
      const siteConfig = parseKinloomConfig({
        site: {
          title: 'Jones Private Family Archive',
          familyName: 'Jones',
          description: 'Synthetic private archive for E2E book publishing test',
          gedcomSourceName: 'JONES_PRIVATE_ARCHIVE',
        },
        branches: [{ id: 'main', label: 'Main Line' }],
      });
      const ports = createInMemoryServerPorts(siteConfig);
      await ports.repository.upsertUser({
        email: 'member@example.com',
        role: 'editor',
        display_name: 'Family Member',
        added_by: 'system',
        added_at: ports.clock.nowIso(),
        last_login_at: null,
      });

      const deceasedPortraitJpeg = new Uint8Array(
        await sharp({
          create: { width: 240, height: 320, channels: 3, background: { r: 105, g: 82, b: 64 } },
        })
          .jpeg({ quality: 90 })
          .toBuffer()
      );
      const deceasedExhibitPng = new Uint8Array(
        await sharp({
          create: { width: 300, height: 200, channels: 4, background: { r: 60, g: 90, b: 120, alpha: 1 } },
        })
          .png()
          .toBuffer()
      );
      const livingPortraitPng = new Uint8Array(
        await sharp({
          create: { width: 200, height: 200, channels: 4, background: { r: 180, g: 40, b: 40, alpha: 1 } },
        })
          .png()
          .toBuffer()
      );

      const sidneyPerson = {
        id: 'per_sidney_jones',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: [],
        sex: 'M' as const,
        birth_edtf: '1850-03-14',
        death_edtf: '1920-11-02',
        is_living: false,
        lineage_group: 'main',
        primary_place_id: null,
        portrait_url: '/media/sidney-portrait.jpg',
      };
      const alexPerson = {
        id: 'per_alex_jones',
        slug: 'alex-jones',
        full_name: 'Alex Jones',
        given_name: 'Alex',
        surname: 'Jones',
        alt_names: [],
        sex: 'F' as const,
        birth_edtf: '1985-07-19',
        death_edtf: '',
        is_living: true,
        lineage_group: 'main',
        primary_place_id: null,
        portrait_url: '/media/alex-living.png',
      };
      await ports.repository.commitAtomicMutations({
        batch_id: null,
        author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
        nowIso: ports.clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: sidneyPerson.id,
            slug: sidneyPerson.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed deceased ancestor',
            has_primary_source: false,
            before_json: null,
            after_json: sidneyPerson,
          },
          {
            entity_type: 'person',
            entity_id: alexPerson.id,
            slug: alexPerson.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed living relative',
            has_primary_source: false,
            before_json: null,
            after_json: alexPerson,
          },
          {
            entity_type: 'media',
            entity_id: 'med_sidney_portrait',
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed deceased portrait',
            has_primary_source: false,
            before_json: null,
            after_json: {
              id: 'med_sidney_portrait',
              kind: 'portrait',
              person_id: sidneyPerson.id,
              person_ids: [sidneyPerson.id],
              file: '/media/sidney-portrait.jpg',
              caption: 'Sidney Jones studio portrait',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_sidney_exhibit',
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed deceased exhibit',
            has_primary_source: false,
            before_json: null,
            after_json: {
              id: 'med_sidney_exhibit',
              kind: 'family_photo',
              person_id: sidneyPerson.id,
              person_ids: [sidneyPerson.id],
              file: '/media/sidney-homestead.png',
              caption: 'Sidney Jones homestead photograph',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_alex_living',
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed living portrait',
            has_primary_source: false,
            before_json: null,
            after_json: {
              id: 'med_alex_living',
              kind: 'portrait',
              person_id: alexPerson.id,
              person_ids: [alexPerson.id],
              file: '/media/alex-living.png',
              caption: 'Living person private portrait',
            },
          },
          {
            entity_type: 'kinship_edge',
            entity_id: `${sidneyPerson.id}|${alexPerson.id}|parent`,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed parent-child kinship',
            has_primary_source: false,
            before_json: null,
            after_json: {
              from: sidneyPerson.id,
              to: alexPerson.id,
              relation: 'parent',
            },
          },
        ],
      });

      await ports.mediaStore.put({
        key: 'media/sidney-portrait.jpg',
        body: deceasedPortraitJpeg,
        contentType: 'image/jpeg',
        sha256: asSha256Hex('a'.repeat(64)),
      });
      await ports.mediaStore.put({
        key: 'media/sidney-homestead.png',
        body: deceasedExhibitPng,
        contentType: 'image/png',
        sha256: asSha256Hex('b'.repeat(64)),
      });
      await ports.mediaStore.put({
        key: 'media/alex-living.png',
        body: livingPortraitPng,
        contentType: 'image/png',
        sha256: asSha256Hex('c'.repeat(64)),
      });

      const server = createKinloomServer({
        siteConfig,
        mode: 'private',
        sessionSecret,
        ports: {
          ...ports,
          plugins: [createBookPublishingServerPlugin({ ciPublishToken: ciToken })],
        },
      });

      // Verify core /media/* still rejects CI token with 401 on private archive
      const rawCoreRes = await server.fetch(
        new Request('https://private.example/media/sidney-portrait.jpg', {
          headers: { authorization: `Bearer ${ciToken}` },
        })
      );
      expect(rawCoreRes.status).toBe(401);

      // Verify /ci-media fails closed with 404 on living-person portraits (defense in depth)
      const ciLivingRes = await server.fetch(
        new Request(`https://private.example${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/alex-living.png`, {
          headers: { authorization: `Bearer ${ciToken}` },
        })
      );
      expect(ciLivingRes.status).toBe(404);
      expect(ciLivingRes.headers.get('x-kinloom-ci-media')).toBe('1');

      const seenRoutes: string[] = [];
      const realServerFetch: typeof fetch = async (input, init) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        const parsed = new URL(req.url);
        seenRoutes.push(`${req.method.toUpperCase()} ${parsed.pathname}`);
        return server.fetch(req);
      };

      const typstBin = findTypstBin();
      const formats = typstBin ? 'portrait-pdf,epub' : 'epub';
      const outDirSingle = path.join(workDir, 'out-single');
      const stdoutSingle: string[] = [];

      // Pass A: streaming single-artifact PUT (threshold high)
      const codeSingle = await runBookPublishSubcommand(
        [
          '--site-url',
          'https://private.example',
          '--token',
          ciToken,
          '--formats',
          formats,
          '--out',
          outDirSingle,
          ...(typstBin ? ['--typst-bin', typstBin] : []),
        ],
        {
          cwd: workDir,
          io: { stdout: (line) => stdoutSingle.push(line), stderr: () => {} },
          fetchImpl: realServerFetch,
        },
        {
          multipartThresholdBytes: 50 * 1024 * 1024,
        }
      );
      expect(codeSingle).toBe(EXIT_OK);
      expect(stdoutSingle.join('\n')).toContain('[book-publish] Staged 2/2 remote image(s)');
      expect(seenRoutes.some((r) => r.startsWith(`GET ${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/`))).toBe(true);
      expect(seenRoutes.some((r) => r === `PUT ${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}`)).toBe(true);
      // Living person portrait must NEVER be staged on disk
      expect(fs.existsSync(path.join(outDirSingle, 'media', 'alex-living.png'))).toBe(false);
      expect(fs.existsSync(path.join(outDirSingle, 'media', 'sidney-portrait.jpg'))).toBe(true);

      // Pass B: force multi-chunk multipart upload (threshold 1024 bytes, chunk 512 bytes -> 3+ chunks!)
      seenRoutes.length = 0;
      const outDirMultipart = path.join(workDir, 'out-multipart');
      const codeMultipart = await runBookPublishSubcommand(
        [
          '--site-url',
          'https://private.example',
          '--token',
          ciToken,
          '--formats',
          formats,
          '--out',
          outDirMultipart,
          '--force',
          ...(typstBin ? ['--typst-bin', typstBin] : []),
        ],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: () => {} },
          fetchImpl: realServerFetch,
        },
        {
          multipartThresholdBytes: 1024,
          multipartChunkBytes: 512,
        }
      );
      expect(codeMultipart).toBe(EXIT_OK);
      expect(seenRoutes.some((r) => r === `POST ${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE}`)).toBe(
        true
      );
      expect(
        seenRoutes.filter((r) => r === `PUT ${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE}`).length
      ).toBeGreaterThanOrEqual(3);
      expect(seenRoutes.some((r) => r === `POST ${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE}`)).toBe(
        true
      );

      // Authenticated member download of stored PDF and EPUB from real private server
      const memberToken = await signSessionToken({
        secret: sessionSecret,
        clock: ports.clock,
        ttlSeconds: 3600,
        payload: {
          kind: 'user',
          email: 'member@example.com',
          role: 'editor',
          display_name: 'Family Member',
        },
      });
      const memberCookie = `${getSessionCookieName(true)}=${memberToken}`;

      const epubRes = await server.fetch(
        new Request(`https://private.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub-complete`, {
          headers: { cookie: memberCookie },
        })
      );
      expect(epubRes.status).toBe(200);
      const downloadedEpub = new Uint8Array(await epubRes.arrayBuffer());
      const diskEpub = new Uint8Array(fs.readFileSync(path.join(outDirMultipart, 'book.epub')));
      expect(downloadedEpub).toEqual(diskEpub);
      // Verify EPUB ZIP contains deceased ancestor's baseline JPEG-transcoded images and ZERO living image!
      const epubAscii = Buffer.from(downloadedEpub).toString('latin1');
      expect(epubAscii).toMatch(/OEBPS\/media\/[^/\s]*sidney-portrait\.jpg/);
      expect(epubAscii).toMatch(/OEBPS\/media\/[^/\s]*sidney-homestead\.jpg/);
      expect(epubAscii).not.toContain('alex-living');

      if (typstBin) {
        const pdfRes = await server.fetch(
          new Request(
            `https://private.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/portrait-v1-interior`,
            { headers: { cookie: memberCookie } }
          )
        );
        expect(pdfRes.status).toBe(200);
        const downloadedPdf = new Uint8Array(await pdfRes.arrayBuffer());
        const diskPdf = new Uint8Array(fs.readFileSync(path.join(outDirMultipart, 'book-portrait-v1.pdf')));
        expect(downloadedPdf).toEqual(diskPdf);
        const prepress = inspectPdfPrepress(downloadedPdf);
        expect(prepress.validHeader).toBe(true);
        expect(prepress.validEof).toBe(true);
        expect(prepress.embeddedImageCount).toBeGreaterThanOrEqual(1);
      }
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('fails closed on HTTP 401/403 media auth errors, 0 staged images, >25% missing images, pictureless PDFs, and aborts failed multipart uploads', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-fail-closed-'));
    try {
      const makeBundlePayload = (mediaCount: number) => ({
        edition: 'private',
        bundle: {
          schemaVersion: 1,
          generatedAt: '2026-12-16T12:00:00Z',
          people: [
            {
              id: 'p1',
              slug: 'sidney-jones',
              full_name: 'Sidney Jones',
              given_name: 'Sidney',
              surname: 'Jones',
              alt_names: [],
              sex: 'M',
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
          media: Array.from({ length: mediaCount }, (_, idx) => ({
            id: `m_${idx + 1}`,
            kind: idx === 0 ? 'portrait' : 'photo',
            person_id: 'p1',
            person_ids: ['p1'],
            file: `/media/img-${idx + 1}.png`,
            caption: `Archive photo ${idx + 1}`,
          })),
          narratives: [],
          kinship: [],
          residence_spans: [],
        },
        siteConfig: {
          site: {
            title: 'Jones Archive',
            familyName: 'Jones',
            description: 'Synthetic fail-closed test archive',
            gedcomSourceName: 'JONES_ARCHIVE',
          },
          branches: [{ id: 'main', label: 'Main Line' }],
        },
      });

      const buildCheckJson = JSON.stringify({
        needsRebuild: true,
        reason: 'never_published',
        edition: 'private',
        currentContentHash: `sha256:${'a'.repeat(64)}`,
        publishedContentHash: null,
        engineVersion: '2.3.2',
      });

      // 1. HTTP 401 on /ci-media -> aborts immediately with 0 uploads
      let uploads = 0;
      const auth401Fetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(buildCheckJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(1)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE)) {
          return new Response('Unauthorized', { status: 401 });
        }
        uploads += 1;
        return new Response('should not upload', { status: 500 });
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          ['--site-url', 'https://private.example', '--token', 'tok', '--out', path.join(workDir, 'auth401')],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: auth401Fetch }
        )
      ).rejects.toThrow(/Book media download rejected with HTTP 401/);
      expect(uploads).toBe(0);

      // 2. 0 of N expected archival images staged -> refuses to publish pictureless book
      const all404Fetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(buildCheckJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(2)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE)) {
          return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }), {
            status: 404,
            headers: { 'x-kinloom-ci-media': '1' },
          });
        }
        uploads += 1;
        return new Response('should not upload', { status: 500 });
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          ['--site-url', 'https://private.example', '--token', 'tok', '--out', path.join(workDir, 'zero')],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: all404Fetch }
        )
      ).rejects.toThrow(/Refusing to publish pictureless book: 0 of 2 expected archival images/);
      expect(uploads).toBe(0);

      // 3. >= 5 expected images with > 25% missing (3 of 6 fail) -> refuses to publish
      const partialFailFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(buildCheckJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(6)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE)) {
          if (url.endsWith('img-1.png') || url.endsWith('img-2.png') || url.endsWith('img-3.png')) {
            return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
          }
          return new Response('Server Error', { status: 503 });
        }
        uploads += 1;
        return new Response('should not upload', { status: 500 });
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          ['--site-url', 'https://private.example', '--token', 'tok', '--out', path.join(workDir, 'partial')],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: partialFailFetch }
        )
      ).rejects.toThrow(/excessive missing archival images/);
      expect(uploads).toBe(0);

      // 4. Real-Typst mode compiled PDF image gate: if compiled interior PDF has 0 /Subtype/Image, refuse upload!
      const fakeTypstScript = path.join(workDir, 'fake-typst.mjs');
      await writeFile(
        fakeTypstScript,
        [
          '#!/usr/bin/env node',
          'import fs from "node:fs";',
          'const args = process.argv.slice(2);',
          'if (args[0] === "eval") {',
          '  process.stdout.write(JSON.stringify({ pageMap: [], layoutReport: [], totalPages: 24 }));',
          '  process.exit(0);',
          '}',
          'if (args[0] === "compile") {',
          '  const outPath = args[args.length - 1];',
          '  fs.writeFileSync(outPath, "%PDF-1.7\\n1 0 obj << /Type /Page /MediaBox [0 0 612 792] >> endobj\\n%%EOF\\n");',
          '  process.exit(0);',
          '}',
        ].join('\n'),
        { mode: 0o755 }
      );
      const allOkMediaFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(buildCheckJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(1)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE)) {
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        uploads += 1;
        return new Response('should not upload', { status: 500 });
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          [
            '--site-url',
            'https://private.example',
            '--token',
            'tok',
            '--formats',
            'portrait-pdf',
            '--typst-bin',
            fakeTypstScript,
            '--out',
            path.join(workDir, 'pdf-gate'),
          ],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: allOkMediaFetch },
          { env: { ...process.env, KINLOOM_TYPST_DISABLE_CGROUP: '1' } }
        )
      ).rejects.toThrow(/Refusing to publish pictureless interior PDF/);
      expect(uploads).toBe(0);

      // 5. Failed multipart part upload invokes /artifacts/multipart/abort cleanly
      let aborted = false;
      const multipartFailFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(buildCheckJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(1)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE)) {
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
          return new Response(
            JSON.stringify({ ok: true, uploadId: 'mpu_fail_1', r2Key: 'books/a/book.epub' }),
            {
              status: 201,
            }
          );
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE)) {
          if (url.includes('partNumber=1')) {
            return new Response(JSON.stringify({ ok: true, partNumber: 1, etag: 'etag-1' }), { status: 200 });
          }
          return new Response('R2 Part Failure', { status: 502 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE)) {
          aborted = true;
          return new Response(JSON.stringify({ ok: true, aborted: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          [
            '--site-url',
            'https://private.example',
            '--token',
            'tok',
            '--formats',
            'epub',
            '--out',
            path.join(workDir, 'mp-abort'),
          ],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: multipartFailFetch },
          { multipartThresholdBytes: 256, multipartChunkBytes: 256, sleepFn: async () => {} }
        )
      ).rejects.toThrow(/Artifact upload failed with HTTP 502 on multipart part \d+/);
      expect(aborted).toBe(true);

      // 6. Legacy /ci-media 404 without marker falls back to /media/*; fallback 401 still aborts immediately!
      const fallback401Fetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(buildCheckJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(1)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE)) {
          return new Response('Route not found', { status: 404 });
        }
        if (url.endsWith('/media/img-1.png')) {
          return new Response('Unauthorized', { status: 401 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          ['--site-url', 'https://private.example', '--token', 'tok', '--out', path.join(workDir, 'fb401')],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: fallback401Fetch }
        )
      ).rejects.toThrow(/Book media download rejected with HTTP 401/);

      // 7. Single retry recovers from transient 503 and network error on /ci-media, and multipart start/complete errors surface cleanly
      let mediaAttempts = 0;
      const retryFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(buildCheckJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(1)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE)) {
          mediaAttempts += 1;
          if (mediaAttempts === 1) {
            return new Response('Transient 503', { status: 503 });
          }
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
          return new Response('Multipart Start Down', { status: 500 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          [
            '--site-url',
            'https://private.example',
            '--token',
            'tok',
            '--formats',
            'epub',
            '--out',
            path.join(workDir, 'retry-start-fail'),
          ],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: retryFetch },
          { multipartThresholdBytes: 128, multipartChunkBytes: 128, sleepFn: async () => {} }
        )
      ).rejects.toThrow(/starting multipart upload/);
      expect(mediaAttempts).toBe(2);

      // 8. Multipart missing uploadId, missing etag, and complete error branches
      const badCompleteFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(buildCheckJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(1)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE)) {
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
          return new Response(JSON.stringify({ ok: true, uploadId: 'mpu_c1' }), { status: 201 });
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE)) {
          return new Response(JSON.stringify({ ok: true, partNumber: 1, etag: 'etag-1' }), { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE)) {
          return new Response('Complete failed', { status: 500 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE)) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          [
            '--site-url',
            'https://private.example',
            '--token',
            'tok',
            '--formats',
            'epub',
            '--out',
            path.join(workDir, 'mp-complete-fail'),
          ],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: badCompleteFetch },
          { multipartThresholdBytes: 128, multipartChunkBytes: 1_000_000, sleepFn: async () => {} }
        )
      ).rejects.toThrow(/completing multipart upload/);

      // 9. Network error on media fetch + legacy 404 fallback on /media/* returning 200
      let netErrAttempt = 0;
      const netErrAndFallbackFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(buildCheckJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(2)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE) && url.endsWith('img-1.png')) {
          return new Response('Not found', { status: 404 });
        }
        if (url.endsWith('/media/img-1.png')) {
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE) && url.endsWith('img-2.png')) {
          netErrAttempt += 1;
          throw new Error('ECONNRESET');
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
          return new Response(JSON.stringify({ ok: true }), { status: 201 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
          return new Response(JSON.stringify({ ok: true }), { status: 201 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      const recoveredCode = await runBookPublishSubcommand(
        [
          '--site-url',
          'https://private.example',
          '--token',
          'tok',
          '--formats',
          'epub',
          '--out',
          path.join(workDir, 'fallback-ok'),
          '--json',
        ],
        { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: netErrAndFallbackFetch }
      );
      expect(recoveredCode).toBe(EXIT_OK);
      expect(netErrAttempt).toBe(2);

      // 10. Multipart missing uploadId / missing etag errors, empty 0-byte image skip, and downscaled remote image counter
      const bigJpg = new Uint8Array(
        await sharp({
          create: { width: 1800, height: 1200, channels: 3, background: { r: 90, g: 80, b: 70 } },
        })
          .jpeg({ quality: 88 })
          .toBuffer()
      );
      const missingUploadIdFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE))
          return new Response(buildCheckJson, { status: 200 });
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(2)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE) && url.endsWith('img-1.png')) {
          return new Response(bigJpg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE) && url.endsWith('img-2.png')) {
          return new Response(new Uint8Array(0), { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
          return new Response(JSON.stringify({ ok: true }), { status: 201 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          [
            '--site-url',
            'https://private.example',
            '--token',
            'tok',
            '--formats',
            'epub',
            '--out',
            path.join(workDir, 'mp-nouid'),
          ],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: missingUploadIdFetch },
          { multipartThresholdBytes: 128, multipartChunkBytes: 128 }
        )
      ).rejects.toThrow(/did not return a valid uploadId/);

      const missingEtagFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE))
          return new Response(buildCheckJson, { status: 200 });
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(JSON.stringify(makeBundlePayload(1)), { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_CI_MEDIA_ROUTE)) {
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
          return new Response(JSON.stringify({ ok: true, uploadId: 'mpu_no_etag' }), { status: 201 });
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE)) {
          return new Response(JSON.stringify({ ok: true, partNumber: 1 }), { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE)) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          [
            '--site-url',
            'https://private.example',
            '--token',
            'tok',
            '--formats',
            'epub',
            '--out',
            path.join(workDir, 'mp-noetag'),
          ],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: missingEtagFetch },
          { multipartThresholdBytes: 128, multipartChunkBytes: 1_000_000 }
        )
      ).rejects.toThrow(/did not return an etag/);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('passes resolved --site-url as archiveUrl fallback to compileBookIr when siteConfig.site.canonicalUrl is unset', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-siteurl-'));
    let capturedEpubBytes: Uint8Array | null = null;
    try {
      const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(
            JSON.stringify({
              needsRebuild: true,
              reason: 'no_published_release',
              currentContentHash: 'sha256:siteurl1234',
              engineVersion: '2.0.0',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(
            JSON.stringify({
              edition: 'public',
              bundle: {
                schemaVersion: 1,
                generatedAt: '2026-12-09T00:00:00Z',
                people: [
                  {
                    id: 'p-1',
                    slug: 'alder-one',
                    full_name: 'Alder One',
                    given_name: 'Alder',
                    surname: 'One',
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
                media: [],
                narratives: [],
                kinship: [],
                residence_spans: [],
              },
              siteConfig: parseKinloomConfig({
                site: {
                  title: 'Alder Family Archive',
                  familyName: 'Alder Family',
                  gedcomSourceName: 'ALDER_ARCHIVE',
                },
              }),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
          if (init?.body instanceof Uint8Array) {
            capturedEpubBytes = init.body;
          } else if (init?.body) {
            capturedEpubBytes = new Uint8Array(await new Response(init.body).arrayBuffer());
          }
          return new Response(JSON.stringify({ ok: true }), { status: 201 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      const code = await runBookPublishSubcommand(
        [
          '--site-url',
          'https://alder-cli.example.org/',
          '--token',
          'ci-tok',
          '--formats',
          'epub',
          '--out',
          workDir,
          '--json',
        ],
        { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl }
      );
      expect(code).toBe(EXIT_OK);
      expect(capturedEpubBytes).not.toBeNull();
      const epubBytes = capturedEpubBytes!;
      const view = new DataView(epubBytes.buffer, epubBytes.byteOffset, epubBytes.byteLength);
      const extractedFiles = new Map<string, string>();
      let offset = 0;
      while (offset + 30 <= epubBytes.byteLength && view.getUint32(offset, true) === 0x04034b50) {
        const method = view.getUint16(offset + 8, true);
        const compSize = view.getUint32(offset + 18, true);
        const nameLen = view.getUint16(offset + 26, true);
        const extraLen = view.getUint16(offset + 28, true);
        const name = new TextDecoder().decode(epubBytes.subarray(offset + 30, offset + 30 + nameLen));
        const dataStart = offset + 30 + nameLen + extraLen;
        const rawData = epubBytes.subarray(dataStart, dataStart + compSize);
        if (name.endsWith('.xhtml')) {
          const inflated = method === 8 ? inflateRawSync(rawData) : rawData;
          extractedFiles.set(name, new TextDecoder().decode(inflated));
        }
        offset = dataStart + compSize;
      }
      expect(extractedFiles.get('OEBPS/title.xhtml')).toContain(
        '<a href="https://alder-cli.example.org">alder-cli.example.org</a>'
      );
      expect(extractedFiles.get('OEBPS/colophon.xhtml')).toContain(
        '<a href="https://alder-cli.example.org">alder-cli.example.org</a>'
      );
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('normalizes misnamed raster images by magic bytes during print and EPUB staging and never writes JPEG bytes to a .png file', async () => {
    const smallJpeg = new Uint8Array(
      await sharp({
        create: { width: 420, height: 300, channels: 3, background: { r: 140, g: 120, b: 95 } },
      })
        .jpeg({ quality: 88 })
        .toBuffer()
    );
    const largeJpeg = new Uint8Array(
      await sharp({
        create: { width: 2200, height: 1500, channels: 3, background: { r: 100, g: 90, b: 80 } },
      })
        .jpeg({ quality: 90 })
        .toBuffer()
    );
    const smallPng = new Uint8Array(
      await sharp({
        create: { width: 240, height: 180, channels: 4, background: { r: 40, g: 70, b: 100, alpha: 1 } },
      })
        .png()
        .toBuffer()
    );
    const smallWebp = new Uint8Array(
      await sharp({
        create: { width: 240, height: 180, channels: 3, background: { r: 60, g: 80, b: 110 } },
      })
        .webp({ quality: 85 })
        .toBuffer()
    );
    const smallGif = new Uint8Array(
      await sharp({
        create: { width: 64, height: 64, channels: 3, background: { r: 90, g: 110, b: 130 } },
      })
        .gif()
        .toBuffer()
    );

    const stagedSmallJpgAsPng = await stageOptimizedPrintMediaBytes(smallJpeg, '.png');
    expect(stagedSmallJpgAsPng.formatNormalized).toBe(true);
    expect(stagedSmallJpgAsPng.ext).toBe('.jpg');
    expect(stagedSmallJpgAsPng.downscaled).toBe(false);
    expect(stagedSmallJpgAsPng.bytes[0]).toBe(0xff);
    expect(stagedSmallJpgAsPng.bytes[1]).toBe(0xd8);

    const stagedLargeJpgAsPng = await stageOptimizedPrintMediaBytes(largeJpeg, '.png');
    expect(stagedLargeJpgAsPng.formatNormalized).toBe(true);
    expect(stagedLargeJpgAsPng.ext).toBe('.jpg');
    expect(stagedLargeJpgAsPng.downscaled).toBe(true);
    const largeMeta = await sharp(Buffer.from(stagedLargeJpgAsPng.bytes)).metadata();
    expect(largeMeta.format).toBe('jpeg');
    expect(largeMeta.width).toBe(PRINT_DPI_MAX_EDGE_PX);

    const stagedPngAsJpg = await stageOptimizedPrintMediaBytes(smallPng, '.jpg');
    expect(stagedPngAsJpg.formatNormalized).toBe(true);
    expect(stagedPngAsJpg.ext).toBe('.jpg');
    expect(stagedPngAsJpg.bytes[0]).toBe(0xff);
    expect(stagedPngAsJpg.bytes[1]).toBe(0xd8);

    const stagedWebpAsPng = await stageOptimizedPrintMediaBytes(smallWebp, '.png');
    expect(stagedWebpAsPng.formatNormalized).toBe(true);
    expect(stagedWebpAsPng.ext).toBe('.jpg');
    expect(stagedWebpAsPng.bytes[0]).toBe(0xff);
    expect(stagedWebpAsPng.bytes[1]).toBe(0xd8);

    const stagedGifAsPng = await stageOptimizedPrintMediaBytes(smallGif, '.png');
    expect(stagedGifAsPng.formatNormalized).toBe(true);
    expect(stagedGifAsPng.ext).toBe('.jpg');
    expect(stagedGifAsPng.bytes[0]).toBe(0xff);
    expect(stagedGifAsPng.bytes[1]).toBe(0xd8);

    const stagedNoSharp = await stageOptimizedPrintMediaBytes(smallJpeg, '.png', async () => null);
    expect(stagedNoSharp.formatNormalized).toBe(true);
    expect(stagedNoSharp.ext).toBe('.jpg');

    const stagedPngNoSharp = await stageOptimizedPrintMediaBytes(smallPng, '.jpg', async () => null);
    expect(stagedPngNoSharp.formatNormalized).toBe(true);
    expect(stagedPngNoSharp.ext).toBe('.png');

    const epubJpgAsPng = await stageOptimizedEpubMediaBytes(smallJpeg, '.png');
    expect(epubJpgAsPng.skipped).toBe(false);
    expect(epubJpgAsPng.converted).toBe(true);
    expect(epubJpgAsPng.mediaType).toBe('image/jpeg');
    expect(epubJpgAsPng.bytes[0]).toBe(0xff);
    expect(epubJpgAsPng.bytes[1]).toBe(0xd8);

    const epubFallbackJpg = await stageOptimizedEpubMediaBytes(smallJpeg, '.png', {
      sharpLoader: async () => null,
    });
    expect(epubFallbackJpg.skipped).toBe(false);
    expect(epubFallbackJpg.mediaType).toBe('image/jpeg');

    const epubFallbackPng = await stageOptimizedEpubMediaBytes(smallPng, '.jpg', {
      sharpLoader: async () => null,
    });
    expect(epubFallbackPng.skipped).toBe(false);
    expect(epubFallbackPng.mediaType).toBe('image/png');

    const epubFallbackGif = await stageOptimizedEpubMediaBytes(smallGif, '.png', {
      sharpLoader: async () => null,
    });
    expect(epubFallbackGif.skipped).toBe(false);
    expect(epubFallbackGif.mediaType).toBe('image/gif');

    const epubFallbackWebp = await stageOptimizedEpubMediaBytes(smallWebp, '.png', {
      sharpLoader: async () => null,
    });
    expect(epubFallbackWebp.skipped).toBe(true);

    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-misnamed-raster-'));
    try {
      const repoDir = path.join(workDir, 'repo');
      const dataDir = path.join(repoDir, 'data');
      const mediaDir = path.join(repoDir, 'media');
      const outDir = path.join(workDir, 'out');
      await mkdir(dataDir, { recursive: true });
      await mkdir(mediaDir, { recursive: true });

      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: Alder Family Archive',
          '  familyName: Alder',
          '  description: Synthetic Alder family archive',
          '  gedcomSourceName: ALDER_ARCHIVE',
          'branches:',
          '  - id: main',
          '    label: Main Line',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'people.yaml'),
        [
          '- id: p_sidney',
          '  slug: sidney-alder',
          '  full_name: Sidney Alder',
          '  given_name: Sidney',
          '  surname: Alder',
          '  sex: M',
          '  birth_edtf: "1852"',
          '  death_edtf: "1925"',
          '  is_living: false',
          '  lineage_group: main',
          '  portrait_url: /media/sidney-1925-notice.png',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'media.yaml'),
        [
          '- id: m_notice',
          '  kind: document_scan',
          '  person_id: p_sidney',
          '  file: /media/sidney-1925-notice.png',
          '  caption: Sidney Alder 1925 notice scan',
        ].join('\n'),
        'utf8'
      );
      await writeFile(path.join(mediaDir, 'sidney-1925-notice.png'), smallJpeg);

      const typstBin = findTypstBin();
      const compiledTypSources: string[] = [];
      const code = await runBookPublishSubcommand(
        [
          '--repo',
          repoDir,
          '--out',
          outDir,
          '--formats',
          'portrait-pdf,epub',
          ...(typstBin ? ['--typst-bin', typstBin] : []),
          '--json',
        ],
        {
          cwd: repoDir,
          io: { stdout: () => {}, stderr: () => {} },
        },
        typstBin
          ? undefined
          : {
              typstCompile: async ({ inputPath, outputPath }) => {
                compiledTypSources.push(fs.readFileSync(inputPath, 'utf8'));
                await writeFile(outputPath, Buffer.from('%PDF-1.4\n/Type /Page\n%%EOF\n'));
              },
            }
      );
      expect(code).toBe(EXIT_OK);

      expect(fs.existsSync(path.join(outDir, 'media', 'sidney-1925-notice.png'))).toBe(false);
      const stagedPrintPath = path.join(outDir, 'media', 'sidney-1925-notice.png.jpg');
      expect(fs.existsSync(stagedPrintPath)).toBe(true);
      const stagedPrintBytes = fs.readFileSync(stagedPrintPath);
      expect(stagedPrintBytes[0]).toBe(0xff);
      expect(stagedPrintBytes[1]).toBe(0xd8);
      const emittedTyp = fs.readFileSync(path.join(outDir, 'book-portrait-v1.typ'), 'utf8');
      expect(emittedTyp).toContain('/media/sidney-1925-notice.png.jpg');
      if (typstBin) {
        const compiledPdf = new Uint8Array(fs.readFileSync(path.join(outDir, 'book-portrait-v1.pdf')));
        expect(inspectPdfPrepress(compiledPdf).embeddedImageCount).toBeGreaterThanOrEqual(1);
      } else {
        expect(compiledTypSources.some((src) => src.includes('/media/sidney-1925-notice.png.jpg'))).toBe(
          true
        );
      }

      const stagedEpubPath = path.join(outDir, 'epub-media', 'media', 'sidney-1925-notice.jpg');
      expect(fs.existsSync(stagedEpubPath)).toBe(true);
      const epubImgMeta = await sharp(stagedEpubPath).metadata();
      expect(epubImgMeta.format).toBe('jpeg');
      expect(epubImgMeta.isProgressive).toBe(false);
      expect(fs.existsSync(path.join(outDir, 'book.epub'))).toBe(true);

      const remoteOutDir = path.join(workDir, 'remote-out');
      const remoteTypSources: string[] = [];
      const remoteFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(
            JSON.stringify({
              needsRebuild: true,
              reason: 'no_published_release',
              currentContentHash: 'sha256:misnamedremote',
              engineVersion: '2.0.0',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(
            JSON.stringify({
              edition: 'public',
              bundle: {
                schemaVersion: 1,
                generatedAt: '2026-12-21T00:00:00Z',
                people: [
                  {
                    id: 'p_sidney',
                    slug: 'sidney-alder',
                    full_name: 'Sidney Alder',
                    given_name: 'Sidney',
                    surname: 'Alder',
                    alt_names: [],
                    sex: 'M',
                    birth_edtf: '1852',
                    death_edtf: '1925',
                    is_living: false,
                    lineage_group: 'main',
                    portrait_url: '/media/sidney-1925-notice.png',
                    primary_place_id: null,
                  },
                ],
                events: [],
                places: [],
                sources: [],
                media: [
                  {
                    id: 'm_notice',
                    kind: 'document_scan',
                    person_id: 'p_sidney',
                    file: '/media/sidney-1925-notice.png',
                    caption: 'Sidney Alder 1925 notice scan',
                  },
                ],
                narratives: [],
                kinship: [],
                residence_spans: [],
              },
              siteConfig: parseKinloomConfig({
                site: {
                  title: 'Alder Family Archive',
                  familyName: 'Alder',
                  gedcomSourceName: 'ALDER_ARCHIVE',
                },
              }),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.includes('/media/sidney-1925-notice.png')) {
          return new Response(smallJpeg, {
            status: 200,
            headers: { 'content-type': 'image/png' },
          });
        }
        if (
          url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE) ||
          url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)
        ) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      const remoteCode = await runBookPublishSubcommand(
        [
          '--site-url',
          'https://alder.example.org',
          '--token',
          'ci-tok',
          '--out',
          remoteOutDir,
          '--formats',
          'portrait-pdf,epub',
          '--json',
        ],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: () => {} },
          fetchImpl: remoteFetch,
        },
        {
          typstCompile: async ({ inputPath, outputPath }) => {
            remoteTypSources.push(fs.readFileSync(inputPath, 'utf8'));
            await writeFile(outputPath, Buffer.from('%PDF-1.4\n/Type /Page\n%%EOF\n'));
          },
        }
      );
      expect(remoteCode).toBe(EXIT_OK);
      expect(fs.existsSync(path.join(remoteOutDir, 'media', 'sidney-1925-notice.png'))).toBe(false);
      expect(fs.existsSync(path.join(remoteOutDir, 'media', 'sidney-1925-notice.png.jpg'))).toBe(true);
      expect(remoteTypSources.some((src) => src.includes('/media/sidney-1925-notice.png.jpg'))).toBe(true);
      expect(fs.existsSync(path.join(remoteOutDir, 'epub-media', 'media', 'sidney-1925-notice.jpg'))).toBe(
        true
      );
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('retries transient HTTP 5xx and network errors on multipart and single-PUT uploads without retrying 4xx/507', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-upload-retry-'));
    try {
      const makeCheckAndBundle = (hash: string) => ({
        checkJson: JSON.stringify({
          needsRebuild: true,
          reason: 'no_published_release',
          currentContentHash: hash,
          publishedContentHash: null,
          engineVersion: '2.0.0',
          edition: 'public',
        }),
        bundleJson: JSON.stringify({
          edition: 'public',
          bundle: {
            schemaVersion: 1,
            generatedAt: '2026-12-21T00:00:00Z',
            people: [
              {
                id: 'p_alex',
                slug: 'alex-mercer',
                full_name: 'Alex Mercer',
                given_name: 'Alex',
                surname: 'Mercer',
                alt_names: [],
                sex: 'M',
                birth_edtf: '1860',
                death_edtf: '1930',
                is_living: false,
                lineage_group: 'main',
                portrait_url: null,
                primary_place_id: null,
              },
            ],
            events: [],
            places: [],
            sources: [],
            media: [],
            narratives: [],
            kinship: [],
            residence_spans: [],
          },
          siteConfig: parseKinloomConfig({
            site: {
              title: 'Mercer Archive',
              familyName: 'Mercer',
              gedcomSourceName: 'MERCER_ARCHIVE',
            },
          }),
        }),
      });

      // Case 1: Multipart start fails 502 once, part 2 fails 500 (R2 10001) then network error then 200, complete fails 504 once -> succeeds!
      const { checkJson, bundleJson } = makeCheckAndBundle('sha256:retry-mp-ok');
      let startCalls = 0;
      let part2Calls = 0;
      let completeCalls = 0;
      let abortCalls = 0;
      const sleepDelays: number[] = [];
      const stderrLines: string[] = [];

      const flakyMultipartFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(checkJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(bundleJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
          startCalls += 1;
          if (startCalls === 1) {
            return new Response('Bad Gateway', { status: 502 });
          }
          return new Response(JSON.stringify({ ok: true, uploadId: 'mpu_retry_1' }), { status: 201 });
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE)) {
          if (/[?&]partNumber=2(?:&|$)/.test(url)) {
            part2Calls += 1;
            if (part2Calls === 1) {
              return new Response(
                JSON.stringify({
                  code: 10001,
                  message: 'We encountered an internal error. Please try again.',
                }),
                { status: 500 }
              );
            }
            if (part2Calls === 2) {
              throw new Error('ECONNRESET');
            }
          }
          const partMatch = /partNumber=(\d+)/.exec(url);
          const partNum = Number(partMatch?.[1] ?? '1');
          return new Response(JSON.stringify({ ok: true, partNumber: partNum, etag: `etag-${partNum}` }), {
            status: 200,
          });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE)) {
          completeCalls += 1;
          if (completeCalls === 1) {
            return new Response('Gateway Timeout', { status: 504 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE)) {
          abortCalls += 1;
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      const mpOkCode = await runBookPublishSubcommand(
        [
          '--site-url',
          'https://mercer.example.org',
          '--token',
          'ci-tok',
          '--formats',
          'epub',
          '--out',
          path.join(workDir, 'mp-retry-ok'),
          '--json',
        ],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: (line) => stderrLines.push(line) },
          fetchImpl: flakyMultipartFetch,
        },
        {
          multipartThresholdBytes: 4096,
          multipartChunkBytes: 4096,
          uploadMaxAttempts: 4,
          uploadRetryBaseDelayMs: 100,
          sleepFn: async (ms) => {
            sleepDelays.push(ms);
          },
        }
      );

      expect(mpOkCode).toBe(EXIT_OK);
      expect(startCalls).toBe(2);
      expect(part2Calls).toBe(3);
      expect(completeCalls).toBe(2);
      expect(abortCalls).toBe(0);
      expect(sleepDelays).toEqual([100, 100, 200, 100]);
      expect(
        stderrLines.some((line) => line.includes('Transient HTTP 500') && line.includes('multipart part 2'))
      ).toBe(true);
      expect(
        stderrLines.some((line) => line.includes('Transient network error') && line.includes('ECONNRESET'))
      ).toBe(true);

      // Case 2: Single-artifact PUT recovers from transient HTTP 503 on attempt 2
      let putCalls = 0;
      const singlePutRetryFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(checkJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(bundleJson, { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
          putCalls += 1;
          if (putCalls === 1) {
            return new Response('Service Unavailable', { status: 503 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      const putOkCode = await runBookPublishSubcommand(
        [
          '--site-url',
          'https://mercer.example.org',
          '--token',
          'ci-tok',
          '--formats',
          'epub',
          '--out',
          path.join(workDir, 'put-retry-ok'),
          '--json',
        ],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: () => {} },
          fetchImpl: singlePutRetryFetch,
        },
        {
          multipartThresholdBytes: 50 * 1024 * 1024,
          uploadMaxAttempts: 3,
          uploadRetryBaseDelayMs: 50,
          sleepFn: async () => {},
        }
      );
      expect(putOkCode).toBe(EXIT_OK);
      expect(putCalls).toBe(2);

      // Case 3: Non-retryable 413 fails immediately without retrying
      let nonRetryCalls = 0;
      const fail413Fetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(checkJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(bundleJson, { status: 200 });
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
          nonRetryCalls += 1;
          return new Response('Payload Too Large', { status: 413 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          [
            '--site-url',
            'https://mercer.example.org',
            '--token',
            'ci-tok',
            '--formats',
            'epub',
            '--out',
            path.join(workDir, 'put-413'),
          ],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: fail413Fetch },
          { multipartThresholdBytes: 50 * 1024 * 1024, uploadMaxAttempts: 4, sleepFn: async () => {} }
        )
      ).rejects.toThrow(/Artifact upload failed with HTTP 413/);
      expect(nonRetryCalls).toBe(1);

      // Case 4: Exhausted network error on multipart part 2 throws clear CliValidationError and aborts cleanly
      let netAbortCalls = 0;
      let netPart2Calls = 0;
      const netExhaustFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(checkJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(bundleJson, { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
          return new Response(JSON.stringify({ ok: true, uploadId: 'mpu_net_fail' }), { status: 201 });
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE)) {
          if (/[?&]partNumber=2(?:&|$)/.test(url)) {
            netPart2Calls += 1;
            throw new Error('socket hang up');
          }
          return new Response(JSON.stringify({ ok: true, partNumber: 1, etag: 'etag-1' }), { status: 200 });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE)) {
          netAbortCalls += 1;
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      await expect(
        runBookPublishSubcommand(
          [
            '--site-url',
            'https://mercer.example.org',
            '--token',
            'ci-tok',
            '--formats',
            'epub',
            '--out',
            path.join(workDir, 'mp-net-fail'),
          ],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: netExhaustFetch },
          {
            multipartThresholdBytes: 4096,
            multipartChunkBytes: 4096,
            uploadMaxAttempts: 3,
            sleepFn: async () => {},
          }
        )
      ).rejects.toThrow(/Artifact upload failed with network error during multipart part 2.*socket hang up/);
      expect(netPart2Calls).toBe(3);
      expect(netAbortCalls).toBe(1);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('stages local archive media with bounded concurrency, deduplicates safeRel with first-reference precedence, and matches sequential output deterministically', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-local-conc-'));
    try {
      const repoDir = path.join(workDir, 'repo');
      const dataDir = path.join(repoDir, 'data');
      const mediaDir = path.join(repoDir, 'media');
      await mkdir(dataDir, { recursive: true });
      await mkdir(mediaDir, { recursive: true });

      const imageSpecs = [
        { name: 'photo-01.jpg', width: 1600, height: 1000 },
        { name: 'photo-02.jpg', width: 640, height: 480 },
        { name: 'photo-03.jpg', width: 480, height: 640 },
        { name: 'photo-04.jpg', width: 700, height: 500 },
        { name: 'photo-05.jpg', width: 520, height: 390 },
        { name: 'photo-06.jpg', width: 600, height: 420 },
      ] as const;

      for (let i = 0; i < imageSpecs.length; i += 1) {
        const spec = imageSpecs[i];
        if (!spec) continue;
        const buf = await sharp({
          create: {
            width: spec.width,
            height: spec.height,
            channels: 3,
            background: { r: 60 + i * 25, g: 80 + i * 15, b: 100 + i * 10 },
          },
        })
          .jpeg({ quality: 85 })
          .toBuffer();
        await writeFile(path.join(mediaDir, spec.name), buf);
      }

      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: Jones Family Archive',
          '  familyName: Jones',
          '  description: Synthetic local concurrency test archive',
          '  gedcomSourceName: JONES_ARCHIVE',
          'branches:',
          '  - id: main',
          '    label: Main Line',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'people.yaml'),
        [
          '- id: p_sidney',
          '  slug: sidney-jones',
          '  full_name: Sidney Jones',
          '  given_name: Sidney',
          '  surname: Jones',
          '  sex: M',
          '  birth_edtf: "1852"',
          '  death_edtf: "1925"',
          '  is_living: false',
          '  lineage_group: main',
          '  portrait_url: /media/photo-01.jpg?v=1',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'media.yaml'),
        [
          '- id: m_1',
          '  kind: family_photo',
          '  person_id: p_sidney',
          '  file: /media/photo-01.jpg?v=1',
          '  caption: First reference to photo 1',
          '- id: m_1_dup',
          '  kind: family_photo',
          '  person_id: p_sidney',
          '  file: /media/photo-01.jpg?v=2',
          '  caption: Duplicate reference to photo 1 with different query string',
          ...imageSpecs
            .slice(1)
            .flatMap((spec, idx) => [
              `- id: m_${idx + 2}`,
              '  kind: family_photo',
              '  person_id: p_sidney',
              `  file: /media/${spec.name}`,
              `  caption: Archival scan ${idx + 2}`,
            ]),
        ].join('\n'),
        'utf8'
      );

      // Direct stageLocalArchiveMedia concurrency + deterministic order check with reverse completion timing
      let activeCalls = 0;
      let maxActiveCalls = 0;
      let loadSequence = 0;
      const delayedSharpLoader = async () => {
        const mySeq = loadSequence;
        loadSequence += 1;
        activeCalls += 1;
        maxActiveCalls = Math.max(maxActiveCalls, activeCalls);
        try {
          // Earlier items wait slightly longer so concurrent workers finish out of order.
          const delayMs = Math.max(5, (14 - mySeq) * 6);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          return sharp;
        } finally {
          activeCalls -= 1;
        }
      };

      const directOutDir = path.join(workDir, 'direct-concurrent');
      const directEpubDir = path.join(directOutDir, 'epub-media');
      const printIndex = new Map<string, string>();
      const epubIndex = new Map<
        string,
        {
          readonly filePath: string;
          readonly mediaType: string;
          readonly bytes: number;
          readonly sha256: string;
        }
      >();
      const dimsCache = new Map<string, ImagePixelDimensions | null>();

      const bundleForDirect = {
        schemaVersion: 1,
        generatedAt: '2026-12-23T00:00:00Z',
        people: [],
        events: [],
        places: [],
        sources: [],
        media: [
          { id: 'm_1', kind: 'photo', file: '/media/photo-01.jpg?v=1', caption: 'Photo 1 v1' },
          { id: 'm_1_dup', kind: 'photo', file: '/media/photo-01.jpg?v=2', caption: 'Photo 1 v2' },
          ...imageSpecs.slice(1).map((spec, idx) => ({
            id: `m_${idx + 2}`,
            kind: 'photo',
            file: `/media/${spec.name}`,
            caption: `Photo ${idx + 2}`,
          })),
        ],
        narratives: [],
        kinship: [],
        residence_spans: [],
      } as unknown as Parameters<typeof stageLocalArchiveMedia>[0]['bundle'];

      const stageSummary = await stageLocalArchiveMedia({
        bundle: bundleForDirect,
        searchDirs: [repoDir],
        outDir: directOutDir,
        printMediaIndex: printIndex,
        concurrency: 3,
        sharpLoader: delayedSharpLoader,
        epubMediaDir: directEpubDir,
        epubMediaIndex: epubIndex,
        epubImageOptions: { sharpLoader: delayedSharpLoader },
        stagedImageDimensions: dimsCache,
      });

      expect(stageSummary).toEqual({ total: 6, staged: 6, downscaled: 1, skipped: 0 });
      expect(maxActiveCalls).toBeGreaterThan(1);
      expect(maxActiveCalls).toBeLessThanOrEqual(3);
      // 6 unique images * 1 shared Sharp decode pipeline (print + EPUB) = 6 calls (duplicate ?v=2 was NOT staged twice).
      expect(loadSequence).toBe(6);

      // Deterministic insertion order matching collectDownloadableImageRefs(bundle) with first-ref precedence
      expect([...printIndex.keys()]).toEqual([
        '/media/photo-01.jpg?v=1',
        '/media/photo-01.jpg',
        '/media/photo-02.jpg',
        '/media/photo-03.jpg',
        '/media/photo-04.jpg',
        '/media/photo-05.jpg',
        '/media/photo-06.jpg',
      ]);
      expect([...epubIndex.keys()]).toEqual([
        '/media/photo-01.jpg?v=1',
        '/media/photo-02.jpg',
        '/media/photo-03.jpg',
        '/media/photo-04.jpg',
        '/media/photo-05.jpg',
        '/media/photo-06.jpg',
      ]);
      expect([...dimsCache.keys()]).toEqual([
        '/media/photo-01.jpg',
        '/media/photo-02.jpg',
        '/media/photo-03.jpg',
        '/media/photo-04.jpg',
        '/media/photo-05.jpg',
        '/media/photo-06.jpg',
      ]);
      expect(dimsCache.get('/media/photo-01.jpg')).toEqual({ widthPx: 1400, heightPx: 875 });
      expect(dimsCache.get('/media/photo-02.jpg')).toEqual({ widthPx: 640, heightPx: 480 });
      expect(dimsCache.get('/media/photo-03.jpg')).toEqual({ widthPx: 480, heightPx: 640 });

      // Full runBookPublishSubcommand parity: concurrency=1 vs concurrency=3 produce byte-identical outputs
      const seqOutDir = path.join(workDir, 'out-seq');
      const concOutDir = path.join(workDir, 'out-conc');
      const stubTypstCompile = async ({ outputPath }: { readonly outputPath: string }) => {
        await writeFile(outputPath, Buffer.from('%PDF-1.4\n/Type /Page\n%%EOF\n'));
      };

      const seqCode = await runBookPublishSubcommand(
        ['--repo', repoDir, '--out', seqOutDir, '--formats', 'portrait-pdf,epub', '--json'],
        { cwd: repoDir, io: { stdout: () => {}, stderr: () => {} } },
        {
          nowIso: () => '2026-12-23T00:00:00Z',
          mediaFetchConcurrency: 1,
          typstCompile: stubTypstCompile,
        }
      );
      const concCode = await runBookPublishSubcommand(
        ['--repo', repoDir, '--out', concOutDir, '--formats', 'portrait-pdf,epub', '--json'],
        { cwd: repoDir, io: { stdout: () => {}, stderr: () => {} } },
        {
          nowIso: () => '2026-12-23T00:00:00Z',
          mediaFetchConcurrency: 3,
          typstCompile: stubTypstCompile,
        }
      );

      expect(seqCode).toBe(EXIT_OK);
      expect(concCode).toBe(EXIT_OK);
      for (const spec of imageSpecs) {
        const seqPrint = fs.readFileSync(path.join(seqOutDir, 'media', spec.name));
        const concPrint = fs.readFileSync(path.join(concOutDir, 'media', spec.name));
        expect(concPrint.equals(seqPrint)).toBe(true);

        const seqEpub = fs.readFileSync(path.join(seqOutDir, 'epub-media', 'media', spec.name));
        const concEpub = fs.readFileSync(path.join(concOutDir, 'epub-media', 'media', spec.name));
        expect(concEpub.equals(seqEpub)).toBe(true);
      }
      expect(fs.readFileSync(path.join(concOutDir, 'book-portrait-v1.typ'), 'utf8')).toBe(
        fs.readFileSync(path.join(seqOutDir, 'book-portrait-v1.typ'), 'utf8')
      );
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('captures image dimensions in memory with zero readFileSync calls for staged local and remote images while preserving unstaged disk fallback and skip-write guard', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-dims-cache-'));
    try {
      const portraitJpeg = new Uint8Array(
        await sharp({
          create: { width: 420, height: 300, channels: 3, background: { r: 120, g: 100, b: 85 } },
        })
          .jpeg({ quality: 85 })
          .toBuffer()
      );
      const preexistingPng = new Uint8Array(
        await sharp({
          create: { width: 320, height: 200, channels: 4, background: { r: 40, g: 70, b: 110, alpha: 1 } },
        })
          .png()
          .toBuffer()
      );
      const largeJpeg = new Uint8Array(
        await sharp({
          create: { width: 1800, height: 1200, channels: 3, background: { r: 90, g: 80, b: 70 } },
        })
          .jpeg({ quality: 85 })
          .toBuffer()
      );
      const crestSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"></svg>');

      // 1. Local mode: staged images (including duplicate query ref + SVG) perform 0 readFileSync calls;
      //    pre-existing unstaged image in outDir falls back to readFileSync.
      const repoDir = path.join(workDir, 'local-repo');
      const dataDir = path.join(repoDir, 'data');
      const mediaDir = path.join(repoDir, 'media');
      const localOutDir = path.join(workDir, 'local-out');
      await mkdir(dataDir, { recursive: true });
      await mkdir(mediaDir, { recursive: true });
      await mkdir(path.join(localOutDir, 'media'), { recursive: true });

      await writeFile(path.join(mediaDir, 'portrait.jpg'), portraitJpeg);
      await writeFile(path.join(mediaDir, 'crest.svg'), crestSvg);
      // Pre-existing file only in outDir (not in repoDir)
      await writeFile(path.join(localOutDir, 'media', 'preexisting.png'), preexistingPng);

      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: Garcia Family Archive',
          '  familyName: Garcia',
          '  description: Synthetic dimension cache test archive',
          '  gedcomSourceName: GARCIA_ARCHIVE',
          'branches:',
          '  - id: main',
          '    label: Main Line',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'people.yaml'),
        [
          '- id: p_alex',
          '  slug: alex-garcia',
          '  full_name: Alex Garcia',
          '  given_name: Alex',
          '  surname: Garcia',
          '  sex: M',
          '  birth_edtf: "1855"',
          '  death_edtf: "1922"',
          '  is_living: false',
          '  lineage_group: main',
          '  portrait_url: /media/portrait.jpg?v=1',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'media.yaml'),
        [
          '- id: m_portrait_1',
          '  kind: portrait',
          '  person_id: p_alex',
          '  file: /media/portrait.jpg?v=1',
          '  caption: Alex Garcia portrait',
          '- id: m_portrait_2',
          '  kind: family_photo',
          '  person_id: p_alex',
          '  file: /media/portrait.jpg?v=2',
          '  caption: Alex Garcia duplicate query ref',
          '- id: m_crest',
          '  kind: document_scan',
          '  person_id: p_alex',
          '  file: /media/crest.svg',
          '  caption: Family crest',
          '- id: m_preexisting',
          '  kind: family_photo',
          '  person_id: p_alex',
          '  file: /media/preexisting.png',
          '  caption: Pre-existing unstaged image in output dir',
        ].join('\n'),
        'utf8'
      );

      const readFileSyncSpy = vi.spyOn(fs, 'readFileSync');
      const openSpy = vi.spyOn(fs.promises, 'open');
      try {
        const localCode = await runBookPublishSubcommand(
          ['--repo', repoDir, '--out', localOutDir, '--formats', 'portrait-pdf', '--json'],
          { cwd: repoDir, io: { stdout: () => {}, stderr: () => {} } },
          {
            typstCompile: async ({ outputPath }) => {
              await writeFile(outputPath, Buffer.from('%PDF-1.4\n/Type /Page\n%%EOF\n'));
            },
          }
        );
        expect(localCode).toBe(EXIT_OK);

        const localMediaReads = readFileSyncSpy.mock.calls
          .map((call) => String(call[0]))
          .filter((p) => p.startsWith(path.join(localOutDir, 'media')));
        expect(localMediaReads).toEqual([]);
        const localHeaderOpens = openSpy.mock.calls
          .map((call) => String(call[0]))
          .filter((p) => p.startsWith(path.join(localOutDir, 'media')));
        expect(localHeaderOpens).toEqual([path.join(localOutDir, 'media', 'preexisting.png')]);

        // 2. Remote mode: staged images perform 0 readFileSync / open calls; unstaged pre-existing image uses bounded header open.
        readFileSyncSpy.mockClear();
        openSpy.mockClear();
        const remoteOutDir = path.join(workDir, 'remote-out');
        await mkdir(path.join(remoteOutDir, 'media'), { recursive: true });
        await writeFile(path.join(remoteOutDir, 'media', 'preexisting.png'), preexistingPng);

        const remoteFetch = vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
            return new Response(
              JSON.stringify({
                needsRebuild: true,
                reason: 'no_published_release',
                currentContentHash: 'sha256:remotedims123',
                engineVersion: '2.0.0',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
            return new Response(
              JSON.stringify({
                edition: 'public',
                bundle: {
                  schemaVersion: 1,
                  generatedAt: '2026-12-23T00:00:00Z',
                  people: [
                    {
                      id: 'p_alex',
                      slug: 'alex-garcia',
                      full_name: 'Alex Garcia',
                      given_name: 'Alex',
                      surname: 'Garcia',
                      alt_names: [],
                      sex: 'M',
                      birth_edtf: '1855',
                      death_edtf: '1922',
                      is_living: false,
                      lineage_group: 'main',
                      portrait_url: '/media/portrait.jpg?v=1',
                      primary_place_id: null,
                    },
                  ],
                  events: [],
                  places: [],
                  sources: [],
                  media: [
                    {
                      id: 'm_portrait_1',
                      kind: 'portrait',
                      person_id: 'p_alex',
                      file: '/media/portrait.jpg?v=1',
                      caption: 'Alex Garcia portrait',
                    },
                    {
                      id: 'm_portrait_2',
                      kind: 'photo',
                      person_id: 'p_alex',
                      file: '/media/portrait.jpg?v=2',
                      caption: 'Alex Garcia duplicate query ref',
                    },
                    {
                      id: 'm_crest',
                      kind: 'document',
                      person_id: 'p_alex',
                      file: '/media/crest.svg',
                      caption: 'Family crest',
                    },
                    {
                      id: 'm_preexisting',
                      kind: 'photo',
                      person_id: 'p_alex',
                      file: '/media/preexisting.png',
                      caption: 'Pre-existing unstaged image in output dir',
                    },
                  ],
                  narratives: [],
                  kinship: [],
                  residence_spans: [],
                },
                siteConfig: parseKinloomConfig({
                  site: {
                    title: 'Garcia Family Archive',
                    familyName: 'Garcia',
                    gedcomSourceName: 'GARCIA_ARCHIVE',
                  },
                }),
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.includes('/media/portrait.jpg')) {
            return new Response(portraitJpeg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
          }
          if (url.includes('/media/crest.svg')) {
            return new Response(crestSvg, { status: 200, headers: { 'content-type': 'image/svg+xml' } });
          }
          if (url.includes('/media/preexisting.png')) {
            return new Response('Not Found', {
              status: 404,
              headers: { 'x-kinloom-ci-media': '1' },
            });
          }
          if (
            url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE) ||
            url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)
          ) {
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }
          throw new Error(`Unexpected fetch: ${url}`);
        }) as unknown as typeof fetch;

        const remoteCode = await runBookPublishSubcommand(
          [
            '--site-url',
            'https://garcia.example.org',
            '--token',
            'ci-tok',
            '--out',
            remoteOutDir,
            '--formats',
            'portrait-pdf',
            '--json',
          ],
          { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl: remoteFetch },
          {
            typstCompile: async ({ outputPath }) => {
              await writeFile(outputPath, Buffer.from('%PDF-1.4\n/Type /Page\n%%EOF\n'));
            },
          }
        );
        expect(remoteCode).toBe(EXIT_OK);

        const remoteMediaReads = readFileSyncSpy.mock.calls
          .map((call) => String(call[0]))
          .filter((p) => p.startsWith(path.join(remoteOutDir, 'media')));
        expect(remoteMediaReads).toEqual([]);
        const remoteHeaderOpens = openSpy.mock.calls
          .map((call) => String(call[0]))
          .filter((p) => p.startsWith(path.join(remoteOutDir, 'media')));
        expect(remoteHeaderOpens).toEqual([path.join(remoteOutDir, 'media', 'preexisting.png')]);

        // 3. Skip-write guard when srcAbs === destAbs: source file is never overwritten in place,
        //    and dimensions are still cached in memory with 0 readFileSync calls.
        readFileSyncSpy.mockClear();
        openSpy.mockClear();
        const inPlaceRepoDir = path.join(workDir, 'in-place-repo');
        await mkdir(path.join(inPlaceRepoDir, 'data'), { recursive: true });
        await mkdir(path.join(inPlaceRepoDir, 'media'), { recursive: true });
        const inPlaceLargePath = path.join(inPlaceRepoDir, 'media', 'large.jpg');
        await writeFile(inPlaceLargePath, largeJpeg);
        await writeFile(
          path.join(inPlaceRepoDir, 'kinloom.config.yaml'),
          [
            'site:',
            '  title: Garcia Family Archive',
            '  familyName: Garcia',
            '  description: Synthetic in-place guard test',
            '  gedcomSourceName: GARCIA_ARCHIVE',
            'branches:',
            '  - id: main',
            '    label: Main Line',
          ].join('\n'),
          'utf8'
        );
        await writeFile(
          path.join(inPlaceRepoDir, 'data', 'people.yaml'),
          [
            '- id: p_alex',
            '  slug: alex-garcia',
            '  full_name: Alex Garcia',
            '  given_name: Alex',
            '  surname: Garcia',
            '  sex: M',
            '  birth_edtf: "1855"',
            '  death_edtf: "1922"',
            '  is_living: false',
            '  lineage_group: main',
            '  portrait_url: /media/large.jpg',
          ].join('\n'),
          'utf8'
        );
        await writeFile(
          path.join(inPlaceRepoDir, 'data', 'media.yaml'),
          [
            '- id: m_large',
            '  kind: portrait',
            '  person_id: p_alex',
            '  file: /media/large.jpg',
            '  caption: Large source image',
          ].join('\n'),
          'utf8'
        );

        const inPlaceCode = await runBookPublishSubcommand(
          ['--repo', inPlaceRepoDir, '--out', inPlaceRepoDir, '--formats', 'portrait-pdf', '--json'],
          { cwd: inPlaceRepoDir, io: { stdout: () => {}, stderr: () => {} } },
          {
            typstCompile: async ({ outputPath }) => {
              await writeFile(outputPath, Buffer.from('%PDF-1.4\n/Type /Page\n%%EOF\n'));
            },
          }
        );
        expect(inPlaceCode).toBe(EXIT_OK);

        const inPlaceReads = readFileSyncSpy.mock.calls
          .map((call) => String(call[0]))
          .filter((p) => p === inPlaceLargePath);
        expect(inPlaceReads).toEqual([]);

        readFileSyncSpy.mockRestore();
        const bytesOnDisk = fs.readFileSync(inPlaceLargePath);
        expect(bytesOnDisk.equals(Buffer.from(largeJpeg))).toBe(true);
      } finally {
        readFileSyncSpy.mockRestore();
        openSpy.mockRestore();
      }
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('bounds local staging concurrency and calls sharp.cache(false) during print raster optimization', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-sharp-bound-'));
    try {
      const repoDir = path.join(workDir, 'repo');
      const mediaDir = path.join(repoDir, 'public', 'media');
      await mkdir(mediaDir, { recursive: true });
      const jpegBuf = await sharp({
        create: { width: 200, height: 150, channels: 3, background: { r: 210, g: 200, b: 185 } },
      })
        .jpeg({ quality: 80 })
        .toBuffer();

      const count = 8;
      for (let i = 0; i < count; i += 1) {
        await writeFile(path.join(mediaDir, `scan-${i}.jpg`), jpegBuf);
      }

      let active = 0;
      let maxActive = 0;
      let cacheDisabledCalls = 0;
      const instrumentedSharp = Object.assign((...args: Parameters<typeof sharp>) => sharp(...args), sharp, {
        cache: (options?: Parameters<typeof sharp.cache>[0]) => {
          if (options === false) cacheDisabledCalls += 1;
          return sharp.cache(options);
        },
      }) as typeof sharp;

      const loader = async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return instrumentedSharp;
        } finally {
          active -= 1;
        }
      };

      const bundle = {
        schemaVersion: 1,
        generatedAt: '2026-12-24T00:00:00Z',
        people: [],
        events: [],
        places: [],
        sources: [],
        media: Array.from({ length: count }, (_, i) => ({
          id: `m_${i}`,
          kind: 'photo',
          file: `/media/scan-${i}.jpg`,
          caption: `Scan ${i}`,
        })),
        narratives: [],
        kinship: [],
        residence_spans: [],
      } as unknown as Parameters<typeof stageLocalArchiveMedia>[0]['bundle'];

      const summary = await stageLocalArchiveMedia({
        bundle,
        searchDirs: [path.join(repoDir, 'public')],
        outDir: path.join(workDir, 'out'),
        printMediaIndex: new Map(),
        concurrency: 8,
        sharpLoader: loader,
      });

      expect(summary.staged).toBe(count);
      expect(maxActive).toBeGreaterThan(1);
      expect(maxActive).toBeLessThanOrEqual(DEFAULT_LOCAL_MEDIA_STAGE_CONCURRENCY);
      expect(DEFAULT_LOCAL_MEDIA_STAGE_CONCURRENCY).toBe(4);
      expect(cacheDisabledCalls).toBeGreaterThanOrEqual(count);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('bounds per-volume Typst image pixel budgets by print role and scales down oversized volumes below the 360 MP ceiling', () => {
    const dims: Record<string, { readonly widthPx: number; readonly heightPx: number }> = {};
    const gazetteer = Array.from({ length: 120 }, (_, i) => {
      const file = `/media/gaz_${i}.jpg`;
      dims[file] = { widthPx: 1400, heightPx: 1050 };
      return {
        id: `pl_${i}`,
        name: `Township ${i}`,
        fullName: `Township ${i}, Cedar County`,
        linkedPeopleCount: 1,
        thumbnailFile: file,
      };
    });
    const people = Array.from({ length: 120 }, (_, i) => {
      const portraitFile = `/media/por_${i}.jpg`;
      const exPlain = `/media/ex_plain_${i}.jpg`;
      const exCrop = `/media/ex_crop_${i}.jpg`;
      const plate = `/media/plate_${i}.jpg`;
      dims[portraitFile] = { widthPx: 1400, heightPx: 1050 };
      dims[exPlain] = { widthPx: 1400, heightPx: 1050 };
      dims[exCrop] = { widthPx: 1400, heightPx: 1050 };
      dims[plate] = { widthPx: 1400, heightPx: 1050 };
      return {
        id: `p_${i}`,
        dossierNumber: i + 1,
        displayName: `Alex Mercer ${i}`,
        sortName: `Mercer, Alex ${i}`,
        birthYear: 1900,
        deathYear: 1975,
        lifespan: '1900–1975',
        parentNames: [],
        spouseNames: [],
        childNames: [],
        portraitFile,
        biographyParagraphs: [],
        inlineExhibits: [
          {
            figNum: 1,
            mediaId: `m_ex_p_${i}`,
            file: exPlain,
            placement: 'opener-main' as const,
            layout: 'landscape-card' as const,
            aspectRatio: 1.33,
            footnoteNums: [],
            provenanceLine: '',
            caption: '',
          },
          {
            figNum: 2,
            mediaId: `m_ex_c_${i}`,
            file: exCrop,
            placement: 'continuation' as const,
            layout: 'panoramic-strip' as const,
            aspectRatio: 1.33,
            footnoteNums: [],
            provenanceLine: '',
            caption: '',
            cropInsets: { top: 0.4, bottom: 0.45, left: 0.02, right: 0.02 },
          },
        ],
        personExhibitionPlates: [
          {
            plateNumber: i + 1,
            mediaId: `m_pl_${i}`,
            file: plate,
            title: `Plate ${i + 1}`,
            context: '',
            metaLine: '',
            rightsLine: '',
          },
        ],
        events: [],
        media: [],
        citationIndices: [],
        estimatedLines: 80,
      };
    });

    const baseVol = {
      volumeNumber: 5,
      totalVolumes: 5,
      volumeTitle: 'Mercer Archive — Volume V of V',
      yearSpan: '1900–1975',
      personRangeLabel: 'Alex Mercer 0 – Alex Mercer 119',
      chapters: [
        {
          id: 'ch_1',
          number: 1,
          romanNumeral: 'I',
          title: 'Chapter I',
          subtitle: 'Synthetic',
          yearSpan: '1900–1975',
          people: people.slice(0, 2),
        },
      ],
      photoPlates: [],
      galleryPlates: [],
      estimatedPages: 120,
      personCount: 2,
    };

    const smallPlan = planVolumeImagePixelBudget({
      vol: baseVol,
      gazetteer: gazetteer.slice(0, 2),
      isFirstVolume: false,
      isFinalVolume: true,
      imageDimensionsByFile: dims,
    });
    expect(smallPlan.budgetScale).toBe(1);
    expect(smallPlan.targetMaxEdgeByFile.get('/media/gaz_0.jpg')).toBe(PRINT_GAZETTEER_THUMB_MAX_EDGE_PX);
    expect(smallPlan.targetMaxEdgeByFile.get('/media/por_0.jpg')).toBe(PRINT_PORTRAIT_CAMEO_MAX_EDGE_PX);
    expect(smallPlan.targetMaxEdgeByFile.get('/media/ex_plain_0.jpg')).toBe(PRINT_INLINE_EXHIBIT_MAX_EDGE_PX);
    expect(smallPlan.targetMaxEdgeByFile.has('/media/ex_crop_0.jpg')).toBe(false);
    expect(smallPlan.targetMaxEdgeByFile.has('/media/plate_0.jpg')).toBe(false);

    const nonFinalPlan = planVolumeImagePixelBudget({
      vol: { ...baseVol, volumeNumber: 4 },
      gazetteer: gazetteer.slice(0, 2),
      isFirstVolume: false,
      isFinalVolume: false,
      imageDimensionsByFile: dims,
    });
    expect(nonFinalPlan.roleByFile.has('/media/gaz_0.jpg')).toBe(false);

    const largeVol = {
      ...baseVol,
      chapters: [{ ...baseVol.chapters[0]!, people }],
      personCount: people.length,
    };
    const largePlan = planVolumeImagePixelBudget({
      vol: largeVol,
      gazetteer,
      isFirstVolume: false,
      isFinalVolume: true,
      imageDimensionsByFile: dims,
    });
    expect(largePlan.initialPixels).toBeGreaterThan(800_000_000);
    expect(largePlan.budgetScale).toBeLessThan(1);
    expect(largePlan.plannedPixels).toBeLessThanOrEqual(TYPST_VOLUME_MAX_DECODED_PIXELS * 1.02);
    expect(largePlan.targetMaxEdgeByFile.get('/media/plate_0.jpg')).toBeLessThan(PRINT_DPI_MAX_EDGE_PX);
    expect(largePlan.targetMaxEdgeByFile.get('/media/plate_0.jpg')).toBeGreaterThanOrEqual(480);
  });

  it('overlaps independent (target, volume) pipelines and cover compiles when typstConcurrency > 1, preserves deterministic artifact order, and calls inspectPdfPrepress once per final interior PDF', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-concurrency-'));
    const repoDir = path.join(workDir, 'repo');
    const dataDir = path.join(repoDir, 'data');
    const mediaDir = path.join(repoDir, 'public', 'media');
    const outDir = path.join(workDir, 'out');
    try {
      await mkdir(dataDir, { recursive: true });
      await mkdir(mediaDir, { recursive: true });
      await writeFile(path.join(mediaDir, 'portrait.png'), TINY_PNG_BYTES);
      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: "Concurrency Verification Archive"',
          '  familyName: "Mercer"',
          '  description: "Synthetic test archive"',
          '  gedcomSourceName: "KINLOOM_ARCHIVE"',
          'branches: []',
          '',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'people.yaml'),
        [
          '- id: p_alex',
          '  slug: alex-mercer',
          '  full_name: Alex Mercer',
          '  given_name: Alex',
          '  surname: Mercer',
          '  is_living: false',
          '  birth_edtf: "1900"',
          '  death_edtf: "1975"',
          '  portrait_url: /media/portrait.png',
          '  bio_summary: "Synthetic ancestor for concurrency verification."',
          '',
        ].join('\n'),
        'utf8'
      );

      const publishedArtifactIds: string[] = [];

      const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(
            JSON.stringify({
              needsRebuild: true,
              reason: 'stale',
              currentContentHash: 'sha256:concurrencytest1234',
              publishedContentHash: null,
              engineVersion: '2.0.0',
              edition: 'public',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            readonly artifacts?: ReadonlyArray<{ readonly artifactId: string }>;
          };
          for (const a of parsed.artifacts ?? []) {
            publishedArtifactIds.push(a.artifactId);
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      // Track active overlapping calls and synchronize portrait Pass 2 with landscape cover
      // via explicit Promise latches so overlap and out-of-order completion are deterministic under load.
      let activeIntrospectOrCompile = 0;
      let maxObservedOverlap = 0;
      let coverOverlappedWithOtherWork = false;
      let activeNonCover = 0;
      let portraitInteriorCompileCount = 0;
      let landscapeInteriorCompileCount = 0;
      let portraitStartedResolve: (() => void) | undefined;
      let landscapeStartedResolve: (() => void) | undefined;
      let portraitPass2EnteredResolve: (() => void) | undefined;
      let landscapeCoverEnteredResolve: (() => void) | undefined;
      const portraitStarted = new Promise<void>((resolve) => {
        portraitStartedResolve = resolve;
      });
      const landscapeStarted = new Promise<void>((resolve) => {
        landscapeStartedResolve = resolve;
      });
      const portraitPass2Entered = new Promise<void>((resolve) => {
        portraitPass2EnteredResolve = resolve;
      });
      const landscapeCoverEntered = new Promise<void>((resolve) => {
        landscapeCoverEnteredResolve = resolve;
      });
      const awaitWithTimeout = async (promise: Promise<void>, timeoutMs: number, message: string) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(message)), timeoutMs);
            }),
          ]);
        } finally {
          if (timer !== undefined) {
            clearTimeout(timer);
          }
        }
      };

      const fakePdfBytes = Buffer.from(
        '%PDF-1.4\n1 0 obj\n<< /Type /Page /Subtype /Image >>\nendobj\n%%EOF\n',
        'utf8'
      );

      const inspectSpy = vi.fn((bytes: Uint8Array) => inspectPdfPrepress(bytes));

      const typstIntrospect = vi.fn(async ({ typPath }: { readonly typPath: string }) => {
        activeIntrospectOrCompile += 1;
        activeNonCover += 1;
        maxObservedOverlap = Math.max(maxObservedOverlap, activeIntrospectOrCompile);
        try {
          if (typPath.includes('book-portrait-v1')) {
            portraitStartedResolve?.();
            // Wait until landscape has also started; if execution were serialized, this would time out.
            await awaitWithTimeout(landscapeStarted, 5000, 'Expected portrait and landscape to overlap');
          } else if (typPath.includes('book-landscape-v1')) {
            landscapeStartedResolve?.();
            await awaitWithTimeout(portraitStarted, 5000, 'Expected landscape and portrait to overlap');
          }
          return {
            chartFolios: {},
            personPages: { p_alex: 1 },
            layoutReport: [],
            totalPages: 24,
          };
        } finally {
          activeNonCover -= 1;
          activeIntrospectOrCompile -= 1;
        }
      });

      const typstCompile = vi.fn(async ({ outputPath }: { readonly outputPath: string }) => {
        const isCover = outputPath.endsWith('-cover.pdf');
        const isPortrait = outputPath.includes('book-portrait-v1');
        const isLandscape = outputPath.includes('book-landscape-v1');
        activeIntrospectOrCompile += 1;
        if (!isCover) {
          activeNonCover += 1;
        } else if (activeNonCover > 0) {
          coverOverlappedWithOtherWork = true;
        }
        maxObservedOverlap = Math.max(maxObservedOverlap, activeIntrospectOrCompile);
        try {
          if (!isCover && isPortrait) {
            portraitInteriorCompileCount += 1;
            if (portraitInteriorCompileCount === 2) {
              portraitPass2EnteredResolve?.();
              // Hold portrait Pass 2 open until landscape cover overlaps with it and finishes.
              await awaitWithTimeout(
                landscapeCoverEntered,
                5000,
                'Expected landscape cover to overlap with portrait Pass 2 interior'
              );
            }
          } else if (!isCover && isLandscape) {
            landscapeInteriorCompileCount += 1;
            if (landscapeInteriorCompileCount === 2) {
              // Ensure portrait is already active inside Pass 2 before landscape finishes and schedules its cover.
              await awaitWithTimeout(
                portraitPass2Entered,
                5000,
                'Expected portrait Pass 2 interior to enter before landscape Pass 2 completes'
              );
            }
          }
          await writeFile(outputPath, fakePdfBytes);
          if (isCover && isLandscape) {
            landscapeCoverEnteredResolve?.();
          }
        } finally {
          if (!isCover) {
            activeNonCover -= 1;
          }
          activeIntrospectOrCompile -= 1;
        }
      });

      const stdout: string[] = [];
      const code = await runBookPublishSubcommand(
        [
          '--repo',
          repoDir,
          '--out',
          outDir,
          '--formats',
          'portrait-pdf,landscape-pdf',
          '--site-url',
          'https://archive.example.com',
          '--token',
          'test-token',
          '--json',
        ],
        {
          cwd: workDir,
          io: { stdout: (line) => stdout.push(line), stderr: () => {} },
          fetchImpl,
        },
        {
          typstConcurrency: 2,
          typstCompile,
          typstIntrospect,
          inspectPdfPrepress: inspectSpy,
        }
      );

      expect(code).toBe(EXIT_OK);
      // Regression guard: fails if (target, volume) execution reverts to strict serialization.
      expect(maxObservedOverlap).toBeGreaterThanOrEqual(2);
      // Cover compilation overlaps with another target's interior work as soon as finalPageCount is known.
      expect(coverOverlappedWithOtherWork).toBe(true);
      // Deterministic (target, volume) interior-then-cover ordering even though landscape finished first.
      expect(publishedArtifactIds).toEqual([
        'portrait-v1-interior',
        'portrait-v1-cover',
        'landscape-v1-interior',
        'landscape-v1-cover',
      ]);
      // Each of the 2 targets runs pass-1 (mock non-twoPassRealTypst) + pass-2 = 2 calls per target;
      // verify no duplicate post-pass2 call on the same buffer.
      expect(inspectSpy).toHaveBeenCalledTimes(4);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('calls inspectPdfPrepress exactly once per final interior PDF in the two-pass real Typst path', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-prepress-once-'));
    const repoDir = path.join(workDir, 'repo');
    const dataDir = path.join(repoDir, 'data');
    const mediaDir = path.join(repoDir, 'public', 'media');
    const outDir = path.join(workDir, 'out');
    const fakeTypstPath = path.join(workDir, 'fake-typst.mjs');
    try {
      await mkdir(dataDir, { recursive: true });
      await mkdir(mediaDir, { recursive: true });
      await writeFile(path.join(mediaDir, 'portrait.png'), TINY_PNG_BYTES);
      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: "Prepress Single Inspect Archive"',
          '  familyName: "Mercer"',
          '  description: "Synthetic test archive"',
          '  gedcomSourceName: "KINLOOM_ARCHIVE"',
          'branches: []',
          '',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'people.yaml'),
        [
          '- id: p_alex',
          '  slug: alex-mercer',
          '  full_name: Alex Mercer',
          '  given_name: Alex',
          '  surname: Mercer',
          '  is_living: false',
          '  birth_edtf: "1900"',
          '  death_edtf: "1975"',
          '  portrait_url: /media/portrait.png',
          '  bio_summary: "Synthetic ancestor for single prepress inspection regression test."',
          '',
        ].join('\n'),
        'utf8'
      );

      // Fake Typst CLI executable so useTwoPassRealTypst === true without requiring a real Typst binary.
      await writeFile(
        fakeTypstPath,
        [
          '#!/usr/bin/env node',
          'import fs from "node:fs";',
          'const args = process.argv.slice(2);',
          'const sub = args[0];',
          'if (sub === "eval") {',
          '  process.stdout.write(JSON.stringify({ pageMap: [], layoutReport: [], totalPages: 24 }));',
          '  process.exit(0);',
          '}',
          'if (sub === "compile") {',
          '  const outPath = args[args.length - 1];',
          '  const pdf = "%PDF-1.4\\n1 0 obj\\n<< /Type /Page /MediaBox [0 0 612 792] /Subtype /Image >>\\nendobj\\n%%EOF\\n";',
          '  fs.writeFileSync(outPath, pdf, "utf8");',
          '  process.exit(0);',
          '}',
          'process.exit(0);',
        ].join('\n'),
        { encoding: 'utf8', mode: 0o755 }
      );

      const inspectSpy = vi.fn((bytes: Uint8Array) => inspectPdfPrepress(bytes));
      const code = await runBookPublishSubcommand(
        [
          '--repo',
          repoDir,
          '--out',
          outDir,
          '--typst-bin',
          fakeTypstPath,
          '--formats',
          'portrait-pdf,landscape-pdf',
          '--json',
        ],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: () => {} },
        },
        {
          env: {
            KINLOOM_TYPST_DISABLE_CGROUP: '1',
            KINLOOM_TYPST_CONCURRENCY: '2',
          },
          inspectPdfPrepress: inspectSpy,
        }
      );

      expect(code).toBe(EXIT_OK);
      // Regression guard: exactly 1 inspectPdfPrepress call per final interior PDF (portrait + landscape = 2).
      // Reintroducing the duplicate inspectPdfPrepress(finalPdfBytes) call makes this 4 and fails.
      expect(inspectSpy).toHaveBeenCalledTimes(2);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('aborts sibling Typst workers immediately via AbortSignal when one target fails', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-abort-siblings-'));
    const repoDir = path.join(workDir, 'repo');
    const dataDir = path.join(repoDir, 'data');
    const mediaDir = path.join(repoDir, 'public', 'media');
    const outDir = path.join(workDir, 'out');
    try {
      await mkdir(dataDir, { recursive: true });
      await mkdir(mediaDir, { recursive: true });
      await writeFile(path.join(mediaDir, 'portrait.png'), TINY_PNG_BYTES);
      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: "Abort Propagation Archive"',
          '  familyName: "Mercer"',
          '  description: "Synthetic test archive"',
          '  gedcomSourceName: "KINLOOM_ARCHIVE"',
          'branches: []',
          '',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'people.yaml'),
        [
          '- id: p_alex',
          '  slug: alex-mercer',
          '  full_name: Alex Mercer',
          '  given_name: Alex',
          '  surname: Mercer',
          '  is_living: false',
          '  birth_edtf: "1900"',
          '  death_edtf: "1975"',
          '  portrait_url: /media/portrait.png',
          '  bio_summary: "Synthetic ancestor for abort propagation verification."',
          '',
        ].join('\n'),
        'utf8'
      );

      let siblingSignalAborted = false;
      let siblingStartedResolve: (() => void) | undefined;
      const siblingStarted = new Promise<void>((resolve) => {
        siblingStartedResolve = resolve;
      });

      const typstCompile = vi.fn(
        async ({
          outputPath,
          signal,
        }: {
          readonly outputPath: string;
          readonly signal?: AbortSignal | undefined;
        }) => {
          if (outputPath.includes('book-portrait-v1')) {
            // Wait until landscape has started, then fail portrait
            await siblingStarted;
            throw new Error('portrait-compile-boom');
          }
          siblingStartedResolve?.();
          await new Promise<void>((resolve, reject) => {
            if (signal?.aborted) {
              siblingSignalAborted = true;
              reject(new Error('sibling-aborted'));
              return;
            }
            const timer = setTimeout(() => resolve(), 10_000);
            signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                siblingSignalAborted = true;
                reject(new Error('sibling-aborted'));
              },
              { once: true }
            );
          });
        }
      );

      await expect(
        runBookPublishSubcommand(
          ['--repo', repoDir, '--out', outDir, '--formats', 'portrait-pdf,landscape-pdf', '--json'],
          {
            cwd: workDir,
            io: { stdout: () => {}, stderr: () => {} },
          },
          {
            typstConcurrency: 2,
            typstCompile,
          }
        )
      ).rejects.toThrow(/portrait-compile-boom/);

      expect(siblingSignalAborted).toBe(true);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('uploads multipart parts concurrently with bounded overlap, preserves ascending partNumber order, retries transient 5xx, and shares the upload semaphore across artifacts', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-book-upload-conc-'));
    const outDir = path.join(workDir, 'out');
    try {
      const contentHash = `sha256:${'a'.repeat(64)}`;
      let activeUploads = 0;
      let maxActiveUploads = 0;
      const completedMultipartPayloads: Array<{
        readonly filename: string;
        readonly parts: Array<{ readonly partNumber: number; readonly etag: string }>;
      }> = [];
      const singlePutFilenames: string[] = [];
      let retriedPart2 = false;

      // Synchronization gate: hold the first 3 concurrent data uploads until all 3 are in flight,
      // then release them in reverse order to prove bounded overlap AND ascending partNumber sorting.
      const gateReleases: Array<() => void> = [];
      let gateOpened = false;
      const waitForOverlapGate = async (): Promise<void> => {
        if (gateOpened) return;
        await new Promise<void>((resolve) => {
          gateReleases.push(resolve);
          if (gateReleases.length >= 3) {
            gateOpened = true;
            // Release in reverse order so higher partNumbers / later artifacts finish first.
            while (gateReleases.length > 0) {
              const release = gateReleases.pop();
              release?.();
            }
          }
        });
      };

      const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(
            JSON.stringify({
              needsRebuild: true,
              reason: 'stale',
              currentContentHash: contentHash,
              publishedContentHash: null,
              engineVersion: '2.0.0',
              edition: 'public',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(
            JSON.stringify({
              meta: { site_title: 'Concurrent Upload Archive', family_name: 'Alder' },
              schemaVersion: 1,
              generatedAt: '2026-12-10T00:00:00Z',
              people: [],
              events: [],
              places: [],
              sources: [],
              media: [],
              narratives: [],
              kinship: [],
              residence_spans: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE)) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { readonly filename?: string };
          return new Response(JSON.stringify({ ok: true, uploadId: `mpu-${parsed.filename ?? 'file'}` }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE)) {
          const parsedUrl = new URL(url);
          const partNumber = Number(parsedUrl.searchParams.get('partNumber'));
          activeUploads += 1;
          maxActiveUploads = Math.max(maxActiveUploads, activeUploads);
          try {
            await waitForOverlapGate();
            if (partNumber === 2 && !retriedPart2) {
              retriedPart2 = true;
              return new Response('Transient R2 503', { status: 503 });
            }
            return new Response(JSON.stringify({ ok: true, partNumber, etag: `etag-${partNumber}` }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          } finally {
            activeUploads -= 1;
          }
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE)) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            readonly filename: string;
            readonly parts: Array<{ readonly partNumber: number; readonly etag: string }>;
          };
          completedMultipartPayloads.push(parsed);
          return new Response(JSON.stringify({ ok: true, byteLength: 1024 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE)) {
          const parsedUrl = new URL(url);
          const filename = parsedUrl.searchParams.get('filename') ?? '';
          activeUploads += 1;
          maxActiveUploads = Math.max(maxActiveUploads, activeUploads);
          try {
            await waitForOverlapGate();
            singlePutFilenames.push(filename);
            return new Response(JSON.stringify({ ok: true }), {
              status: 201,
              headers: { 'content-type': 'application/json' },
            });
          } finally {
            activeUploads -= 1;
          }
        }
        if (url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      // Produce 2 small PDFs (single-PUT, <= 1200 bytes) + 1 larger EPUB (multipart, > 1200 bytes)
      // so both single-PUT and multipart parts compete for the same uploadConcurrency = 3 semaphore.
      const fakePdfBytes = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
      const typstCompile = async ({ outputPath }: { readonly outputPath: string }): Promise<void> => {
        await writeFile(outputPath, fakePdfBytes);
      };

      const exitCode = await runBookPublishSubcommand(
        [
          '--site-url',
          'https://archive.example',
          '--token',
          'ci-token',
          '--formats',
          'portrait-pdf,epub',
          '--out',
          outDir,
        ],
        { cwd: workDir, io: { stdout: () => {}, stderr: () => {} }, fetchImpl },
        {
          typstCompile,
          multipartThresholdBytes: 1200,
          multipartChunkBytes: 512,
          uploadConcurrency: 3,
          sleepFn: async () => {},
        }
      );

      expect(exitCode).toBe(EXIT_OK);
      expect(maxActiveUploads).toBeGreaterThan(1);
      expect(maxActiveUploads).toBeLessThanOrEqual(3);
      expect(retriedPart2).toBe(true);
      expect(singlePutFilenames.length).toBeGreaterThanOrEqual(2);
      expect(completedMultipartPayloads.length).toBeGreaterThanOrEqual(1);
      for (const payload of completedMultipartPayloads) {
        expect(payload.parts.length).toBeGreaterThanOrEqual(3);
        const partNumbers = payload.parts.map((p) => p.partNumber);
        const expectedAscending = Array.from({ length: payload.parts.length }, (_, i) => i + 1);
        expect(partNumbers).toEqual(expectedAscending);
        for (const p of payload.parts) {
          expect(p.etag).toBe(`etag-${p.partNumber}`);
        }
      }
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('writes .jpg extensions in .typst-vol-media when Stage 2 downscales Stage 1 transcoded WebP and PNG files', async () => {
    expect(printStagedRelativePath('media/records/portrait.webp', '.jpg', false)).toBe(
      'media/records/portrait.webp.jpg'
    );
    expect(printStagedRelativePath('media/records/exhibit.png', '.jpg', false)).toBe(
      'media/records/exhibit.png.jpg'
    );
    expect(printStagedRelativePath('media/records/clip.gif', '.jpg', false)).toBe(
      'media/records/clip.gif.jpg'
    );
    expect(printStagedRelativePath('media/records/scan.avif', '.jpg', false)).toBe(
      'media/records/scan.avif.jpg'
    );
    expect(printStagedRelativePath('media/records/plate.tiff', '.jpg', false)).toBe(
      'media/records/plate.tiff.jpg'
    );
    expect(printStagedRelativePath('media/records/photo.jpg', '.jpg', false)).toBe('media/records/photo.jpg');
    expect(printStagedRelativePath('media/records/photo.JPG', '.jpg', false)).toBe('media/records/photo.JPG');

    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-vol-media-ext-'));
    try {
      const largeWebpPortrait = new Uint8Array(
        await sharp({
          create: { width: 1400, height: 1050, channels: 3, background: { r: 120, g: 95, b: 70 } },
        })
          .webp({ quality: 85 })
          .toBuffer()
      );
      const largePngExhibit = new Uint8Array(
        await sharp({
          create: { width: 1400, height: 1050, channels: 4, background: { r: 80, g: 110, b: 135, alpha: 1 } },
        })
          .png()
          .toBuffer()
      );

      const syntheticBundle = {
        schemaVersion: 1,
        generatedAt: '2026-12-27T00:00:00Z',
        people: [
          {
            id: 'p_sidney',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            alt_names: [],
            sex: 'M' as const,
            birth_edtf: '1852',
            death_edtf: '1925',
            is_living: false,
            lineage_group: 'main',
            portrait_url: '/media/records/sidney-portrait.webp',
            primary_place_id: null,
          },
          {
            id: 'p_alex',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            alt_names: [],
            sex: 'F' as const,
            birth_edtf: '1856',
            death_edtf: '1931',
            is_living: false,
            lineage_group: 'main',
            portrait_url: '/media/records/alex-portrait.png',
            primary_place_id: null,
          },
        ],
        events: [],
        places: [],
        sources: [],
        media: [],
        narratives: [],
        kinship: [],
        residence_spans: [],
      };

      const siteConfig = parseKinloomConfig({
        site: {
          title: 'Jones Family Archive',
          familyName: 'Jones',
          description: 'Synthetic two-stage print media test archive',
          gedcomSourceName: 'JONES_ARCHIVE',
        },
        branches: [{ id: 'main', label: 'Main Line' }],
      });

      type VolumeMediaInspection = {
        readonly files: readonly string[];
        readonly webpPortraitMeta: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
        readonly pngPortraitMeta: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
      };

      const inspectVolumeMediaDir = async (outDir: string): Promise<VolumeMediaInspection> => {
        const volRecordsDir = path.join(outDir, '.typst-vol-media', 'v1', 'media', 'records');
        const files = fs.readdirSync(volRecordsDir).sort();
        const webpPortraitPath = path.join(volRecordsDir, 'sidney-portrait.webp.jpg');
        const pngPortraitPath = path.join(volRecordsDir, 'alex-portrait.png.jpg');
        const webpPortraitBytes = fs.readFileSync(webpPortraitPath);
        const pngPortraitBytes = fs.readFileSync(pngPortraitPath);
        expect(webpPortraitBytes[0]).toBe(0xff);
        expect(webpPortraitBytes[1]).toBe(0xd8);
        expect(pngPortraitBytes[0]).toBe(0xff);
        expect(pngPortraitBytes[1]).toBe(0xd8);
        const webpPortraitMeta = await sharp(webpPortraitBytes).metadata();
        const pngPortraitMeta = await sharp(pngPortraitBytes).metadata();
        return { files, webpPortraitMeta, pngPortraitMeta };
      };

      const remoteOutDir = path.join(workDir, 'remote-out');
      const remoteTypSources: string[] = [];
      let remoteVolInspection: VolumeMediaInspection | undefined;

      const remoteFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith(BOOK_PUBLISHING_BUILD_CHECK_ROUTE)) {
          return new Response(
            JSON.stringify({
              needsRebuild: true,
              reason: 'no_published_release',
              currentContentHash: 'sha256:twostageremote',
              engineVersion: '2.0.0',
              edition: 'public',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith(BOOK_PUBLISHING_BUNDLE_ROUTE)) {
          return new Response(
            JSON.stringify({
              edition: 'public',
              bundle: syntheticBundle,
              siteConfig,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.includes('/media/records/sidney-portrait.webp')) {
          return new Response(largeWebpPortrait, {
            status: 200,
            headers: { 'content-type': 'image/webp' },
          });
        }
        if (url.includes('/media/records/alex-portrait.png')) {
          return new Response(largePngExhibit, {
            status: 200,
            headers: { 'content-type': 'image/png' },
          });
        }
        if (
          url.includes(BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE) ||
          url.endsWith(BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE)
        ) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as unknown as typeof fetch;

      const typstBin = findTypstBin();
      const fakePdfBytes = Buffer.from(
        '%PDF-1.4\n1 0 obj\n<< /Type /Page /Subtype /Image >>\nendobj\n%%EOF\n',
        'utf8'
      );

      const remoteCode = await runBookPublishSubcommand(
        [
          '--site-url',
          'https://archive.example.com',
          '--token',
          'ci-token',
          '--out',
          remoteOutDir,
          '--formats',
          'portrait-pdf',
          ...(typstBin ? ['--typst-bin', typstBin] : []),
          '--json',
        ],
        {
          cwd: workDir,
          io: { stdout: () => {}, stderr: () => {} },
          fetchImpl: remoteFetch,
        },
        {
          typstCompile: async ({ inputPath, outputPath, rootDir }) => {
            const typSource = fs.readFileSync(inputPath, 'utf8');
            remoteTypSources.push(typSource);
            if (!inputPath.endsWith('-cover.typ') && remoteVolInspection === undefined) {
              remoteVolInspection = await inspectVolumeMediaDir(remoteOutDir);
            }
            if (typstBin && rootDir) {
              await runTypstAsync(typstBin, ['compile', '--root', rootDir, inputPath, outputPath], {
                maxBuffer: 64 * 1024 * 1024,
              });
            } else {
              await writeFile(outputPath, fakePdfBytes);
            }
          },
        }
      );

      expect(remoteCode).toBe(EXIT_OK);
      expect(remoteVolInspection?.files).toEqual(['alex-portrait.png.jpg', 'sidney-portrait.webp.jpg']);
      expect(remoteVolInspection?.webpPortraitMeta.format).toBe('jpeg');
      expect(remoteVolInspection?.webpPortraitMeta.width).toBeLessThanOrEqual(
        PRINT_PORTRAIT_CAMEO_MAX_EDGE_PX
      );
      expect(remoteVolInspection?.pngPortraitMeta.format).toBe('jpeg');
      expect(remoteVolInspection?.pngPortraitMeta.width).toBeLessThanOrEqual(
        PRINT_PORTRAIT_CAMEO_MAX_EDGE_PX
      );
      const remoteInteriorTyp = remoteTypSources.find((src) => src.includes('.typst-vol-media')) ?? '';
      expect(remoteInteriorTyp).toContain('/.typst-vol-media/v1/media/records/sidney-portrait.webp.jpg');
      expect(remoteInteriorTyp).toContain('/.typst-vol-media/v1/media/records/alex-portrait.png.jpg');
      expect(remoteInteriorTyp).not.toContain('/.typst-vol-media/v1/media/records/sidney-portrait.webp"');
      expect(remoteInteriorTyp).not.toContain('/.typst-vol-media/v1/media/records/alex-portrait.png"');
      if (typstBin) {
        const compiledPdf = new Uint8Array(fs.readFileSync(path.join(remoteOutDir, 'book-portrait-v1.pdf')));
        expect(inspectPdfPrepress(compiledPdf).embeddedImageCount).toBeGreaterThanOrEqual(2);
      }

      const repoDir = path.join(workDir, 'repo');
      const dataDir = path.join(repoDir, 'data');
      const recordsDir = path.join(repoDir, 'media', 'records');
      const localOutDir = path.join(workDir, 'local-out');
      await mkdir(dataDir, { recursive: true });
      await mkdir(recordsDir, { recursive: true });
      await writeFile(path.join(recordsDir, 'sidney-portrait.webp'), largeWebpPortrait);
      await writeFile(path.join(recordsDir, 'alex-portrait.png'), largePngExhibit);
      await writeFile(
        path.join(repoDir, 'kinloom.config.yaml'),
        [
          'site:',
          '  title: Jones Family Archive',
          '  familyName: Jones',
          '  description: Synthetic local two-stage print media archive',
          '  gedcomSourceName: JONES_ARCHIVE',
          'branches:',
          '  - id: main',
          '    label: Main Line',
        ].join('\n'),
        'utf8'
      );
      await writeFile(
        path.join(dataDir, 'people.yaml'),
        [
          '- id: p_sidney',
          '  slug: sidney-jones',
          '  full_name: Sidney Jones',
          '  given_name: Sidney',
          '  surname: Jones',
          '  sex: M',
          '  birth_edtf: "1852"',
          '  death_edtf: "1925"',
          '  is_living: false',
          '  lineage_group: main',
          '  portrait_url: /media/records/sidney-portrait.webp',
          '- id: p_alex',
          '  slug: alex-garcia',
          '  full_name: Alex Garcia',
          '  given_name: Alex',
          '  surname: Garcia',
          '  sex: F',
          '  birth_edtf: "1856"',
          '  death_edtf: "1931"',
          '  is_living: false',
          '  lineage_group: main',
          '  portrait_url: /media/records/alex-portrait.png',
        ].join('\n'),
        'utf8'
      );

      let localVolInspection: VolumeMediaInspection | undefined;
      const localTypSources: string[] = [];

      const localCode = await runBookPublishSubcommand(
        ['--repo', repoDir, '--out', localOutDir, '--formats', 'portrait-pdf', '--json'],
        {
          cwd: repoDir,
          io: { stdout: () => {}, stderr: () => {} },
        },
        {
          typstCompile: async ({ inputPath, outputPath }) => {
            localTypSources.push(fs.readFileSync(inputPath, 'utf8'));
            if (!inputPath.endsWith('-cover.typ') && localVolInspection === undefined) {
              localVolInspection = await inspectVolumeMediaDir(localOutDir);
            }
            await writeFile(outputPath, fakePdfBytes);
          },
        }
      );

      expect(localCode).toBe(EXIT_OK);
      expect(localVolInspection?.files).toEqual(['alex-portrait.png.jpg', 'sidney-portrait.webp.jpg']);
      expect(localVolInspection?.webpPortraitMeta.format).toBe('jpeg');
      expect(localVolInspection?.pngPortraitMeta.format).toBe('jpeg');
      const localInteriorTyp = localTypSources.find((src) => src.includes('.typst-vol-media')) ?? '';
      expect(localInteriorTyp).toContain('/.typst-vol-media/v1/media/records/sidney-portrait.webp.jpg');
      expect(localInteriorTyp).toContain('/.typst-vol-media/v1/media/records/alex-portrait.png.jpg');
      expect(localInteriorTyp).not.toContain('/.typst-vol-media/v1/media/records/sidney-portrait.webp"');
      expect(localInteriorTyp).not.toContain('/.typst-vol-media/v1/media/records/alex-portrait.png"');
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('parses image dimensions from a bounded header slice and falls back cleanly when JPEG SOF extends past 64 KiB', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'kinloom-img-header-'));
    try {
      const baseJpeg = await sharp({
        create: { width: 1234, height: 876, channels: 3, background: { r: 100, g: 120, b: 140 } },
      })
        .jpeg({ quality: 80 })
        .toBuffer();
      const basePng = await sharp({
        create: { width: 912, height: 644, channels: 3, background: { r: 60, g: 80, b: 100 } },
      })
        .png()
        .toBuffer();

      // Pad both files past 256 KiB so a full read would load 4x+ more than the 64 KiB header slice.
      const paddedPngPath = path.join(workDir, 'scan-large.png');
      const paddedPng = Buffer.concat([basePng, Buffer.alloc(256 * 1024)]);
      await writeFile(paddedPngPath, paddedPng);

      const paddedJpegPath = path.join(workDir, 'scan-large.jpg');
      const paddedJpeg = Buffer.concat([baseJpeg, Buffer.alloc(256 * 1024)]);
      await writeFile(paddedJpegPath, paddedJpeg);

      expect(await readImageFileDimensionsHeader(paddedPngPath)).toEqual({ widthPx: 912, heightPx: 644 });
      expect(await readImageFileDimensionsHeader(paddedJpegPath)).toEqual({ widthPx: 1234, heightPx: 876 });

      // Construct a valid JPEG with two 40 KiB APP1 segments (80 KiB total) before SOF0 so the
      // 64 KiB initial slice misses SOF0 and triggers the full-read fallback.
      const makeApp1Segment = (payloadLen: number): Buffer => {
        const seg = Buffer.alloc(4 + payloadLen);
        seg[0] = 0xff;
        seg[1] = 0xe1;
        seg.writeUInt16BE(payloadLen + 2, 2);
        return seg;
      };
      const oversizedExifJpeg = Buffer.concat([
        baseJpeg.subarray(0, 2),
        makeApp1Segment(40_000),
        makeApp1Segment(40_000),
        baseJpeg.subarray(2),
      ]);
      const exifJpegPath = path.join(workDir, 'scan-huge-exif.jpg');
      await writeFile(exifJpegPath, oversizedExifJpeg);

      expect(await readImageFileDimensionsHeader(exifJpegPath, 65_536)).toEqual({
        widthPx: 1234,
        heightPx: 876,
      });

      // Non-image large file returns null without throwing.
      const nonImagePath = path.join(workDir, 'notes-large.bin');
      await writeFile(nonImagePath, Buffer.alloc(128 * 1024, 0x41));
      expect(await readImageFileDimensionsHeader(nonImagePath)).toBeNull();
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
