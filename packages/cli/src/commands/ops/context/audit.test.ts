import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../../cli.js';
import { CliValidationError, EXIT_OK } from '../../../errors.js';
import { REDACTED_RELATIVE_LABEL, runContextCommand } from '../context.js';
import { hashFileSha256, indexDirectorySha256 } from '../shared/mediaFiles.js';
import type { OpsIo } from '../telemetry.js';
import { runVerifyCommand, verifyMediaFilesOnDisk } from '../verify.js';
import {
  buildAuditLocations,
  checkNameHygiene,
  resolveAuditMediaPaths,
  runAuditLivingPrivacyScan,
  runScopedStyleAudit,
} from './audit.js';
import { buildChronologyAudit } from './auditChronology.js';
import { formatPersonContextAuditMarkdown, LARGE_SCAN_PREP_SCAN_TIP } from './auditFormatter.js';
import type { ArchiveYamlBlocks, ContextAuditBundle, PersonContextPayload } from './types.js';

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
        '    Record Group 24, NAID 123456, src_1950_census, and negative search notes stay exempt here.',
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
    expect(elapsedMs).toBeLessThan(2500);
  });

  it('appends the prep-scan tip under Section 2 only when resolved local media is large (>500KB) or has >=4 files', async () => {
    const smallRepo = await makeTempArchive('kinloom-ctx-audit-tip-small-');
    await writeArchiveFiles(smallRepo, {
      'data/people.yaml': [
        '- id: per_small_media',
        '  slug: small-media',
        '  full_name: Sidney Jones',
        '  given_name: Sidney',
        '  surname: Jones',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1820-01-01"',
        '  death_edtf: "1885-06-01"',
        '',
      ].join('\n'),
      'data/media.yaml': [
        '- id: med_small_1',
        '  person_id: per_small_media',
        '  file: /media/small.jpg',
        '',
      ].join('\n'),
      'media/small.jpg': 'small-image-bytes',
    });

    const smallRes = await runContextCommand({
      repoDir: smallRepo,
      personId: 'per_small_media',
      audit: true,
    });
    expect(smallRes.rendered).not.toContain(LARGE_SCAN_PREP_SCAN_TIP);

    const largeScanRepo = await makeTempArchive('kinloom-ctx-audit-tip-large-');
    await writeArchiveFiles(largeScanRepo, {
      'data/people.yaml': [
        '- id: per_large_scan',
        '  slug: large-scan',
        '  full_name: Clara Jones',
        '  given_name: Clara',
        '  surname: Jones',
        '  sex: F',
        '  is_living: false',
        '  birth_edtf: "1825-03-04"',
        '  death_edtf: "1892-09-10"',
        '',
      ].join('\n'),
      'data/media.yaml': [
        '- id: med_highres_census',
        '  person_id: per_large_scan',
        '  file: /media/census-1880-sheet.jpg',
        '',
      ].join('\n'),
      'media/census-1880-sheet.jpg': 'x'.repeat(500_001),
    });

    const largeRes = await runContextCommand({
      repoDir: largeScanRepo,
      personId: 'per_large_scan',
      audit: true,
    });
    expect(largeRes.rendered).toContain(LARGE_SCAN_PREP_SCAN_TIP);

    const manySmallRepo = await makeTempArchive('kinloom-ctx-audit-tip-many-');
    await writeArchiveFiles(manySmallRepo, {
      'data/people.yaml': [
        '- id: per_many_scans',
        '  slug: many-scans',
        '  full_name: Zhang Wei',
        '  given_name: Zhang',
        '  surname: Wei',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1830-05-01"',
        '  death_edtf: "1901-11-12"',
        '',
      ].join('\n'),
      'data/media.yaml': [
        '- id: med_scan_1',
        '  person_id: per_many_scans',
        '  file: /media/s1.jpg',
        '- id: med_scan_2',
        '  person_id: per_many_scans',
        '  file: /media/s2.jpg',
        '- id: med_scan_3',
        '  person_id: per_many_scans',
        '  file: /media/s3.jpg',
        '- id: med_scan_4',
        '  person_id: per_many_scans',
        '  file: /media/s4.jpg',
        '',
      ].join('\n'),
      'media/s1.jpg': 'a',
      'media/s2.jpg': 'b',
      'media/s3.jpg': 'c',
      'media/s4.jpg': 'd',
    });

    const manyRes = await runContextCommand({
      repoDir: manySmallRepo,
      personId: 'per_many_scans',
      audit: true,
    });
    expect(manyRes.rendered).toContain(LARGE_SCAN_PREP_SCAN_TIP);
  });

  it('covers audit.ts edge branches for media resolution, fallback locations, privacy scanning, and scoped style-audit', async () => {
    const repoDir = await makeTempArchive('kinloom-ctx-audit-edges-');
    await writeArchiveFiles(repoDir, {
      '.kinloom/style-audit.json': '{not valid json',
      'public/maps/town.png': 'map-bytes',
      'archive-media/empty-dup.jpg': '',
      'media/empty-dup.jpg': '',
    });

    // Media resolution edge cases: slash-only URL, public/-prefixed URL, duplicate empty files, missing file/id fields
    const mediaRes = resolveAuditMediaPaths({
      repoDir,
      personId: 'per_edge',
      targetPerson: { id: 'per_edge', portrait_url: '///?v=1' },
      personMedia: [
        { id: 'med_no_file' },
        { file: 'public/maps/town.png' },
        { id: 'med_empty_dup', file: 'empty-dup.jpg' },
      ],
    });
    expect(mediaRes.total).toBe(3);
    expect(mediaRes.existingCount).toBe(1);
    expect(mediaRes.missingCount).toBe(2);
    expect(mediaRes.items[0]).toEqual({
      kind: 'portrait',
      id: 'per_edge',
      url: '///?v=1',
      exists: false,
      resolvedPath: null,
      reason: 'file not found on disk',
    });
    expect(mediaRes.items[1]).toEqual({
      kind: 'media',
      id: '(unknown)',
      url: 'public/maps/town.png',
      exists: true,
      resolvedPath: path.join(repoDir, 'public', 'maps', 'town.png'),
      byteSize: Buffer.byteLength('map-bytes'),
    });
    expect(mediaRes.items[2]?.reason).toBe('file is empty (0 bytes)');

    // buildAuditLocations without rawTexts, missing record id, and unindexed id
    const blocksWithoutRaw: ArchiveYamlBlocks = {
      configText: null,
      peopleBlocks: ['- id: per_other\n  full_name: Other Person'],
      kinshipBlocks: [],
      eventBlocks: ['- id: evt_1\n  title: Event 1'],
      placeBlocks: ['- id: pl_1\n  name: Place 1'],
      sourceBlocks: ['- id: src_1\n  title: Source 1'],
      mediaBlocks: ['- id: med_1\n  file: /media/a.jpg'],
      narrativeBlocks: ['- id: nar_1\n  title: Narrative 1'],
    };
    const locs = buildAuditLocations({
      personId: 'per_missing',
      blocks: blocksWithoutRaw,
      events: [{ title: 'No ID' }, { id: 'evt_unindexed' }, { id: 'evt_1' }],
      places: [{ id: 'pl_1' }],
      sources: [{ id: 'src_1' }],
      media: [{ id: 'med_1' }],
      narratives: [{ id: 'nar_1' }],
    });
    expect(locs.person).toBeNull();
    expect(Object.keys(locs.events)).toEqual(['evt_1']);

    // runAuditLivingPrivacyScan: same-length living names, missing ids, non-string alt_names, living target skipped, living event skipped, long excerpt suffix
    const privacyBlocks: ArchiveYamlBlocks = {
      configText: null,
      peopleBlocks: [
        '- full_name: Nameless No Id',
        '- id: per_target_living\n  full_name: Target Living\n  is_living: true',
        '- id: per_dec_no_name\n  is_living: false\n  alt_names:\n    - "   "\n    - 99\n    - Deceased Alias',
        '- id: per_liv_a\n  full_name: Alex Garcia\n  is_living: true\n  alt_names:\n    - 42\n    - Alex M. Garcia',
        '- id: per_liv_b\n  full_name: Noah Rivera\n  is_living: true',
      ],
      kinshipBlocks: [],
      eventBlocks: [],
      placeBlocks: [],
      sourceBlocks: [],
      mediaBlocks: [],
      narrativeBlocks: [],
    };
    const emptyLocations = {
      person: null,
      events: {},
      places: {},
      sources: {},
      media: {},
      narratives: {},
    };
    const privScan = runAuditLivingPrivacyScan({
      personId: 'per_target_living',
      blocks: privacyBlocks,
      privacyState: {
        livingIds: new Set(['per_target_living', 'per_liv_a', 'per_liv_b']),
        livingAncestryPids: new Set(),
        livingNamePattern: null,
        privacy: {},
      },
      rawTargetPerson: {
        id: 'per_target_living',
        summary: `Alex Garcia and Noah Rivera visited Cedar Valley ${'with many trailing historical notes '.repeat(3)}`,
      },
      rawPersonEvents: [
        {
          id: 'evt_with_living',
          summary: 'Alex Garcia attended.',
          participants: [{ person_id: 'per_liv_a', role: 'guest' }],
        },
        {
          summary: 'Noah Rivera mentioned without event id.',
          participants: [{ person_id: 'per_dec_no_name', role: 'principal' }],
        },
      ],
      rawPersonMedia: [{ caption: 'Noah Rivera caption without media id.' }],
      rawPersonNarratives: [{ title: 'Alex Garcia title without narrative id.' }],
      locations: emptyLocations,
    });
    expect(privScan.ok).toBe(false);
    expect(privScan.livingPeopleChecked).toBe(2);
    expect(privScan.hitCount).toBe(5);
    expect(privScan.hits[0]?.excerpt.endsWith('...')).toBe(true);
    expect(privScan.hits.map((h) => h.location)).toEqual([
      'data/people.yaml:1 (per_target_living.summary)',
      'data/people.yaml:1 (per_target_living.summary)',
      'data/narratives.yaml:1 ((unknown).title)',
      'data/events.yaml:1 ((unknown).summary)',
      'data/media.yaml:1 ((unknown).caption)',
    ]);

    // runScopedStyleAudit: invalid config fallback, non-seq map block, malformed YAML block, non-string research_notes, error + warning sorting, living event skip
    const styleBlocks: ArchiveYamlBlocks = {
      configText: null,
      peopleBlocks: [
        '  id: per_map_person\n  summary: Check whitelist and primary source on the same line.\n  research_notes: "Review primary source note."',
      ],
      kinshipBlocks: [],
      eventBlocks: ['- id: evt_pub\n  summary: Check secondary source here.'],
      placeBlocks: [],
      sourceBlocks: [],
      mediaBlocks: ['- id: med_pub\n  caption: Review the manuscript scan.'],
      narrativeBlocks: ['- id: nar_pub\n  body_md: "Check ca. 1850."'],
    };
    const styleRes = runScopedStyleAudit({
      repoDir,
      personId: 'per_map_person',
      blocks: styleBlocks,
      locations: emptyLocations,
      rawPersonEvents: [
        { id: 'evt_living', participants: [{ person_id: 'per_liv_a' }] },
        { title: 'No ID event' },
        { id: 'evt_pub' },
      ],
      livingIds: new Set(['per_liv_a']),
      personMedia: [{ caption: 'No ID media' }, { id: 'med_pub' }],
      personNarratives: [{ title: 'No ID narrative' }, { id: 'nar_pub' }],
    });
    expect(styleRes.ok).toBe(false);
    expect(styleRes.counts.error).toBe(1);
    expect(styleRes.counts.warning).toBeGreaterThanOrEqual(5);

    // Missing person block and malformed / non-map / non-string research_notes blocks do not crash
    for (const [badPeopleBlocks, expectedOk] of [
      [[], true],
      [['- id: per_bad\n  research_notes: [unclosed'], false],
      [['- scalar_not_a_map'], true],
      [['- id: per_bad\n  research_notes: 12345'], true],
    ] as const) {
      const safeRes = runScopedStyleAudit({
        repoDir,
        personId: 'per_bad',
        blocks: {
          configText: null,
          peopleBlocks: [...badPeopleBlocks],
          kinshipBlocks: [],
          eventBlocks: [],
          placeBlocks: [],
          sourceBlocks: [],
          mediaBlocks: [],
          narrativeBlocks: [],
        },
        locations: emptyLocations,
        rawPersonEvents: [],
        livingIds: new Set(),
        personMedia: [],
        personNarratives: [],
      });
      expect(safeRes.ok).toBe(expectedOk);
      if (!expectedOk) {
        expect(safeRes.findings[0]?.rule).toBe('kinloom/yaml-parse-error');
      }
    }
  });

  it('covers auditChronology.ts edge branches (unknown dates, intervals, death duplicates, attribution guards, numeric ages)', () => {
    // 1. Unknown birth/death + invalid EDTF + unknown-birth event after death
    const missingDates = buildChronologyAudit({
      personId: 'per_nodates',
      targetPerson: { id: 'per_nodates', birth_edtf: 'not-a-date', death_edtf: '1890' },
      relativeIds: {
        parentIds: new Set(['per_living_parent', 'per_missing_parent']),
        spouseIds: new Set(),
        childIds: new Set(['per_missing_child', 'per_child_no_birth']),
        siblingIds: new Set(),
      },
      peopleById: new Map([
        ['per_child_no_birth', { id: 'per_child_no_birth', full_name: 'No Birth Child' }],
      ]),
      livingIds: new Set(['per_living_parent']),
      personEvents: [
        {
          id: 'evt_no_date',
          title: 'Undated',
          participants: [{ person_id: 'per_nodates', role: 'principal' }],
        },
        {
          id: 'evt_after_death_unknown_birth',
          title: '1895 Listing',
          edtf_date: '1895',
          participants: [{ person_id: 'per_nodates', role: 'principal' }],
        },
        {
          id: 'evt_before_death_unknown_birth',
          title: '1880 Listing',
          edtf_date: '1880',
          participants: [{ person_id: 'per_nodates', role: 'principal' }],
        },
      ],
      locations: {
        person: null,
        events: {},
        places: {},
        sources: {},
        media: {},
        narratives: {},
      },
    });
    expect(missingDates.lifespan.label).toBe('unknown (missing birth or death date)');
    expect(missingDates.eventAges.map((e) => e.label)).toEqual([
      'unknown (birth date unknown)',
      'after death (birth date unknown)',
    ]);

    // 2. Partial EDTF intervals: birth after death (interval), young/old parents with partial dates, father died >9m before interval birth, unknown parent sex
    const intervalReversed = buildChronologyAudit({
      personId: 'per_int_rev',
      targetPerson: { id: 'per_int_rev', birth_edtf: '1880', death_edtf: '1870', sex: 'U' },
      relativeIds: {
        parentIds: new Set(['per_par_young_int', 'per_par_old_int']),
        spouseIds: new Set(),
        childIds: new Set(['per_child_exact_rev']),
        siblingIds: new Set(),
      },
      peopleById: new Map([
        ['per_par_young_int', { id: 'per_par_young_int', sex: 'U', birth_edtf: '1870', death_edtf: '1875' }],
        ['per_par_old_int', { id: 'per_par_old_int', sex: 'M', birth_edtf: '1810', death_edtf: '1875' }],
        ['per_child_exact_rev', { id: 'per_child_exact_rev', birth_edtf: '1875-01-01' }],
      ]),
      livingIds: new Set(),
      personEvents: [],
      locations: { person: null, events: {}, places: {}, sources: {}, media: {}, narratives: {} },
    });
    expect(intervalReversed.lifespan.label).toBe('invalid (birth after death)');
    expect(intervalReversed.anomalies.some((a) => a.kind === 'birth-after-death')).toBe(true);
    expect(
      intervalReversed.anomalies.some(
        (a) => a.kind === 'parent-age-at-birth' && a.message.includes('Parent per_par_young_int')
      )
    ).toBe(true);
    expect(
      intervalReversed.anomalies.some((a) => a.kind === 'parent-age-at-birth' && a.message.includes('> 55'))
    ).toBe(true);
    expect(
      intervalReversed.anomalies.some(
        (a) => a.kind === 'birth-after-parent-death' && a.message.includes('more than 9 months')
      )
    ).toBe(true);

    // 3. Partial valid lifespan (singular 1 year), exact reversed parent age, pre-birth family context_span warning, duplicate conflicting death events, direct numeric + participant string ages, attribution guards
    const richChrono = buildChronologyAudit({
      personId: 'per_sid',
      targetPerson: {
        id: 'per_sid',
        full_name: 'Sidney "Sid" Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: ['Sid Jones'],
        sex: 'M',
        birth_edtf: '1850',
        death_edtf: '1851',
      },
      relativeIds: {
        parentIds: new Set(['per_exact_after_parent']),
        spouseIds: new Set(),
        childIds: new Set(),
        siblingIds: new Set(),
      },
      peopleById: new Map([
        [
          'per_exact_after_parent',
          { id: 'per_exact_after_parent', full_name: 'Later Parent', sex: 'M', birth_edtf: '1855-01-01' },
        ],
      ]),
      livingIds: new Set(),
      personEvents: [
        {
          id: 'evt_prebirth_ctx',
          title: 'Ancestral Background',
          scope: 'family',
          event_kind: 'context_span',
          edtf_date: '1845',
          participants: [{ person_id: 'per_sid', role: 'principal' }],
        },
        {
          id: 'evt_death_1',
          title: 'Death of Sidney',
          event_kind: 'death',
          edtf_date: '1851-03-01',
          participants: [{ person_id: 'per_sid', role: 'death_subject' }],
        },
        {
          id: 'evt_death_2',
          title: 'Alternate Death of Sidney',
          event_kind: 'death',
          edtf_date: '1851-04-01',
          participants: [{ person_id: 'per_sid', role: 'death_subject' }],
        },
        {
          id: 'evt_same_day_b',
          title: 'Same Day B',
          edtf_date: '1850-06-01',
          age: 12,
          participants: [{ person_id: 'per_sid', role: 'principal', age: '14' }],
        },
        {
          id: 'evt_same_day_a',
          title: 'Same Day A',
          edtf_date: '1850-06-01',
          summary:
            "Lived here for 20 years; aged 150 invalid; 7-year-old Sid's wagon; 8-year-old daughter; son of Sid, aged 9; Sid's horse, aged 10; Sid walked many miles across the valley, aged 11; Sid M. farmed, aged 12; Sidney, son of Thomas, aged 15; 16-year-old wife; 17-year-old Sidney.",
          participants: [
            { person_id: 'per_other', role: 'head' },
            { person_id: 'per_sid', role: 'household' },
          ],
        },
      ],
      locations: {
        person: { file: 'data/people.yaml', line: 1, endLine: 5 },
        events: {},
        places: {},
        sources: {},
        media: {},
        narratives: {},
      },
    });
    expect(richChrono.lifespan.label).toBe('about 1 year');
    expect(
      richChrono.anomalies.some((a) => a.kind === 'event-before-birth' && a.severity === 'warning')
    ).toBe(true);
    expect(
      richChrono.anomalies.some(
        (a) =>
          a.kind === 'duplicate-vital-event' && a.recordId === 'per_sid' && a.message.includes('evt_death_2')
      )
    ).toBe(true);
    expect(
      richChrono.anomalies.some((a) => a.kind === 'conflicting-vital-date' && a.recordId === 'evt_death_2')
    ).toBe(true);
    expect(
      richChrono.anomalies.some(
        (a) =>
          a.kind === 'stated-age-drift' &&
          a.recordId === 'evt_same_day_b' &&
          a.message.includes('states age 12')
      )
    ).toBe(true);
    expect(
      richChrono.anomalies.some(
        (a) =>
          a.kind === 'stated-age-drift' &&
          a.recordId === 'evt_same_day_b' &&
          a.message.includes('states age 14')
      )
    ).toBe(true);
    expect(
      richChrono.anomalies.some(
        (a) =>
          a.kind === 'stated-age-drift' &&
          a.recordId === 'evt_same_day_a' &&
          a.message.includes('states age 17')
      )
    ).toBe(true);
    expect(richChrono.eventAges.slice(1, 3).map((e) => e.eventId)).toEqual([
      'evt_same_day_a',
      'evt_same_day_b',
    ]);

    // 4. Primary-subject household attribution guards, exact reversed parent age, father death + 9m1d, invalid string ages, empty titles, nameless target
    const primaryGuards = buildChronologyAudit({
      personId: 'per_exact_sub',
      targetPerson: {
        id: 'per_exact_sub',
        full_name: 'Sidney "Jones" Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        sex: 'M',
        birth_edtf: '1850-06-15',
        death_edtf: '1910-01-10',
      },
      relativeIds: {
        parentIds: new Set(['per_after_birth_par', 'per_9m1d_dad', 'per_no_birth_par']),
        spouseIds: new Set(),
        childIds: new Set(),
        siblingIds: new Set(),
      },
      peopleById: new Map([
        ['per_after_birth_par', { id: 'per_after_birth_par', sex: 'M', birth_edtf: '1855-08-01' }],
        [
          'per_9m1d_dad',
          { id: 'per_9m1d_dad', sex: 'M', birth_edtf: '1820-01-01', death_edtf: '1849-09-14' },
        ],
        ['per_no_birth_par', { id: 'per_no_birth_par', sex: 'F' }],
      ]),
      livingIds: new Set(),
      personEvents: [
        {
          id: 'evt_primary_guards',
          title: '',
          edtf_date: '1890-06-15',
          age: 'bad-age',
          summary:
            'Lived in Cedar Valley for 20 years; 18-year-old wife; 49-year-old Sidney; Sidney, son of Thomas, aged 52; with Clara Vance, aged 30.',
          participants: [{ person_id: 'per_exact_sub', role: 'principal', age: '200' }],
        },
        {
          id: 'evt_pre_untitled',
          title: '',
          edtf_date: '1848-01-01',
          participants: [{ person_id: 'per_exact_sub', role: 'principal' }],
        },
        {
          id: 'evt_post_untitled',
          title: '',
          edtf_date: '1920-01-01',
          participants: [{ person_id: 'per_exact_sub', role: 'principal' }],
        },
        {
          id: 'evt_compat_birth_a',
          title: 'Birth A',
          event_kind: 'birth',
          edtf_date: '1850',
          participants: [{ person_id: 'per_exact_sub', role: 'birth_subject' }],
        },
        {
          id: 'evt_compat_birth_b',
          title: 'Birth B',
          event_kind: 'birth',
          edtf_date: '1850-06-15',
          participants: [{ person_id: 'per_exact_sub', role: 'birth_subject' }],
        },
      ],
      locations: { person: null, events: {}, places: {}, sources: {}, media: {}, narratives: {} },
    });
    expect(
      primaryGuards.anomalies.some((a) => a.kind === 'parent-age-at-birth' && a.message.includes('-5y 1m'))
    ).toBe(true);
    expect(
      primaryGuards.anomalies.some(
        (a) => a.kind === 'birth-after-parent-death' && a.message.includes('0y 9m 1d')
      )
    ).toBe(true);
    expect(
      primaryGuards.anomalies.some(
        (a) => a.kind === 'stated-age-drift' && a.message.includes('states age 49')
      )
    ).toBe(true);
    expect(
      primaryGuards.anomalies.some(
        (a) => a.kind === 'stated-age-drift' && a.message.includes('states age 52')
      )
    ).toBe(true);
    expect(
      primaryGuards.anomalies.some(
        (a) => a.kind === 'stated-age-drift' && a.message.includes('states age 20')
      )
    ).toBe(false);
    expect(
      primaryGuards.anomalies.some(
        (a) => a.kind === 'stated-age-drift' && a.message.includes('states age 18')
      )
    ).toBe(false);

    const nameless = buildChronologyAudit({
      personId: 'per_nameless',
      targetPerson: { id: 'per_nameless', birth_edtf: '1850', death_edtf: '1900' },
      relativeIds: { parentIds: new Set(), spouseIds: new Set(), childIds: new Set(), siblingIds: new Set() },
      peopleById: new Map(),
      livingIds: new Set(),
      personEvents: [
        {
          id: 'evt_nonprimary_nameless',
          title: 'Household',
          edtf_date: '1890',
          summary: 'Unnamed resident, aged 70.',
          participants: 'not-an-array',
        },
      ],
      locations: { person: null, events: {}, places: {}, sources: {}, media: {}, narratives: {} },
    });
    expect(nameless.anomalies).toEqual([]);
  });

  it('formats audit Markdown across optional/missing locations, xrefs, hygiene issues, anomalies, style findings, and empty narrative bodies', () => {
    const ctx: PersonContextPayload = {
      repoDir: '/tmp/example-archive',
      person: { id: 'per_fmt', slug: 'fmt-person', full_name: 'Sidney Jr.', surname: 'Jr.' },
      relatives: {
        parents: [{ id: 'per_par', full_name: 'Thomas Jones', lifespan: '1780 - 1850', gedcom_xref: '@I1@' }],
        spouses: [],
        children: [],
      },
      kinship: [],
      pronunciation: null,
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [{ id: 'nar_empty', title: 'Stub Narrative', slug: 'stub', subject_person_id: 'per_fmt' }],
      ancestry: null,
      relativeRecordImages: [],
      relativeArchiveMedia: [],
    };
    const audit: ContextAuditBundle = {
      ok: false,
      locations: {
        person: null,
        events: {},
        places: {},
        sources: {},
        media: {},
        narratives: { nar_empty: { file: 'data/narratives.yaml', line: 5, endLine: 5 } },
      },
      nameHygiene: checkNameHygiene({ surname: 'Jr.' }),
      mediaResolution: {
        ok: false,
        total: 2,
        existingCount: 1,
        missingCount: 1,
        items: [
          { kind: 'portrait', id: 'per_fmt', url: '/a.jpg', exists: true, resolvedPath: '/tmp/a.jpg' },
          { kind: 'media', id: 'med_x', url: '/b.jpg', exists: false, resolvedPath: null },
        ],
      },
      chronology: {
        ok: false,
        lifespan: {
          birthEdtf: null,
          deathEdtf: null,
          exact: false,
          years: null,
          months: null,
          days: null,
          totalDays: null,
          label: 'unknown',
        },
        eventAges: [
          {
            eventId: 'evt_noline',
            title: 'No Line Event',
            eventKind: 'point_event',
            edtfDate: '1850',
            line: null,
            exact: false,
            beforeBirth: false,
            afterDeath: false,
            years: null,
            months: null,
            days: null,
            label: 'unknown',
          },
        ],
        anomalies: [
          { kind: 'birth-after-death', severity: 'error', file: 'data/people.yaml', message: 'File only.' },
          { kind: 'stated-age-drift', severity: 'warning', message: 'No file or line.' },
        ],
      },
      privacyScan: {
        ok: true,
        privacyFilterState: 'raw-pre-scrub',
        livingPeopleChecked: 0,
        hitCount: 0,
        hits: [],
      },
      styleAudit: {
        ok: false,
        counts: { error: 1, warning: 0, total: 1 },
        findings: [
          {
            rule: 'kinloom/yaml-parse-error',
            severity: 'error',
            file: 'data/people.yaml',
            line: 1,
            match: 'bad',
            message: 'Parse error without column or fieldPath.',
          },
        ],
      },
    };

    const md = formatPersonContextAuditMarkdown(ctx, audit);
    expect(md).toContain('(location unavailable)');
    expect(md).toContain('[xref: `@I1@`]');
    expect(md).toContain('[suffix-as-surname]');
    expect(md).toContain('OK (0 bytes)');
    expect(md).toContain('MISSING (not found)');
    expect(md).toContain('`data/people.yaml`: File only.');
    expect(md).toContain('(stated-age-drift): No file or line.');
    expect(md).toContain('`data/people.yaml:1` `kinloom/yaml-parse-error`');
    expect(md).toContain('`data/narratives.yaml:5`');
    expect(md).not.toContain(LARGE_SCAN_PREP_SCAN_TIP);
  });

  it('validates context command boundary inputs and resolves explicit pronunciation overrides', async () => {
    const emptyDir = await makeTempArchive('kinloom-ctx-validate-');
    await expect(runContextCommand({ repoDir: emptyDir, personId: '   ' })).rejects.toThrow(
      CliValidationError
    );
    await expect(runContextCommand({ repoDir: emptyDir, personId: '../escape' })).rejects.toThrow(
      CliValidationError
    );
    await expect(runContextCommand({ repoDir: emptyDir, personId: 'per_valid' })).rejects.toThrow(
      CliValidationError
    );

    await writeArchiveFiles(emptyDir, {
      'data/people.yaml': [
        '- full_name: Missing ID Record',
        '- id: per_pron',
        '  slug: pron-person',
        '  full_name: Sidney Jones',
        '  given_name: Sidney',
        '  surname: Jones',
        '  sex: M',
        '  is_living: false',
        '  birth_edtf: "1820-01-01"',
        '  death_edtf: "1880-01-01"',
        '  pronunciation:',
        '    phonetic: SID-nee JOHNZ',
        '    ipa: /ˈsɪdni dʒoʊnz/',
        '',
      ].join('\n'),
      'data/media.yaml': ['- person_id: per_pron\n  file: /media/no-id.jpg\n'].join('\n'),
    });

    await expect(runContextCommand({ repoDir: emptyDir, personId: 'per_unknown' })).rejects.toThrow(
      CliValidationError
    );

    const okRes = await runContextCommand({ repoDir: emptyDir, personId: 'per_pron', audit: true });
    expect(okRes.context.pronunciation?.phonetic).toBe('SID-nee JOHNZ');
    expect(okRes.context.audit?.locations.person?.line).toBe(2);
  });

  it('detects exact SHA-256 duplicate media in context --audit and verify without false-flagging same-path portraits', async () => {
    const repoDir = await makeTempArchive('kinloom-sha256-dup-');
    const sharedBytes = Buffer.from('synthetic-archival-census-scan-bytes-1880');
    const uniqueBytes = Buffer.from('synthetic-unique-portrait-bytes-arthur');
    const portraitDupBytes = Buffer.from('synthetic-duplicate-portrait-copy-bytes');
    const expectedSharedHash = createHash('sha256').update(sharedBytes).digest('hex');
    const expectedPortraitDupHash = createHash('sha256').update(portraitDupBytes).digest('hex');

    await writeArchiveFiles(repoDir, {
      'kinloom.config.yaml': [
        'schemaVersion: 1',
        'site:',
        '  title: Alder Archive',
        '  familyName: Alder',
        '  gedcomSourceName: ALDER',
        '  footerCredit: Alder Archive',
        'privacy:',
        '  referenceYear: 2026',
        '  livingCutoffYears: 100',
        '',
      ].join('\n'),
      'data/people.yaml': [
        '- id: per_arthur_alder',
        '  slug: arthur-alder',
        '  full_name: Arthur Alder',
        '  given_name: Arthur',
        '  surname: Alder',
        '  sex: M',
        '  is_living: false',
        '  lineage_group: direct',
        '  birth_edtf: "1840"',
        '  death_edtf: "1910"',
        '  portrait_url: /media/arthur-portrait.jpg',
        '- id: per_clara_mercer',
        '  slug: clara-mercer',
        '  full_name: Clara Mercer',
        '  given_name: Clara',
        '  surname: Mercer',
        '  sex: F',
        '  is_living: false',
        '  lineage_group: direct',
        '  birth_edtf: "1845"',
        '  death_edtf: "1918"',
        '  portrait_url: /media/clara-portrait-copy.jpg',
        '',
      ].join('\n'),
      'data/places.yaml': '[]\n',
      'data/events.yaml': '[]\n',
      'data/kinship.yaml': '[]\n',
      'data/sources.yaml': '[]\n',
      'data/narratives.yaml': '[]\n',
      'data/media.yaml': [
        '- id: med_arthur_portrait',
        '  kind: portrait',
        '  person_id: per_arthur_alder',
        '  file: /media/arthur-portrait.jpg',
        '  caption: Arthur Alder portrait',
        '- id: med_arthur_scan',
        '  kind: document_scan',
        '  person_id: per_arthur_alder',
        '  file: /media/arthur-1880-census.jpg',
        '  caption: Arthur Alder 1880 census scan',
        '- id: med_clara_scan_dup',
        '  kind: document_scan',
        '  person_id: per_clara_mercer',
        '  file: /media/clara-1880-census-copy.jpg',
        '  caption: Duplicate 1880 census scan',
        '- id: med_clara_portrait_orig',
        '  kind: portrait',
        '  person_id: per_clara_mercer',
        '  file: /media/clara-portrait-orig.jpg',
        '  caption: Clara Mercer original portrait',
        '- id: med_missing_file',
        '  kind: document_scan',
        '  person_id: per_clara_mercer',
        '  file: /media/missing-scan.jpg',
        '  caption: Missing file',
        '',
      ].join('\n'),
    });

    await mkdir(path.join(repoDir, 'media', 'sub'), { recursive: true });
    await writeFile(path.join(repoDir, 'media', 'arthur-portrait.jpg'), uniqueBytes);
    await writeFile(path.join(repoDir, 'media', 'arthur-1880-census.jpg'), sharedBytes);
    await writeFile(path.join(repoDir, 'media', 'clara-1880-census-copy.jpg'), sharedBytes);
    await writeFile(path.join(repoDir, 'media', 'clara-portrait-orig.jpg'), portraitDupBytes);
    await writeFile(path.join(repoDir, 'media', 'clara-portrait-copy.jpg'), portraitDupBytes);

    // Confirm shared hashing cache & recursive directory indexer
    const cache = new Map<string, string>();
    const indexed = indexDirectorySha256(path.join(repoDir, 'media'), cache);
    expect(indexed.get(expectedSharedHash)?.length).toBe(2);
    expect(hashFileSha256(path.join(repoDir, 'media', 'arthur-1880-census.jpg'), cache)).toBe(
      expectedSharedHash
    );

    // Arthur: portrait shares same path with med_arthur_portrait (NOT a duplicate),
    // while med_arthur_scan shares SHA-256 with med_clara_scan_dup (IS a duplicate).
    const arthurAudit = await runContextCommand({
      repoDir,
      personId: 'per_arthur_alder',
      audit: true,
    });
    const arthurMedia = arthurAudit.context.audit?.mediaResolution;
    expect(arthurMedia?.ok).toBe(true);
    expect(arthurMedia?.duplicateMediaWarnings).toHaveLength(1);
    expect(arthurMedia?.duplicateMediaWarnings?.[0]).toMatchObject({
      kind: 'duplicate_sha256',
      code: 'duplicate_media',
      mediaId: 'med_arthur_scan',
      url: '/media/arthur-1880-census.jpg',
      sha256: expectedSharedHash,
      byteSize: sharedBytes.byteLength,
      matchingMediaIds: ['med_clara_scan_dup'],
      matchingFiles: ['/media/clara-1880-census-copy.jpg'],
    });
    expect(arthurAudit.rendered).toContain('1 duplicate SHA-256 warning(s)');
    expect(arthurAudit.rendered).toContain('[WARN] (duplicate_media/duplicate_sha256)');

    // Clara: portrait_url points to a DIFFERENT file on disk whose SHA-256 matches med_clara_portrait_orig
    const claraAudit = await runContextCommand({
      repoDir,
      personId: 'per_clara_mercer',
      audit: true,
      json: true,
    });
    const claraWarnings = claraAudit.context.audit?.mediaResolution.duplicateMediaWarnings ?? [];
    expect(
      claraWarnings.some((w) => w.mediaId === 'per_clara_mercer' && w.sha256 === expectedPortraitDupHash)
    ).toBe(true);
    expect(
      claraWarnings.some((w) => w.mediaId === 'med_clara_scan_dup' && w.sha256 === expectedSharedHash)
    ).toBe(true);

    // Verify command checks exact SHA-256 binary duplicates across distinct files on disk
    const mediaCheck = verifyMediaFilesOnDisk(repoDir, [
      {
        id: 'med_arthur_portrait',
        kind: 'portrait',
        person_id: 'per_arthur_alder',
        file: '/media/arthur-portrait.jpg',
        caption: 'Arthur portrait',
      },
      {
        id: 'med_arthur_scan',
        kind: 'document_scan',
        person_id: 'per_arthur_alder',
        file: '/media/arthur-1880-census.jpg',
        caption: 'Arthur scan',
      },
      {
        id: 'med_clara_scan_dup',
        kind: 'document_scan',
        person_id: 'per_clara_mercer',
        file: '/media/clara-1880-census-copy.jpg',
        caption: 'Clara scan dup',
      },
    ]);
    expect(mediaCheck.ok).toBe(true);
    expect(mediaCheck.duplicateHashes).toEqual([
      {
        sha256: expectedSharedHash,
        byteSize: sharedBytes.byteLength,
        files: ['/media/arthur-1880-census.jpg', '/media/clara-1880-census-copy.jpg'],
        mediaIds: ['med_arthur_scan', 'med_clara_scan_dup'],
      },
    ]);

    // Remove the missing media item so runVerifyCommand passes while emitting the duplicate-sha256 warning
    await writeArchiveFiles(repoDir, {
      'data/media.yaml': [
        '- id: med_arthur_scan',
        '  kind: document_scan',
        '  person_id: per_arthur_alder',
        '  file: /media/arthur-1880-census.jpg',
        '  caption: Arthur Alder 1880 census scan',
        '- id: med_clara_scan_dup',
        '  kind: document_scan',
        '  person_id: per_clara_mercer',
        '  file: /media/clara-1880-census-copy.jpg',
        '  caption: Duplicate 1880 census scan',
        '',
      ].join('\n'),
    });
    const verifyRes = await runVerifyCommand({ repoDir, plugins: [] });
    expect(verifyRes.ok).toBe(true);
    expect(verifyRes.checks.media.duplicateHashes).toHaveLength(1);
    expect(verifyRes.warnings.some((w) => w.startsWith('[duplicate-sha256]'))).toBe(true);
    expect(verifyRes.rendered).toContain('dupHashes=1');
  });
});
