import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import {
  BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE,
  BOOK_PUBLISHING_BUILD_CHECK_ROUTE,
  BOOK_PUBLISHING_BUNDLE_ROUTE,
} from '@kinloom/server';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { runCli } from '../cli.js';
import { EXIT_OK, EXIT_USAGE } from '../errors.js';
import { createBookPublishingCliPlugin } from './bookPublishing.js';
import { PRINT_DPI_MAX_EDGE_PX, stageOptimizedPrintMediaBytes } from './bookPublishingPublish.js';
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
        cwd: tmpdir(),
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
        cwd: tmpdir(),
        io: { stdout: (l) => humanOut.push(l), stderr: () => {} },
        fetchImpl,
      }
    );
    expect(humanCode).toBe(EXIT_OK);
    expect(humanOut.join('\n')).toContain('Books are already up to date');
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
        const m = /#kin-tight-art\("\/media\/portrait\.png",[^,]+,\s*([0-9.]+in)/.exec(railSlice);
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
    const pngMeta = await sharp(Buffer.from(stagedPng.bytes)).metadata();
    expect(pngMeta.height).toBe(PRINT_DPI_MAX_EDGE_PX);
    expect(pngMeta.width).toBeLessThanOrEqual(PRINT_DPI_MAX_EDGE_PX);

    const stagedSmall = await stageOptimizedPrintMediaBytes(smallPng, '.png');
    expect(stagedSmall.downscaled).toBe(false);
    expect(stagedSmall.bytes).toBe(smallPng);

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
});
