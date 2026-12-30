import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  serializeKinloomConfigYaml,
  serializeKinshipYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
} from '@kinloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../../cli/runCli.js';
import { EXIT_ERROR, EXIT_OK } from '../../../errors.js';
import { runVerifyCommand, type VerifyCommandResult } from '../verify.js';
import { formatBaseDiffReportLine, runBaseMonotonicCheck } from './baseDiffCheck.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Archive Steward',
      GIT_AUTHOR_EMAIL: 'steward@example.org',
      GIT_COMMITTER_NAME: 'Archive Steward',
      GIT_COMMITTER_EMAIL: 'steward@example.org',
    },
  });
}

function initGitArchive(prefix: string): string {
  const repoDir = createTempDir(prefix);
  fs.mkdirSync(path.join(repoDir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'media', 'scans'), { recursive: true });

  fs.writeFileSync(
    path.join(repoDir, 'kinloom.config.yaml'),
    serializeKinloomConfigYaml({
      schemaVersion: 1,
      site: {
        title: 'Example Family Archive',
        familyName: 'Jones',
        gedcomSourceName: 'EXAMPLE',
        footerCredit: 'Built with Kinloom',
      },
      theme: { accent: '#2f5d50' },
      defaultBranchId: 'main',
      branches: [
        {
          id: 'main',
          label: 'Jones',
          surnames: ['Jones'],
          lineageGroups: ['ancestor'],
          supportsDirectMode: true,
        },
      ],
      lineageSections: [],
      featuredKinshipPairs: [],
      migrationEras: [],
      mapDefaults: { centerLat: 42.1, centerLng: -85.2, zoom: 5, minSpanDeg: 1.0 },
      privacy: {
        livingCutoffYears: 101,
        referenceYear: 2026,
        privateModeShowsBirthYear: true,
        privateModeShowsBirthDate: false,
        stripLivingPortraits: true,
        stripLivingResidenceSpans: true,
        markGedcomLivingConfidential: true,
      },
    }),
    'utf8'
  );

  fs.writeFileSync(
    path.join(repoDir, 'data', 'people.yaml'),
    serializePeopleYaml([
      {
        id: 'per_sidney_jones',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: ['Sid Jones', 'S. Jones'],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1850',
        death_edtf: '1920',
        portrait_url: null,
      },
      {
        id: 'per_alex_garcia',
        slug: 'alex-garcia',
        full_name: 'Alex Garcia',
        given_name: 'Alex',
        surname: 'Garcia',
        alt_names: ['A. Garcia'],
        sex: 'U',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1878',
        death_edtf: '1950',
        portrait_url: null,
      },
    ]),
    'utf8'
  );

  fs.writeFileSync(
    path.join(repoDir, 'data', 'places.yaml'),
    serializePlacesYaml([
      {
        id: 'plc_oakville',
        slug: 'oakville',
        name: 'Oakville',
        full_name: 'Oakville, USA',
        place_type: 'town',
        parent_id: null,
        lat: 42.1,
        lng: -85.2,
        historical_names: [],
      },
    ]),
    'utf8'
  );

  fs.writeFileSync(
    path.join(repoDir, 'data', 'sources.yaml'),
    serializeSourcesYaml([
      {
        id: 'src_census_1880',
        citation: '1880 Federal Census, Oakville, Sheet 4',
        source_type: 'census',
      },
      {
        id: 'src_parish_1850',
        citation: 'Oakville Parish Register, Entry 12',
        source_type: 'church_record',
      },
    ]),
    'utf8'
  );

  fs.writeFileSync(
    path.join(repoDir, 'data', 'kinship.yaml'),
    serializeKinshipYaml([
      { from: 'per_sidney_jones', to: 'per_alex_garcia', relation: 'parent' },
      { from: 'per_alex_garcia', to: 'per_sidney_jones', relation: 'child' },
    ]),
    'utf8'
  );

  fs.writeFileSync(path.join(repoDir, 'data', 'events.yaml'), '[]\n', 'utf8');
  fs.writeFileSync(path.join(repoDir, 'data', 'media.yaml'), '[]\n', 'utf8');
  fs.writeFileSync(path.join(repoDir, 'data', 'narratives.yaml'), '[]\n', 'utf8');
  fs.writeFileSync(path.join(repoDir, 'media', 'portrait-sidney.jpg'), Buffer.from('jpeg-placeholder'));
  fs.writeFileSync(path.join(repoDir, 'media', 'scans', 'census-1880.png'), Buffer.from('png-placeholder'));

  git(repoDir, ['init', '-b', 'main']);
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'chore: seed baseline archive']);

  return repoDir;
}

function createCaptureIo() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (line: string) => stdout.push(line),
      stderr: (line: string) => stderr.push(line),
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('runBaseMonotonicCheck', () => {
  it('passes cleanly for additive changes across people, alt_names, sources, kinship, and media', () => {
    const repoDir = initGitArchive('kinloom-base-diff-add-');

    fs.writeFileSync(
      path.join(repoDir, 'data', 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'per_sidney_jones',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: ['Sid Jones', 'S. Jones', 'Sidney J.'],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1850',
          death_edtf: '1920',
          portrait_url: null,
        },
        {
          id: 'per_alex_garcia',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: ['A. Garcia'],
          sex: 'U',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1878',
          death_edtf: '1950',
          portrait_url: null,
        },
        {
          id: 'per_zhang_wei',
          slug: 'zhang-wei',
          full_name: 'Zhang Wei',
          given_name: 'Wei',
          surname: 'Zhang',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1890',
          death_edtf: '1965',
          portrait_url: null,
        },
      ]),
      'utf8'
    );

    fs.writeFileSync(
      path.join(repoDir, 'data', 'sources.yaml'),
      serializeSourcesYaml([
        {
          id: 'src_census_1880',
          citation: '1880 Federal Census, Oakville, Sheet 4',
          source_type: 'census',
        },
        {
          id: 'src_parish_1850',
          citation: 'Oakville Parish Register, Entry 12',
          source_type: 'church_record',
        },
        {
          id: 'src_city_dir_1900',
          citation: 'Oakville City Directory, 1900',
          source_type: 'directory',
        },
      ]),
      'utf8'
    );

    fs.writeFileSync(
      path.join(repoDir, 'data', 'kinship.yaml'),
      serializeKinshipYaml([
        { from: 'per_sidney_jones', to: 'per_alex_garcia', relation: 'parent' },
        { from: 'per_alex_garcia', to: 'per_sidney_jones', relation: 'child' },
        { from: 'per_alex_garcia', to: 'per_zhang_wei', relation: 'spouse' },
      ]),
      'utf8'
    );
    fs.writeFileSync(path.join(repoDir, 'media', 'new-scan.png'), Buffer.from('new'));

    const res = runBaseMonotonicCheck(repoDir, 'HEAD');
    expect(res.ok).toBe(true);
    expect(res.baseRef).toBe('HEAD');
    expect(res.resolvedBaseCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(res.allowDeletions).toBe(false);
    expect(res.findings).toEqual([]);
    expect(res.errors).toEqual([]);
    expect(res.warnings).toEqual([]);
    expect(formatBaseDiffReportLine(res)).toBe(
      '  16. Base monotonic diff (HEAD): PASS | findings=0 allowDeletions=no'
    );
  });

  it('fails when a person ID disappears from data/people.yaml', () => {
    const repoDir = initGitArchive('kinloom-base-diff-person-');
    fs.writeFileSync(
      path.join(repoDir, 'data', 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'per_sidney_jones',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: ['Sid Jones', 'S. Jones'],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1850',
          death_edtf: '1920',
          portrait_url: null,
        },
      ]),
      'utf8'
    );

    const res = runBaseMonotonicCheck(repoDir, 'HEAD');
    expect(res.ok).toBe(false);
    expect(res.findings).toEqual([
      {
        kind: 'dropped_person',
        severity: 'error',
        entityId: 'per_alex_garcia',
        message:
          "Person 'per_alex_garcia' (Alex Garcia) disappeared from data/people.yaml compared to 'HEAD'.",
      },
    ]);
    expect(res.errors).toEqual([
      "Person 'per_alex_garcia' (Alex Garcia) disappeared from data/people.yaml compared to 'HEAD'.",
    ]);
    expect(formatBaseDiffReportLine(res)).toBe(
      '  16. Base monotonic diff (HEAD): FAIL | findings=1 allowDeletions=no'
    );
  });

  it('fails when a source ID disappears from data/sources.yaml', () => {
    const repoDir = initGitArchive('kinloom-base-diff-source-');
    fs.writeFileSync(
      path.join(repoDir, 'data', 'sources.yaml'),
      serializeSourcesYaml([
        {
          id: 'src_census_1880',
          citation: '1880 Federal Census, Oakville, Sheet 4',
          source_type: 'census',
        },
      ]),
      'utf8'
    );

    const res = runBaseMonotonicCheck(repoDir, 'HEAD');
    expect(res.ok).toBe(false);
    expect(res.findings).toEqual([
      {
        kind: 'dropped_source',
        severity: 'error',
        entityId: 'src_parish_1850',
        message: "Source 'src_parish_1850' disappeared from data/sources.yaml compared to 'HEAD'.",
      },
    ]);
  });

  it('fails when a confirmed or non-uncertain parent/child kinship edge disappears, while allowing uncertain and spouse pruning', () => {
    const repoDir = initGitArchive('kinloom-base-diff-kinship-');
    fs.writeFileSync(
      path.join(repoDir, 'data', 'kinship.yaml'),
      [
        '- from: per_sidney_jones',
        '  to: per_alex_garcia',
        '  relation: parent',
        '  status: confirmed',
        '- from: per_alex_garcia',
        '  to: per_sidney_jones',
        '  relation: child',
        '- from: per_sidney_jones',
        '  to: per_zhang_wei',
        '  relation: parent',
        '  status: uncertain',
        '- from: per_sidney_jones',
        '  to: per_alex_garcia',
        '  relation: spouse',
        '',
      ].join('\n'),
      'utf8'
    );
    git(repoDir, ['add', 'data/kinship.yaml']);
    git(repoDir, ['commit', '-m', 'chore: add kinship statuses']);

    // Pruning uncertain parent edge and spouse edge passes cleanly.
    fs.writeFileSync(
      path.join(repoDir, 'data', 'kinship.yaml'),
      [
        '- from: per_sidney_jones',
        '  to: per_alex_garcia',
        '  relation: parent',
        '  status: confirmed',
        '- from: per_alex_garcia',
        '  to: per_sidney_jones',
        '  relation: child',
        '',
      ].join('\n'),
      'utf8'
    );
    expect(runBaseMonotonicCheck(repoDir, 'HEAD').ok).toBe(true);

    // Dropping the confirmed parent edge fails cleanly.
    fs.writeFileSync(
      path.join(repoDir, 'data', 'kinship.yaml'),
      ['- from: per_alex_garcia', '  to: per_sidney_jones', '  relation: child', ''].join('\n'),
      'utf8'
    );
    const res = runBaseMonotonicCheck(repoDir, 'HEAD');
    expect(res.ok).toBe(false);
    expect(res.findings).toEqual([
      {
        kind: 'dropped_kinship_edge',
        severity: 'error',
        entityId: 'per_sidney_jones->per_alex_garcia',
        detail: 'parent',
        message:
          "Confirmed kinship parent edge 'per_sidney_jones' -> 'per_alex_garcia' disappeared from data/kinship.yaml compared to 'HEAD'.",
      },
    ]);
  });

  it('fails when an existing alt_names entry is dropped from a surviving person record', () => {
    const repoDir = initGitArchive('kinloom-base-diff-altnames-');
    fs.writeFileSync(
      path.join(repoDir, 'data', 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'per_sidney_jones',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: ['Sid Jones'],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1850',
          death_edtf: '1920',
          portrait_url: null,
        },
        {
          id: 'per_alex_garcia',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: ['A. Garcia'],
          sex: 'U',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1878',
          death_edtf: '1950',
          portrait_url: null,
        },
      ]),
      'utf8'
    );

    const res = runBaseMonotonicCheck(repoDir, 'HEAD');
    expect(res.ok).toBe(false);
    expect(res.findings).toEqual([
      {
        kind: 'dropped_alt_name',
        severity: 'error',
        entityId: 'per_sidney_jones',
        detail: 'S. Jones',
        message:
          "Person 'per_sidney_jones' dropped alt_names entry 'S. Jones' in data/people.yaml compared to 'HEAD'.",
      },
    ]);
  });

  it('fails when a tracked file under media/ disappears', () => {
    const repoDir = initGitArchive('kinloom-base-diff-media-');
    fs.unlinkSync(path.join(repoDir, 'media', 'scans', 'census-1880.png'));

    const res = runBaseMonotonicCheck(repoDir, 'HEAD');
    expect(res.ok).toBe(false);
    expect(res.findings).toEqual([
      {
        kind: 'dropped_media_file',
        severity: 'error',
        entityId: 'media/scans/census-1880.png',
        message: "Tracked media file 'media/scans/census-1880.png' disappeared compared to 'HEAD'.",
      },
    ]);
  });

  it('downgrades deletion findings to informational warnings when allowDeletions is true', () => {
    const repoDir = initGitArchive('kinloom-base-diff-allow-');
    fs.writeFileSync(path.join(repoDir, 'data', 'people.yaml'), '[]\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'data', 'sources.yaml'), '[]\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'data', 'kinship.yaml'), '[]\n', 'utf8');
    fs.unlinkSync(path.join(repoDir, 'media', 'portrait-sidney.jpg'));

    const res = runBaseMonotonicCheck(repoDir, 'HEAD', { allowDeletions: true });
    expect(res.ok).toBe(true);
    expect(res.allowDeletions).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.findings.length).toBe(7);
    expect(res.findings.every((f) => f.severity === 'warning')).toBe(true);
    expect(res.warnings.length).toBe(7);
    expect(formatBaseDiffReportLine(res)).toBe(
      '  16. Base monotonic diff (HEAD): WARN | findings=7 allowDeletions=yes'
    );
  });

  it('reports invalid, empty, flag-like, missing-repo, and unknown git refs cleanly even when allowDeletions is true', () => {
    const repoDir = initGitArchive('kinloom-base-diff-badref-');

    const unknownRes = runBaseMonotonicCheck(repoDir, 'nonexistent-ref-xyz', { allowDeletions: true });
    expect(unknownRes.ok).toBe(false);
    expect(unknownRes.resolvedBaseCommit).toBeNull();
    expect(unknownRes.findings[0]?.kind).toBe('invalid_base_ref');
    expect(unknownRes.findings[0]?.severity).toBe('error');
    expect(unknownRes.errors[0]).toContain("Unable to resolve git base ref 'nonexistent-ref-xyz'");

    const emptyRes = runBaseMonotonicCheck(repoDir, '   ');
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.findings[0]?.kind).toBe('invalid_base_ref');
    expect(emptyRes.errors[0]).toContain('Invalid git base ref');

    const flagRes = runBaseMonotonicCheck(repoDir, '--all');
    expect(flagRes.ok).toBe(false);
    expect(flagRes.findings[0]?.kind).toBe('invalid_base_ref');

    const nonGitDir = createTempDir('kinloom-base-diff-nongit-');
    const nonGitRes = runBaseMonotonicCheck(nonGitDir, 'HEAD');
    expect(nonGitRes.ok).toBe(false);
    expect(nonGitRes.findings[0]?.kind).toBe('invalid_base_ref');
    expect(nonGitRes.errors[0]).toContain("Unable to resolve git base ref 'HEAD'");
  });

  it('handles baseline commits without YAML/media files, missing working-tree YAML, blank names, and malformed YAML entries', () => {
    const repoDir = createTempDir('kinloom-base-diff-sparse-');
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Empty archive\n', 'utf8');
    git(repoDir, ['init', '-b', 'main']);
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'chore: initial empty commit']);

    // Base has none of data/*.yaml or media/: passes cleanly.
    const emptyBaseRes = runBaseMonotonicCheck(repoDir, 'HEAD');
    expect(emptyBaseRes.ok).toBe(true);
    expect(emptyBaseRes.findings).toEqual([]);

    // Commit a sparse people.yaml with blank full_name, non-object/missing-id entries, and non-string alt_names.
    fs.mkdirSync(path.join(repoDir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, 'data', 'people.yaml'),
      [
        '- id: per_nameless',
        '  alt_names:',
        '    - 123',
        '    - ""',
        '    - "Alias One"',
        '- full_name: Missing ID',
        '- just-a-scalar',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(path.join(repoDir, 'data', 'sources.yaml'), '- id: ""\n- id: src_keep\n', 'utf8');
    fs.writeFileSync(
      path.join(repoDir, 'data', 'kinship.yaml'),
      [
        '- from: ""',
        '  to: per_nameless',
        '  relation: parent',
        '- from: per_nameless',
        '  to: per_child',
        '  relation: parent',
        '  status: verified_custom',
        '',
      ].join('\n'),
      'utf8'
    );
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'chore: add sparse yaml']);

    // Delete data/people.yaml from working tree and replace data/sources.yaml with a YAML mapping (non-array).
    fs.unlinkSync(path.join(repoDir, 'data', 'people.yaml'));
    fs.writeFileSync(path.join(repoDir, 'data', 'sources.yaml'), 'not_an_array: true\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'data', 'kinship.yaml'), '[]\n', 'utf8');

    const res = runBaseMonotonicCheck(repoDir, 'HEAD');
    expect(res.ok).toBe(false);
    expect(res.findings.map((f) => f.kind)).toEqual([
      'dropped_person',
      'dropped_source',
      'dropped_kinship_edge',
    ]);
    expect(res.findings[0]?.message).toBe(
      "Person 'per_nameless' disappeared from data/people.yaml compared to 'HEAD'."
    );

    // Non-ENOENT filesystem error (e.g. data/people.yaml replaced by a directory) rethrows cleanly.
    fs.mkdirSync(path.join(repoDir, 'data', 'people.yaml'));
    expect(() => runBaseMonotonicCheck(repoDir, 'HEAD')).toThrow();
  });
});

describe('kinloom verify --base CLI and runVerifyCommand integration', () => {
  it('supports --base and --allow-deletions in text and --json output modes', async () => {
    const repoDir = initGitArchive('kinloom-verify-base-cli-');

    // Commit a second additive change so HEAD~1 is a valid ancestor ref.
    fs.writeFileSync(
      path.join(repoDir, 'data', 'sources.yaml'),
      serializeSourcesYaml([
        {
          id: 'src_census_1880',
          citation: '1880 Federal Census, Oakville, Sheet 4',
          source_type: 'census',
        },
        {
          id: 'src_parish_1850',
          citation: 'Oakville Parish Register, Entry 12',
          source_type: 'church_record',
        },
        {
          id: 'src_added_1890',
          citation: 'Oakville Tax Roll, 1890',
          source_type: 'tax_record',
        },
      ]),
      'utf8'
    );
    git(repoDir, ['add', 'data/sources.yaml']);
    git(repoDir, ['commit', '-m', 'chore: add 1890 source']);

    // 1. Clean additive pass via CLI (text + JSON).
    const passTextCap = createCaptureIo();
    const passTextCode = await runCli(['verify', '--repo', repoDir, '--base', 'HEAD~1'], {
      cwd: repoDir,
      io: passTextCap.io,
    });
    expect(passTextCode).toBe(EXIT_OK);
    expect(passTextCap.stdout.join('\n')).toContain(
      '16. Base monotonic diff (HEAD~1): PASS | findings=0 allowDeletions=no'
    );

    const passJsonCap = createCaptureIo();
    const passJsonCode = await runCli(['verify', '--repo', repoDir, '--base', 'HEAD~1', '--json'], {
      cwd: repoDir,
      io: passJsonCap.io,
    });
    expect(passJsonCode).toBe(EXIT_OK);
    const passJson = JSON.parse(passJsonCap.stdout.join('\n')) as VerifyCommandResult;
    expect(passJson.ok).toBe(true);
    expect(passJson.base).toBe('HEAD~1');
    expect(passJson.allowDeletions).toBe(false);
    expect(passJson.checks.baseDiff?.ok).toBe(true);

    // 2. Introduce a dropped source and dropped media file: CLI fails with exit code 1.
    fs.writeFileSync(
      path.join(repoDir, 'data', 'sources.yaml'),
      serializeSourcesYaml([
        {
          id: 'src_census_1880',
          citation: '1880 Federal Census, Oakville, Sheet 4',
          source_type: 'census',
        },
      ]),
      'utf8'
    );
    fs.unlinkSync(path.join(repoDir, 'media', 'portrait-sidney.jpg'));

    const failTextCap = createCaptureIo();
    const failTextCode = await runCli(['verify', '--repo', repoDir, '--base', 'HEAD~1'], {
      cwd: repoDir,
      io: failTextCap.io,
    });
    expect(failTextCode).toBe(EXIT_ERROR);
    const failText = failTextCap.stdout.join('\n');
    expect(failText).toContain('16. Base monotonic diff (HEAD~1): FAIL | findings=2 allowDeletions=no');
    expect(failText).toContain("ERROR: base-diff: Source 'src_parish_1850' disappeared");
    expect(failText).toContain(
      "ERROR: base-diff: Tracked media file 'media/portrait-sidney.jpg' disappeared"
    );

    // 3. Re-run with --allow-deletions: downgrades deletions to warnings and exits 0.
    const allowJsonCap = createCaptureIo();
    const allowJsonCode = await runCli(
      ['verify', '--repo', repoDir, '--base', 'HEAD~1', '--allow-deletions', '--json'],
      { cwd: repoDir, io: allowJsonCap.io }
    );
    expect(allowJsonCode).toBe(EXIT_OK);
    const allowJson = JSON.parse(allowJsonCap.stdout.join('\n')) as VerifyCommandResult;
    expect(allowJson.ok).toBe(true);
    expect(allowJson.allowDeletions).toBe(true);
    expect(allowJson.checks.baseDiff?.ok).toBe(true);
    expect(allowJson.checks.baseDiff?.warnings.length).toBe(2);
    expect(allowJson.warnings).toContain(
      "[base-diff] Source 'src_parish_1850' disappeared from data/sources.yaml compared to 'HEAD~1'."
    );

    const allowTextRes = await runVerifyCommand({
      repoDir,
      base: 'HEAD~1',
      allowDeletions: true,
      plugins: [],
    });
    expect(allowTextRes.ok).toBe(true);
    expect(allowTextRes.rendered).toContain(
      '16. Base monotonic diff (HEAD~1): WARN | findings=2 allowDeletions=yes'
    );
    expect(allowTextRes.rendered).toContain('WARN: [base-diff]');

    // 4. Invalid base ref fails cleanly with exit code 1.
    const badRefCap = createCaptureIo();
    const badRefCode = await runCli(['verify', '--repo', repoDir, '--base', 'does-not-exist-ref', '--json'], {
      cwd: repoDir,
      io: badRefCap.io,
    });
    expect(badRefCode).toBe(EXIT_ERROR);
    const badRefJson = JSON.parse(badRefCap.stdout.join('\n')) as VerifyCommandResult;
    expect(badRefJson.ok).toBe(false);
    expect(badRefJson.checks.baseDiff?.ok).toBe(false);
    expect(badRefJson.errors[0]).toContain("Unable to resolve git base ref 'does-not-exist-ref'");
  });
});
