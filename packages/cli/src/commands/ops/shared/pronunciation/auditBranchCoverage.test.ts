import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { KinloomSiteConfig, Place, RawPerson } from '@kinloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { runPronounceAuditCommand } from './audit.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-pronounce-audit-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('runPronounceAuditCommand behavioral branch coverage', () => {
  it('validates missing repo directory and missing config file', () => {
    expect(() =>
      runPronounceAuditCommand({ repoDir: '/nonexistent/dir/kinloom', strict: false, json: false })
    ).toThrow(/Repository directory does not exist/);

    const empty = makeTempDir();
    expect(() => runPronounceAuditCommand({ repoDir: empty, strict: false, json: false })).toThrow(
      /Missing .*kinloom\.config\.yaml/
    );
  });

  it('audits preloaded people, places, variants, unsourced entries, partial/missing coverage, redundant overrides, and text/json output', () => {
    const dir = makeTempDir();
    const siteConfig = {
      site: {
        title: 'Test',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_GEDCOM',
        baseUrl: 'https://example.com',
      },
      privacy: {
        livingCutoffYears: 110,
        referenceYear: 2026,
        privateModeShowsBirthYear: true,
        privateModeShowsBirthDate: false,
        stripLivingPortraits: true,
        stripLivingResidenceSpans: true,
        markGedcomLivingConfidential: true,
      },
      pronunciations: {
        Alder: {
          phonetic: 'AWL-der',
          ipa: '/ˈɔːldər/',
          variants: [{ label: 'Dutch', phonetic: 'AHL-der', ipa: '/ˈɑːldər/' }],
        },
        Willem: {
          phonetic: 'VIL-em',
          source_label: 'Family oral history',
        },
        Drenthe: {
          phonetic: 'DREN-tuh',
          source_url: 'https://example.org/drenthe',
        },
      },
    } as unknown as KinloomSiteConfig;

    const people: RawPerson[] = [
      // Full coverage via lexicon + redundant explicit override
      {
        id: 'p-redundant',
        slug: 'willem-alder',
        given_name: 'Willem',
        surname: 'Alder',
        full_name: 'Willem Alder',
        birth_edtf: '1850',
        death_edtf: '1920',
        is_living: false,
        pronunciation: { phonetic: 'VIL-em AWL-der' },
      } as unknown as RawPerson,
      // Partial coverage (surname matches lexicon, given name missing)
      {
        id: 'p-partial',
        slug: 'hendrik-alder',
        given_name: 'Hendrik',
        surname: 'Alder',
        full_name: 'Hendrik Alder',
        birth_edtf: '1860',
        death_edtf: '1930',
        is_living: false,
      } as unknown as RawPerson,
      // Missing coverage + unknown surname + duplicate missing surname
      {
        id: 'p-miss-1',
        slug: 'jan-vries',
        given_name: 'Jan',
        surname: 'DeVries',
        full_name: 'Jan DeVries',
        birth_edtf: '1840',
        death_edtf: '1910',
        is_living: false,
      } as unknown as RawPerson,
      {
        id: 'p-miss-2',
        slug: 'pieter-vries',
        given_name: 'Pieter',
        surname: 'DeVries',
        full_name: 'Pieter DeVries',
        birth_edtf: '1845',
        death_edtf: '1915',
        is_living: false,
      } as unknown as RawPerson,
      {
        id: 'p-unknown',
        slug: 'mystery',
        given_name: 'Mystery',
        surname: 'Unknown',
        full_name: 'Mystery Unknown',
        birth_edtf: '1830',
        death_edtf: '1900',
        is_living: false,
      } as unknown as RawPerson,
      {
        id: 'p-blank',
        slug: 'blank',
        given_name: 'Blank',
        surname: '  ',
        full_name: 'Blank',
        birth_edtf: '1830',
        death_edtf: '1900',
        is_living: false,
      } as unknown as RawPerson,
      // Living person excluded
      {
        id: 'p-liv',
        slug: 'living',
        given_name: 'Living',
        surname: 'Alder',
        full_name: 'Living',
        is_living: true,
      } as unknown as RawPerson,
    ];

    const places: Place[] = [
      {
        id: 'pl-covered',
        slug: 'drenthe',
        name: 'Drenthe',
        full_name: 'Drenthe, Netherlands',
        place_type: 'state',
        parent_id: '',
        pronunciation: { phonetic: 'DREN-tuh', note: 'Local Dutch' },
      } as unknown as Place,
      {
        id: 'pl-missing',
        slug: 'zeeland',
        name: 'Groningen',
        full_name: 'Groningen, Netherlands',
        place_type: 'town',
        parent_id: '',
      } as unknown as Place,
    ];

    const textRes = runPronounceAuditCommand({
      repoDir: dir,
      strict: true,
      json: false,
      preloaded: { siteConfig, people, places },
    });
    expect(textRes.ok).toBe(false);
    expect(textRes.strictOk).toBe(false);
    expect(textRes.summary.living_people_excluded).toBe(1);
    expect(textRes.summary.placesCovered).toBe(1);
    expect(textRes.summary.placesMissing).toBe(1);
    expect(
      textRes.coverage_gaps.surnames.some((s) => s.surname === 'DeVries' && s.deceased_count === 2)
    ).toBe(true);
    expect(textRes.unsourced_entries.length).toBeGreaterThan(0);
    expect(textRes.rendered.length).toBeGreaterThan(20);

    const jsonRes = runPronounceAuditCommand({
      repoDir: dir,
      strict: false,
      json: true,
      preloaded: { siteConfig, people, places },
    });
    expect(jsonRes.ok).toBe(true);
    expect(JSON.parse(jsonRes.rendered).summary.deceased_people).toBe(6);
  });
});
