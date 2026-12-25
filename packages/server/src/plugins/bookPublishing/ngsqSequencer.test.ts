import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type ArchiveBundle,
  type ArchiveEvent,
  BookLedgerEditionMismatchError,
  type KinloomSiteConfig,
  type KinshipEdge,
  type Narrative,
  type Person,
  parseBookLedgerV2,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { runTypstBoundedSync } from '../../testing/typstTestRunner.js';
import { compileBookIr } from './bookIrCompiler.js';
import { emitEpubFromBookIr } from './epubFromIr.js';
import { analyzeRenderedPdfLayout, parsePdftotextBboxLayout } from './layoutLinter.js';
import {
  buildModernFamilyQuickFinder,
  finalizeBookLedgerWithVolumes,
  formatRegisterRangeLabel,
  packSectionsIntoBalancedVolumes,
  sequenceNgsqBook,
} from './ngsqSequencer.js';
import { emitTypstVolumeFromIr } from './typstEmitter.js';

function makeSyntheticPerson(params: {
  readonly id: string;
  readonly given: string;
  readonly surname: string;
  readonly birthYear: number | null;
  readonly deathYear?: number | null | undefined;
  readonly isLiving?: boolean | undefined;
  readonly branch?: string | undefined;
  readonly lineageGroup?: string | undefined;
  readonly sex?: 'M' | 'F' | 'U' | undefined;
}): Person {
  const fullName = `${params.given} ${params.surname}`.trim();
  const isLiving = params.isLiving ?? false;
  return {
    id: params.id,
    slug: params.id,
    full_name: fullName,
    given_name: params.given,
    surname: params.surname,
    alt_names: [],
    sex: params.sex ?? 'U',
    is_living: isLiving,
    lineage_group: params.lineageGroup ?? params.branch ?? 'alder',
    ...(params.branch ? { branch: params.branch } : {}),
    birth_edtf: params.birthYear !== null ? `${params.birthYear}` : '',
    death_edtf: !isLiving && params.deathYear ? `${params.deathYear}` : '',
    birth_year: params.birthYear,
    death_year: !isLiving && params.deathYear ? params.deathYear : null,
    portrait_url: null,
    thumb_url: null,
    primary_place_id: 'pl-millbrook',
    event_count: 1,
    media_count: 0,
  };
}

function makeNarrative(personId: string, fullName: string, bodyText: string): Narrative {
  return {
    id: `nar-${personId}`,
    slug: `nar-${personId}`,
    title: `Life of ${fullName}`,
    summary: `Biographical sketch of ${fullName}.`,
    body_md: bodyText,
    subject_person_id: personId,
    person_ids: [personId],
    event_ids: [],
    place_ids: ['pl-millbrook'],
    media_ids: [],
    source_ids: ['src-vital-1920'],
    tags: [],
  } as unknown as Narrative;
}

function makeHourglassSyntheticFixture(): {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
} {
  // Strictly synthetic families: Alder, Oakwood, Garland, Mercer, Harlow
  const people: Person[] = [
    // Ancestral Track A (Alder paternal ancestors)
    makeSyntheticPerson({
      id: 'p-alder-g1',
      given: 'Thomas',
      surname: 'Alder',
      birthYear: 1860,
      deathYear: 1934,
      branch: 'alder',
      sex: 'M',
    }),
    makeSyntheticPerson({
      id: 'p-alder-g1-sp',
      given: 'Hannah',
      surname: 'Garland',
      birthYear: 1864,
      deathYear: 1941,
      branch: 'alder',
      sex: 'F',
    }),
    makeSyntheticPerson({
      id: 'p-alder-g2',
      given: 'Henry',
      surname: 'Alder',
      birthYear: 1891,
      deathYear: 1966,
      branch: 'alder',
      sex: 'M',
    }),
    makeSyntheticPerson({
      id: 'p-alder-g2-sp',
      given: 'Martha',
      surname: 'Harlow',
      birthYear: 1894,
      deathYear: 1972,
      branch: 'alder',
      sex: 'F',
    }),

    // Ancestral Track B (Oakwood maternal ancestors)
    makeSyntheticPerson({
      id: 'p-oak-g1',
      given: 'Samuel',
      surname: 'Oakwood',
      birthYear: 1862,
      deathYear: 1938,
      branch: 'oakwood',
      sex: 'M',
    }),
    makeSyntheticPerson({
      id: 'p-oak-g1-sp',
      given: 'Lydia',
      surname: 'Mercer',
      birthYear: 1866,
      deathYear: 1944,
      branch: 'oakwood',
      sex: 'F',
    }),
    makeSyntheticPerson({
      id: 'p-oak-g2',
      given: 'Walter',
      surname: 'Oakwood',
      birthYear: 1895,
      deathYear: 1970,
      branch: 'oakwood',
      sex: 'M',
    }),
    makeSyntheticPerson({
      id: 'p-oak-g2-sp',
      given: 'Ruth',
      surname: 'Garland',
      birthYear: 1898,
      deathYear: 1981,
      branch: 'oakwood',
      sex: 'F',
    }),

    // Focal Anchor Couple (#1 Arthur Alder & #1a Clara Oakwood)
    makeSyntheticPerson({
      id: 'p-anchor-1',
      given: 'Arthur',
      surname: 'Alder',
      birthYear: 1922,
      deathYear: 2004,
      branch: 'alder',
      lineageGroup: 'pivot_ancestor',
      sex: 'M',
    }),
    makeSyntheticPerson({
      id: 'p-anchor-1a',
      given: 'Clara',
      surname: 'Oakwood',
      birthYear: 1925,
      deathYear: 2010,
      branch: 'oakwood',
      lineageGroup: 'pivot_ancestor',
      sex: 'F',
    }),

    // Generation 2 of Descendant Series:
    // #2 Living child with deceased married-in spouse (#2a inline partner dossier!)
    makeSyntheticPerson({
      id: 'p-desc-2-living',
      given: 'Evelyn',
      surname: 'Alder',
      birthYear: 1951,
      isLiving: true,
      branch: 'alder',
      sex: 'F',
    }),
    makeSyntheticPerson({
      id: 'p-desc-2a-deceased',
      given: 'Kenneth',
      surname: 'Mercer',
      birthYear: 1949,
      deathYear: 2018,
      isLiving: false,
      branch: 'mercer',
      sex: 'M',
    }),
    // #3 Living child with living married-in spouse (living_spouse_listed!) + living children
    makeSyntheticPerson({
      id: 'p-desc-3-living',
      given: 'Daniel',
      surname: 'Alder',
      birthYear: 1954,
      isLiving: true,
      branch: 'alder',
      sex: 'M',
    }),
    makeSyntheticPerson({
      id: 'p-desc-3a-living-spouse',
      given: 'Miriam',
      surname: 'Harlow',
      birthYear: 1956,
      isLiving: true,
      branch: 'harlow',
      sex: 'F',
    }),
    // #4 Living childless married child (tests childless death completion in 2086!)
    makeSyntheticPerson({
      id: 'p-desc-4-living-childless',
      given: 'Philip',
      surname: 'Alder',
      birthYear: 1958,
      isLiving: true,
      branch: 'alder',
      sex: 'M',
    }),
    makeSyntheticPerson({
      id: 'p-desc-4a-living-spouse',
      given: 'Beatrice',
      surname: 'Garland',
      birthYear: 1959,
      isLiving: true,
      branch: 'garland',
      sex: 'F',
    }),

    // Generation 3 of Descendant Series:
    // Living married child of #2 (gets own compact living unit #5 so multiple living units share a spread!)
    makeSyntheticPerson({
      id: 'p-gc-5-living',
      given: 'Nora',
      surname: 'Mercer',
      birthYear: 1978,
      isLiving: true,
      branch: 'mercer',
      sex: 'F',
    }),
    makeSyntheticPerson({
      id: 'p-gc-5a-living-spouse',
      given: 'Owen',
      surname: 'Harlow',
      birthYear: 1977,
      isLiving: true,
      branch: 'harlow',
      sex: 'M',
    }),
    // Living unmarried childless grandchild under #3 (living_child_listed!)
    makeSyntheticPerson({
      id: 'p-gc-unmarried-living',
      given: 'Lucas',
      surname: 'Alder',
      birthYear: 1986,
      isLiving: true,
      branch: 'alder',
      sex: 'M',
    }),

    // Unplaced deceased record -> #U-1
    makeSyntheticPerson({
      id: 'p-unplaced-1',
      given: 'Gideon',
      surname: 'Harlow',
      birthYear: 1842,
      deathYear: 1901,
      branch: 'unplaced',
      sex: 'M',
    }),
  ];

  const kinship: KinshipEdge[] = [
    // Alder ancestors
    { from: 'p-alder-g1', to: 'p-alder-g1-sp', relation: 'spouse' },
    { from: 'p-alder-g1', to: 'p-alder-g2', relation: 'parent' },
    { from: 'p-alder-g1-sp', to: 'p-alder-g2', relation: 'parent' },
    { from: 'p-alder-g2', to: 'p-alder-g2-sp', relation: 'spouse' },
    { from: 'p-alder-g2', to: 'p-anchor-1', relation: 'parent' },
    { from: 'p-alder-g2-sp', to: 'p-anchor-1', relation: 'parent' },
    // Oakwood ancestors
    { from: 'p-oak-g1', to: 'p-oak-g1-sp', relation: 'spouse' },
    { from: 'p-oak-g1', to: 'p-oak-g2', relation: 'parent' },
    { from: 'p-oak-g1-sp', to: 'p-oak-g2', relation: 'parent' },
    { from: 'p-oak-g2', to: 'p-oak-g2-sp', relation: 'spouse' },
    { from: 'p-oak-g2', to: 'p-anchor-1a', relation: 'parent' },
    { from: 'p-oak-g2-sp', to: 'p-anchor-1a', relation: 'parent' },
    // Focal Anchor Couple & descendants
    { from: 'p-anchor-1', to: 'p-anchor-1a', relation: 'spouse' },
    { from: 'p-anchor-1', to: 'p-desc-2-living', relation: 'parent' },
    { from: 'p-anchor-1a', to: 'p-desc-2-living', relation: 'parent' },
    { from: 'p-anchor-1', to: 'p-desc-3-living', relation: 'parent' },
    { from: 'p-anchor-1a', to: 'p-desc-3-living', relation: 'parent' },
    { from: 'p-anchor-1', to: 'p-desc-4-living-childless', relation: 'parent' },
    { from: 'p-anchor-1a', to: 'p-desc-4-living-childless', relation: 'parent' },
    // Descendant marriages & grandchildren
    { from: 'p-desc-2-living', to: 'p-desc-2a-deceased', relation: 'spouse' },
    { from: 'p-desc-2-living', to: 'p-gc-5-living', relation: 'parent' },
    { from: 'p-desc-2a-deceased', to: 'p-gc-5-living', relation: 'parent' },
    { from: 'p-gc-5-living', to: 'p-gc-5a-living-spouse', relation: 'spouse' },
    { from: 'p-desc-3-living', to: 'p-desc-3a-living-spouse', relation: 'spouse' },
    { from: 'p-desc-3-living', to: 'p-gc-unmarried-living', relation: 'parent' },
    { from: 'p-desc-3a-living-spouse', to: 'p-gc-unmarried-living', relation: 'parent' },
    { from: 'p-desc-4-living-childless', to: 'p-desc-4a-living-spouse', relation: 'spouse' },
  ];

  const narratives: Narrative[] = people
    .filter((p) => !p.is_living)
    .map((p) =>
      makeNarrative(
        p.id,
        p.full_name,
        `${p.full_name} settled in Millbrook Township and left a clear record across county deeds, municipal ledgers, and family correspondence. Community historians noted steady civic leadership and careful preservation of family papers.`
      )
    );

  const events: ArchiveEvent[] = people
    .filter((p) => !p.is_living && p.birth_year !== null)
    .map(
      (p) =>
        ({
          id: `ev-birth-${p.id}`,
          title: `Birth of ${p.full_name}`,
          scope: 'personal',
          event_kind: 'point_event',
          category: 'birth',
          edtf_date: `${p.birth_year}`,
          year: p.birth_year,
          place_id: 'pl-millbrook',
          summary: `Recorded in county vital registers for ${p.full_name}.`,
          participants: [{ person_id: p.id, role: 'principal' }],
          sources: ['src-vital-1920'],
          source_ids: ['src-vital-1920'],
        }) as unknown as ArchiveEvent
    );

  const bundle: ArchiveBundle = {
    schemaVersion: 1,
    generatedAt: '2026-10-01T00:00:00Z',
    people,
    events,
    residence_spans: [],
    places: [
      {
        id: 'pl-millbrook',
        name: 'Millbrook',
        full_name: 'Millbrook, Riverbend County, Ohio',
        place_type: 'town',
        lat: 40.71,
        lng: -82.51,
        summary: 'Synthetic archival township used in testing.',
      } as unknown as ArchiveBundle['places'][number],
    ],
    kinship,
    sources: [
      {
        id: 'src-vital-1920',
        title: 'Riverbend County Vital Register, Vol. 4',
        citation: 'Riverbend County Vital Register, Vol. 4, County Clerk Office, Millbrook, Ohio.',
        source_type: 'vital_record',
      } as unknown as ArchiveBundle['sources'][number],
    ],
    media: [],
    narratives,
  } as unknown as ArchiveBundle;

  const siteConfig: KinloomSiteConfig = {
    schemaVersion: 1,
    site: {
      title: 'The Alder & Oakwood Family Chronicle',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_OAKWOOD',
      description: 'Multi-Branch Archival Family History',
      footerCredit: 'Built with Kinloom',
    },
    defaultBranchId: 'alder',
    focalPersonId: 'p-anchor-1',
    branches: [
      {
        id: 'alder',
        label: 'Alder Line',
        surnames: ['Alder'],
        lineageGroups: ['alder'],
        supportsDirectMode: true,
      },
      {
        id: 'oakwood',
        label: 'Oakwood Line',
        surnames: ['Oakwood'],
        lineageGroups: ['oakwood'],
        supportsDirectMode: true,
      },
    ],
    lineageSections: [],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: { centerLat: 40.7, centerLng: -82.5, zoom: 6, minSpanDeg: 1.2 },
    privacy: {
      livingCutoffYears: 101,
      privateModeShowsBirthYear: true,
      privateModeShowsBirthDate: false,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
      markGedcomLivingConfidential: true,
    },
    book: {
      strategy: 'hourglass',
      numbering: 'ngsq-modified-register',
      anchor: {
        primaryPersonId: 'p-anchor-1',
        partnerPersonId: 'p-anchor-1a',
      },
      modernQuickFinderPersonId: 'p-anchor-1',
      alliedLines: {
        mode: 'explicit',
        tracks: [
          {
            id: 'track-alder',
            prefix: 'A-',
            label: 'Alder Ancestral Line',
            branchId: 'alder',
            lineageGroups: [],
          },
          {
            id: 'track-oakwood',
            prefix: 'B-',
            label: 'Oakwood Ancestral Line',
            branchId: 'oakwood',
            lineageGroups: [],
          },
        ],
      },
      volumes: {
        targetPagesPortrait: 320,
        maxPagesPortrait: 400,
        minContinuationPages: 80,
      },
    },
  };

  return { bundle, siteConfig };
}

function findTypstBinary(): string | null {
  const candidates = ['typst', path.join(os.homedir(), '.local', 'bin', 'typst'), '/usr/local/bin/typst'];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

describe('NGSQ Multi-Volume Sequencer, Greedy Packer & 60-Year Continuation Engine', () => {
  it('sequences progenitor strategy with pre-progenitors (^A/^B), auto maternal allied lines, cross-marriage dedup, and #U-1 unplaced', () => {
    const people: Person[] = [
      // Pre-progenitors above explicit #1 Progenitor
      makeSyntheticPerson({
        id: 'p-pre-b',
        given: 'Edward',
        surname: 'Garland',
        birthYear: 1730,
        deathYear: 1795,
      }),
      makeSyntheticPerson({
        id: 'p-pre-a',
        given: 'Nathan',
        surname: 'Garland',
        birthYear: 1760,
        deathYear: 1825,
      }),
      makeSyntheticPerson({
        id: 'p-pre-a-sp',
        given: 'Sarah',
        surname: 'Harlow',
        birthYear: 1764,
        deathYear: 1831,
      }),
      // Explicit #1 Progenitor + two sequential spouses (remarriage: #1a, #1b)
      makeSyntheticPerson({
        id: 'p-prog-1',
        given: 'Jonas',
        surname: 'Garland',
        birthYear: 1790,
        deathYear: 1865,
      }),
      makeSyntheticPerson({
        id: 'p-prog-1a',
        given: 'Abigail',
        surname: 'Mercer',
        birthYear: 1794,
        deathYear: 1830,
      }),
      makeSyntheticPerson({
        id: 'p-prog-1b',
        given: 'Rebecca',
        surname: 'Oakwood',
        birthYear: 1802,
        deathYear: 1874,
      }),
      // Maternal allied ancestors of Abigail Mercer (auto-discovered as A-1 / A-1a!)
      makeSyntheticPerson({
        id: 'p-mercer-dad',
        given: 'Caleb',
        surname: 'Mercer',
        birthYear: 1765,
        deathYear: 1832,
      }),
      makeSyntheticPerson({
        id: 'p-mercer-mom',
        given: 'Esther',
        surname: 'Alder',
        birthYear: 1768,
        deathYear: 1840,
      }),
      // Descendants including intra-family cross-marriage (cousins #4 and #5 marry -> zero duplicate dossiers!)
      makeSyntheticPerson({
        id: 'p-child-2',
        given: 'Isaac',
        surname: 'Garland',
        birthYear: 1818,
        deathYear: 1888,
      }),
      makeSyntheticPerson({
        id: 'p-child-3',
        given: 'Mary',
        surname: 'Garland',
        birthYear: 1822,
        deathYear: 1894,
      }),
      makeSyntheticPerson({
        id: 'p-gc-4',
        given: 'Samuel',
        surname: 'Garland',
        birthYear: 1846,
        deathYear: 1912,
      }),
      makeSyntheticPerson({
        id: 'p-gc-5',
        given: 'Hannah',
        surname: 'Garland',
        birthYear: 1849,
        deathYear: 1920,
      }),
      // Unplaced record -> #U-1
      makeSyntheticPerson({
        id: 'p-unplaced',
        given: 'Ezra',
        surname: 'Alder',
        birthYear: 1810,
        deathYear: 1875,
      }),
    ];

    const kinship: KinshipEdge[] = [
      { from: 'p-pre-b', to: 'p-pre-a', relation: 'parent' },
      { from: 'p-pre-a', to: 'p-pre-a-sp', relation: 'spouse' },
      { from: 'p-pre-a', to: 'p-prog-1', relation: 'parent' },
      { from: 'p-pre-a-sp', to: 'p-prog-1', relation: 'parent' },
      { from: 'p-prog-1', to: 'p-prog-1a', relation: 'spouse' },
      { from: 'p-prog-1', to: 'p-prog-1b', relation: 'spouse' },
      { from: 'p-mercer-dad', to: 'p-mercer-mom', relation: 'spouse' },
      { from: 'p-mercer-dad', to: 'p-prog-1a', relation: 'parent' },
      { from: 'p-mercer-mom', to: 'p-prog-1a', relation: 'parent' },
      { from: 'p-prog-1', to: 'p-child-2', relation: 'parent' },
      { from: 'p-prog-1a', to: 'p-child-2', relation: 'parent' },
      { from: 'p-prog-1', to: 'p-child-3', relation: 'parent' },
      { from: 'p-prog-1a', to: 'p-child-3', relation: 'parent' },
      { from: 'p-child-2', to: 'p-gc-4', relation: 'parent' },
      { from: 'p-child-3', to: 'p-gc-5', relation: 'parent' },
      // Cross-marriage between cousins #4 and #5
      { from: 'p-gc-4', to: 'p-gc-5', relation: 'spouse' },
    ];

    const { siteConfig } = makeHourglassSyntheticFixture();
    const progConfig: KinloomSiteConfig = {
      ...siteConfig,
      site: { ...siteConfig.site, familyName: 'Garland' },
      book: {
        strategy: 'progenitor',
        numbering: 'ngsq-modified-register',
        anchor: { primaryPersonId: 'p-prog-1', partnerPersonId: 'p-prog-1a' },
        alliedLines: { mode: 'auto', tracks: [] },
      },
    };

    const result = sequenceNgsqBook({
      people,
      kinship,
      siteConfig: progConfig,
      edition: 'public',
      editionYear: 2026,
      strategy: 'progenitor',
    });

    // Pre-progenitor superscripts ^B and ^A above #1
    expect(result.registerByPersonId.get('p-pre-b')).toBe('B1');
    expect(result.registerByPersonId.get('p-pre-a')).toBe('A1');
    expect(result.registerByPersonId.get('p-pre-a-sp')).toBe('A1a');
    // Progenitor #1 + remarriage spouses #1a, #1b
    expect(result.registerByPersonId.get('p-prog-1')).toBe('1');
    expect(result.registerByPersonId.get('p-prog-1a')).toBe('1a');
    expect(result.registerByPersonId.get('p-prog-1b')).toBe('1b');
    // Automatic maternal allied line for Caleb & Esther Mercer -> A-1, A-1a
    expect(result.registerByPersonId.get('p-mercer-dad')).toBe('A-1');
    expect(result.registerByPersonId.get('p-mercer-mom')).toBe('A-1a');
    // Unplaced record -> U-1
    expect(result.registerByPersonId.get('p-unplaced')).toBe('U-1');

    // Cross-marriage deduplication: every person appears at most once across all sections!
    const allEmittedIds = result.sections.flatMap((s) => s.entries.map((e) => e.canonicalId));
    expect(new Set(allEmittedIds).size).toBe(allEmittedIds.length);
    expect(allEmittedIds).toContain('p-gc-4');
    expect(allEmittedIds).toContain('p-gc-5');
    expect(formatRegisterRangeLabel(['1', '1a', '5'])).toBe('#1 – #5');
    expect(formatRegisterRangeLabel(['U-1'])).toBe('#U-1');
    expect(formatRegisterRangeLabel([])).toBeUndefined();
  });

  it('enforces hourglass converging tracks, indivisible #1/#1a, inline #2/#2a partner, living_spouse_listed, and Tier 1 vs Tier 2 isolation', async () => {
    const { bundle, siteConfig } = makeHourglassSyntheticFixture();

    // Tier 1 Public Edition: ZERO living keys, ZERO gaps in register numbers!
    const publicIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        generatedAtIso: '2026-10-01T00:00:00Z',
        referenceYear: 2026,
      },
    });
    expect(publicIr.sequencingStrategy).toBe('hourglass');
    expect(publicIr.numberingSystem).toBe('ngsq-modified-register');
    expect(publicIr.ledger).toBeDefined();
    const publicLedger = parseBookLedgerV2(publicIr.ledger);
    expect(publicLedger.editionTier).toBe('public');
    expect(Object.values(publicLedger.people).every((e) => e.statusAtPrint === 'full_dossier')).toBe(true);
    expect(publicLedger.people['p-desc-2-living']).toBeUndefined();
    expect(publicLedger.people['p-desc-3a-living-spouse']).toBeUndefined();
    expect(publicLedger.people['p-gc-unmarried-living']).toBeUndefined();
    // Anchor couple is #1 and #1a
    expect(publicLedger.people['p-anchor-1']?.registerNumber).toBe('1');
    expect(publicLedger.people['p-anchor-1a']?.registerNumber).toBe('1a');
    // Ancestral tracks use A- and B-
    expect(publicLedger.people['p-alder-g1']?.registerNumber).toBe('A-1');
    expect(publicLedger.people['p-oak-g1']?.registerNumber).toBe('B-1');
    // Unplaced record uses U-1
    expect(publicLedger.people['p-unplaced-1']?.registerNumber).toBe('U-1');

    // Tier 2 Private Edition: compact living units + inline deceased partner #2a + living_spouse_listed!
    const privateIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        generatedAtIso: '2026-10-01T00:00:00Z',
        referenceYear: 2026,
      },
    });
    const privateLedger = parseBookLedgerV2(privateIr.ledger);
    expect(privateLedger.editionTier).toBe('private');
    expect(privateLedger.people['p-anchor-1']?.registerNumber).toBe('1');
    expect(privateLedger.people['p-anchor-1a']?.registerNumber).toBe('1a');
    expect(privateLedger.people['p-desc-2-living']?.registerNumber).toBe('2');
    expect(privateLedger.people['p-desc-2-living']?.statusAtPrint).toBe('living_minimal');
    expect(privateLedger.people['p-desc-2a-deceased']?.registerNumber).toBe('2a');
    expect(privateLedger.people['p-desc-2a-deceased']?.statusAtPrint).toBe('full_dossier');
    expect(privateLedger.people['p-desc-3a-living-spouse']?.statusAtPrint).toBe('living_spouse_listed');
    expect(privateLedger.people['p-desc-3a-living-spouse']?.registerNumber).toBe('3a');
    expect(privateLedger.people['p-gc-unmarried-living']?.statusAtPrint).toBe('living_child_listed');
    expect(privateLedger.people['p-gc-unmarried-living']?.registerNumber).toBeNull();
    expect(privateLedger.people['p-gc-unmarried-living']?.listedUnderRegisterNumber).toBe('3');

    // Verify #2a immediately follows #2 in the Descendant Series chapter
    const descChapter = privateIr.volumes
      .flatMap((v) => v.chapters)
      .find((ch) => ch.sectionKind === 'descendant');
    expect(descChapter).toBeDefined();
    const regSequence = (descChapter?.people ?? []).map((p) => p.registerNumber);
    expect(regSequence.slice(0, 4)).toEqual(['1', '1a', '2', '2a']);
    const livingUnit2 = descChapter?.people.find((p) => p.id === 'p-desc-2-living');
    expect(livingUnit2?.entryKind).toBe('living_minimal');
    expect(livingUnit2?.biographyParagraphs).toEqual([]);
    expect(livingUnit2?.events).toEqual([]);
    expect(livingUnit2?.portraitFile).toBeUndefined();

    // Quick Finder auto-generated on Volume I with exact Volume + Register Numbers!
    expect(privateIr.volumes[0]?.quickFinder).toBeDefined();
    expect(privateIr.volumes[0]?.quickFinder?.groups.map((g) => g.heading)).toEqual([
      'Focal Family Couple',
      'Parents & Prior Generation',
      'Children',
      'Grandchildren',
    ]);

    // Edition mismatch Poka-yoke: passing private ledger into public build MUST throw!
    await expect(
      compileBookIr({
        bundle,
        siteConfig,
        options: {
          edition: 'public',
          priorLedger: privateLedger,
          generatedAtIso: '2086-10-01T00:00:00Z',
          referenceYear: 2086,
        },
      })
    ).rejects.toThrow(BookLedgerEditionMismatchError);
  });

  it('packs sections greedily into balanced hybrid volumes without splitting couples or creating 50p pamphlet tails', () => {
    const sections = [
      {
        id: 'track-alder',
        title: 'Alder Ancestral Line',
        subtitle: 'Track A',
        sectionKind: 'ancestral' as const,
        trackPrefix: 'A-',
        entries: [
          { id: 'a1', clusterId: 'c-a1', estimatedLines: 1400 },
          { id: 'a1a', clusterId: 'c-a1', estimatedLines: 1400 },
          { id: 'a2', clusterId: 'c-a2', estimatedLines: 2200 },
        ],
      },
      {
        id: 'track-oakwood',
        title: 'Oakwood Ancestral Line',
        subtitle: 'Track B',
        sectionKind: 'ancestral' as const,
        trackPrefix: 'B-',
        entries: [
          { id: 'b1', clusterId: 'c-b1', estimatedLines: 1800 },
          { id: 'b1a', clusterId: 'c-b1', estimatedLines: 1800 },
        ],
      },
      {
        id: 'descendant-series',
        title: 'Descendant Series',
        subtitle: 'Main sequence',
        sectionKind: 'descendant' as const,
        trackPrefix: '',
        entries: [
          { id: 'd1', clusterId: 'c-anchor', estimatedLines: 1500 },
          { id: 'd1a', clusterId: 'c-anchor', estimatedLines: 1500 },
          { id: 'd2', clusterId: 'c-d2', estimatedLines: 1200 },
        ],
      },
    ];

    const packed = packSectionsIntoBalancedVolumes({
      sections,
      targetPagesPerVolume: 180,
      maxPagesPerVolume: 230,
      minTailPages: 95,
    });

    expect(packed.length).toBe(2);
    // Vol II is a balanced hybrid holding ancestral track B + Descendant Series cleanly!
    expect(packed[1]?.sectionIds).toContain('descendant-series');
    expect(packed[1]?.estimatedPages).toBeGreaterThanOrEqual(95);
    // Verify zero couple clusters split across volume boundary
    for (const coupleIds of [
      ['a1', 'a1a'],
      ['b1', 'b1a'],
      ['d1', 'd1a'],
    ]) {
      const volOfFirst = packed.find((v) =>
        v.sections.some((s) => s.entries.some((e) => e.id === coupleIds[0]))
      )?.volumeNumber;
      const volOfSecond = packed.find((v) =>
        v.sections.some((s) => s.entries.some((e) => e.id === coupleIds[1]))
      )?.volumeNumber;
      expect(volOfFirst).toBe(volOfSecond);
    }
  });

  it('completes full 2026 Print Freeze -> 2086 Continuation Volume round-trip with 0 renumbered entries, durable bridges, and errata diffs', async () => {
    const { bundle: bundle2026, siteConfig } = makeHourglassSyntheticFixture();

    // 1. 2026 Print Freeze
    const ir2026 = await compileBookIr({
      bundle: bundle2026,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        generatedAtIso: '2026-10-01T00:00:00Z',
        referenceYear: 2026,
      },
    });
    const frozen2026 = parseBookLedgerV2(ir2026.ledger);
    expect(frozen2026.frozenVolumes).toHaveLength(1);

    // 2. Evolve archive to 2086:
    // - Evelyn (#2, living_minimal) passes away in 2042
    // - Philip (#4, living_minimal, childless!) passes away in 2049
    // - Miriam (#3a, living_spouse_listed!) passes away in 2051 while Daniel (#3) is still living
    // - Lucas (living_child_listed under #3) marries Zoe Garland and has child Sophie Alder!
    // - Arthur (#1) has a corrected birth year (1922 -> 1921) -> triggers Additions & Corrections!
    // - New pre-progenitor above Thomas Alder (#A-1) discovered -> #A-A1!
    // - New omitted deceased sibling of Henry Alder (#A-2) discovered -> #A-2.1!
    // - Alias rename: old ID 'p-desc-2-old' merged into 'p-desc-2-living'
    const people2086: Person[] = bundle2026.people.map((p) => {
      if (p.id === 'p-desc-2-living') {
        return { ...p, is_living: false, death_edtf: '2042', death_year: 2042 };
      }
      if (p.id === 'p-desc-4-living-childless') {
        return { ...p, is_living: false, death_edtf: '2049', death_year: 2049 };
      }
      if (p.id === 'p-desc-3a-living-spouse') {
        return { ...p, is_living: false, death_edtf: '2051', death_year: 2051 };
      }
      if (p.id === 'p-anchor-1') {
        return { ...p, birth_edtf: '1921', birth_year: 1921 };
      }
      return p;
    });

    people2086.push(
      makeSyntheticPerson({
        id: 'p-zoe-spouse',
        given: 'Zoe',
        surname: 'Garland',
        birthYear: 1988,
        isLiving: true,
        branch: 'garland',
      }),
      makeSyntheticPerson({
        id: 'p-lucas-unmarried-child',
        given: 'Eli',
        surname: 'Alder',
        birthYear: 2020,
        isLiving: true,
        branch: 'alder',
      }),
      makeSyntheticPerson({
        id: 'p-sophie-newgen',
        given: 'Sophie',
        surname: 'Alder',
        birthYear: 2016,
        isLiving: true,
        branch: 'alder',
      }),
      makeSyntheticPerson({
        id: 'p-sophie-partner',
        given: 'Caleb',
        surname: 'Oakwood',
        birthYear: 2015,
        isLiving: true,
        branch: 'oakwood',
      }),
      makeSyntheticPerson({
        id: 'p-alder-pre-prog',
        given: 'Josiah',
        surname: 'Alder',
        birthYear: 1831,
        deathYear: 1899,
        isLiving: false,
        branch: 'alder',
      }),
      makeSyntheticPerson({
        id: 'p-alder-omitted-sib',
        given: 'Walter',
        surname: 'Alder',
        birthYear: 1893,
        deathYear: 1955,
        isLiving: false,
        branch: 'alder',
      })
    );

    const kinship2086: KinshipEdge[] = [
      ...bundle2026.kinship,
      { from: 'p-gc-unmarried-living', to: 'p-zoe-spouse', relation: 'spouse' },
      { from: 'p-gc-unmarried-living', to: 'p-lucas-unmarried-child', relation: 'parent' },
      { from: 'p-gc-unmarried-living', to: 'p-sophie-newgen', relation: 'parent' },
      { from: 'p-zoe-spouse', to: 'p-sophie-newgen', relation: 'parent' },
      { from: 'p-sophie-newgen', to: 'p-sophie-partner', relation: 'spouse' },
      { from: 'p-alder-pre-prog', to: 'p-alder-g1', relation: 'parent' },
      { from: 'p-alder-g1', to: 'p-alder-omitted-sib', relation: 'parent' },
    ];

    const narratives2086: Narrative[] = [
      ...(bundle2026.narratives ?? []),
      makeNarrative(
        'p-desc-2-living',
        'Evelyn Alder',
        'Evelyn Alder served thirty years as a public librarian in Millbrook.'
      ),
      makeNarrative(
        'p-desc-4-living-childless',
        'Philip Alder',
        'Philip Alder designed regional bridges across central Ohio.'
      ),
      makeNarrative(
        'p-desc-3a-living-spouse',
        'Miriam Harlow',
        'Miriam Harlow founded the Riverbend Botanical Preservation Society.'
      ),
      makeNarrative(
        'p-alder-pre-prog',
        'Josiah Alder',
        'Josiah Alder arrived in Riverbend County before 1855.'
      ),
      makeNarrative(
        'p-alder-omitted-sib',
        'Walter Alder',
        'Walter Alder appeared in the 1900 federal census household of Thomas Alder.'
      ),
    ];

    const bundle2086: ArchiveBundle = {
      ...bundle2026,
      people: people2086,
      kinship: kinship2086,
      narratives: narratives2086,
    };

    const ir2086 = await compileBookIr({
      bundle: bundle2086,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        priorLedger: frozen2026,
        continuationMode: true,
        aliases: { 'p-desc-2-old': 'p-desc-2-living' },
        generatedAtIso: '2086-10-01T00:00:00Z',
        referenceYear: 2086,
      },
    });

    const ledger2086 = parseBookLedgerV2(ir2086.ledger);
    expect(ir2086.volumes[0]?.volumeNumber).toBe(2);
    expect(ir2086.volumes[0]?.isContinuationVolume).toBe(true);
    expect(ir2086.volumes[0]?.continuationFromYear).toBe(2026);
    expect(ledger2086.frozenVolumes).toHaveLength(2);
    expect(ledger2086.aliases['p-desc-2-old']).toBe('p-desc-2-living');

    // INVARIANT 1: ZERO 2026 frozen entries were renumbered!
    for (const [pid, priorEntry] of Object.entries(frozen2026.people)) {
      if (priorEntry.registerNumber !== null) {
        expect(ledger2086.people[pid]?.registerNumber).toBe(priorEntry.registerNumber);
      }
      // Append-only appearances: 2026 appearance preserved verbatim at index 0!
      expect(ledger2086.people[pid]?.appearances[0]).toEqual(priorEntry.appearances[0]);
    }

    // INVARIANT 2: Section 1 Biographical Completions includes #2 (Evelyn), #4 (childless Philip), and #3a (surviving spouse Miriam)!
    const vol2Chapters = ir2086.volumes[0]?.chapters ?? [];
    const sec1 = vol2Chapters.find((c) => c.sectionKind === 'continuation_completions');
    expect(sec1).toBeDefined();
    expect(sec1?.people.map((p) => p.registerNumber)).toEqual(['2', '4', '3a']);
    expect(sec1?.people.find((p) => p.id === 'p-desc-2-living')?.continuationCitation).toBe(
      'Continued from Vol. I, no. 2'
    );
    expect(sec1?.people.find((p) => p.id === 'p-desc-3a-living-spouse')?.continuationCitation).toBe(
      'Continued from Vol. I, no. 3a'
    );
    expect(sec1?.people.find((p) => p.id === 'p-desc-4-living-childless')?.continuationCitation).toBe(
      'Continued from Vol. I, no. 4'
    );

    // INVARIANT 3: Section 2 Carry-Forward Households promotes Lucas (living_child_listed -> #6) with parent bridge!
    const sec2 = vol2Chapters.find((c) => c.sectionKind === 'continuation_carry_forward');
    expect(sec2).toBeDefined();
    const lucas = sec2?.people.find((p) => p.id === 'p-gc-unmarried-living');
    expect(lucas?.registerNumber).toBe('6');
    expect(lucas?.continuationCitation).toBe('Continued from Vol. I, no. 3');
    expect(ledger2086.people['p-zoe-spouse']?.statusAtPrint).toBe('living_spouse_listed');
    expect(ledger2086.people['p-zoe-spouse']?.registerNumber).toBe('6a');

    // INVARIANT 4: Section 3 New Generations includes pre-progenitor #A-A1, omitted sibling #A-2.1, and Sophie #7!
    const sec3 = vol2Chapters.find((c) => c.sectionKind === 'continuation_new_generations');
    expect(sec3).toBeDefined();
    expect(sec3?.people.find((p) => p.id === 'p-alder-pre-prog')?.registerNumber).toBe('A-A1');
    expect(sec3?.people.find((p) => p.id === 'p-alder-omitted-sib')?.registerNumber).toBe('A-2.1');
    expect(sec3?.people.find((p) => p.id === 'p-sophie-newgen')?.registerNumber).toBe('7');

    // INVARIANT 5: Section 4 Additions & Corrections flags Arthur Alder's birth year correction (1922 -> 1921)!
    const sec4 = vol2Chapters.find((c) => c.sectionKind === 'continuation_errata');
    expect(sec4).toBeDefined();
    expect(sec4?.errataEntries?.[0]?.registerNumber).toBe('1');
    expect(sec4?.errataEntries?.[0]?.changes[0]).toContain('1922');
    expect(sec4?.errataEntries?.[0]?.changes[0]).toContain('1921');

    // Verify EPUB parity on the 2086 continuation volume
    const epub = emitEpubFromBookIr(ir2086);
    expect(epub.bytes.byteLength).toBeGreaterThan(1000);
    const epubText = Buffer.from(epub.bytes).toString('latin1');
    expect(epubText).toContain('Continued from Vol. I, no. 2');
    expect(epubText).toContain('Additions &amp; Corrections');
  });

  it('compiles real Typst 0.15.1 PDFs (private + public) with 0 layoutLinter errors, Quick Finder, shared-spread living units, and register running headers', async () => {
    const typstBin = findTypstBinary();
    if (!typstBin) {
      return;
    }

    const { bundle, siteConfig } = makeHourglassSyntheticFixture();
    const privateIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        generatedAtIso: '2026-10-01T00:00:00Z',
        referenceYear: 2026,
      },
    });
    const vol1 = privateIr.volumes[0];
    expect(vol1).toBeDefined();
    if (!vol1) return;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-ngsq-typst-'));
    try {
      const typPath = path.join(tmpDir, 'private-vol1.typ');
      const pdfPath = path.join(tmpDir, 'private-vol1.pdf');
      const typSource = emitTypstVolumeFromIr(privateIr, vol1, { trimPreset: 'quarto-8.5x11' });
      fs.writeFileSync(typPath, typSource, 'utf8');

      runTypstBoundedSync(typstBin, ['compile', typPath, pdfPath]);
      expect(fs.existsSync(pdfPath)).toBe(true);

      const probesJson = runTypstBoundedSync(typstBin, [
        'query',
        typPath,
        '<kinloom-layout-report>',
        '--field',
        'value',
        '--one',
      ]);
      const probes = JSON.parse(probesJson) as unknown;
      const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      });

      const scorecard = analyzeRenderedPdfLayout({
        bboxLayoutXml: bboxXml,
        layoutProbes: probes,
        trimPreset: 'quarto-8.5x11',
        expectedVolume: vol1,
        expectedEdition: 'private',
      });

      expect(scorecard.violations).toEqual([]);
      expect(scorecard.passed).toBe(true);
      expect(scorecard.errorCount).toBe(0);

      // Verify Quick Finder rendered cleanly across 1–2 front-matter pages without artificial spill
      const qfPages = scorecard.pages.filter((p) => p.role === 'quick-finder');
      expect(qfPages.length).toBeGreaterThanOrEqual(1);
      expect(qfPages.length).toBeLessThanOrEqual(2);

      // Verify consecutive living units (#3, #4, #5) shared a single spread page rather than 3 blank pages!
      const livingPages = scorecard.pages.filter((p) => p.role === 'living-spread');
      expect(livingPages.length).toBeGreaterThanOrEqual(1);

      // Verify clean register-number running headers (without `#` prefix) appear in extracted PDF text
      expect(bboxXml).toMatch(/>A-1</);
      expect(bboxXml).toMatch(/>1</);
      expect(bboxXml).toMatch(/>3</);
      // Verify zero `#` hashtag before NGSQ register numbers on all non-pedigree pages
      // (Pedigree charts intentionally use Ahnentafel slot numbers #1, #2, #3.)
      const nonPedigreeWords = parsePdftotextBboxLayout(bboxXml)
        .filter((p) => !p.lines.some((ln) => /PEDIGREE\s+CHART|AHNENTAFEL/i.test(ln.text)))
        .flatMap((p) => p.lines.flatMap((ln) => ln.words.map((w) => w.text)));
      expect(nonPedigreeWords.filter((w) => /^#(?:A-1|B-1|1|1a|2|2a|3|4|5|U-1)\b/.test(w))).toEqual([]);

      // Verify underlying machine registerNumber in BookIr stays unchanged
      const vol1People = vol1.chapters.flatMap((c) => c.people);
      expect(vol1People.some((p) => p.registerNumber === 'A-1')).toBe(true);
      expect(vol1People.some((p) => p.registerNumber === '1')).toBe(true);

      // Verify EPUB compiles cleanly for private Volume I with Quick Finder, pure human-name headings & clean registers
      const epub = emitEpubFromBookIr(privateIr);
      expect(epub.bytes.byteLength).toBeGreaterThan(2000);
      const epubText = Buffer.from(epub.bytes).toString('latin1');
      expect(epubText).toContain('Modern Family Quick Finder');
      expect(epubText).toContain('living-unit');
      expect(epubText).toContain('<h2>Thomas Alder</h2>');
      expect(epubText).toContain('<h2>Arthur Alder</h2>');
      const epubNonSvgText = epubText.replace(/<svg[\s\S]*?<\/svg>/g, '');
      expect(epubNonSvgText).not.toMatch(/#(?:A-1|B-1|1|1a|2|2a|3|4|5|U-1)\b/);

      // Negative linter assertions: prove linter catches Tier 1 leaks, duplicate register numbers, missing Quick Finder
      const leakCard = analyzeRenderedPdfLayout({
        bboxLayoutXml: bboxXml,
        layoutProbes: probes,
        trimPreset: 'quarto-8.5x11',
        expectedVolume: vol1,
        expectedEdition: 'public',
      });
      expect(leakCard.violations.some((v) => v.code === 'TIER1_LIVING_LEAK')).toBe(true);

      const dupProbes = [
        {
          physPage: 10,
          bodyPage: 1,
          xPt: 72,
          yPt: 72,
          val: { kind: 'dossier-opener-start', id: 'p1', name: 'A', register: '1' },
        },
        {
          physPage: 11,
          bodyPage: 2,
          xPt: 72,
          yPt: 72,
          val: { kind: 'dossier-opener-start', id: 'p2', name: 'B', register: '1' },
        },
      ];
      const dupCard = analyzeRenderedPdfLayout({
        bboxLayoutXml: '<doc></doc>',
        layoutProbes: dupProbes,
        trimPreset: 'quarto-8.5x11',
      });
      expect(dupCard.violations.some((v) => v.code === 'DUPLICATE_REGISTER_NUMBER')).toBe(true);

      // Also compile Tier 1 Public Edition and verify 0 errors and 0 living leaks!
      const publicIr = await compileBookIr({
        bundle,
        siteConfig,
        options: {
          edition: 'public',
          generatedAtIso: '2026-10-01T00:00:00Z',
          referenceYear: 2026,
        },
      });
      const pubVol1 = publicIr.volumes[0];
      expect(pubVol1).toBeDefined();
      if (!pubVol1) return;
      const pubTypPath = path.join(tmpDir, 'public-vol1.typ');
      const pubPdfPath = path.join(tmpDir, 'public-vol1.pdf');
      fs.writeFileSync(
        pubTypPath,
        emitTypstVolumeFromIr(publicIr, pubVol1, { trimPreset: 'quarto-8.5x11' }),
        'utf8'
      );
      runTypstBoundedSync(typstBin, ['compile', pubTypPath, pubPdfPath]);
      const pubProbes = JSON.parse(
        runTypstBoundedSync(typstBin, [
          'query',
          pubTypPath,
          '<kinloom-layout-report>',
          '--field',
          'value',
          '--one',
        ])
      ) as unknown;
      const pubBboxXml = execFileSync('pdftotext', ['-bbox-layout', pubPdfPath, '-'], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      });
      const pubScorecard = analyzeRenderedPdfLayout({
        bboxLayoutXml: pubBboxXml,
        layoutProbes: pubProbes,
        trimPreset: 'quarto-8.5x11',
        expectedVolume: pubVol1,
        expectedEdition: 'public',
      });
      expect(pubScorecard.violations).toEqual([]);
      expect(pubScorecard.passed).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('covers auto-discovered hourglass & progenitor tracks, marriage-date sorting, spouse-suffix freeze, full reprint mode, packer tail-merge, and Quick Finder edge cases', async () => {
    const { bundle, siteConfig } = makeHourglassSyntheticFixture();

    // 1. Auto-discovered hourglass tracks (no explicit alliedLines.tracks, no explicit book.anchor)
    const autoHourglassConfig: KinloomSiteConfig = {
      ...siteConfig,
      book: {
        strategy: 'hourglass',
        numbering: 'ngsq-modified-register',
      },
    };
    const autoHg = sequenceNgsqBook({
      people: bundle.people,
      kinship: bundle.kinship,
      events: [
        ...(bundle.events ?? []),
        {
          id: 'ev-mar-1',
          title: 'Marriage of Arthur Alder and Clara Oakwood',
          scope: 'family',
          event_kind: 'point_event',
          category: 'marriage',
          edtf_date: '1948-06-12',
          year: 1948,
          place_id: 'pl-millbrook',
          summary: 'County marriage record.',
          participants: [
            { person_id: 'p-anchor-1', role: 'principal' },
            { person_id: 'p-anchor-1a', role: 'principal' },
          ],
          sources: ['src-vital-1920'],
        } as unknown as ArchiveEvent,
      ],
      siteConfig: autoHourglassConfig,
      edition: 'private',
      editionYear: 2026,
      strategy: 'hourglass',
    });
    expect(autoHg.focalAnchor?.primaryId).toBe('p-anchor-1');
    expect(autoHg.sections.some((s) => s.sectionKind === 'ancestral')).toBe(true);
    expect(autoHg.sections.some((s) => s.sectionKind === 'descendant')).toBe(true);

    // 2. Auto-discovered progenitor root + explicit progenitor tracks
    const explicitProgConfig: KinloomSiteConfig = {
      ...siteConfig,
      focalPersonId: undefined,
      book: {
        strategy: 'progenitor',
        numbering: 'ngsq-modified-register',
        alliedLines: {
          mode: 'explicit',
          tracks: [
            {
              id: 'explicit-oak',
              prefix: 'O-',
              label: 'Oakwood Allied Line',
              rootPersonId: 'p-oak-g1',
              branchId: 'oakwood',
              lineageGroups: ['oakwood'],
            },
          ],
        },
      },
    };
    const autoProg = sequenceNgsqBook({
      people: bundle.people,
      kinship: bundle.kinship,
      events: bundle.events,
      siteConfig: explicitProgConfig,
      edition: 'public',
      editionYear: 2026,
      strategy: 'progenitor',
    });
    expect(autoProg.sections.some((s) => s.trackPrefix === 'O-')).toBe(true);

    // 3. Full reprint mode with priorLedger (continuationMode: false) keeps all frozen numbers
    const firstIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        generatedAtIso: '2026-10-01T00:00:00Z',
        referenceYear: 2026,
      },
    });
    const frozen = parseBookLedgerV2(firstIr.ledger);
    const reprint = sequenceNgsqBook({
      people: bundle.people,
      kinship: bundle.kinship,
      events: bundle.events,
      siteConfig,
      edition: 'private',
      editionYear: 2031,
      strategy: 'hourglass',
      priorLedger: frozen,
      continuationMode: false,
    });
    expect(reprint.isContinuation).toBe(false);
    expect(reprint.renumberedCount).toBe(0);
    expect(reprint.registerByPersonId.get('p-anchor-1')).toBe('1');
    expect(reprint.registerByPersonId.get('p-anchor-1a')).toBe('1a');

    // 4. Continuation with: newly discovered earlier marriage on frozen person (#1 -> gets #1b without shifting #1a!),
    //    existing living_minimal (#3) gaining a new child, and new living childless descendant + unplaced record
    const extraPeople: Person[] = [
      ...bundle.people,
      makeSyntheticPerson({
        id: 'p-anchor-earlier-sp',
        given: 'Agnes',
        surname: 'Harlow',
        birthYear: 1923,
        deathYear: 1945,
        isLiving: false,
      }),
      makeSyntheticPerson({
        id: 'p-new-child-of-3',
        given: 'Clara',
        surname: 'Alder',
        birthYear: 2030,
        isLiving: true,
      }),
      makeSyntheticPerson({
        id: 'p-new-unplaced-2086',
        given: 'Silas',
        surname: 'Mercer',
        birthYear: 1850,
        deathYear: 1910,
        isLiving: false,
      }),
    ];
    const extraKinship: KinshipEdge[] = [
      ...bundle.kinship,
      { from: 'p-anchor-1', to: 'p-anchor-earlier-sp', relation: 'spouse' },
      { from: 'p-desc-3-living', to: 'p-new-child-of-3', relation: 'parent' },
    ];
    const contExtra = sequenceNgsqBook({
      people: extraPeople,
      kinship: extraKinship,
      events: [
        ...(bundle.events ?? []),
        {
          id: 'ev-mar-early',
          title: 'Earlier Marriage of Arthur Alder and Agnes Harlow',
          scope: 'family',
          event_kind: 'point_event',
          category: 'marriage',
          edtf_date: '1942',
          year: 1942,
          place_id: 'pl-millbrook',
          summary: 'Earlier marriage.',
          participants: [
            { person_id: 'p-anchor-1', role: 'principal' },
            { person_id: 'p-anchor-earlier-sp', role: 'principal' },
          ],
          sources: ['src-vital-1920'],
        } as unknown as ArchiveEvent,
      ],
      siteConfig,
      edition: 'private',
      editionYear: 2086,
      strategy: 'hourglass',
      priorLedger: frozen,
      continuationMode: true,
    });
    // Frozen #1a (Clara Oakwood) NEVER shifts even though Agnes Harlow married Arthur earlier -> Agnes gets #1b!
    expect(contExtra.registerByPersonId.get('p-anchor-1a')).toBe('1a');
    expect(contExtra.registerByPersonId.get('p-anchor-earlier-sp')).toBe('1b');
    // Daniel (#3) carried forward because he gained a new child, and new child recorded as living_child_listed under #3!
    const carrySec = contExtra.sections.find((s) => s.sectionKind === 'continuation_carry_forward');
    expect(carrySec?.entries.some((e) => e.canonicalId === 'p-desc-3-living')).toBe(true);
    expect(contExtra.statusByPersonId.get('p-new-child-of-3')).toBe('living_child_listed');
    expect(contExtra.registerByPersonId.get('p-new-unplaced-2086')).toBe('U-2');

    // 5. Empty sections & tail-merge branch in packSectionsIntoBalancedVolumes
    const emptyPacked = packSectionsIntoBalancedVolumes({
      sections: [],
      targetPagesPerVolume: 200,
      maxPagesPerVolume: 260,
    });
    expect(emptyPacked).toHaveLength(1);
    expect(emptyPacked[0]?.entryCount).toBe(0);

    const tailMergePacked = packSectionsIntoBalancedVolumes({
      sections: [
        {
          id: 's1',
          title: 'Section 1',
          subtitle: 'Sub',
          sectionKind: 'ancestral',
          trackPrefix: 'A-',
          entries: [{ id: 'e1', clusterId: 'c1', estimatedLines: 3800 }],
        },
        {
          id: 's2',
          title: 'Section 2',
          subtitle: 'Sub',
          sectionKind: 'descendant',
          trackPrefix: '',
          entries: [{ id: 'e2', clusterId: 'c2', estimatedLines: 600 }],
        },
      ],
      targetPagesPerVolume: 100,
      maxPagesPerVolume: 160,
      minTailPages: 60,
    });
    expect(tailMergePacked).toHaveLength(1);
    expect(tailMergePacked[0]?.sectionIds).toEqual(['s1', 's2']);
  });

  it('covers empty archives, EDTF fallbacks, alias rewriting, multi-marriage sorting, living_child_listed death completion, couple completion, and Quick Finder edge cases', async () => {
    const { bundle, siteConfig } = makeHourglassSyntheticFixture();

    // Empty archives for both strategies
    expect(
      sequenceNgsqBook({
        people: [],
        kinship: [],
        siteConfig,
        edition: 'public',
        editionYear: 2026,
        strategy: 'progenitor',
      }).sections
    ).toEqual([]);
    expect(
      sequenceNgsqBook({
        people: [],
        kinship: [],
        siteConfig,
        edition: 'public',
        editionYear: 2026,
        strategy: 'hourglass',
      }).sections
    ).toEqual([]);

    // String-only EDTF years (birth_year: null / death_year: null), alias rewriting, multiple marriages sorted by date
    const pHead: Person = {
      ...makeSyntheticPerson({ id: 'p-old-head', given: 'Rowan', surname: 'Alder', birthYear: null }),
      birth_edtf: '1880-04-12',
      death_edtf: '1950-09-01',
    };
    const pSpLate = makeSyntheticPerson({
      id: 'p-sp-late',
      given: 'Nora',
      surname: 'Mercer',
      birthYear: 1882,
      deathYear: 1960,
    });
    const pSpEarly = makeSyntheticPerson({
      id: 'p-sp-early',
      given: 'Ellen',
      surname: 'Harlow',
      birthYear: 1885,
      deathYear: 1925,
    });
    const pSpUndated = makeSyntheticPerson({
      id: 'p-sp-undated',
      given: 'May',
      surname: 'Garland',
      birthYear: 1888,
      deathYear: 1970,
    });
    const marEvents: ArchiveEvent[] = [
      {
        id: 'm1',
        title: 'Married Ellen',
        scope: 'family',
        event_kind: 'point_event',
        category: 'marriage',
        edtf_date: '1908',
        year: 1908,
        participants: [
          { person_id: 'p-old-head', role: 'principal' },
          { person_id: 'p-sp-early', role: 'principal' },
        ],
        sources: [],
      } as unknown as ArchiveEvent,
      {
        id: 'm1-dup',
        title: 'Earlier license Ellen',
        scope: 'family',
        event_kind: 'point_event',
        category: 'marriage',
        edtf_date: '1907',
        year: 1907,
        participants: [
          { person_id: 'p-old-head', role: 'principal' },
          { person_id: 'p-sp-early', role: 'principal' },
        ],
        sources: [],
      } as unknown as ArchiveEvent,
      {
        id: 'm2',
        title: 'Marriage Nora',
        scope: 'family',
        event_kind: 'point_event',
        category: 'marriage',
        edtf_date: '1928',
        year: 1928,
        participants: [
          { person_id: 'p-old-head', role: 'principal' },
          { person_id: 'p-sp-late', role: 'principal' },
        ],
        sources: [],
      } as unknown as ArchiveEvent,
      {
        id: 'm-nodate',
        title: 'Undated marriage',
        scope: 'family',
        event_kind: 'point_event',
        category: 'marriage',
        edtf_date: '',
        participants: [
          { person_id: 'p-old-head', role: 'principal' },
          { person_id: 'p-sp-undated', role: 'principal' },
        ],
        sources: [],
      } as unknown as ArchiveEvent,
    ];
    const marSeq = sequenceNgsqBook({
      people: [pHead, pSpLate, pSpEarly, pSpUndated],
      kinship: [
        { from: 'p-old-head', to: 'p-old-head', relation: 'spouse' },
        { from: 'p-old-head', to: 'p-sp-undated', relation: 'spouse' },
        { from: 'p-old-head', to: 'p-sp-late', relation: 'spouse' },
        { from: 'p-old-head', to: 'p-sp-early', relation: 'spouse' },
      ],
      events: marEvents,
      siteConfig: { ...siteConfig, focalPersonId: undefined, book: { strategy: 'progenitor' } },
      edition: 'public',
      editionYear: 2026,
      strategy: 'progenitor',
      aliases: { 'p-old-head': 'p-canonical-head' },
    });
    expect(marSeq.registerByPersonId.get('p-canonical-head')).toBe('1');
    expect(marSeq.registerByPersonId.get('p-sp-early')).toBe('1a');
    expect(marSeq.registerByPersonId.get('p-sp-late')).toBe('1b');
    expect(marSeq.registerByPersonId.get('p-sp-undated')).toBe('1c');

    // Simultaneous couple completion (#3 Daniel + #3a Miriam both deceased in 2086 with birth-year correction)
    // AND living_child_listed (Lucas) dying in 2086 (allocates new sequential number #6 in Section 1!)
    const baseIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        generatedAtIso: '2026-10-01T00:00:00Z',
        referenceYear: 2026,
      },
    });
    const baseFrozen = parseBookLedgerV2(baseIr.ledger);
    const coupleDonePeople = bundle.people.map((p) => {
      if (p.id === 'p-desc-3-living') {
        return {
          ...p,
          is_living: false,
          birth_edtf: '1953',
          birth_year: 1953,
          death_edtf: '2044',
          death_year: 2044,
        };
      }
      if (p.id === 'p-desc-3a-living-spouse') {
        return {
          ...p,
          is_living: false,
          birth_edtf: '1955',
          birth_year: 1955,
          death_edtf: '2048',
          death_year: 2048,
        };
      }
      if (p.id === 'p-gc-unmarried-living') {
        return { ...p, is_living: false, death_edtf: '2055', death_year: 2055 };
      }
      return p;
    });
    const coupleDoneSeq = sequenceNgsqBook({
      people: coupleDonePeople,
      kinship: bundle.kinship,
      events: bundle.events,
      siteConfig,
      edition: 'private',
      editionYear: 2086,
      strategy: 'hourglass',
      priorLedger: baseFrozen,
      continuationMode: true,
    });
    const compSec = coupleDoneSeq.sections.find((s) => s.sectionKind === 'continuation_completions');
    expect(compSec?.entries.find((e) => e.canonicalId === 'p-desc-3-living')?.errataNotes?.[0]).toContain(
      '1953'
    );
    expect(compSec?.entries.find((e) => e.canonicalId === 'p-desc-3a-living-spouse')?.isInlinePartner).toBe(
      true
    );
    expect(
      compSec?.entries.find((e) => e.canonicalId === 'p-desc-3a-living-spouse')?.errataNotes?.[0]
    ).toContain('1955');
    expect(compSec?.entries.find((e) => e.canonicalId === 'p-gc-unmarried-living')?.registerNumber).toBe('6');
    expect(
      compSec?.entries.find((e) => e.canonicalId === 'p-gc-unmarried-living')?.continuationCitation
    ).toBe('Continued from Vol. I, no. 3');

    // Quick Finder edge cases: missing focal, living focal in public, partnerless unknown-dates focal
    const livingUnknownBirth = makeSyntheticPerson({
      id: 'p-liv-nb',
      given: 'Robin',
      surname: 'Alder',
      birthYear: null,
      isLiving: true,
    });
    const deceasedUnknownDates = makeSyntheticPerson({
      id: 'p-dec-nd',
      given: 'Ellis',
      surname: 'Alder',
      birthYear: null,
      deathYear: null,
      isLiving: false,
    });
    const pMap = new Map<string, Person>([
      [livingUnknownBirth.id, livingUnknownBirth],
      [deceasedUnknownDates.id, deceasedUnknownDates],
    ]);
    expect(
      buildModernFamilyQuickFinder({
        focalPersonId: 'missing',
        peopleById: pMap,
        parentsOf: new Map(),
        spousesOf: new Map(),
        childrenOf: new Map(),
        registerByPersonId: new Map(),
        volumeByPersonId: new Map(),
        edition: 'public',
      })
    ).toBeNull();
    expect(
      buildModernFamilyQuickFinder({
        focalPersonId: livingUnknownBirth.id,
        peopleById: pMap,
        parentsOf: new Map(),
        spousesOf: new Map(),
        childrenOf: new Map(),
        registerByPersonId: new Map([[livingUnknownBirth.id, '1']]),
        volumeByPersonId: new Map([[livingUnknownBirth.id, 1]]),
        edition: 'public',
      })
    ).toBeNull();
    const qfSingle = buildModernFamilyQuickFinder({
      focalPersonId: deceasedUnknownDates.id,
      peopleById: pMap,
      parentsOf: new Map(),
      spousesOf: new Map(),
      childrenOf: new Map([[deceasedUnknownDates.id, [livingUnknownBirth]]]),
      registerByPersonId: new Map([[deceasedUnknownDates.id, '1']]),
      listedUnderByPersonId: new Map([[livingUnknownBirth.id, '1']]),
      volumeByPersonId: new Map([[deceasedUnknownDates.id, 1]]),
      edition: 'private',
    });
    expect(qfSingle?.groups[0]?.entries[0]?.lifespan).toBeUndefined();
    expect(qfSingle?.groups[1]?.entries[0]?.lifespan).toBe('Living');
    expect(qfSingle?.groups[1]?.entries[0]?.registerNumber).toBe('under #1');

    // Quick Finder public mode strips living spouse and living child cleanly
    const qfPublicStripsLiving = buildModernFamilyQuickFinder({
      focalPersonId: deceasedUnknownDates.id,
      peopleById: pMap,
      parentsOf: new Map(),
      spousesOf: new Map([[deceasedUnknownDates.id, [livingUnknownBirth]]]),
      childrenOf: new Map([[deceasedUnknownDates.id, [livingUnknownBirth]]]),
      registerByPersonId: new Map([[deceasedUnknownDates.id, '1']]),
      volumeByPersonId: new Map([[deceasedUnknownDates.id, 1]]),
      edition: 'public',
    });
    expect(qfPublicStripsLiving?.groups).toHaveLength(1);
    expect(qfPublicStripsLiving?.partnerPersonId).toBeUndefined();

    // Quick Finder returns null when focal has no register number at all
    expect(
      buildModernFamilyQuickFinder({
        focalPersonId: deceasedUnknownDates.id,
        peopleById: pMap,
        parentsOf: new Map(),
        spousesOf: new Map(),
        childrenOf: new Map(),
        registerByPersonId: new Map(),
        volumeByPersonId: new Map(),
        edition: 'public',
      })
    ).toBeNull();
  });

  it('exercises split-section packer rebalancing, errata-only cluster, multi-gen Sec 3d descendants, partnerless hourglass, and ledger idempotency', async () => {
    const { bundle, siteConfig } = makeHourglassSyntheticFixture();

    // 1. Packer: tail rebalance when merged > maxContentLines AND section split across volumes -> (Part 1)/(Part 2)
    const rebalanced = packSectionsIntoBalancedVolumes({
      sections: [
        {
          id: 'big-sec',
          title: 'Large Ancestral Line',
          subtitle: 'Many entries',
          sectionKind: 'ancestral',
          trackPrefix: 'A-',
          entries: [
            { id: 'x1', clusterId: 'cx1', estimatedLines: 1450 },
            { id: 'x2', clusterId: 'cx2', estimatedLines: 1450 },
            { id: 'x3', clusterId: 'cx3', estimatedLines: 1450 },
            { id: 'x4', clusterId: 'cx4', estimatedLines: 550 },
          ],
        },
        {
          id: 'err-sec',
          title: 'Additions & Corrections',
          subtitle: 'Errata',
          sectionKind: 'continuation_errata',
          trackPrefix: '',
          entries: [],
          errataEntries: [
            {
              personId: 'x1',
              displayName: 'Arthur Alder',
              registerNumber: '1',
              priorVolumeNumber: 1,
              priorEditionYear: 2026,
              changes: ['Birth year corrected'],
            },
          ],
        },
      ],
      targetPagesPerVolume: 120,
      maxPagesPerVolume: 130,
      minTailPages: 60,
    });
    expect(rebalanced).toHaveLength(2);
    expect(rebalanced[0]?.sections[0]?.title).toBe('Large Ancestral Line (Part 1)');
    expect(rebalanced[1]?.sections[0]?.title).toBe('Large Ancestral Line (Part 2)');
    expect(rebalanced[0]?.entryCount).toBe(2);
    expect(rebalanced[1]?.entryCount).toBe(2);
    expect(rebalanced[1]?.sectionIds).toContain('err-sec');

    // 2. Multi-generation Section 3d new descendants (grandchild carried forward + great-grandchild living_child_listed)
    const baseIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        generatedAtIso: '2026-10-01T00:00:00Z',
        referenceYear: 2026,
      },
    });
    const baseFrozen = parseBookLedgerV2(baseIr.ledger);
    const multiGenCont = sequenceNgsqBook({
      people: [
        ...bundle.people,
        makeSyntheticPerson({
          id: 'p-new-g3',
          given: 'Milo',
          surname: 'Alder',
          birthYear: 2010,
          isLiving: true,
        }),
        makeSyntheticPerson({
          id: 'p-new-g3-sp',
          given: 'Faye',
          surname: 'Garland',
          birthYear: 2011,
          isLiving: true,
        }),
        makeSyntheticPerson({
          id: 'p-new-g4-married',
          given: 'Theo',
          surname: 'Alder',
          birthYear: 2036,
          isLiving: true,
        }),
        makeSyntheticPerson({
          id: 'p-new-g4-sp',
          given: 'Iris',
          surname: 'Mercer',
          birthYear: 2037,
          isLiving: true,
        }),
        makeSyntheticPerson({
          id: 'p-new-g4-unmarried',
          given: 'Jude',
          surname: 'Alder',
          birthYear: 2040,
          isLiving: true,
        }),
      ],
      kinship: [
        ...bundle.kinship,
        { from: 'p-desc-3-living', to: 'p-new-g3', relation: 'parent' },
        { from: 'p-new-g3', to: 'p-new-g3-sp', relation: 'spouse' },
        { from: 'p-new-g3', to: 'p-new-g4-married', relation: 'parent' },
        { from: 'p-new-g4-married', to: 'p-new-g4-sp', relation: 'spouse' },
        { from: 'p-new-g3', to: 'p-new-g4-unmarried', relation: 'parent' },
      ],
      events: bundle.events,
      siteConfig,
      edition: 'private',
      editionYear: 2086,
      strategy: 'hourglass',
      priorLedger: baseFrozen,
      continuationMode: true,
    });
    expect(multiGenCont.registerByPersonId.get('p-new-g3')).toBe('6');
    expect(multiGenCont.registerByPersonId.get('p-new-g4-married')).toBe('7');
    expect(multiGenCont.statusByPersonId.get('p-new-g4-unmarried')).toBe('living_child_listed');

    // 3. Partnerless hourglass anchor with two parents sharing surname (dedups section ID cleanly) + explicit track rootPersonId
    const pSingleAnchor = makeSyntheticPerson({
      id: 'p-s-anchor',
      given: 'Owen',
      surname: 'Alder',
      birthYear: 1920,
      deathYear: 1995,
    });
    const pDadSame = makeSyntheticPerson({
      id: 'p-s-dad',
      given: 'John',
      surname: 'Alder',
      birthYear: 1890,
      deathYear: 1960,
    });
    const pMomSame = makeSyntheticPerson({
      id: 'p-s-mom',
      given: 'Jane',
      surname: 'Alder',
      birthYear: 1892,
      deathYear: 1965,
    });
    const singleHg = sequenceNgsqBook({
      people: [pSingleAnchor, pDadSame, pMomSame],
      kinship: [
        { from: 'p-s-dad', to: 'p-s-anchor', relation: 'parent' },
        { from: 'p-s-mom', to: 'p-s-anchor', relation: 'parent' },
      ],
      siteConfig: {
        ...siteConfig,
        book: { strategy: 'hourglass', anchor: { primaryPersonId: 'p-s-anchor' } },
      },
      edition: 'public',
      editionYear: 2026,
      strategy: 'hourglass',
    });
    expect(singleHg.focalAnchor?.partnerId).toBeUndefined();
    expect(singleHg.sections.filter((s) => s.sectionKind === 'ancestral')).toHaveLength(2);

    const explicitRootHg = sequenceNgsqBook({
      people: [pSingleAnchor, pDadSame, pMomSame],
      kinship: [
        { from: 'p-s-dad', to: 'p-s-anchor', relation: 'parent' },
        { from: 'p-s-mom', to: 'p-s-anchor', relation: 'parent' },
      ],
      siteConfig: {
        ...siteConfig,
        book: {
          strategy: 'hourglass',
          anchor: { primaryPersonId: 'p-s-anchor' },
          alliedLines: {
            mode: 'explicit',
            tracks: [
              { id: 'tr-dad', prefix: 'A-', label: 'Paternal', rootPersonId: 'p-s-dad', lineageGroups: [] },
            ],
          },
        },
      },
      edition: 'public',
      editionYear: 2026,
      strategy: 'hourglass',
    });
    expect(explicitRootHg.registerByPersonId.get('p-s-dad')).toBe('A-1');

    // 4. Ledger finalization idempotency (re-applying same volume/year/section/status does not duplicate appearances)
    const packedSingle = packSectionsIntoBalancedVolumes({
      sections: singleHg.sections.map((s) => ({
        ...s,
        entries: s.entries.map((e) => ({ id: e.canonicalId, clusterId: e.clusterId, estimatedLines: 40 })),
      })),
      targetPagesPerVolume: 200,
      maxPagesPerVolume: 260,
    });
    const led1 = finalizeBookLedgerWithVolumes({ sequencing: singleHg, packedVolumes: packedSingle });
    const led2 = finalizeBookLedgerWithVolumes({
      sequencing: { ...singleHg, priorLedger: led1 },
      packedVolumes: packedSingle,
    });
    expect(led2.people['p-s-anchor']?.appearances).toHaveLength(1);
  });

  it('splits volumes by maxImagesPerVolume and reserves finalVolumeExtraBackMatterLines so the final volume stays bounded', () => {
    const imageHeavyEntries = Array.from({ length: 12 }, (_, i) => ({
      id: `p-img-${i + 1}`,
      clusterId: `c-img-${i + 1}`,
      estimatedLines: 120,
      imageCount: 50,
    }));
    const packedByImages = packSectionsIntoBalancedVolumes({
      sections: [
        {
          id: 'modern-gen',
          title: 'Modern Generation',
          subtitle: 'Photo-rich dossiers',
          sectionKind: 'descendant',
          trackPrefix: '',
          entries: imageHeavyEntries,
        },
      ],
      targetPagesPerVolume: 320,
      maxPagesPerVolume: 400,
      maxImagesPerVolume: 250,
    });
    expect(packedByImages.length).toBe(3);
    for (const vol of packedByImages) {
      const volImages = vol.sections
        .flatMap((s) => s.entries)
        .reduce((sum, e) => sum + (e.imageCount ?? 0), 0);
      expect(volImages).toBeLessThanOrEqual(250);
    }

    const backMatterEntries = Array.from({ length: 16 }, (_, i) => ({
      id: `p-bm-${i + 1}`,
      clusterId: `c-bm-${i + 1}`,
      estimatedLines: 900,
    }));
    const packedWithBackMatter = packSectionsIntoBalancedVolumes({
      sections: [
        {
          id: 'main-line',
          title: 'Main Line',
          subtitle: 'Biographies',
          sectionKind: 'descendant',
          trackPrefix: '',
          entries: backMatterEntries,
        },
      ],
      targetPagesPerVolume: 320,
      maxPagesPerVolume: 360,
      finalVolumeExtraBackMatterLines: 120 * 46,
    });
    expect(packedWithBackMatter.length).toBe(2);
    const finalVol = packedWithBackMatter[packedWithBackMatter.length - 1]!;
    expect(finalVol.estimatedLines + 120 * 46).toBeLessThanOrEqual(360 * 46);
  });
});
