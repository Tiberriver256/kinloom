import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE,
  BOOK_PUBLISHING_BUILD_CHECK_ROUTE,
  BOOK_PUBLISHING_BUNDLE_ROUTE,
} from '@kinloom/server';
import { describe, expect, it, vi } from 'vitest';
import { runCli } from '../cli.js';
import { EXIT_OK, EXIT_USAGE } from '../errors.js';
import { createBookPublishingCliPlugin } from './bookPublishing.js';

describe('kinloom book publish (Unified Single-IR -> Typst + EPUB CI publisher)', () => {
  it('skips rebuild cleanly when server /build-check reports up_to_date and --force is not set', async () => {
    const stdout: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/build-check')) {
        return new Response(
          JSON.stringify({
            needsRebuild: false,
            reason: 'up_to_date',
            currentContentHash: 'sha256:abc123',
            publishedContentHash: 'sha256:abc123',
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
  });

  it('polls /build-check, compiles Portrait + Landscape PDFs via Typst and EPUB from Single IR, and uploads to /artifacts/publish', async () => {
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
              media: [],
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
        '--json',
      ],
      {
        cwd: workDir,
        io: { stdout: (l) => stdout.push(l), stderr: () => {} },
        fetchImpl,
      }
    );

    expect(code).toBe(EXIT_OK);
    // Portrait interior + cover, Landscape interior + cover = 4 typst compiles
    expect(typstCompile).toHaveBeenCalledTimes(4);
    expect(publishedBody).not.toBeNull();
    expect(publishedBody?.['contentHash']).toBe('sha256:newhash999');
    expect(((publishedBody?.['artifacts'] ?? []) as unknown[]).length).toBe(5); // 4 PDFs + 1 EPUB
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
  });

  it('falls back to /api/bundle when older server returns 404 on /api/plugins/book-publishing/bundle', async () => {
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
  });
});
