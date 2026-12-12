import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BatchSubmission } from '@kinloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { COMMAND_HELP } from './cli/builtinCommands.js';
import { type CliIo, runCli } from './cli/runCli.js';
import { KINLOOM_CHANGESET_VERSION, KINLOOM_CHANGESET_VERSION_HEADER, KinloomApiClient } from './client.js';
import { runSyncCommand, SYNC_HELP, type WranglerExecutor } from './commands/ops/sync.js';
import { buildScaffoldStory } from './commands/stories.js';
import { EXIT_OK, EXIT_USAGE } from './errors.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createCaptureIo(): { io: CliIo; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (msg) => stdout.push(msg),
      stderr: (msg) => stderr.push(msg),
    },
  };
}

function makeMinimalPngBytes(): Uint8Array {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
}

async function createMinimalArchiveRepo(familyName = 'Alder'): Promise<{
  repoDir: string;
  dataDir: string;
  configPath: string;
}> {
  const repoDir = await makeTempDir('kinloom-p14-repo-');
  const dataDir = path.join(repoDir, 'data');
  await mkdir(dataDir, { recursive: true });
  const configPath = path.join(repoDir, 'kinloom.config.yaml');
  await writeFile(
    configPath,
    [
      'site:',
      `  familyName: ${JSON.stringify(familyName)}`,
      `  title: ${JSON.stringify(`${familyName} Family Archive`)}`,
      '  gedcomSourceName: "TEST_FAMILY_TREE"',
      '  accentColor: "#7A4612"',
      'privacy:',
      '  referenceYear: 2026',
      '  livingCutoffYears: 101',
    ].join('\n'),
    'utf8'
  );
  await writeFile(
    path.join(repoDir, 'wrangler.jsonc'),
    JSON.stringify({
      d1_databases: [{ database_name: 'alder-db' }],
      r2_buckets: [{ bucket_name: 'alder-media' }],
      routes: [{ pattern: 'alder.example.test/*' }],
    }),
    'utf8'
  );
  await writeFile(
    path.join(dataDir, 'places.yaml'),
    [
      '- id: plc_oakville',
      '  slug: oakville-ohio',
      '  name: Oakville',
      '  full_name: Oakville, Ohio',
      '  place_type: town',
      '  parent_id: null',
      '  lat: 40.5',
      '  lng: -82.5',
      '- id: plc_hudsonville',
      '  slug: hudsonville-michigan',
      '  name: Hudsonville',
      '  full_name: Hudsonville, Michigan',
      '  place_type: town',
      '  parent_id: null',
      '  lat: 42.87',
      '  lng: -85.86',
    ].join('\n'),
    'utf8'
  );
  await writeFile(path.join(dataDir, 'sources.yaml'), '[]\n', 'utf8');
  await writeFile(
    path.join(dataDir, 'people.yaml'),
    [
      '- id: per_arthur_alder',
      '  slug: arthur-alder',
      '  full_name: Arthur Alder',
      '  given_name: Arthur',
      '  surname: Alder',
      '  birth_edtf: "1860-04-12"',
      '  death_edtf: "1935-09-02"',
      '  is_living: false',
    ].join('\n'),
    'utf8'
  );
  await writeFile(path.join(dataDir, 'events.yaml'), '[]\n', 'utf8');
  await writeFile(path.join(dataDir, 'kinship.yaml'), '[]\n', 'utf8');
  await writeFile(path.join(dataDir, 'media.yaml'), '[]\n', 'utf8');
  await writeFile(path.join(dataDir, 'narratives.yaml'), '[]\n', 'utf8');
  return { repoDir, dataDir, configPath };
}

function makeMockWrangler(): { calls: string[][]; execWrangler: WranglerExecutor } {
  const calls: string[][] = [];
  const execWrangler: WranglerExecutor = async (_bin, args) => {
    calls.push([...args]);
    if (args[0] === 'd1') {
      const sql = args[args.indexOf('--command') + 1] ?? '';
      if (sql.includes('DELETE FROM agent_tokens')) {
        return {
          stdout: JSON.stringify([
            { success: true, results: [] },
            { success: true, results: [] },
            { success: true, results: [{ count: 1 }] },
            { success: true, results: [{ count: 0 }] },
          ]),
          stderr: '',
        };
      }
      return {
        stdout: JSON.stringify([
          { success: true, results: [] },
          { success: true, results: [] },
        ]),
        stderr: '',
      };
    }
    return { stdout: 'ok', stderr: '' };
  };
  return { calls, execWrangler };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('P1.4: KinloomApiClient changeset headers, FormData, and reverse skew protection', () => {
  it('sends X-Kinloom-Changeset-Version: 1 and accepts both v0.115.1 and v0.116.0 responses', async () => {
    let batchHeader: string | null = null;
    let uploadHeader: string | null = null;
    const capturedFormFields: {
      change_kind?: string;
      title?: string;
      notes?: string;
      include_in_digest?: string;
    } = {};

    const client = new KinloomApiClient({
      baseUrl: 'https://alder.example.test',
      token: 'tok_1',
      fetchImpl: async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const headers = new Headers(init?.headers);
        if (url.endsWith('/api/batches')) {
          batchHeader = headers.get(KINLOOM_CHANGESET_VERSION_HEADER);
          // Simulate v0.115.1 worker response omitting change_kind, title, include_in_digest
          return new Response(
            JSON.stringify({
              batch_id: 'b_skew_1',
              revisions: [],
              head_revision_id: 5,
              etag: '"r5"',
            }),
            { status: 201, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('/api/media/upload')) {
          uploadHeader = headers.get(KINLOOM_CHANGESET_VERSION_HEADER);
          const form = init?.body as FormData;
          capturedFormFields.change_kind = String(form.get('change_kind') ?? '');
          capturedFormFields.title = String(form.get('title') ?? '');
          capturedFormFields.notes = String(form.get('notes') ?? '');
          capturedFormFields.include_in_digest = String(form.get('include_in_digest') ?? '');
          // Simulate v0.115.1 worker response omitting change_kind, title, include_in_digest
          return new Response(
            JSON.stringify({
              media: {
                id: 'med_1',
                kind: 'portrait',
                file: '/media/p.png',
                caption: 'Portrait',
              },
              url: '/media/p.png',
              revision: {
                revision_id: 6,
                batch_id: null,
                entity_type: 'media',
                entity_id: 'med_1',
                parent_revision_id: null,
                action: 'create',
                reverted_revision_id: null,
                author_id: 'agent_1',
                author_name: 'Agent',
                author_type: 'agent',
                summary: 'addition: Uploaded portrait',
                has_primary_source: true,
                before_json: null,
                after_json: { id: 'med_1' },
                created_at: '2026-01-01T00:00:00.000Z',
              },
              etag: '"r6"',
            }),
            { status: 201, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('not found', { status: 404 });
      },
    });

    const batchRes = await client.submitBatch({
      batch_id: 'b_skew_1',
      batch_group_id: 'grp_1',
      author_type: 'agent',
      change_kind: 'research',
      title: 'Added 1880 census record',
      notes: 'NARA reel 42',
      include_in_digest: true,
      summary: 'research: Added 1880 census record',
      has_primary_source: true,
      patches: [{ action: 'delete', entity_type: 'source', entity_id: 'src_old' }],
    });
    expect(batchHeader).toBe(KINLOOM_CHANGESET_VERSION);
    expect(batchRes.change_kind).toBeUndefined();
    expect(batchRes.title).toBeUndefined();
    expect(batchRes.include_in_digest).toBeUndefined();

    const uploadRes = await client.uploadMedia({
      fileBytes: makeMinimalPngBytes(),
      fileName: 'portrait.png',
      mimeType: 'image/png',
      metadata: { id: 'med_1', kind: 'portrait', caption: 'Portrait' },
      summary: 'addition: Uploaded portrait',
      change_kind: 'addition',
      title: 'Uploaded portrait',
      notes: 'Scanned at 600dpi',
      include_in_digest: false,
    });
    expect(uploadHeader).toBe(KINLOOM_CHANGESET_VERSION);
    expect(uploadRes.change_kind).toBeUndefined();
    expect(capturedFormFields.change_kind).toBe('addition');
    expect(capturedFormFields.title).toBe('Uploaded portrait');
    expect(capturedFormFields.notes).toBe('Scanned at 600dpi');
    expect(capturedFormFields.include_in_digest).toBe('false');
  });
});

describe('P1.4: kinloom sync changeset enforcement & multi-chunk batch_group_id', () => {
  it('enforces two-tier validation before ephemeral D1 auth and supports dry-run diff inspection', async () => {
    const { repoDir } = await createMinimalArchiveRepo('Alder');
    const mockWrangler = makeMockWrangler();
    let httpCalled = false;
    const mockFetch: typeof fetch = async () => {
      httpCalled = true;
      return new Response(JSON.stringify({ head_revision_id: 0, entities: [], kinship: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    // 1. Live sync without changeset flags -> CliValidationError (EXIT_USAGE = 2) BEFORE wrangler/HTTP
    await expect(
      runSyncCommand({ repoDir, fetchImpl: mockFetch, execWrangler: mockWrangler.execWrangler })
    ).rejects.toMatchObject({ name: 'CliValidationError', exitCode: EXIT_USAGE });
    expect(mockWrangler.calls).toHaveLength(0);
    expect(httpCalled).toBe(false);

    // 2. --summary + -m throws CONFLICTING_FLAGS even on --dry-run, before auth
    const conflictCap = createCaptureIo();
    const conflictCode = await runCli(
      [
        'sync',
        '--repo',
        repoDir,
        '--dry-run',
        '-m',
        'research: Added census',
        '--summary',
        'research: Duplicate',
      ],
      { io: conflictCap.io, fetchImpl: mockFetch }
    );
    expect(conflictCode).toBe(EXIT_USAGE);
    expect(conflictCap.stderr.join('\n')).toContain('CONFLICTING_FLAGS');
    expect(httpCalled).toBe(false);

    // 3. Invalid git prefix fails even on --dry-run with actionable hint
    const gitCap = createCaptureIo();
    const gitCode = await runCli(['sync', '--repo', repoDir, '--dry-run', '-m', 'feat: Added new person'], {
      io: gitCap.io,
      fetchImpl: mockFetch,
    });
    expect(gitCode).toBe(EXIT_USAGE);
    expect(gitCap.stderr.join('\n')).toContain('UNKNOWN_PREFIX');
    expect(gitCap.stderr.join('\n')).toContain('addition');

    // 4. --dry-run --json with NO changeset flags succeeds and emits change_kind: null
    const dryRes = await runSyncCommand({
      repoDir,
      dryRun: true,
      json: true,
      fetchImpl: mockFetch,
      execWrangler: mockWrangler.execWrangler,
    });
    expect(dryRes.change_kind).toBeNull();
    expect(dryRes.title).toBeNull();
    expect(dryRes.notes).toBeNull();
    expect(dryRes.include_in_digest).toBeNull();
    expect(dryRes.batch_group_id).toBeNull();
    const dryParsed = JSON.parse(dryRes.rendered) as { change_kind: unknown; batch_group_id: unknown };
    expect(dryParsed.change_kind).toBeNull();
    expect(dryParsed.batch_group_id).toBeNull();
  });

  it('sends one shared batch_group_id, never mutates title with (part i/N), puts part info in notes, and sets include_in_digest on every chunk', async () => {
    const { repoDir } = await createMinimalArchiveRepo('Alder');
    const mockWrangler = makeMockWrangler();
    const postedBatches: BatchSubmission[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/export/snapshot')) {
        return new Response(JSON.stringify({ head_revision_id: 0, entities: [], kinship: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/batches')) {
        const body = JSON.parse(String(init?.body)) as BatchSubmission;
        postedBatches.push(body);
        return new Response(
          JSON.stringify({
            batch_id: body.batch_id,
            revisions: [],
            head_revision_id: postedBatches.length,
            etag: `"r${postedBatches.length}"`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/bundle')) {
        return new Response(
          JSON.stringify({
            meta: {
              build_mode: 'private',
              generated_at: '2026-01-01T00:00:00.000Z',
              max_revision_id: postedBatches.length,
              counts: { people: 1, living_redacted: 0, events: 0, residence_spans: 0, places: 2, sources: 0 },
            },
            people: [],
            events: [],
            residence_spans: [],
            places: [],
            place_ancestors: {},
            kinship: [],
            sources: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json', etag: '"r3"' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const result = await runSyncCommand({
      repoDir,
      kind: 'research',
      title: 'Added two ancestral places and Arthur Alder',
      notes: 'Verified via county atlas',
      chunkSize: 1,
      fetchImpl: mockFetch,
      execWrangler: mockWrangler.execWrangler,
    });

    expect(postedBatches.length).toBe(3);
    expect(result.batch_group_id).toBeTruthy();
    for (let i = 0; i < postedBatches.length; i += 1) {
      const batch = postedBatches[i]!;
      expect(batch.batch_group_id).toBe(result.batch_group_id);
      expect(batch.change_kind).toBe('research');
      expect(batch.title).toBe('Added two ancestral places and Arthur Alder');
      expect(batch.title).not.toContain('(part');
      expect(batch.notes).toContain('Verified via county atlas');
      expect(batch.notes).toContain(`Part ${i + 1} of 3`);
      expect(batch.include_in_digest).toBe(true);
    }
  });
});

describe('P1.4: kinloom submit-batch changeset validation and CLI overrides', () => {
  it('rejects untyped batch files with EXIT_USAGE=2 and allows CLI flags to supply/override metadata', async () => {
    const dir = await makeTempDir('kinloom-p14-submit-');
    const batchPath = path.join(dir, 'batch.json');
    await writeFile(
      batchPath,
      JSON.stringify({
        batch_id: 'b_untyped_1',
        author_type: 'agent',
        summary: 'Untyped legacy summary without prefix',
        patches: [{ action: 'delete', entity_type: 'source', entity_id: 'src_old' }],
      }),
      'utf8'
    );

    let networkCalled = false;
    const failCap = createCaptureIo();
    const failCode = await runCli(
      ['submit-batch', '--file', batchPath, '--site', 'https://alder.example.test'],
      {
        io: failCap.io,
        fetchImpl: async () => {
          networkCalled = true;
          return new Response('{}', { status: 201 });
        },
      }
    );
    expect(failCode).toBe(EXIT_USAGE);
    expect(networkCalled).toBe(false);
    expect(failCap.stderr.join('\n')).toContain('MISSING_PREFIX');

    // Override untyped file cleanly using CLI --kind, --title, --notes, --no-digest, --dry-run --json
    const overrideCap = createCaptureIo();
    const overrideCode = await runCli(
      [
        'submit-batch',
        '--file',
        batchPath,
        '--kind',
        'fix',
        '--title',
        'Removed duplicate census stub',
        '--notes',
        'Superseded by primary scan',
        '--no-digest',
        '--dry-run',
        '--json',
      ],
      { io: overrideCap.io }
    );
    expect(overrideCode).toBe(EXIT_OK);
    const parsed = JSON.parse(overrideCap.stdout.join('\n')) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      dryRun: true,
      batchId: 'b_untyped_1',
      change_kind: 'fix',
      title: 'Removed duplicate census stub',
      notes: 'Superseded by primary scan',
      include_in_digest: false,
      batch_group_id: null,
    });
  });
});

describe('P1.4: kinloom seed defaults, title clamping, and overrides', () => {
  it('defaults system_seed to chore + include_in_digest=false, clamps >120 char titles, and supports overrides', async () => {
    const longFamilyName =
      'Van Der Berghen-Hoogenboom-Oosterkamp-Vandenberghe-Oakwood-Alder-DeVries-Koster-Huisman-Willemsen-Bakker';
    const { dataDir, configPath } = await createMinimalArchiveRepo(longFamilyName);

    const dryCap = createCaptureIo();
    const dryCode = await runCli(['seed', '--data', dataDir, '--config', configPath, '--dry-run', '--json'], {
      io: dryCap.io,
    });
    expect(dryCode, dryCap.stderr.join('\n')).toBe(EXIT_OK);
    const dryJson = JSON.parse(dryCap.stdout.join('\n')) as {
      change_kind: string;
      title: string;
      include_in_digest: boolean;
      batch_group_id: string;
    };
    expect(dryJson.change_kind).toBe('chore');
    expect(dryJson.include_in_digest).toBe(false);
    expect(dryJson.title.length).toBeLessThanOrEqual(120);
    expect(dryJson.title.endsWith('…')).toBe(true);
    expect(dryJson.batch_group_id).toMatch(/^seed-group-/);

    // Override with --kind addition --include-in-digest
    const overrideCap = createCaptureIo();
    const overrideCode = await runCli(
      [
        'seed',
        '--data',
        dataDir,
        '--config',
        configPath,
        '--kind',
        'addition',
        '--include-in-digest',
        '--dry-run',
        '--json',
      ],
      { io: overrideCap.io }
    );
    expect(overrideCode, overrideCap.stderr.join('\n')).toBe(EXIT_OK);
    const overrideJson = JSON.parse(overrideCap.stdout.join('\n')) as {
      change_kind: string;
      include_in_digest: boolean;
    };
    expect(overrideJson.change_kind).toBe('addition');
    expect(overrideJson.include_in_digest).toBe(true);
  });
});

describe('P1.4: kinloom upload-media changeset enforcement', () => {
  it('enforces -m or --kind+--title locally and sends changeset fields in multipart FormData', async () => {
    const dir = await makeTempDir('kinloom-p14-media-');
    const pngPath = path.join(dir, 'portrait.png');
    await writeFile(pngPath, makeMinimalPngBytes());
    const metaJson = JSON.stringify({ id: 'med_1', kind: 'portrait', caption: 'Arthur portrait' });

    // Missing changeset flags -> EXIT_USAGE = 2 before HTTP
    let called = false;
    const missingCap = createCaptureIo();
    const missingCode = await runCli(
      ['upload-media', '--file', pngPath, '--metadata', metaJson, '--site', 'https://alder.example.test'],
      {
        io: missingCap.io,
        fetchImpl: async () => {
          called = true;
          return new Response('{}', { status: 201 });
        },
      }
    );
    expect(missingCode).toBe(EXIT_USAGE);
    expect(called).toBe(false);
    expect(missingCap.stderr.join('\n')).toContain('MISSING_PREFIX');

    // Valid --dry-run --json with -m and --no-digest
    const dryCap = createCaptureIo();
    const dryCode = await runCli(
      [
        'upload-media',
        '--file',
        pngPath,
        '--metadata',
        metaJson,
        '-m',
        'photo: Portrait of Arthur Alder',
        '--notes',
        'Glass plate scan',
        '--no-digest',
        '--dry-run',
        '--json',
      ],
      { io: dryCap.io }
    );
    expect(dryCode, dryCap.stderr.join('\n')).toBe(EXIT_OK);
    expect(JSON.parse(dryCap.stdout.join('\n'))).toMatchObject({
      dryRun: true,
      change_kind: 'addition',
      title: 'Portrait of Arthur Alder',
      notes: 'Glass plate scan',
      include_in_digest: false,
      batch_group_id: null,
    });
  });
});

describe('P1.4: kinloom stories publish changeset derivation, validation, and --json', () => {
  it('derives change_kind=story from story.title, enforces 5..120 char bounds, and emits --json', async () => {
    const dir = await makeTempDir('kinloom-p14-stories-');
    const validStoryDir = path.join(dir, 'valid-story');
    await mkdir(validStoryDir, { recursive: true });
    const validStory = buildScaffoldStory({
      personId: 'per_arthur_alder',
      format: 'scroll',
      title: 'Arthur Alder Crossing the Great Lakes',
      personName: 'Arthur Alder',
    });
    await writeFile(path.join(validStoryDir, 'story.json'), JSON.stringify(validStory, null, 2), 'utf8');

    // 1. --dry-run --json emits structured changeset fields
    const dryCap = createCaptureIo();
    const dryCode = await runCli(
      [
        'stories',
        'publish',
        validStoryDir,
        '--notes',
        'Includes 1880 map',
        '--no-digest',
        '--dry-run',
        '--json',
      ],
      { io: dryCap.io, cwd: dir }
    );
    expect(dryCode, dryCap.stderr.join('\n')).toBe(EXIT_OK);
    expect(JSON.parse(dryCap.stdout.join('\n'))).toEqual({
      slug: validStory.slug,
      dryRun: true,
      change_kind: 'story',
      title: 'Arthur Alder Crossing the Great Lakes',
      notes: 'Includes 1880 map',
      include_in_digest: false,
      batch_group_id: null,
    });

    // 2. Remote --site publish sends X-Kinloom-Changeset-Version: 1 and changeset fields
    let postedBody: Record<string, unknown> | null = null;
    let versionHeader: string | null = null;
    const remoteCap = createCaptureIo();
    const remoteCode = await runCli(
      [
        'stories',
        'publish',
        validStoryDir,
        '--site',
        'https://alder.example.test',
        '--notes',
        'First edition',
        '--json',
      ],
      {
        io: remoteCap.io,
        cwd: dir,
        fetchImpl: async (_url, init) => {
          versionHeader = new Headers(init?.headers).get(KINLOOM_CHANGESET_VERSION_HEADER);
          postedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      }
    );
    expect(remoteCode, remoteCap.stderr.join('\n')).toBe(EXIT_OK);
    expect(versionHeader).toBe(KINLOOM_CHANGESET_VERSION);
    expect(postedBody).toMatchObject({
      change_kind: 'story',
      title: 'Arthur Alder Crossing the Great Lakes',
      notes: 'First edition',
      include_in_digest: true,
    });

    // 3. Story with title too short (< 5 chars) fails with EXIT_USAGE = 2 before HTTP
    const shortStoryDir = path.join(dir, 'short-story');
    await mkdir(shortStoryDir, { recursive: true });
    const shortStory = { ...validStory, title: 'Ada' };
    await writeFile(path.join(shortStoryDir, 'story.json'), JSON.stringify(shortStory, null, 2), 'utf8');

    let remoteCalled = false;
    const shortCap = createCaptureIo();
    const shortCode = await runCli(
      ['stories', 'publish', shortStoryDir, '--site', 'https://alder.example.test'],
      {
        io: shortCap.io,
        cwd: dir,
        fetchImpl: async () => {
          remoteCalled = true;
          return new Response('{}', { status: 200 });
        },
      }
    );
    expect(shortCode).toBe(EXIT_USAGE);
    expect(remoteCalled).toBe(false);
    expect(shortCap.stderr.join('\n')).toContain('TITLE_TOO_SHORT');
  });
});

describe('P1.4: CLI help documentation alignment', () => {
  it('documents structured changeset flags across all 5 write commands', () => {
    expect(SYNC_HELP).toContain('-m, --message');
    expect(SYNC_HELP).toContain('--kind');
    expect(SYNC_HELP).toContain('--no-digest');
    expect(COMMAND_HELP['submit-batch']).toContain('--kind');
    expect(COMMAND_HELP['submit-batch']).toContain('-m, --message');
    expect(COMMAND_HELP['seed']).toContain('--include-in-digest');
    expect(COMMAND_HELP['upload-media']).toContain('-m, --message');
    expect(COMMAND_HELP['stories']).toContain('--no-digest');
  });
});
