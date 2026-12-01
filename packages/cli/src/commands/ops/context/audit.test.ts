import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../../cli.js';
import { CliValidationError, EXIT_OK } from '../../../errors.js';
import { REDACTED_RELATIVE_LABEL, runContextCommand } from '../context.js';
import type { OpsIo } from '../telemetry.js';
import { checkNameHygiene } from './audit.js';

const tempDirs: string[] = [];

async function makeTempArchive(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  await mkdir(path.join(dir, 'data'), { recursive: true });
  return dir;
}

async function writeArchiveFiles(repoDir: string, files: Record<string, string>): Promise<void> {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(repoDir, relPath);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content, 'utf8');
  }
}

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

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('context --audit: single-shot profile audit bundle', () => {
  it('computes exact YAML file:line locations, includes siblings with living redaction, and preserves non-audit compatibility', async () => {
    const repoDir = await makeTempArchive('kinloom-ctx-audit-loc-');
    await writeArchiveFiles(repoDir, {
      'data/people.yaml': [
        '# Archive people',
        '- id: per_thomas_jones',
        '  slug: thomas-jones',
        '  full_name: Thomas Jones',
        '  given_name: Thomas',
        '  surname: Jones',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1780-03-10"',
        '  death_edtf: "1852-11-04"',
        '',
        '- id: per_sidney_jones',
        '  slug: sidney-jones',
        '  full_name: Sidney Jones',
        '  given_name: Sidney',
        '  surname: Jones',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1809-02-12"',
        '  death_edtf: "1865-04-15"',
        '  portrait_url: /media/sidney-portrait.jpg',
        '  summary: Surveyor and cabinetmaker of Cedar Valley.',
        '',
        '- id: per_clara_jones',
        '  slug: clara-jones',
        '  full_name: Clara Jones',
        '  given_name: Clara',
        '  surname: Jones',
        '  sex: F',
        '  is_living: false',
        '  birth_edtf: "1812-06-01"',
        '  death_edtf: "1888-01-19"',
        '',
        '- id: per_alex_garcia_living',
        '  slug: alex-garcia',
        '  full_name: Alex Garcia',
        '  given_name: Alex',
        '  surname: Garcia',
        '  sex: U',
        '  is_living: true',
        '  birth_edtf: "1992-07-04"',
        '  email: alex@example.com',
        '  address: 123 Cedar Lane',
        '',
        '- id: per_jordan_jones_living',
        '  slug: jordan-jones',
        '  full_name: Jordan Jones',
        '  given_name: Jordan',
        '  surname: Jones',
        '  sex: U',
        '  is_living: true',
        '  birth_edtf: "1996-08-19"',
        '  email: jordan@example.com',
        '  address: 456 Maple Road',
        '',
      ].join('\n'),
      'data/kinship.yaml': [
        '- from: per_thomas_jones',
        '  to: per_sidney_jones',
        '  relation: parent',
        '- from: per_thomas_jones',
        '  to: per_clara_jones',
        '  relation: parent',
        '- from: per_thomas_jones',
        '  to: per_jordan_jones_living',
        '  relation: parent',
        '- from: per_sidney_jones',
        '  to: per_alex_garcia_living',
        '  relation: parent',
        '',
      ].join('\n'),
      'data/places.yaml': [
        '# Places',
        '- id: pl_cedar_valley',
        '  name: Cedar Valley',
        '  latitude: 40.5',
        '  longitude: -89.1',
        '',
      ].join('\n'),
      'data/sources.yaml': [
        '# Sources',
        '- id: src_cedar_register',
        '  title: Cedar Valley Vital Register',
        '  source_type: original',
        '',
      ].join('\n'),
      'data/events.yaml': [
        '# Events',
        '- id: evt_sidney_birth',
        '  title: Birth of Sidney Jones',
        '  event_kind: birth',
        '  edtf_date: "1809-02-12"',
        '  place_id: pl_cedar_valley',
        '  summary: Sidney Jones was born in Cedar Valley.',
        '  participants:',
        '    - person_id: per_sidney_jones',
        '      role: birth_subject',
        '  sources:',
        '    - source_id: src_cedar_register',
        '',
        '- id: evt_sidney_census_1850',
        '  title: 1850 Census of Cedar Valley',
        '  event_kind: point_event',
        '  edtf_date: "1850-06-01"',
        '  place_id: pl_cedar_valley',
        '  summary: Sidney Jones, aged 41, cabinetmaker.',
        '  participants:',
        '    - person_id: per_sidney_jones',
        '      role: principal',
        '',
      ].join('\n'),
      'data/media.yaml': [
        '# Media',
        '- id: med_sidney_register',
        '  person_id: per_sidney_jones',
        '  file: /media/register-scan.jpg',
        '  caption: Cedar Valley register entry for Sidney Jones.',
        '',
      ].join('\n'),
      'data/narratives.yaml': [
        '# Narratives',
        '- id: nar_sidney_bio',
        '  slug: sidney-jones-biography',
        '  kind: biography',
        '  title: Biography of Sidney Jones',
        '  subject_person_id: per_sidney_jones',
        '  source_ids:',
        '    - src_cedar_register',
        '  body_md: |',
        '    Sidney Jones worked in Cedar Valley throughout his adult life.',
        '',
      ].join('\n'),
      'archive-media/media/sidney-portrait.jpg': 'fake-jpeg-bytes',
      'media/register-scan.jpg': 'fake-scan-bytes',
    });

    // 1. Default non-audit mode stays 100% backward-compatible
    const plain = await runContextCommand({ repoDir, personId: 'per_sidney_jones' });
    expect(plain.context.audit).toBeUndefined();
    expect('siblings' in plain.context.relatives).toBe(false);
    expect(plain.rendered).toContain('# Person Context: Sidney Jones (`per_sidney_jones`)');

    // 2. Audit mode returns complete bundle, exact locations, siblings, and redacts living relatives
    const audited = await runContextCommand({
      repoDir,
      personId: 'per_sidney_jones',
      audit: true,
    });
    const audit = audited.context.audit;
    expect(audit).toBeDefined();
    expect(audit?.ok).toBe(true);

    expect(audit?.locations.person).toEqual({ file: 'data/people.yaml', line: 12, endLine: 22 });
    expect(audit?.locations.events['evt_sidney_birth']).toEqual({
      file: 'data/events.yaml',
      line: 2,
      endLine: 12,
    });
    expect(audit?.locations.events['evt_sidney_census_1850']).toEqual({
      file: 'data/events.yaml',
      line: 14,
      endLine: 22,
    });
    expect(audit?.locations.places['pl_cedar_valley']).toEqual({
      file: 'data/places.yaml',
      line: 2,
      endLine: 5,
    });
    expect(audit?.locations.sources['src_cedar_register']).toEqual({
      file: 'data/sources.yaml',
      line: 2,
      endLine: 4,
    });
    expect(audit?.locations.media['med_sidney_register']).toEqual({
      file: 'data/media.yaml',
      line: 2,
      endLine: 5,
    });
    expect(audit?.locations.narratives['nar_sidney_bio']).toEqual({
      file: 'data/narratives.yaml',
      line: 2,
      endLine: 10,
    });

    // Siblings included even without --include-family, with living sibling redacted
    expect(audited.context.relatives.siblings).toEqual([
      {
        id: 'per_clara_jones',
        full_name: 'Clara Jones',
        lifespan: '1812-06-01 - 1888-01-19',
        gedcom_xref: null,
      },
      REDACTED_RELATIVE_LABEL,
    ]);
    expect(audited.context.relatives.children).toEqual([REDACTED_RELATIVE_LABEL]);

    // Never expose living relative's exact birthdate, email, or address anywhere in rendered output
    expect(audited.rendered).not.toContain('1992-07-04');
    expect(audited.rendered).not.toContain('alex@example.com');
    expect(audited.rendered).not.toContain('123 Cedar Lane');
    expect(audited.rendered).not.toContain('1996-08-19');
    expect(audited.rendered).not.toContain('jordan@example.com');
    expect(audited.rendered).not.toContain('456 Maple Road');
    expect(audited.rendered).toContain('`data/people.yaml:12-22`');
    expect(audited.rendered).toContain('`data/events.yaml:2-12`');
    expect(audited.rendered).toContain('`data/places.yaml:2-5`');
    expect(audited.rendered).toContain('`data/sources.yaml:2-4`');
    expect(audited.rendered).toContain('`data/media.yaml:2-5`');
    expect(audited.rendered).toContain('`data/narratives.yaml:2-10`');
    expect(audited.rendered).toContain('### Siblings (2)');

    // Exact lifespan: 1809-02-12 to 1865-04-15 = 56y 2m 3d (20516 days)
    expect(audit?.chronology.lifespan).toEqual({
      birthEdtf: '1809-02-12',
      deathEdtf: '1865-04-15',
      exact: true,
      years: 56,
      months: 2,
      days: 3,
      totalDays: 20516,
      label: '56 years, 2 months, 3 days (20516 days)',
    });
    expect(audit?.chronology.eventAges).toEqual([
      {
        eventId: 'evt_sidney_birth',
        title: 'Birth of Sidney Jones',
        eventKind: 'birth',
        edtfDate: '1809-02-12',
        line: 2,
        exact: true,
        beforeBirth: false,
        afterDeath: false,
        years: 0,
        months: 0,
        days: 0,
        label: '0y 0m 0d',
      },
      {
        eventId: 'evt_sidney_census_1850',
        title: '1850 Census of Cedar Valley',
        eventKind: 'point_event',
        edtfDate: '1850-06-01',
        line: 14,
        exact: true,
        beforeBirth: false,
        afterDeath: false,
        years: 41,
        months: 3,
        days: 20,
        label: '41y 3m 20d',
      },
    ]);

    // Living target person is still rejected even with --audit
    await expect(
      runContextCommand({ repoDir, personId: 'per_alex_garcia_living', audit: true })
    ).rejects.toBeInstanceOf(CliValidationError);
  });

  it('flags generational and honorific suffixes stored in surname while passing clean surnames', () => {
    expect(checkNameHygiene({ surname: 'Jr.' })).toEqual({
      ok: false,
      issues: [
        {
          code: 'suffix-as-surname',
          field: 'surname',
          value: 'Jr.',
          detectedSuffix: 'Jr.',
          message: "Surname 'Jr.' is a generational or honorific suffix rather than a family surname.",
        },
      ],
    });

    expect(checkNameHygiene({ surname: 'III' }).issues[0]?.code).toBe('suffix-as-surname');
    expect(checkNameHygiene({ surname: 'Lincoln Jr.' })).toEqual({
      ok: false,
      issues: [
        {
          code: 'trailing-suffix-in-surname',
          field: 'surname',
          value: 'Lincoln Jr.',
          detectedSuffix: 'Jr.',
          message:
            "Surname 'Lincoln Jr.' contains trailing suffix 'Jr.'; store generational suffixes separately from surname.",
        },
      ],
    });
    expect(checkNameHygiene({ surname: 'Jones III' }).issues[0]?.detectedSuffix).toBe('III');
    expect(checkNameHygiene({ surname: 'Lincoln' })).toEqual({ ok: true, issues: [] });
    expect(checkNameHygiene({ surname: 'De Vries' })).toEqual({ ok: true, issues: [] });
    expect(checkNameHygiene({ surname: 'Vance' })).toEqual({ ok: true, issues: [] });
  });

  it('resolves local media across candidate directories and flags missing, empty, external, and traversal paths', async () => {
    const repoDir = await makeTempArchive('kinloom-ctx-audit-media-');
    await writeArchiveFiles(repoDir, {
      'data/people.yaml': [
        '- id: per_zhang_wei',
        '  slug: zhang-wei',
        '  full_name: Zhang Wei',
        '  given_name: Zhang',
        '  surname: Wei',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1840-01-01"',
        '  death_edtf: "1910-01-01"',
        '  portrait_url: /portraits/zhang.png',
        '',
      ].join('\n'),
      'data/media.yaml': [
        '- id: med_archive_media_nested',
        '  person_id: per_zhang_wei',
        '  file: scans/deed.jpg',
        '- id: med_public_file',
        '  person_id: per_zhang_wei',
        '  file: /assets/map.png',
        '- id: med_media_dir',
        '  person_id: per_zhang_wei',
        '  file: census1880.jpg',
        '- id: med_empty',
        '  person_id: per_zhang_wei',
        '  file: /media/empty.jpg',
        '- id: med_missing',
        '  person_id: per_zhang_wei',
        '  file: /media/does-not-exist.jpg',
        '- id: med_external',
        '  person_id: per_zhang_wei',
        '  file: https://archive.example/photo.jpg',
        '- id: med_traversal',
        '  person_id: per_zhang_wei',
        '  file: ../outside-secret.jpg',
        '',
      ].join('\n'),
      'archive-media/portraits/zhang.png': 'portrait-bytes',
      'archive-media/media/scans/deed.jpg': 'deed-bytes-123',
      'public/assets/map.png': 'map-bytes',
      'media/census1880.jpg': 'census-bytes',
      'media/empty.jpg': '',
    });

    const result = await runContextCommand({ repoDir, personId: 'per_zhang_wei', audit: true });
    const mediaRes = result.context.audit?.mediaResolution;
    expect(mediaRes).toBeDefined();
    expect(mediaRes?.ok).toBe(false);
    expect(mediaRes?.total).toBe(8);
    expect(mediaRes?.existingCount).toBe(4);
    expect(mediaRes?.missingCount).toBe(4);

    const byId = new Map((mediaRes?.items ?? []).map((item) => [`${item.kind}:${item.id}`, item]));
    expect(byId.get('portrait:per_zhang_wei')).toEqual({
      kind: 'portrait',
      id: 'per_zhang_wei',
      url: '/portraits/zhang.png',
      exists: true,
      resolvedPath: path.join(repoDir, 'archive-media', 'portraits', 'zhang.png'),
      byteSize: Buffer.byteLength('portrait-bytes'),
    });
    expect(byId.get('media:med_archive_media_nested')?.exists).toBe(true);
    expect(byId.get('media:med_archive_media_nested')?.resolvedPath).toBe(
      path.join(repoDir, 'archive-media', 'media', 'scans', 'deed.jpg')
    );
    expect(byId.get('media:med_public_file')?.resolvedPath).toBe(
      path.join(repoDir, 'public', 'assets', 'map.png')
    );
    expect(byId.get('media:med_media_dir')?.resolvedPath).toBe(path.join(repoDir, 'media', 'census1880.jpg'));
    expect(byId.get('media:med_empty')).toEqual({
      kind: 'media',
      id: 'med_empty',
      url: '/media/empty.jpg',
      exists: false,
      resolvedPath: path.join(repoDir, 'media', 'empty.jpg'),
      byteSize: 0,
      reason: 'file is empty (0 bytes)',
    });
    expect(byId.get('media:med_missing')).toEqual({
      kind: 'media',
      id: 'med_missing',
      url: '/media/does-not-exist.jpg',
      exists: false,
      resolvedPath: null,
      reason: 'file not found on disk',
    });
    expect(byId.get('media:med_external')).toEqual({
      kind: 'media',
      id: 'med_external',
      url: 'https://archive.example/photo.jpg',
      exists: false,
      resolvedPath: null,
      reason: 'external URL (not a local file)',
    });
    expect(byId.get('media:med_traversal')).toEqual({
      kind: 'media',
      id: 'med_traversal',
      url: '../outside-secret.jpg',
      exists: false,
      resolvedPath: null,
      reason: 'path traversal rejected',
    });
  });

  it('detects all chronology and math anomalies without false positives on valid posthumous/explained/refined records', async () => {
    const repoDir = await makeTempArchive('kinloom-ctx-audit-chrono-');
    await writeArchiveFiles(repoDir, {
      'data/people.yaml': [
        // Young father (age 12 at target's birth) who also died >9 months before target's birth? No, keep separate cases clean!
        '- id: per_young_parent',
        '  slug: young-parent',
        '  full_name: Young Parent',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1838-01-01"',
        '  death_edtf: "1849-01-01"',
        // Older mother (age 52 at target's birth) who died before target's birth
        '- id: per_older_mother',
        '  slug: older-mother',
        '  full_name: Older Mother',
        '  sex: F',
        '  is_living: false',
        '  birth_edtf: "1798-01-01"',
        '  death_edtf: "1850-05-01"',
        // Target person (father): born 1850-06-15, died 1910-01-10
        '- id: per_subject',
        '  slug: sidney-subject',
        '  full_name: Sidney Subject',
        '  given_name: Sidney',
        '  surname: Subject',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1850-06-15"',
        '  death_edtf: "1910-01-10"',
        // Child 1: born 6 months after father's death -> VALID posthumous birth (age 60 triggers >55 father age check though, so put valid child at 1880 and posthumous child check separately!)
        '- id: per_child_late',
        '  slug: late-child',
        '  full_name: Late Child',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1911-01-15"',
        '  death_edtf: "1975-01-01"',
        '',
      ].join('\n'),
      'data/kinship.yaml': [
        '- from: per_young_parent',
        '  to: per_subject',
        '  relation: parent',
        '- from: per_older_mother',
        '  to: per_subject',
        '  relation: parent',
        '- from: per_subject',
        '  to: per_child_late',
        '  relation: parent',
        '',
      ].join('\n'),
      'data/events.yaml': [
        // Two subject birth events, one conflicting date
        '- id: evt_birth_1',
        '  title: Birth of Sidney Subject',
        '  event_kind: birth',
        '  edtf_date: "1850-06-15"',
        '  participants:',
        '    - person_id: per_subject',
        '      role: birth_subject',
        '- id: evt_birth_2',
        '  title: Alternate Birth of Sidney Subject',
        '  event_kind: birth',
        '  edtf_date: "1850-06-20"',
        '  participants:',
        '    - person_id: per_subject',
        '      role: birth_subject',
        // Child's birth where target is parent -> must NOT count as duplicate birth for target
        '- id: evt_child_birth',
        '  title: Birth of Late Child',
        '  event_kind: birth',
        '  edtf_date: "1880-03-01"',
        '  participants:',
        '    - person_id: per_subject',
        '      role: parent',
        // Event before birth
        '- id: evt_too_early',
        '  title: Land purchase by Sidney Subject',
        '  event_kind: point_event',
        '  edtf_date: "1848-04-01"',
        '  participants:',
        '    - person_id: per_subject',
        '      role: principal',
        // Census with unexplained stated age drift (expected 40, stated 48 -> drift 8)
        '- id: evt_census_drift',
        '  title: 1890 Census',
        '  event_kind: point_event',
        '  edtf_date: "1890-07-01"',
        '  summary: Sidney Subject, aged 48, farmer; son Robert, aged 6.',
        '  participants:',
        '    - person_id: per_subject',
        '      role: principal',
        // Census with EXPLAINED age drift -> must NOT flag
        '- id: evt_census_explained',
        '  title: 1900 Census',
        '  event_kind: point_event',
        '  edtf_date: "1900-07-01"',
        '  summary: Sidney Subject, reported as aged 59 (enumerator error; actually 50).',
        '  participants:',
        '    - person_id: per_subject',
        '      role: principal',
        // Census with another household member's age only -> must NOT flag
        '- id: evt_census_other_member',
        '  title: 1885 State Census',
        '  event_kind: point_event',
        '  edtf_date: "1885-07-01"',
        '  summary: Sidney Subject household with son Robert, aged 6.',
        '  participants:',
        '    - person_id: per_subject',
        '      role: principal',
        // Non-posthumous event after death -> MUST flag
        '- id: evt_after_death_bad',
        '  title: 1920 U.S. Census',
        '  event_kind: point_event',
        '  edtf_date: "1920-01-15"',
        '  summary: Sidney Subject listed in township.',
        '  participants:',
        '    - person_id: per_subject',
        '      role: principal',
        // Allowed posthumous events after death -> must NOT flag
        '- id: evt_burial_ok',
        '  title: Burial of Sidney Subject',
        '  event_kind: point_event',
        '  edtf_date: "1910-01-14"',
        '  summary: Interred in Cedar Valley Cemetery.',
        '  participants:',
        '    - person_id: per_subject',
        '      role: principal',
        '- id: evt_probate_ok',
        '  title: Estate Probate of Sidney Subject',
        '  event_kind: point_event',
        '  edtf_date: "1910-06-01"',
        '  summary: Will admitted to probate.',
        '  participants:',
        '    - person_id: per_subject',
        '      role: principal',
        '- id: evt_passive_parent_ok',
        '  title: Marriage of Child',
        '  event_kind: point_event',
        '  edtf_date: "1915-05-01"',
        '  summary: Father noted as deceased.',
        '  participants:',
        '    - person_id: per_subject',
        '      role: deceased_parent',
        '',
      ].join('\n'),
    });

    const result = await runContextCommand({ repoDir, personId: 'per_subject', audit: true });
    const anomalies = result.context.audit?.chronology.anomalies ?? [];
    const kinds = anomalies.map((a) => a.kind);

    // Young parent (< 14), older mother (> 50), older father (> 55 for per_child_late born at age 60)
    const parentAgeIssues = anomalies.filter((a) => a.kind === 'parent-age-at-birth');
    expect(parentAgeIssues.length).toBe(3);
    expect(
      parentAgeIssues.some((a) => a.message.includes('Young Parent') && a.message.includes('< 14'))
    ).toBe(true);
    expect(
      parentAgeIssues.some((a) => a.message.includes('Older Mother') && a.message.includes('> 50'))
    ).toBe(true);
    expect(parentAgeIssues.some((a) => a.message.includes('Late Child') && a.message.includes('> 55'))).toBe(
      true
    );

    // Birth after parent death: young father (>9m before birth), older mother (after death), late child (>9m after subject death)
    const afterParentDeathIssues = anomalies.filter((a) => a.kind === 'birth-after-parent-death');
    expect(afterParentDeathIssues.length).toBe(3);

    // Event before birth & non-posthumous after death (burial, probate, deceased_parent NOT flagged!)
    expect(anomalies.filter((a) => a.kind === 'event-before-birth').map((a) => a.recordId)).toEqual([
      'evt_too_early',
    ]);
    expect(anomalies.filter((a) => a.kind === 'event-after-death').map((a) => a.recordId)).toEqual([
      'evt_after_death_bad',
    ]);

    // Stated age drift: ONLY evt_census_drift (age 48 vs 40); NOT son Robert (6), NOT explained, NOT other_member
    const driftIssues = anomalies.filter((a) => a.kind === 'stated-age-drift');
    expect(driftIssues.length).toBe(1);
    expect(driftIssues[0]?.recordId).toBe('evt_census_drift');
    expect(driftIssues[0]?.message).toContain('states age 48');

    // Duplicate & conflicting vital events
    expect(kinds).toContain('duplicate-vital-event');
    expect(anomalies.filter((a) => a.kind === 'conflicting-vital-date').map((a) => a.recordId)).toContain(
      'evt_birth_2'
    );
  });

  it('allows birth 6 months after father death, year-to-full-date refinement, and flags birth-after-death', async () => {
    const repoDir = await makeTempArchive('kinloom-ctx-audit-chrono-edge-');
    await writeArchiveFiles(repoDir, {
      'data/people.yaml': [
        '- id: per_father_ok',
        '  slug: father-ok',
        '  full_name: Samuel Father',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1820-01-01"',
        '  death_edtf: "1850-01-15"',
        '- id: per_posthumous_ok',
        '  slug: posthumous-ok',
        '  full_name: Mary Posthumous',
        '  sex: F',
        '  is_living: false',
        '  birth_edtf: "1850"',
        '  death_edtf: "1915-03-01"',
        '- id: per_reversed',
        '  slug: reversed-dates',
        '  full_name: Reversed Dates',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1880-05-01"',
        '  death_edtf: "1875-02-01"',
        '',
      ].join('\n'),
      'data/kinship.yaml': [
        '- from: per_father_ok',
        '  to: per_posthumous_ok',
        '  relation: parent',
        '',
      ].join('\n'),
      'data/events.yaml': [
        // Exact birth date 6 months after father's death refining year-only '1850' -> compatible!
        '- id: evt_posthumous_birth',
        '  title: Birth of Mary Posthumous',
        '  event_kind: birth',
        '  edtf_date: "1850-07-15"',
        '  participants:',
        '    - person_id: per_posthumous_ok',
        '      role: birth_subject',
        '',
      ].join('\n'),
    });

    const okRes = await runContextCommand({ repoDir, personId: 'per_posthumous_ok', audit: true });
    expect(okRes.context.audit?.chronology.anomalies).toEqual([]);
    expect(okRes.context.audit?.chronology.ok).toBe(true);

    const revRes = await runContextCommand({ repoDir, personId: 'per_reversed', audit: true });
    expect(revRes.context.audit?.chronology.anomalies.map((a) => a.kind)).toEqual(['birth-after-death']);
    expect(revRes.context.audit?.chronology.ok).toBe(false);
  });

  it('avoids stated-age-drift false positives on household co-participant events while flagging subject and explicitly attributed drifts', async () => {
    const repoDir = await makeTempArchive('kinloom-ctx-audit-coparticipant-');
    await writeArchiveFiles(repoDir, {
      'data/people.yaml': [
        '- id: per_thomas_lincoln',
        '  slug: thomas-lincoln',
        '  full_name: Thomas Lincoln',
        '  given_name: Thomas',
        '  surname: Lincoln',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1778-01-06"',
        '  death_edtf: "1851-01-17"',
        '- id: per_abraham_lincoln',
        '  slug: abraham-lincoln',
        '  full_name: Abraham Lincoln',
        '  given_name: Abraham',
        '  surname: Lincoln',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1809-02-12"',
        '  death_edtf: "1865-04-15"',
        '- id: per_mary_todd',
        '  slug: mary-todd',
        '  full_name: Mary Todd Lincoln',
        '  given_name: Mary',
        '  surname: Todd',
        '  sex: F',
        '  is_living: false',
        '  birth_edtf: "1818-12-13"',
        '  death_edtf: "1882-07-16"',
        '- id: per_robert_lincoln',
        '  slug: robert-lincoln',
        '  full_name: Robert Todd Lincoln',
        '  given_name: Robert',
        '  surname: Lincoln',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1843-08-01"',
        '  death_edtf: "1926-07-26"',
        '',
      ].join('\n'),
      'data/events.yaml': [
        '- id: evt_father_census_1850',
        '  title: 1850 U.S. Census for Abraham Lincoln',
        '  event_kind: residence_anchor',
        '  edtf_date: "1850-06-01"',
        '  summary: Abraham Lincoln, aged 37, lawyer, with Mary Todd Lincoln, 7-year-old Robert Lincoln.',
        '  participants:',
        '    - person_id: per_abraham_lincoln',
        '      role: head',
        '    - person_id: per_mary_todd',
        '      role: spouse',
        '    - person_id: per_robert_lincoln',
        '      role: household',
        '- id: evt_grandfather_census_1850',
        '  title: 1850 U.S. Census for Thomas Lincoln',
        '  event_kind: residence_anchor',
        '  edtf_date: "1850-07-01"',
        '  person_id: per_thomas_lincoln',
        '  age: 77',
        '  summary: "1850 Census (age 77): Enumerated in Cedar Valley with grandson Robert."',
        '  participants:',
        '    - person_id: per_thomas_lincoln',
        '      role: principal',
        '    - person_id: per_robert_lincoln',
        '      role: subject',
        '- id: evt_father_census_1855_explicit_child_drift',
        '  title: 1855 State Census for Abraham Lincoln',
        '  event_kind: residence_anchor',
        '  edtf_date: "1855-06-01"',
        '  summary: Abraham Lincoln, aged 46; Mary Todd, aged 36; son Robert, aged 18.',
        '  participants:',
        '    - person_id: per_abraham_lincoln',
        '      role: principal',
        '    - person_id: per_robert_lincoln',
        '      role: household',
        '- id: evt_robert_own_census_1880',
        '  title: 1880 U.S. Census for Robert Todd Lincoln',
        '  event_kind: residence_anchor',
        '  edtf_date: "1880-06-01"',
        '  summary: Robert Lincoln, aged 45, attorney in Chicago.',
        '  participants:',
        '    - person_id: per_robert_lincoln',
        '      role: principal',
        '',
      ].join('\n'),
    });

    const childRes = await runContextCommand({ repoDir, personId: 'per_robert_lincoln', audit: true });
    const childDrifts = (childRes.context.audit?.chronology.anomalies ?? []).filter(
      (a) => a.kind === 'stated-age-drift'
    );
    expect(childDrifts.map((a) => ({ recordId: a.recordId, message: a.message }))).toEqual([
      {
        recordId: 'evt_father_census_1855_explicit_child_drift',
        message:
          "Event '1855 State Census for Abraham Lincoln' (1855-06-01) states age 18, drifting 7 years from expected age 11 (birth 1843-08-01) without explanation.",
      },
      {
        recordId: 'evt_robert_own_census_1880',
        message:
          "Event '1880 U.S. Census for Robert Todd Lincoln' (1880-06-01) states age 45, drifting 9 years from expected age 36 (birth 1843-08-01) without explanation.",
      },
    ]);

    const fatherRes = await runContextCommand({ repoDir, personId: 'per_abraham_lincoln', audit: true });
    const fatherDrifts = (fatherRes.context.audit?.chronology.anomalies ?? []).filter(
      (a) => a.kind === 'stated-age-drift'
    );
    expect(fatherDrifts.map((a) => ({ recordId: a.recordId, message: a.message }))).toEqual([
      {
        recordId: 'evt_father_census_1850',
        message:
          "Event '1850 U.S. Census for Abraham Lincoln' (1850-06-01) states age 37, drifting 4 years from expected age 41 (birth 1809-02-12) without explanation.",
      },
    ]);

    const spouseRes = await runContextCommand({ repoDir, personId: 'per_mary_todd', audit: true });
    expect(
      (spouseRes.context.audit?.chronology.anomalies ?? []).filter((a) => a.kind === 'stated-age-drift')
    ).toEqual([]);
  });

  it('scans raw pre-scrub public text for living names while keeping context scrubbed and excluding deceased namesakes', async () => {
    const repoDir = await makeTempArchive('kinloom-ctx-audit-privacy-');
    await writeArchiveFiles(repoDir, {
      'data/people.yaml': [
        '- id: per_sidney',
        '  slug: sidney-jones',
        '  full_name: Sidney Jones',
        '  given_name: Sidney',
        '  surname: Jones',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1850-01-01"',
        '  death_edtf: "1920-01-01"',
        '  summary: Sidney Jones knew Zhang Wei and later met Alex Garcia.',
        '  research_notes: Notebook from Alex M. Garcia mentions Cedar Valley.',
        '- id: per_zhang_deceased',
        '  slug: zhang-wei-sr',
        '  full_name: Zhang Wei',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1845-01-01"',
        '  death_edtf: "1912-01-01"',
        '- id: per_zhang_living_namesake',
        '  slug: zhang-wei-living',
        '  full_name: Zhang Wei',
        '  sex: M',
        '  is_living: true',
        '  birth_edtf: "1995-01-01"',
        '- id: per_alex_living',
        '  slug: alex-garcia',
        '  full_name: Alex Garcia',
        '  alt_names:',
        '    - Alex M. Garcia',
        '    - Alex',
        '  sex: U',
        '  is_living: true',
        '  birth_edtf: "1990-05-05"',
        '',
      ].join('\n'),
      'data/events.yaml': [
        '- id: evt_public_leak',
        '  title: Reunion Note',
        '  event_kind: point_event',
        '  edtf_date: "1910-06-01"',
        '  description: Later cataloged by Alex Garcia in 2020.',
        '  participants:',
        '    - person_id: per_sidney',
        '      role: principal',
        '',
      ].join('\n'),
      'data/media.yaml': [
        '- id: med_caption_leak',
        '  person_id: per_sidney',
        '  file: /media/letter.jpg',
        '  caption: Scanned by Alex Garcia for the archive.',
        '',
      ].join('\n'),
      'data/narratives.yaml': [
        '- id: nar_body_leak',
        '  slug: sidney-bio',
        '  kind: biography',
        '  title: Life of Sidney Jones',
        '  subject_person_id: per_sidney',
        '  body_md: |',
        '    Sidney Jones worked beside Zhang Wei. Family papers came from Alex Garcia.',
        '',
      ].join('\n'),
      'media/letter.jpg': 'scan-bytes',
    });

    const result = await runContextCommand({ repoDir, personId: 'per_sidney', audit: true });
    const scan = result.context.audit?.privacyScan;
    expect(scan).toBeDefined();
    expect(scan?.privacyFilterState).toBe('raw-pre-scrub');
    expect(scan?.ok).toBe(false);
    expect(scan?.livingPeopleChecked).toBe(2);
    expect(scan?.hitCount).toBe(5);

    const hitLocations = (scan?.hits ?? []).map((h) => h.location);
    expect(hitLocations).toEqual([
      'data/people.yaml:1 (per_sidney.summary)',
      'data/people.yaml:1 (per_sidney.research_notes)',
      'data/narratives.yaml:1 (nar_body_leak.body_md)',
      'data/events.yaml:1 (evt_public_leak.description)',
      'data/media.yaml:1 (med_caption_leak.caption)',
    ]);
    // Must NOT false-positive on deceased namesake "Zhang Wei" or subject "Sidney Jones"
    expect(scan?.hits.some((h) => h.matchedName.includes('Zhang Wei'))).toBe(false);
    expect(scan?.hits.some((h) => h.matchedName.includes('Sidney Jones'))).toBe(false);

    // Surrounding context records remain strictly scrubbed!
    expect(String(result.context.person['summary'])).not.toContain('Alex Garcia');
    expect(String(result.context.person['summary'])).toContain(REDACTED_RELATIVE_LABEL);
    expect(String(result.context.narratives[0]?.['body_md'])).not.toContain('Alex Garcia');
    expect(String(result.context.events[0]?.['description'])).not.toContain('Alex Garcia');
    expect(String(result.context.media[0]?.['caption'])).not.toContain('Alex Garcia');
  });

  it('runs scoped quote-aware style-audit with exact YAML line numbers and skips verbatim quotes', async () => {
    const repoDir = await makeTempArchive('kinloom-ctx-audit-style-');
    await writeArchiveFiles(repoDir, {
      'data/people.yaml': [
        '# People header line 1',
        '- id: per_other',
        '  slug: other-person',
        '  full_name: Other Person',
        '  is_living: false',
        '  birth_edtf: "1800"',
        '  death_edtf: "1870"',
        '  summary: Unrelated person born ca. 1800 in a primary source.',
        '',
        '- id: per_target',
        '  slug: mary-todd',
        '  full_name: Mary Todd',
        '  given_name: Mary',
        '  surname: Todd',
        '  sex: F',
        '  is_living: false',
        '  birth_edtf: "1818-12-13"',
        '  death_edtf: "1882-07-16"',
        '  summary: Born ca. 1818 according to a letter.',
        '  research_notes: |',
        '    Verify this primary source before publishing.',
        '',
      ].join('\n'),
      'data/narratives.yaml': [
        '# Narratives header',
        '- id: nar_mary',
        '  slug: mary-bio',
        '  kind: biography',
        '  title: Mary Todd',
        '  subject_person_id: per_target',
        '  body_md: |',
        "    The headstone reads 'Died Nov. 6 A.D. 1831.' in crisp lettering.",
        '    A secondary source repeats the date without verification.',
        '',
      ].join('\n'),
    });

    const result = await runContextCommand({ repoDir, personId: 'per_target', audit: true });
    const style = result.context.audit?.styleAudit;
    expect(style).toBeDefined();
    expect(style?.ok).toBe(false);

    // Must NOT include per_other's line 8 findings, and must NOT flag quoted 'Died Nov. 6 A.D. 1831.'
    expect(style?.findings.some((f) => f.line === 8 && f.file === 'data/people.yaml')).toBe(false);
    expect(style?.findings.some((f) => f.match.includes('A.D.'))).toBe(false);

    expect(
      style?.findings.map((f) => ({
        file: f.file,
        line: f.line,
        rule: f.rule,
        match: f.match,
      }))
    ).toEqual([
      {
        file: 'data/narratives.yaml',
        line: 9,
        rule: 'kinloom/genealogy-terminology',
        match: 'secondary source',
      },
      {
        file: 'data/people.yaml',
        line: 19,
        rule: 'kinloom/archival-dates',
        match: 'ca.',
      },
      {
        file: 'data/people.yaml',
        line: 21,
        rule: 'kinloom/genealogy-terminology',
        match: 'primary source',
      },
    ]);
  });

  it('supports end-to-end CLI invocation (Markdown, --json, --help) and runs fast on examples/demo', async () => {
    const repoDir = await makeTempArchive('kinloom-ctx-audit-cli-');
    await writeArchiveFiles(repoDir, {
      'data/people.yaml': [
        '- id: per_abraham_lincoln',
        '  slug: abraham-lincoln',
        '  full_name: Abraham Lincoln',
        '  given_name: Abraham',
        '  surname: Lincoln',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1809-02-12"',
        '  death_edtf: "1865-04-15"',
        '',
      ].join('\n'),
    });

    // --help discoverability
    const helpCap = createCaptureIo();
    const helpCode = await runCli(['context', '--help'], { io: helpCap.io, cwd: repoDir });
    expect(helpCode).toBe(EXIT_OK);
    expect(helpCap.stdout.join('\n')).toContain('--audit');

    // Markdown output
    const mdCap = createCaptureIo();
    const mdCode = await runCli(['context', 'per_abraham_lincoln', '--audit', '--repo', repoDir], {
      io: mdCap.io,
      cwd: repoDir,
    });
    expect(mdCode).toBe(EXIT_OK);
    const mdOut = mdCap.stdout.join('\n');
    expect(mdOut).toContain('# Profile Audit Bundle: Abraham Lincoln (`per_abraham_lincoln`)');
    expect(mdOut).toContain('Overall Audit Status: **PASS**');
    expect(mdOut).toContain('56 years, 2 months, 3 days (20516 days)');

    // JSON output
    const jsonCap = createCaptureIo();
    const jsonCode = await runCli(
      ['context', 'per_abraham_lincoln', '--audit', '--json', '--repo', repoDir],
      { io: jsonCap.io, cwd: repoDir }
    );
    expect(jsonCode).toBe(EXIT_OK);
    const parsed = JSON.parse(jsonCap.stdout.join('\n')) as { audit?: { ok?: boolean } };
    expect(parsed.audit?.ok).toBe(true);

    // Real examples/demo smoke & latency check (including pre-nominal other-household age guard)
    const demoDir = path.resolve(process.cwd(), 'examples/demo');
    const started = performance.now();
    const demoRes = await runContextCommand({
      repoDir: demoDir,
      personId: 'p_abraham_lincoln_1809',
      audit: true,
    });
    const elapsedMs = performance.now() - started;
    expect(demoRes.context.audit).toBeDefined();
    expect(demoRes.context.audit?.chronology.anomalies).toEqual([]);
    expect(demoRes.context.audit?.mediaResolution.ok).toBe(true);
    expect(demoRes.context.audit?.privacyScan.ok).toBe(true);
    expect(elapsedMs).toBeLessThan(500);
  });
});
