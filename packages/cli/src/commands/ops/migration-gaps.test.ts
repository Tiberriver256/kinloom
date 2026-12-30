import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MigrationGap, Place } from '@kinloom/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseOptionalMinKmFlag } from '../../cli/migrationGapsCommand.js';
import { runCli } from '../../cli/runCli.js';
import { CliValidationError, EXIT_OK, EXIT_USAGE } from '../../errors.js';
import {
  formatMigrationGapsTextReport,
  type MigrationGapsReport,
  runMigrationGapsCommand,
} from './migration-gaps.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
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

async function writeSyntheticArchive(
  repoDir: string,
  options: {
    readonly includeConfig?: boolean;
    readonly dataSubdir?: boolean;
    readonly emptyEvents?: boolean;
  } = {}
): Promise<string> {
  const includeConfig = options.includeConfig ?? true;
  const dataDir = options.dataSubdir === false ? repoDir : path.join(repoDir, 'data');
  await mkdir(dataDir, { recursive: true });

  if (includeConfig) {
    await writeFile(
      path.join(repoDir, 'kinloom.config.yaml'),
      [
        'schemaVersion: 1',
        'site:',
        '  title: Synthetic Archive',
        '  familyName: Jones',
        '  gedcomSourceName: SYNTHETIC_TEST',
        'privacy:',
        '  referenceYear: 2026',
        '  livingCutoffYears: 100',
        '',
      ].join('\n'),
      'utf8'
    );
  }

  await writeFile(
    path.join(dataDir, 'people.yaml'),
    [
      '- id: per_sidney',
      '  full_name: Sidney Jones',
      '  given_name: Sidney',
      '  surname: Jones',
      '  slug: sidney-jones',
      '  birth_edtf: "1870-03-14"',
      '  death_edtf: "1945-11-02"',
      '  is_living: false',
      '- id: per_clara',
      '  full_name: Clara Vance',
      '  given_name: Clara',
      '  surname: Vance',
      '  slug: clara-vance',
      '  birth_edtf: "1903-06-20"',
      '  death_edtf: "1978-09-10"',
      '  is_living: false',
      '- id: per_other',
      '  full_name: Arthur Reed',
      '  given_name: Arthur',
      '  surname: Reed',
      '  slug: arthur-reed',
      '  birth_edtf: "1880"',
      '  death_edtf: "1955"',
      '  is_living: false',
      '- id: per_alex_living',
      '  full_name: Alex Garcia',
      '  given_name: Alex',
      '  surname: Garcia',
      '  slug: alex-garcia',
      '  birth_edtf: "1988"',
      '  is_living: true',
      '- id: per_zhang_implicit_living',
      '  full_name: Zhang Wei',
      '  given_name: Wei',
      '  surname: Zhang',
      '  slug: zhang-wei',
      '  birth_edtf: "1992-05-01"',
      '  is_living: false',
      '',
    ].join('\n'),
    'utf8'
  );

  await writeFile(
    path.join(dataDir, 'places.yaml'),
    [
      '- id: plc_boston',
      '  slug: boston-ma',
      '  name: Boston, Massachusetts',
      '  full_name: Boston, Massachusetts',
      '  place_type: town',
      '  parent_id: null',
      '  lat: 42.3601',
      '  lng: -71.0589',
      '- id: plc_chicago',
      '  slug: chicago-il',
      '  name: Chicago, Illinois',
      '  full_name: Chicago, Illinois',
      '  place_type: town',
      '  parent_id: null',
      '  lat: 41.8781',
      '  lng: -87.6298',
      '- id: plc_denver',
      '  slug: denver-co',
      '  name: Denver, Colorado',
      '  full_name: Denver, Colorado',
      '  place_type: town',
      '  parent_id: null',
      '  lat: 39.7392',
      '  lng: -104.9903',
      '- id: plc_lowell',
      '  slug: lowell-ma',
      '  name: Lowell, Massachusetts',
      '  full_name: Lowell, Massachusetts',
      '  place_type: town',
      '  parent_id: null',
      '  lat: 42.6334',
      '  lng: -71.3162',
      '',
    ].join('\n'),
    'utf8'
  );

  await writeFile(
    path.join(dataDir, 'sources.yaml'),
    [
      '- id: src_vital',
      '  source_type: civil_registration',
      '  citation: Synthetic Vital Register, Vol. 1.',
      '',
    ].join('\n'),
    'utf8'
  );

  await writeFile(
    path.join(dataDir, 'kinship.yaml'),
    ['- from: per_sidney', '  to: per_clara', '  relation: parent', ''].join('\n'),
    'utf8'
  );

  const eventsYaml = options.emptyEvents
    ? '[]\n'
    : [
        '- id: evt_sidney_birth',
        '  title: Birth of Sidney Jones',
        '  scope: personal',
        '  event_kind: point_event',
        '  category: birth',
        '  edtf_date: "1870-03-14"',
        '  place_id: plc_boston',
        '  summary: Sidney Jones born in Boston.',
        '  participants:',
        '    - person_id: per_sidney',
        '      role: subject',
        '  sources:',
        '    - source_id: src_vital',
        '      confidence: high',
        '- id: evt_sidney_marriage',
        '  title: Marriage of Sidney Jones',
        '  scope: family',
        '  event_kind: point_event',
        '  category: marriage',
        '  edtf_date: "1898-05-12"',
        '  place_id: plc_chicago',
        '  summary: Sidney Jones married in Chicago.',
        '  participants:',
        '    - person_id: per_sidney',
        '      role: groom',
        '  sources:',
        '    - source_id: src_vital',
        '      confidence: high',
        '- id: evt_clara_birth',
        '  title: Birth of Clara Vance',
        '  scope: personal',
        '  event_kind: point_event',
        '  category: birth',
        '  edtf_date: "1903-06-20"',
        '  place_id: plc_denver',
        '  summary: Clara Vance born in Denver.',
        '  participants:',
        '    - person_id: per_clara',
        '      role: subject',
        '  sources:',
        '    - source_id: src_vital',
        '      confidence: high',
        '- id: evt_other_birth',
        '  title: Birth of Arthur Reed',
        '  scope: personal',
        '  event_kind: point_event',
        '  category: birth',
        '  edtf_date: "1880"',
        '  place_id: plc_boston',
        '  summary: Arthur Reed born in Boston.',
        '  participants:',
        '    - person_id: per_other',
        '      role: subject',
        '  sources:',
        '    - source_id: src_vital',
        '      confidence: high',
        '- id: evt_other_residence',
        '  title: Residence of Arthur Reed',
        '  scope: personal',
        '  event_kind: residence_anchor',
        '  category: residence',
        '  edtf_date: "1910"',
        '  place_id: plc_lowell',
        '  summary: Arthur Reed lived in Lowell.',
        '  participants:',
        '    - person_id: per_other',
        '      role: resident',
        '  sources:',
        '    - source_id: src_vital',
        '      confidence: high',
        '- id: evt_alex_birth',
        '  title: Birth of Alex Garcia',
        '  scope: personal',
        '  event_kind: point_event',
        '  category: birth',
        '  edtf_date: "1988"',
        '  place_id: plc_boston',
        '  summary: Living birth record.',
        '  participants:',
        '    - person_id: per_alex_living',
        '      role: subject',
        '  sources:',
        '    - source_id: src_vital',
        '      confidence: high',
        '- id: evt_alex_residence',
        '  title: Residence of Alex Garcia',
        '  scope: personal',
        '  event_kind: residence_anchor',
        '  category: residence',
        '  edtf_date: "2020"',
        '  place_id: plc_denver',
        '  summary: Living residence record.',
        '  participants:',
        '    - person_id: per_alex_living',
        '      role: resident',
        '  sources:',
        '    - source_id: src_vital',
        '      confidence: high',
        '- id: evt_zhang_birth',
        '  title: Birth of Zhang Wei',
        '  scope: personal',
        '  event_kind: point_event',
        '  category: birth',
        '  edtf_date: "1992-05-01"',
        '  place_id: plc_boston',
        '  summary: Implicitly living birth record.',
        '  participants:',
        '    - person_id: per_zhang_implicit_living',
        '      role: subject',
        '  sources:',
        '    - source_id: src_vital',
        '      confidence: high',
        '- id: evt_zhang_residence',
        '  title: Residence of Zhang Wei',
        '  scope: personal',
        '  event_kind: residence_anchor',
        '  category: residence',
        '  edtf_date: "2021"',
        '  place_id: plc_chicago',
        '  summary: Implicitly living residence record.',
        '  participants:',
        '    - person_id: per_zhang_implicit_living',
        '      role: resident',
        '  sources:',
        '    - source_id: src_vital',
        '      confidence: high',
        '',
      ].join('\n');

  await writeFile(path.join(dataDir, 'events.yaml'), eventsYaml, 'utf8');
  await writeFile(path.join(dataDir, 'media.yaml'), '[]\n', 'utf8');
  await writeFile(path.join(dataDir, 'narratives.yaml'), '[]\n', 'utf8');

  return dataDir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('kinloom migration-gaps / kinloom ops migration-gaps', () => {
  it('detects intra-life and generational gaps in text mode and strictly excludes living people', async () => {
    const repoDir = await makeTempDir('kinloom-miggaps-text-');
    await writeSyntheticArchive(repoDir);

    const capture = createCaptureIo();
    const exitCode = await runCli(['migration-gaps', '--dir', repoDir], {
      cwd: repoDir,
      io: capture.io,
    });

    expect(exitCode).toBe(EXIT_OK);
    const out = capture.stdout.join('\n');
    expect(out).toContain(`Migration Gaps (2) | dir=${repoDir} | minKm=50 | privacy=public`);
    expect(out).toContain('Summary: intra_life=1 generational=1');
    expect(out).toContain('[intra_life] [inferred] Sidney Jones (per_sidney)');
    expect(out).toContain('Boston, Massachusetts -> Chicago, Illinois | 1365.6 km | 1870..1898');
    expect(out).toContain('anchors: birth -> marriage');
    expect(out).toContain(
      '[generational] [inferred] Sidney Jones (per_sidney) -> child Clara Vance (per_clara)'
    );
    expect(out).toContain('Chicago, Illinois -> Denver, Colorado | 1477.7 km | 1898..1903');
    expect(out).toContain('anchors: marriage -> child born');
    expect(out).not.toContain('Alex Garcia');
    expect(out).not.toContain('per_alex_living');
    expect(out).not.toContain('Zhang Wei');
    expect(out).not.toContain('per_zhang_implicit_living');
  });

  it('supports kinloom ops migration-gaps routing in --json and --help modes', async () => {
    const repoDir = await makeTempDir('kinloom-miggaps-ops-');
    await writeSyntheticArchive(repoDir);

    const jsonCapture = createCaptureIo();
    const jsonCode = await runCli(['ops', 'migration-gaps', '--dir', repoDir, '--json'], {
      cwd: repoDir,
      io: jsonCapture.io,
    });

    expect(jsonCode).toBe(EXIT_OK);
    const parsed = JSON.parse(jsonCapture.stdout.join('\n')) as MigrationGapsReport;
    expect(parsed.repo).toBe(repoDir);
    expect(parsed.minKm).toBe(50);
    expect(parsed.personId).toBeNull();
    expect(parsed.privacyFilter).toBe('public');
    expect(parsed.count).toBe(2);
    expect(parsed.counts).toEqual({ intraLife: 1, generational: 1 });
    expect(parsed.gaps.map((g) => g.kind)).toEqual(['intra_life', 'generational']);
    expect(parsed.gaps[0]?.fromYear).toBe(1870);
    expect(parsed.gaps[0]?.toYear).toBe(1898);
    expect(parsed.gaps[0]?.epistemicStatus).toBe('inferred');
    expect(parsed.gaps[0]?.fromAnchor.label).toBe('birth');
    expect(parsed.gaps[0]?.toAnchor.label).toBe('marriage');
    expect(parsed.gaps[1]?.fromYear).toBe(1898);
    expect(parsed.gaps[1]?.toYear).toBe(1903);
    expect(parsed.gaps[1]?.toAnchor.label).toBe('child born');
    expect(parsed.gaps.some((g) => g.personId === 'per_alex_living')).toBe(false);
    expect(parsed.gaps.some((g) => g.personId === 'per_zhang_implicit_living')).toBe(false);

    const helpCapture = createCaptureIo();
    const helpCode = await runCli(['ops', 'migration-gaps', '--help'], {
      cwd: repoDir,
      io: helpCapture.io,
    });
    expect(helpCode).toBe(EXIT_OK);
    expect(helpCapture.stdout.join('\n')).toContain('Usage: kinloom migration-gaps [options]');
    expect(helpCapture.stdout.join('\n')).toContain('kinloom ops migration-gaps [options]');

    const unknownOpsCapture = createCaptureIo();
    const unknownOpsCode = await runCli(['ops', 'nonexistent-subcmd'], {
      cwd: repoDir,
      io: unknownOpsCapture.io,
    });
    expect(unknownOpsCode).toBe(EXIT_USAGE);
  });

  it('respects --min-km, --person, --repo alias, and fail-closed living-person targeting', async () => {
    const repoDir = await makeTempDir('kinloom-miggaps-filters-');
    await writeSyntheticArchive(repoDir);

    const lowThreshold = createCaptureIo();
    const lowCode = await runCli(['migration-gaps', '--repo', repoDir, '--min-km', '25', '--json'], {
      cwd: repoDir,
      io: lowThreshold.io,
    });
    expect(lowCode).toBe(EXIT_OK);
    const lowParsed = JSON.parse(lowThreshold.stdout.join('\n')) as MigrationGapsReport;
    expect(lowParsed.count).toBe(3);
    expect(lowParsed.gaps.map((g) => g.personId)).toContain('per_other');

    const personFiltered = createCaptureIo();
    const personCode = await runCli(
      ['migration-gaps', '--dir', repoDir, '--min-km', '25', '--person', 'per_other'],
      {
        cwd: repoDir,
        io: personFiltered.io,
      }
    );
    expect(personCode).toBe(EXIT_OK);
    const personOut = personFiltered.stdout.join('\n');
    expect(personOut).toContain('Migration Gaps (1)');
    expect(personOut).toContain('person=per_other');
    expect(personOut).toContain('Arthur Reed (per_other)');
    expect(personOut).not.toContain('Sidney Jones');

    const highThreshold = createCaptureIo();
    const highCode = await runCli(['migration-gaps', '--dir', repoDir, '--min-km', '2000'], {
      cwd: repoDir,
      io: highThreshold.io,
    });
    expect(highCode).toBe(EXIT_OK);
    expect(highThreshold.stdout.join('\n')).toContain('Migration Gaps (0)');
    expect(highThreshold.stdout.join('\n')).toContain('No unexplained migration gaps found above 2000 km.');

    const livingTarget = createCaptureIo();
    const livingCode = await runCli(
      ['migration-gaps', '--dir', repoDir, '--person', 'per_alex_living', '--json'],
      {
        cwd: repoDir,
        io: livingTarget.io,
      }
    );
    expect(livingCode).toBe(EXIT_OK);
    const livingParsed = JSON.parse(livingTarget.stdout.join('\n')) as MigrationGapsReport;
    expect(livingParsed.count).toBe(0);
    expect(livingParsed.gaps).toEqual([]);

    const implicitLivingTarget = createCaptureIo();
    const implicitLivingCode = await runCli(
      ['migration-gaps', '--dir', repoDir, '--person', 'per_zhang_implicit_living', '--json'],
      {
        cwd: repoDir,
        io: implicitLivingTarget.io,
      }
    );
    expect(implicitLivingCode).toBe(EXIT_OK);
    const implicitLivingParsed = JSON.parse(implicitLivingTarget.stdout.join('\n')) as MigrationGapsReport;
    expect(implicitLivingParsed.count).toBe(0);
    expect(implicitLivingParsed.gaps).toEqual([]);
  });

  it('supports direct data directory input without kinloom.config.yaml and handles empty archives', async () => {
    const dataOnlyDir = await makeTempDir('kinloom-miggaps-data-only-');
    await writeSyntheticArchive(dataOnlyDir, {
      includeConfig: false,
      dataSubdir: false,
      emptyEvents: true,
    });

    const result = await runMigrationGapsCommand({ dir: dataOnlyDir });
    expect(result.count).toBe(0);
    expect(result.gaps).toEqual([]);
    expect(result.dataDir).toBe(dataOnlyDir);
    expect(result.rendered).toContain('No unexplained migration gaps found above 50 km.');

    const cwdCapture = createCaptureIo();
    const cwdCode = await runCli(['migration-gaps'], {
      cwd: dataOnlyDir,
      io: cwdCapture.io,
    });
    expect(cwdCode).toBe(EXIT_OK);
    expect(cwdCapture.stdout.join('\n')).toContain('No unexplained migration gaps found above 50 km.');

    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dataOnlyDir);
    try {
      const defaultDirRes = await runMigrationGapsCommand();
      expect(defaultDirRes.count).toBe(0);
    } finally {
      cwdSpy.mockRestore();
    }
  });

  it('formats open-ended and undated year bounds and fallback relatedPersonId cleanly', () => {
    const fromPlace: Place = {
      id: 'plc_a',
      slug: 'origin-town',
      name: 'Origin Town',
      full_name: 'Origin Town',
      place_type: 'town',
      parent_id: null,
      lat: 40,
      lng: -74,
    };
    const toPlace: Place = {
      id: 'plc_b',
      slug: 'destination-city',
      name: 'Destination City',
      full_name: 'Destination City',
      place_type: 'town',
      parent_id: null,
      lat: 42,
      lng: -88,
    };
    const makeGap = (overrides: Partial<MigrationGap>): MigrationGap => ({
      id: 'gap:1',
      kind: 'intra_life',
      personId: 'per_1',
      personName: 'Sidney Jones',
      relatedPersonId: null,
      relatedPersonName: null,
      fromPlace,
      toPlace,
      distanceKm: 1180.5,
      fromYear: 1880,
      toYear: null,
      fromAnchor: { year: 1880, label: 'birth', eventId: 'evt_1', place: fromPlace },
      toAnchor: { year: null, label: 'record', eventId: 'evt_2', place: toPlace },
      windowLabel: 'after 1880 (birth)',
      epistemicStatus: 'inferred',
      ...overrides,
    });

    const report: MigrationGapsReport = {
      repo: '/tmp/synthetic',
      dataDir: '/tmp/synthetic/data',
      minKm: 50,
      personId: null,
      privacyFilter: 'public',
      count: 3,
      counts: { intraLife: 2, generational: 1 },
      gaps: [
        makeGap({ id: 'gap:from-only', fromYear: 1880, toYear: null }),
        makeGap({
          id: 'gap:to-only',
          fromYear: null,
          toYear: 1905,
          windowLabel: 'before 1905 (death)',
        }),
        makeGap({
          id: 'gap:undated-gen',
          kind: 'generational',
          relatedPersonId: 'per_child',
          relatedPersonName: null,
          fromYear: null,
          toYear: null,
          windowLabel: 'undated (birth to child born)',
        }),
      ],
    };

    const rendered = formatMigrationGapsTextReport(report);
    expect(rendered).toContain('| 1880.. |');
    expect(rendered).toContain('| ..1905 |');
    expect(rendered).toContain('| undated |');
    expect(rendered).toContain('Sidney Jones (per_1) -> child per_child (per_child)');
  });

  it('validates CLI and API boundaries strictly', async () => {
    const repoDir = await makeTempDir('kinloom-miggaps-errors-');
    await writeSyntheticArchive(repoDir);

    expect(parseOptionalMinKmFlag(undefined)).toBeUndefined();
    expect(parseOptionalMinKmFlag('75.5')).toBe(75.5);
    expect(() => parseOptionalMinKmFlag('')).toThrow(CliValidationError);
    expect(() => parseOptionalMinKmFlag('abc')).toThrow(CliValidationError);
    expect(() => parseOptionalMinKmFlag('-10')).toThrow(CliValidationError);
    expect(() => parseOptionalMinKmFlag('Infinity')).toThrow(CliValidationError);

    const negCapture = createCaptureIo();
    const negCode = await runCli(['migration-gaps', '--dir', repoDir, '--min-km', '-5'], {
      cwd: repoDir,
      io: negCapture.io,
    });
    expect(negCode).toBe(EXIT_USAGE);
    expect(negCapture.stderr.join('\n')).toContain('--min-km');

    const bothDirsCapture = createCaptureIo();
    const bothDirsCode = await runCli(['migration-gaps', '--dir', repoDir, '--repo', repoDir], {
      cwd: repoDir,
      io: bothDirsCapture.io,
    });
    expect(bothDirsCode).toBe(EXIT_USAGE);
    expect(bothDirsCapture.stderr.join('\n')).toContain('not both');

    await expect(runMigrationGapsCommand({ dir: repoDir, minKm: -1 })).rejects.toBeInstanceOf(
      CliValidationError
    );
    await expect(runMigrationGapsCommand({ dir: repoDir, personId: '   ' })).rejects.toBeInstanceOf(
      CliValidationError
    );
    await expect(
      runMigrationGapsCommand({ dir: path.join(repoDir, 'does-not-exist') })
    ).rejects.toBeInstanceOf(CliValidationError);
  });
});
