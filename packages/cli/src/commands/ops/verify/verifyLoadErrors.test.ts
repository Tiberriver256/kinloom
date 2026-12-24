import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  serializeKinloomConfigYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
} from '@kinloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { runCli } from '../../../cli/runCli.js';
import { CliValidationError, EXIT_ERROR, EXIT_USAGE } from '../../../errors.js';
import { ArchiveLoadError, type ArchiveLoadIssue } from '../../dataFiles.js';
import { buildVerifyErrorReport, formatVerifyErrorText } from './report.js';

const tempDirs: string[] = [];

async function makeTempArchive(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  await mkdir(path.join(dir, 'data'), { recursive: true });
  await writeFile(
    path.join(dir, 'kinloom.config.yaml'),
    serializeKinloomConfigYaml({
      schemaVersion: 1,
      site: {
        title: 'Example Family Archive',
        familyName: 'Example',
        gedcomSourceName: 'EXAMPLE',
        footerCredit: 'Built with Kinloom',
      },
      theme: { accent: '#2f5d50' },
      defaultBranchId: 'main',
      branches: [
        {
          id: 'main',
          label: 'Example',
          surnames: ['Person'],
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
  await writeFile(
    path.join(dir, 'data', 'people.yaml'),
    serializePeopleYaml([
      {
        id: 'per_example_1',
        slug: 'example-person',
        full_name: 'Example Person',
        given_name: 'Example',
        surname: 'Person',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1850',
        death_edtf: '1920',
        portrait_url: null,
      },
    ]),
    'utf8'
  );
  await writeFile(
    path.join(dir, 'data', 'places.yaml'),
    serializePlacesYaml([
      {
        id: 'plc_example_town',
        slug: 'example-town',
        name: 'Example Town',
        full_name: 'Example Town, USA',
        place_type: 'town',
        parent_id: null,
        lat: 42.1,
        lng: -85.2,
        historical_names: [],
      },
    ]),
    'utf8'
  );
  await writeFile(
    path.join(dir, 'data', 'sources.yaml'),
    serializeSourcesYaml([
      {
        id: 'src_example_1880',
        citation: 'Example 1880 Census, Sheet 1',
        source_type: 'census',
      },
    ]),
    'utf8'
  );
  await writeFile(path.join(dir, 'data', 'kinship.yaml'), '[]\n', 'utf8');
  await writeFile(path.join(dir, 'data', 'media.yaml'), '[]\n', 'utf8');
  await writeFile(path.join(dir, 'data', 'narratives.yaml'), '[]\n', 'utf8');
  return dir;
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

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('verify --json structured error handling on YAML syntax and Zod schema failures', () => {
  it('emits structured JSON to stdout with non-zero exit when data/events.yaml has Zod schema errors', async () => {
    const repoDir = await makeTempArchive('kinloom-verify-zod-');
    await writeFile(
      path.join(repoDir, 'data', 'events.yaml'),
      [
        '- id: evt_example_bad_kind',
        '  title: Example Invalid Event',
        '  scope: personal',
        '  event_kind: not_a_valid_kind',
        '  edtf_date: "1880"',
        '  alternate_dates:',
        '    - "1881"',
        '  place_id: plc_example_town',
        '  participants:',
        '    - person_id: per_example_1',
        '      role: subject',
        '  sources:',
        '    - source_id: src_example_1880',
        '      confidence: high',
      ].join('\n'),
      'utf8'
    );

    const jsonCap = createCaptureIo();
    const jsonCode = await runCli(['verify', '--repo', repoDir, '--json'], {
      io: jsonCap.io,
      plugins: [],
    });
    expect(jsonCode).toBe(EXIT_ERROR);
    expect(jsonCap.stderr).toEqual([]);
    const parsed = JSON.parse(jsonCap.stdout.join('\n')) as {
      ok: boolean;
      repo: string;
      error_code: string;
      message: string;
      issues: ArchiveLoadIssue[];
      errors: string[];
      warnings: string[];
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.repo).toBe(path.resolve(repoDir));
    expect(parsed.error_code).toBe('SCHEMA_VALIDATION_ERROR');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.issues.length).toBeGreaterThanOrEqual(2);
    expect(parsed.issues.every((issue) => issue.file === 'data/events.yaml' && issue.kind === 'schema')).toBe(
      true
    );
    expect(parsed.issues.some((issue) => issue.path === '0.event_kind')).toBe(true);
    expect(parsed.issues.some((issue) => issue.path === '0.alternate_dates.0')).toBe(true);
    expect(parsed.errors.some((line) => line.startsWith('schema: data/events.yaml [0.event_kind]:'))).toBe(
      true
    );

    // Without --json, preserves human-readable stderr formatting and does not dump raw Zod JSON arrays.
    const textCap = createCaptureIo();
    const textCode = await runCli(['verify', '--repo', repoDir], {
      io: textCap.io,
      plugins: [],
    });
    expect(textCode).toBe(EXIT_ERROR);
    expect(textCap.stdout).toEqual([]);
    const stderrText = textCap.stderr.join('\n');
    expect(stderrText).toContain('Verify [FAIL]');
    expect(stderrText).toContain('schema: data/events.yaml [0.event_kind]:');
    expect(stderrText).not.toContain('"code": "invalid_value"');
  });

  it('emits structured JSON to stdout with non-zero exit on YAML syntax errors in data/events.yaml', async () => {
    const repoDir = await makeTempArchive('kinloom-verify-yaml-syntax-');
    await writeFile(
      path.join(repoDir, 'data', 'events.yaml'),
      '- id: evt_broken\n  title: "unterminated quote\n  scope: [unclosed\n',
      'utf8'
    );

    const jsonCap = createCaptureIo();
    const jsonCode = await runCli(['verify', '--repo', repoDir, '--json'], {
      io: jsonCap.io,
      plugins: [],
    });
    expect(jsonCode).toBe(EXIT_ERROR);
    expect(jsonCap.stderr).toEqual([]);
    const parsed = JSON.parse(jsonCap.stdout.join('\n')) as {
      ok: boolean;
      error_code: string;
      issues: ArchiveLoadIssue[];
      errors: string[];
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.error_code).toBe('YAML_SYNTAX_ERROR');
    expect(parsed.issues[0]?.file).toBe('data/events.yaml');
    expect(parsed.issues[0]?.kind).toBe('yaml_syntax');
    expect(parsed.errors[0]).toContain('yaml-syntax: data/events.yaml:');

    const textCap = createCaptureIo();
    const textCode = await runCli(['verify', `--repo=${repoDir}`], {
      io: textCap.io,
      plugins: [],
    });
    expect(textCode).toBe(EXIT_ERROR);
    expect(textCap.stdout).toEqual([]);
    expect(textCap.stderr.join('\n')).toContain('yaml-syntax: data/events.yaml:');
  });

  it('emits structured JSON to stdout on missing config and unknown CLI flags when --json is passed', async () => {
    const missingConfigDir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-verify-missing-cfg-'));
    tempDirs.push(missingConfigDir);
    await mkdir(path.join(missingConfigDir, 'data'), { recursive: true });

    const missingCap = createCaptureIo();
    const missingCode = await runCli(['verify', `--repo=${missingConfigDir}`, '--json'], {
      io: missingCap.io,
      plugins: [],
    });
    expect(missingCode).toBe(EXIT_USAGE);
    expect(missingCap.stderr).toEqual([]);
    const missingJson = JSON.parse(missingCap.stdout.join('\n')) as {
      ok: boolean;
      error_code: string;
      message: string;
      errors: string[];
    };
    expect(missingJson.ok).toBe(false);
    expect(missingJson.error_code).toBe('INVALID_ARGUMENT');
    expect(missingJson.message).toContain('Missing kinloom.config.yaml');

    // Non-JSON missing config preserves existing Validation error stderr behavior.
    const missingTextCap = createCaptureIo();
    const missingTextCode = await runCli(['verify', '--repo', missingConfigDir], {
      io: missingTextCap.io,
      plugins: [],
    });
    expect(missingTextCode).toBe(EXIT_USAGE);
    expect(missingTextCap.stderr.join('\n')).toContain('Validation error: Missing kinloom.config.yaml');

    // Unknown CLI option with --json emits valid JSON with EXIT_USAGE.
    const badFlagCap = createCaptureIo();
    const badFlagCode = await runCli(['verify', '--definitely-unknown-flag', '--json'], {
      io: badFlagCap.io,
      plugins: [],
    });
    expect(badFlagCode).toBe(EXIT_USAGE);
    expect(badFlagCap.stderr).toEqual([]);
    const badFlagJson = JSON.parse(badFlagCap.stdout.join('\n')) as {
      ok: boolean;
      error_code: string;
      errors: string[];
    };
    expect(badFlagJson.ok).toBe(false);
    expect(badFlagJson.error_code).toBe('INVALID_ARGUMENT');
    expect(badFlagJson.errors[0]).toContain('--definitely-unknown-flag');
  });

  it('covers buildVerifyErrorReport and formatVerifyErrorText across all error variants and truncation bounds', () => {
    const manyIssues: ArchiveLoadIssue[] = Array.from({ length: 35 }, (_, idx) => ({
      file: 'data/events.yaml',
      kind: idx === 0 ? 'yaml_syntax' : 'schema',
      path: `${idx}.title`,
      code: 'custom',
      message: `Issue ${idx}`,
    }));
    const manyErr = new ArchiveLoadError('data/events.yaml', manyIssues);
    expect(manyErr.message).toContain('Archive load failed in data/events.yaml (35 issues)');
    expect(manyErr.message).toContain('... and 15 more issue(s).');

    const loadOnlyErr = new ArchiveLoadError('data/events.yaml', [
      { file: 'data/events.yaml', kind: 'load', path: '', code: 'load', message: 'disk read failed' },
    ]);
    const loadOnlyReport = buildVerifyErrorReport(loadOnlyErr, '/example/repo', 5);
    expect(loadOnlyReport.error_code).toBe('ARCHIVE_LOAD_ERROR');
    expect(loadOnlyReport.errors).toEqual(['archive-load: data/events.yaml: disk read failed']);

    const emptyIssuesErr = new ArchiveLoadError('data/events.yaml', []);
    expect(buildVerifyErrorReport(emptyIssuesErr, '/example/repo', 5).errors).toEqual([
      'archive-load: Archive load failed in data/events.yaml (0 issues)',
    ]);

    const rawZod = new ZodError([
      {
        code: 'custom',
        path: ['events', 0, 'id'],
        message: 'Required id',
      },
    ]);
    const zodReport = buildVerifyErrorReport(rawZod, '/example/repo', 4);
    expect(zodReport.error_code).toBe('SCHEMA_VALIDATION_ERROR');
    expect(zodReport.errors).toEqual(['schema: archive [events.0.id]: Required id']);

    const emptyZodReport = buildVerifyErrorReport(new ZodError([]), '/example/repo', 2);
    expect(emptyZodReport.error_code).toBe('SCHEMA_VALIDATION_ERROR');
    expect(emptyZodReport.errors[0]).toContain('schema:');

    const validationWithIssues = buildVerifyErrorReport(
      new CliValidationError('Bad input', ['missing --repo']),
      '/example/repo',
      1
    );
    expect(validationWithIssues.errors).toEqual(['Bad input', 'missing --repo']);

    const genericReport = buildVerifyErrorReport(new Error('unexpected crash'), '/example/repo', 3);
    expect(genericReport.error_code).toBe('VERIFY_ERROR');
    expect(genericReport.errors).toEqual(['unexpected crash']);

    const nonErrorReport = buildVerifyErrorReport('plain string failure', '/example/repo', -4);
    expect(nonErrorReport.duration_ms).toBe(0);
    expect(nonErrorReport.errors).toEqual(['plain string failure']);

    const truncatedText = formatVerifyErrorText(buildVerifyErrorReport(manyErr, '/example/repo', 7));
    expect(truncatedText).toContain('... and 5 more error(s).');
  });
});
