import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EXIT_OK } from '../errors.js';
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
      if (url.endsWith('/api/bundle')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: '2026-12-09T12:00:00Z',
            people: [
              {
                id: 'p1',
                slug: 'p1',
                full_name: 'Edward Gilman',
                given_name: 'Edward',
                surname: 'Gilman',
                alt_names: [],
                sex: 'M',
                birth_edtf: '1587',
                death_edtf: '1655',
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
});
