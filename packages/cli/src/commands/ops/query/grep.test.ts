import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../../cli.js';
import { CliValidationError, EXIT_OK, EXIT_USAGE } from '../../../errors.js';
import {
  buildGrepExcerpt,
  formatQueryGrepTextReport,
  grepYamlText,
  type OpsIo,
  parseQueryGrepFilesCsv,
  type QueryGrepReport,
  runQueryGrepCommand,
} from '../index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function createCaptureIo(): { io: OpsIo; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    stdout,
    stderr,
  };
}

async function createGrepFixtureRepo(): Promise<string> {
  const repoDir = await makeTempDir('kinloom-query-grep-');
  const dataDir = path.join(repoDir, 'data');
  await mkdir(dataDir, { recursive: true });
  await mkdir(path.join(repoDir, 'node_modules', 'fake-pkg'), { recursive: true });
  await mkdir(path.join(repoDir, 'archive-media'), { recursive: true });
  await mkdir(path.join(repoDir, 'research', 'people', 'p_sidney'), { recursive: true });

  // Distractor files outside data/*.yaml that MUST never be scanned
  await writeFile(
    path.join(repoDir, 'node_modules', 'fake-pkg', 'noise.yaml'),
    '- id: nm_noise\n  summary: Cedar Valley Sentinel in node_modules\n',
    'utf8'
  );
  await writeFile(
    path.join(repoDir, 'archive-media', 'scan.yaml'),
    '- id: media_noise\n  caption: Cedar Valley Sentinel in archive-media\n',
    'utf8'
  );
  await writeFile(
    path.join(repoDir, 'research', 'people', 'p_sidney', 'notes.yaml'),
    '- id: research_noise\n  summary: Cedar Valley Sentinel in research\n',
    'utf8'
  );
  await writeFile(
    path.join(dataDir, 'readings.json'),
    '{"note": "Cedar Valley Sentinel inside JSON must be skipped"}\n',
    'utf8'
  );

  await writeFile(
    path.join(dataDir, 'people.yaml'),
    [
      '# Synthetic people fixture',
      '- id: p_sidney_jones',
      '  full_name: Sidney Jones',
      '  summary: Carpenter of Cedar Valley.',
      '  is_living: false',
      '- id: p_zhang_wei',
      '  full_name: Zhang Wei',
      '  summary: Archivist of cedar valley riverfront.',
      '  is_living: true',
      '',
    ].join('\n'),
    'utf8'
  );

  await writeFile(
    path.join(dataDir, 'events.yaml'),
    [
      '- id: ev_1880_census',
      '  title: 1880 Census in Cedar Valley',
      '  participants:',
      '    - person_id: p_sidney_jones',
      '      role: Cedar Valley Head of Household',
      '  sources:',
      '    - source_id: src_census_1880',
      '      citation: Roll 12, Cedar Valley Township',
      '      detail: Folio 44, Cedar Valley Precinct',
      '  nested_meta:',
      '    id: inner_should_not_override',
      '    note: Sentinel marker inside nested_meta',
      '',
    ].join('\n'),
    'utf8'
  );

  await writeFile(
    path.join(dataDir, 'narratives.yaml'),
    [
      '- id: nar_cedar_mill',
      '  title: The Cedar Valley Mill',
      '  summary: Sawmill chronicles along the river.',
      '  body_md: |',
      '    # Chapter 1: Cedar Valley Beginnings',
      '    Note: Sidney Jones built the mill near Cedar Valley in 1874.',
      '',
      '    - Ledger entry: Cedar Valley Sentinel timber receipt',
      '    Final line mentioning Abraham Lincoln for cross-file checks.',
      '  slug: cedar-valley-mill',
      '- title: Record With Late ID',
      '  summary: Cedar Valley Sentinel appeared before the id key.',
      '  id: nar_late_id',
      '',
    ].join('\n'),
    'utf8'
  );

  await writeFile(
    path.join(dataDir, 'media.yaml'),
    [
      '- id: med_mill_photo',
      '  file: media/mill.jpg',
      '  caption: "Studio photograph of the Cedar Valley Sawmill taken in 1885 showing Sidney Jones and crew standing beside the timber flume and waterwheel in autumn light with extended archival annotations at the very end."',
      '',
    ].join('\n'),
    'utf8'
  );

  await writeFile(
    path.join(dataDir, 'kinship.yaml'),
    ['- from: p_sidney_jones', '  to: p_zhang_wei', '  relation: Cedar Valley colleague', ''].join('\n'),
    'utf8'
  );

  await writeFile(
    path.join(dataDir, 'wrapped.yml'),
    [
      'people:',
      '  - id: p_alex_garcia',
      '    full_name: Alex Garcia',
      '    notes: Cedar Valley wrapped yml fixture',
      '',
    ].join('\n'),
    'utf8'
  );

  return repoDir;
}

describe('kinloom query --grep YAML-only scanner', () => {
  it('scans only data/*.yaml and data/*.yml and ignores node_modules, archive-media, research, and JSON', async () => {
    const repoDir = await createGrepFixtureRepo();
    const result = runQueryGrepCommand({
      repoDir,
      pattern: 'Sentinel',
    });

    expect(result.ok).toBe(true);
    expect(result.target).toBe('grep');
    expect(result.privacyFilter).toBe('raw');
    expect(result.files).toEqual([
      'data/events.yaml',
      'data/kinship.yaml',
      'data/media.yaml',
      'data/narratives.yaml',
      'data/people.yaml',
      'data/wrapped.yml',
    ]);
    expect(result.count).toBe(3);
    expect(result.totalMatches).toBe(3);
    expect(result.truncated).toBe(false);
    expect(result.limit).toBeNull();

    // Ensure none of the distractor directories or non-YAML files leaked into matches
    for (const match of result.matches) {
      expect(match.file.startsWith('data/')).toBe(true);
      expect(match.file).not.toContain('node_modules');
      expect(match.file).not.toContain('archive-media');
      expect(match.file).not.toContain('research');
      expect(match.file).not.toContain('readings.json');
    }

    // Check nested_meta.id did NOT overwrite entityId on ev_1880_census
    const nestedMatch = result.matches.find((m) => m.file === 'data/events.yaml');
    expect(nestedMatch).toEqual({
      file: 'data/events.yaml',
      line: 12,
      entityId: 'ev_1880_census',
      field: 'nested_meta.note',
      excerpt: 'note: Sentinel marker inside nested_meta',
    });

    // Check block scalar body_md preserved field despite colons and list bullets
    const bodyMatch = result.matches.find((m) => m.entityId === 'nar_cedar_mill');
    expect(bodyMatch).toEqual({
      file: 'data/narratives.yaml',
      line: 8,
      entityId: 'nar_cedar_mill',
      field: 'body_md',
      excerpt: '- Ledger entry: Cedar Valley Sentinel timber receipt',
    });

    // Check backfill of entityId when id: appears after matching field
    const lateIdMatch = result.matches.find((m) => m.entityId === 'nar_late_id');
    expect(lateIdMatch).toEqual({
      file: 'data/narratives.yaml',
      line: 12,
      entityId: 'nar_late_id',
      field: 'summary',
      excerpt: 'summary: Cedar Valley Sentinel appeared before the id key.',
    });
  });

  it('tracks nested fields, block scalars, kinship edges without id, wrapped YAML, and excerpts accurately', async () => {
    const repoDir = await createGrepFixtureRepo();
    const res = runQueryGrepCommand({
      repoDir,
      pattern: 'Cedar Valley',
    });

    // Nested participants.role and sources.citation / sources.detail
    expect(res.matches).toContainEqual({
      file: 'data/events.yaml',
      line: 5,
      entityId: 'ev_1880_census',
      field: 'participants.role',
      excerpt: 'role: Cedar Valley Head of Household',
    });
    expect(res.matches).toContainEqual({
      file: 'data/events.yaml',
      line: 8,
      entityId: 'ev_1880_census',
      field: 'sources.citation',
      excerpt: 'citation: Roll 12, Cedar Valley Township',
    });
    expect(res.matches).toContainEqual({
      file: 'data/events.yaml',
      line: 9,
      entityId: 'ev_1880_census',
      field: 'sources.detail',
      excerpt: 'detail: Folio 44, Cedar Valley Precinct',
    });

    // Kinship edge without id keeps entityId: null
    expect(res.matches).toContainEqual({
      file: 'data/kinship.yaml',
      line: 3,
      entityId: null,
      field: 'relation',
      excerpt: 'relation: Cedar Valley colleague',
    });

    // Block scalar lines with heading/colon keep field: 'body_md'
    expect(res.matches).toContainEqual({
      file: 'data/narratives.yaml',
      line: 5,
      entityId: 'nar_cedar_mill',
      field: 'body_md',
      excerpt: '# Chapter 1: Cedar Valley Beginnings',
    });
    expect(res.matches).toContainEqual({
      file: 'data/narratives.yaml',
      line: 6,
      entityId: 'nar_cedar_mill',
      field: 'body_md',
      excerpt: 'Note: Sidney Jones built the mill near Cedar Valley in 1874.',
    });

    // Wrapped root YAML
    expect(res.matches).toContainEqual({
      file: 'data/wrapped.yml',
      line: 4,
      entityId: 'p_alex_garcia',
      field: 'notes',
      excerpt: 'notes: Cedar Valley wrapped yml fixture',
    });

    // Long caption excerpt is nicely truncated to <= 160 chars
    const mediaMatch = res.matches.find((m) => m.file === 'data/media.yaml');
    expect(mediaMatch?.entityId).toBe('med_mill_photo');
    expect(mediaMatch?.field).toBe('caption');
    expect(mediaMatch?.excerpt.length).toBeLessThanOrEqual(160);
    expect(mediaMatch?.excerpt).toContain('Cedar Valley');
    expect(mediaMatch?.excerpt.endsWith('...')).toBe(true);
  });

  it('handles unindented nested YAML sequences, folded block scalars, and centered excerpts', () => {
    const yaml = [
      '- id: ev_compact',
      '  sources:',
      '  - source_id: src_1',
      '    detail: Compact sequence match',
      '  summary: >-',
      '    Folded line one: with colon',
      '    Folded line two with match',
      '  title: After folded scalar',
    ].join('\n');

    const scanned = grepYamlText('data/events.yaml', yaml, /match|After/);
    expect(scanned.totalMatches).toBe(3);
    expect(scanned.matches).toEqual([
      {
        file: 'data/events.yaml',
        line: 4,
        entityId: 'ev_compact',
        field: 'sources.detail',
        excerpt: 'detail: Compact sequence match',
      },
      {
        file: 'data/events.yaml',
        line: 7,
        entityId: 'ev_compact',
        field: 'summary',
        excerpt: 'Folded line two with match',
      },
      {
        file: 'data/events.yaml',
        line: 8,
        entityId: 'ev_compact',
        field: 'title',
        excerpt: 'title: After folded scalar',
      },
    ]);

    const longLine = `${'a'.repeat(120)}TARGET_TOKEN${'b'.repeat(120)}`;
    const centered = buildGrepExcerpt(longLine, /TARGET_TOKEN/, 60);
    expect(centered.length).toBeLessThanOrEqual(60);
    expect(centered.startsWith('...')).toBe(true);
    expect(centered.endsWith('...')).toBe(true);
    expect(centered).toContain('TARGET_TOKEN');
  });

  it('supports case-sensitive default vs ignoreCase', async () => {
    const repoDir = await createGrepFixtureRepo();

    const sensitive = runQueryGrepCommand({
      repoDir,
      pattern: 'Cedar Valley',
      files: ['people'],
    });
    expect(sensitive.count).toBe(1);
    expect(sensitive.matches[0]?.entityId).toBe('p_sidney_jones');
    expect(sensitive.rendered).toContain('Grep /Cedar Valley/ in ');

    const insensitive = runQueryGrepCommand({
      repoDir,
      pattern: 'Cedar Valley',
      ignoreCase: true,
      files: ['people'],
    });
    expect(insensitive.count).toBe(2);
    expect(insensitive.matches.map((m) => m.entityId)).toEqual(['p_sidney_jones', 'p_zhang_wei']);
    expect(insensitive.rendered).toContain('Grep /Cedar Valley/i in ');
  });

  it('resolves --files stems, filenames, data/ paths, deduplicates, and rejects path traversal or invalid files', async () => {
    const repoDir = await createGrepFixtureRepo();

    const scoped = runQueryGrepCommand({
      repoDir,
      pattern: 'Cedar Valley',
      files: ['people', 'narratives.yaml', 'data/people.yaml', 'wrapped'],
    });
    expect(scoped.files).toEqual(['data/people.yaml', 'data/narratives.yaml', 'data/wrapped.yml']);

    expect(parseQueryGrepFilesCsv('people, data/media.yaml')).toEqual(['people', 'data/media.yaml']);
    expect(() => parseQueryGrepFilesCsv(' , ')).toThrow(CliValidationError);

    expect(() =>
      runQueryGrepCommand({ repoDir, pattern: 'Cedar', files: ['../archive-media/scan.yaml'] })
    ).toThrow(CliValidationError);
    expect(() =>
      runQueryGrepCommand({ repoDir, pattern: 'Cedar', files: ['data/../../etc/passwd'] })
    ).toThrow(CliValidationError);
    expect(() => runQueryGrepCommand({ repoDir, pattern: 'Cedar', files: ['/etc/passwd'] })).toThrow(
      CliValidationError
    );
    expect(() => runQueryGrepCommand({ repoDir, pattern: 'Cedar', files: ['readings.json'] })).toThrow(
      CliValidationError
    );
    expect(() => runQueryGrepCommand({ repoDir, pattern: 'Cedar', files: ['nonexistent'] })).toThrow(
      CliValidationError
    );

    // Symlink escaping data/ must be rejected
    const outsideFile = path.join(repoDir, 'outside.yaml');
    await writeFile(outsideFile, '- id: p_out\n  name: Cedar\n', 'utf8');
    await symlink(outsideFile, path.join(repoDir, 'data', 'escape.yaml'));
    expect(() => runQueryGrepCommand({ repoDir, pattern: 'Cedar', files: ['escape.yaml'] })).toThrow(
      /resolves outside data\//
    );

    // Missing data/ directory rejected cleanly
    const emptyRepo = await makeTempDir('kinloom-query-grep-nodata-');
    expect(() => runQueryGrepCommand({ repoDir: emptyRepo, pattern: 'Cedar' })).toThrow(
      /Data directory not found/
    );
  });

  it('handles --limit truncation, --limit 0 unlimited, zero matches, and rejects invalid regex or limit', async () => {
    const repoDir = await createGrepFixtureRepo();

    const full = runQueryGrepCommand({ repoDir, pattern: 'Cedar Valley' });
    expect(full.totalMatches).toBeGreaterThan(3);

    const limited = runQueryGrepCommand({ repoDir, pattern: 'Cedar Valley', limit: 2 });
    expect(limited.count).toBe(2);
    expect(limited.totalMatches).toBe(full.totalMatches);
    expect(limited.limit).toBe(2);
    expect(limited.truncated).toBe(true);
    expect(limited.rendered).toContain(`... truncated at --limit 2 (${full.totalMatches} total matches)`);

    const unlimited = runQueryGrepCommand({ repoDir, pattern: 'Cedar Valley', limit: 0 });
    expect(unlimited.limit).toBeNull();
    expect(unlimited.truncated).toBe(false);
    expect(unlimited.count).toBe(full.totalMatches);

    const noMatches = runQueryGrepCommand({ repoDir, pattern: 'zzz_not_present_anywhere' });
    expect(noMatches.count).toBe(0);
    expect(noMatches.totalMatches).toBe(0);
    expect(noMatches.truncated).toBe(false);
    expect(formatQueryGrepTextReport(noMatches)).toContain('  (no matches)');

    expect(() => runQueryGrepCommand({ repoDir, pattern: '' })).toThrow(CliValidationError);
    expect(() => runQueryGrepCommand({ repoDir, pattern: '   ' })).toThrow(CliValidationError);
    expect(() => runQueryGrepCommand({ repoDir, pattern: '[unclosed' })).toThrow(CliValidationError);
    expect(() => runQueryGrepCommand({ repoDir, pattern: 'Cedar', limit: -1 })).toThrow(CliValidationError);
    expect(() => runQueryGrepCommand({ repoDir, pattern: 'Cedar', limit: 1.5 })).toThrow(CliValidationError);
  });
});

describe('kinloom query --grep CLI dispatch via runCli', () => {
  it('supports text, --json, -i/--ignore-case, --files, --limit, target scoping, and help discoverability', async () => {
    const repoDir = await createGrepFixtureRepo();

    // Text mode without positional target
    const textCap = createCaptureIo();
    expect(await runCli(['query', '--grep', 'Abraham Lincoln', '--repo', repoDir], { io: textCap.io })).toBe(
      EXIT_OK
    );
    const textOut = textCap.stdout.join('\n');
    expect(textOut).toContain('Grep /Abraham Lincoln/ in ');
    expect(textOut).toContain('data/narratives.yaml:9  [nar_cedar_mill]  body_md:');

    // JSON mode with -i, --files, and --limit
    const jsonCap = createCaptureIo();
    expect(
      await runCli(
        [
          'query',
          '--grep',
          'cedar valley',
          '-i',
          '--files',
          'people,narratives',
          '--limit',
          '2',
          '--repo',
          repoDir,
          '--json',
        ],
        { io: jsonCap.io }
      )
    ).toBe(EXIT_OK);
    const parsed = JSON.parse(jsonCap.stdout.join('\n')) as QueryGrepReport;
    expect(parsed.ok).toBe(true);
    expect(parsed.target).toBe('grep');
    expect(parsed.privacyFilter).toBe('raw');
    expect(parsed.ignoreCase).toBe(true);
    expect(parsed.files).toEqual(['data/people.yaml', 'data/narratives.yaml']);
    expect(parsed.limit).toBe(2);
    expect(parsed.count).toBe(2);
    expect(parsed.truncated).toBe(true);
    expect(parsed.totalMatches).toBeGreaterThan(2);

    // Positional entity target scopes to data/<target>.yaml
    const scopedCap = createCaptureIo();
    expect(
      await runCli(
        ['query', 'people', '--grep', 'cedar valley', '--ignore-case', '--repo', repoDir, '--json'],
        {
          io: scopedCap.io,
        }
      )
    ).toBe(EXIT_OK);
    const scopedReport = JSON.parse(scopedCap.stdout.join('\n')) as QueryGrepReport;
    expect(scopedReport.files).toEqual(['data/people.yaml']);
    expect(scopedReport.count).toBe(2);

    // Help discoverability in `kinloom query --help` and `kinloom --help`
    const queryHelpCap = createCaptureIo();
    expect(await runCli(['query', '--help'], { io: queryHelpCap.io })).toBe(EXIT_OK);
    const queryHelp = queryHelpCap.stdout.join('\n');
    expect(queryHelp).toContain('--grep <pattern>');
    expect(queryHelp).toContain('-i, --ignore-case');
    expect(queryHelp).toContain('--files <csv>');
    expect(queryHelp).toContain('--limit <N>');
    expect(queryHelp).toContain('privacyFilter: "raw"');

    const rootHelpCap = createCaptureIo();
    expect(await runCli(['--help'], { io: rootHelpCap.io })).toBe(EXIT_OK);
    expect(rootHelpCap.stdout.join('\n')).toContain('--grep');
  });

  it('rejects invalid flag combinations and bad arguments with exit code 2', async () => {
    const repoDir = await createGrepFixtureRepo();

    // schema + --grep
    const schemaCap = createCaptureIo();
    expect(
      await runCli(['query', 'schema', '--grep', 'Cedar', '--repo', repoDir], { io: schemaCap.io })
    ).toBe(EXIT_USAGE);
    expect(schemaCap.stderr.join('\n')).toContain('Cannot combine `kinloom query schema` with `--grep`');

    // target + --files + --grep
    const bothTargetAndFilesCap = createCaptureIo();
    expect(
      await runCli(['query', 'people', '--grep', 'Cedar', '--files', 'events', '--repo', repoDir], {
        io: bothTargetAndFilesCap.io,
      })
    ).toBe(EXIT_USAGE);
    expect(bothTargetAndFilesCap.stderr.join('\n')).toContain('Cannot combine positional target');

    // Negative --limit
    const negLimitCap = createCaptureIo();
    expect(
      await runCli(['query', '--grep', 'Cedar', '--limit', '-3', '--repo', repoDir], { io: negLimitCap.io })
    ).toBe(EXIT_USAGE);
    expect(negLimitCap.stderr.join('\n')).toContain('Option `--limit` must be a non-negative integer');

    // Invalid regex
    const badRegexCap = createCaptureIo();
    expect(await runCli(['query', '--grep', '[bad', '--repo', repoDir], { io: badRegexCap.io })).toBe(
      EXIT_USAGE
    );
    expect(badRegexCap.stderr.join('\n')).toContain('Invalid `--grep` regular expression');

    // Entity-only flags combined with --grep
    const entityFlagCombos: string[][] = [
      ['query', '--grep', 'Cedar', '--deceased', '--repo', repoDir],
      ['query', '--grep', 'Cedar', '--living', '--repo', repoDir],
      ['query', '--grep', 'Cedar', '--descendants-of', 'p_sidney_jones', '--repo', repoDir],
      ['query', '--grep', 'Cedar', '--ancestors-of', 'p_sidney_jones', '--repo', repoDir],
      ['query', '--grep', 'Cedar', '--depth', '2', '--repo', repoDir],
      ['query', '--grep', 'Cedar', '--match', 'foo', '--repo', repoDir],
      ['query', '--grep', 'Cedar', '--kind', 'biography', '--repo', repoDir],
      ['query', '--grep', 'Cedar', '--missing', 'death_edtf', '--repo', repoDir],
      ['query', '--grep', 'Cedar', '--person', 'p_sidney_jones', '--repo', repoDir],
      ['query', '--grep', 'Cedar', '--fields', 'id,full_name', '--repo', repoDir],
    ];
    for (const args of entityFlagCombos) {
      const cap = createCaptureIo();
      expect(await runCli(args, { io: cap.io })).toBe(EXIT_USAGE);
      expect(cap.stderr.join('\n')).toContain('cannot be combined with `--grep`');
    }

    // Grep-only flags without --grep
    const orphanFlagCap = createCaptureIo();
    expect(
      await runCli(['query', 'people', '--limit', '5', '--repo', repoDir], { io: orphanFlagCap.io })
    ).toBe(EXIT_USAGE);
    expect(orphanFlagCap.stderr.join('\n')).toContain('only supported with `--grep`');
  });
});
