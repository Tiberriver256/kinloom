import type {
  ArchiveBundle,
  ArchiveEvent,
  BookLedgerV2,
  KinloomSiteConfig,
  KinshipEdge,
  MediaItem,
  Narrative,
  Person,
  Place,
  SourceRecord,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  type AhnentafelPedigreeChart,
  buildAhnentafelPedigreeCharts,
  buildBranchLegend,
  buildChronologicalSortYears,
  buildSafeAncestralKinshipMaps,
  buildScopedKinshipIndex,
  classifyProofPrintLayout,
  collectNormalizedAltNamesAndPlaces,
  comparePeopleChronologically,
  computeGenerationalModel,
  deduplicateChronologicalEvents,
  groupScopedPeopleIntoChapters,
  indexScopedBookEntities,
  lookupImageDimensions,
  packPedigreeChartsIntoPlates,
  paginateBiographyContinuationPages,
  parseEdtfSortDate,
  parseImageBytesDimensions,
  parseImageDataUriDimensions,
  prepareBookArchive,
  resolveMediaPersonIds,
  type SelectedInlineProofExhibit,
  selectInlineBiographyProofMedia,
  selectScopedPeople,
  simulateContinuationVerticalPt,
} from './bookDataModel.js';
import type { RenderedNarrativeBlock } from './bookMarkdownProofs.js';
import {
  buildModernFamilyQuickFinder,
  finalizeBookLedgerWithVolumes,
  type NgsqSequencingResult,
  type PackableSection,
  packSectionsIntoBalancedVolumes,
  sequenceNgsqBook,
} from './ngsqSequencer.js';

function makePerson(id: string, fullName: string, overrides: Partial<Person> = {}): Person {
  const parts = fullName.trim().split(/\s+/);
  const birthEdtf = overrides.birth_edtf ?? '';
  const parsedBirthYear = /^\d{4}/.test(birthEdtf) ? Number.parseInt(birthEdtf.slice(0, 4), 10) : null;
  return {
    id,
    slug: id,
    full_name: fullName,
    given_name: overrides.given_name ?? parts[0] ?? fullName,
    surname: overrides.surname ?? (parts.length > 1 ? (parts[parts.length - 1] ?? '') : ''),
    alt_names: [],
    sex: 'M',
    is_living: false,
    birth_edtf: birthEdtf,
    death_edtf: '',
    portrait_url: null,
    branch: 'oakwood',
    lineage_group: 'ancestor',
    birth_year: parsedBirthYear,
    death_year: null,
    event_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

function makePlace(id: string, name: string, fullName?: string): Place {
  return {
    id,
    slug: id,
    name,
    full_name: fullName ?? name,
    event_count: 0,
    person_count: 0,
  } as unknown as Place;
}

function makeEvent(
  id: string,
  title: string,
  edtfDate: string,
  overrides: Partial<ArchiveEvent> = {}
): ArchiveEvent {
  return {
    id,
    slug: id,
    title,
    edtf_date: edtfDate,
    category: 'residence',
    place_id: null,
    participants: [],
    sources: [],
    ...overrides,
  } as unknown as ArchiveEvent;
}

function makeMedia(
  id: string,
  kind: MediaItem['kind'],
  file: string,
  overrides: Partial<MediaItem> = {}
): MediaItem {
  return {
    id,
    kind,
    file,
    caption: `${id} caption`,
    source_id: null,
    provenance: null,
    ...overrides,
  };
}

function makeNarrative(id: string, title: string, overrides: Partial<Narrative> = {}): Narrative {
  return {
    id,
    slug: id,
    title,
    summary: `Summary for ${title}.`,
    body_md: `Narrative body for ${title}.`,
    subject_person_id: null,
    person_ids: [],
    event_ids: [],
    place_ids: [],
    media_ids: [],
    source_ids: [],
    tags: [],
    ...overrides,
  } as unknown as Narrative;
}

function makeSiteMetadata(overrides: Partial<KinloomSiteConfig['site']> = {}): KinloomSiteConfig['site'] {
  return {
    title: 'Oakwood Family Archive',
    familyName: 'Oakwood',
    gedcomSourceName: 'Synthetic Oakwood Archive',
    description: '',
    canonicalUrl: 'https://archive.example.com',
    footerCredit: 'Steward (steward@example.org)',
    ...overrides,
  };
}

function makeSiteConfig(overrides: Partial<KinloomSiteConfig> = {}): KinloomSiteConfig {
  return {
    schemaVersion: 1,
    site: makeSiteMetadata(),
    branches: [],
    lineageSections: [],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: { center: [0, 0], zoom: 4 },
    privacy: {
      publicMode: true,
      livingCutoffYears: 110,
      stripLivingPortraits: true,
      privateModeShowsBirthDate: true,
      redactUnverifiedLiving: false,
      excludeLivingFromSearch: true,
    },
    ...overrides,
  } as unknown as KinloomSiteConfig;
}

function makeBundle(overrides: Partial<ArchiveBundle> = {}): ArchiveBundle {
  return {
    people: [],
    kinship: [],
    events: [],
    places: [],
    sources: [],
    media: [],
    narratives: [],
    residence_spans: [],
    ...overrides,
  } as unknown as ArchiveBundle;
}

function makeBlock(
  kind: RenderedNarrativeBlock['kind'],
  plainText: string,
  overrides: Partial<RenderedNarrativeBlock> = {}
): RenderedNarrativeBlock {
  return {
    kind,
    html: `<p>${plainText}</p>`,
    plainText,
    proofRefs: [],
    ...overrides,
  };
}

function makeExhibit(
  id: string,
  layout: SelectedInlineProofExhibit['layout'],
  aspectRatio: number,
  mediaOverrides: Partial<MediaItem> = {},
  afterBlockIndex?: number
): SelectedInlineProofExhibit {
  return {
    media: makeMedia(id, 'document_scan', `media/${id}.png`, mediaOverrides),
    layout,
    aspectRatio,
    figNum: 1,
    footnoteNums: [],
    placement: 'continuation-inline',
    ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
  };
}

function makePngBytes(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(24);
  buf[0] = 0x89;
  buf[1] = 0x50;
  buf[2] = 0x4e;
  buf[3] = 0x47;
  buf[4] = 0x0d;
  buf[5] = 0x0a;
  buf[6] = 0x1a;
  buf[7] = 0x0a;
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return new Uint8Array(buf);
}

function makeWebpVp8xBytes(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(32);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  const w = Math.max(0, width - 1);
  const h = Math.max(0, height - 1);
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return new Uint8Array(buf);
}

function makeWebpVp8Bytes(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(32);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt16LE(width & 0x3fff, 26);
  buf.writeUInt16LE(height & 0x3fff, 28);
  return new Uint8Array(buf);
}

function makeWebpVp8lBytes(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(32);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  const w = width - 1;
  const h = height - 1;
  buf[21] = w & 0xff;
  buf[22] = ((w >> 8) & 0x3f) | ((h & 0x03) << 6);
  buf[23] = (h >> 2) & 0xff;
  buf[24] = (h >> 10) & 0x0f;
  return new Uint8Array(buf);
}

function makeJpegSof0Bytes(width: number, height: number): Uint8Array {
  const buf = Buffer.from([
    0xff,
    0xd8, // SOI
    0xff,
    0xd0, // RST0 (standalone marker, skipped)
    0xff,
    0xff, // fill byte
    0xff,
    0xc0, // SOF0
    0x00,
    0x11, // segment length 17
    0x08, // precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
  return new Uint8Array(buf);
}

describe('bookDataModel uncovered branches', () => {
  it('parses structured, short, fallback, and invalid EDTF dates and sorts people without birth years', () => {
    expect(parseEdtfSortDate('99')).toBeNull();
    expect(parseEdtfSortDate('-0500')).toEqual({ year: -500, month: null, day: null });
    expect(parseEdtfSortDate('1840-XX-15')).toEqual({ year: 1840, month: null, day: null });
    expect(parseEdtfSortDate('before 1840')).toEqual({ year: 1840, month: null, day: null });
    expect(parseEdtfSortDate('undated record')).toBeNull();
    expect(parseEdtfSortDate('1900-13-02')).toEqual({ year: 1900, month: null, day: null });

    const undatedA = makePerson('p-a', 'Alex Garcia', { birth_edtf: '', birth_year: null });
    const undatedB = makePerson('p-b', 'Taylor Brown', { birth_edtf: '', birth_year: null });
    const dated = makePerson('p-c', 'Morgan Lee', { birth_edtf: '1880', birth_year: Number.NaN });
    expect(comparePeopleChronologically(dated, undatedA)).toBeLessThan(0);
    expect(comparePeopleChronologically(undatedA, dated)).toBeGreaterThan(0);
    expect(comparePeopleChronologically(undatedA, undatedB)).toBeLessThan(0);
  });

  it('computes generational model with child/spouse edges and undated secondary components', () => {
    const founder = makePerson('p-1', 'Sidney Jones', { birth_edtf: '1800', death_edtf: '1870' });
    const spouse = makePerson('p-2', 'Taylor Brown', { sex: 'F', birth_edtf: '1805', death_edtf: '1875' });
    const child = makePerson('p-3', 'Alex Garcia', { birth_edtf: '1830', death_edtf: '1900' });
    const undatedCompA = makePerson('p-u1', 'Zhang Wei', { birth_edtf: '' });
    const undatedCompB = makePerson('p-u2', 'Morgan Lee', { birth_edtf: '' });
    const fullPeople = [founder, spouse, child, undatedCompA, undatedCompB];
    const fullKinship: KinshipEdge[] = [
      { from: child.id, to: founder.id, relation: 'child' },
      { from: founder.id, to: spouse.id, relation: 'spouse' },
      { from: undatedCompA.id, to: undatedCompB.id, relation: 'spouse' },
    ];

    const model = computeGenerationalModel({
      fullPeople,
      fullKinship,
      scopedPeople: fullPeople,
      scopedKinship: fullKinship,
    });
    expect(model.generationByPersonId.get(founder.id)).toBe(0);
    expect(model.generationByPersonId.get(spouse.id)).toBe(0);
    expect(model.generationByPersonId.get(child.id)).toBe(1);
    expect(model.generationByPersonId.get(undatedCompA.id)).toBe(0);
    expect(model.spousesByPersonId.get(founder.id)).toEqual([spouse.id]);
    expect(model.parentsByPersonId.get(child.id)).toEqual([founder.id]);
  });

  it('builds branch legends with configured lineageGroups and auto-derived branch fallbacks', () => {
    const cfg = makeSiteConfig({
      branches: [
        { id: 'alder', label: 'Alder Line', lineageGroups: ['alder_core'] },
        { id: 'oak', label: 'Oak Line' },
        { id: 'birch', label: 'Birch Line' },
        { id: 'cedar', label: 'Cedar Line' },
        { id: 'elm', label: 'Elm Line' },
      ] as KinloomSiteConfig['branches'],
    });
    const configured = buildBranchLegend([], cfg);
    expect(configured.legend).toHaveLength(4);
    expect(configured.colorForPerson({ branch: '', lineage_group: 'alder_core' })).toBe('#1B2A4A');
    expect(configured.colorForPerson({ branch: 'oak-west', lineage_group: '' })).toBe('#8C4A32');
    expect(configured.colorForPerson({ branch: 'unknown', lineage_group: '' })).toBe('#1B2A4A');

    const autoPeople = [
      makePerson('p-1', 'Sidney Jones', { branch: 'north_branch', lineage_group: '' }),
      makePerson('p-2', 'Alex Garcia', { branch: 'north_branch', lineage_group: '' }),
      makePerson('p-3', 'Zhang Wei', {
        branch: undefined as unknown as string,
        lineage_group: undefined as unknown as string,
      }),
      makePerson('p-4', 'Taylor Brown', { branch: '   ', lineage_group: '   ' }),
    ];
    const auto = buildBranchLegend(autoPeople);
    expect(auto.legend.map((l) => l.label)).toEqual(['North Branch', 'Primary Line']);
    expect(auto.colorForPerson({ branch: 'north_branch', lineage_group: '' })).toBe('#1B2A4A');
  });

  it('builds Ahnentafel charts covering unassigned parents, adoption, depth cap, place compaction, and stacked plates', () => {
    // 16-generation chain to hit countAncestorsAndDepth depth >= 14 guard
    const chainPeople: Person[] = [];
    const chainKinship: KinshipEdge[] = [];
    for (let g = 0; g < 16; g += 1) {
      chainPeople.push(
        makePerson(`gen-${g}`, `Sidney Gen${g} Oakwood`, {
          sex: g % 2 === 0 ? 'M' : 'F',
          birth_edtf: `${1900 - g * 25}`,
          death_edtf: `${1970 - g * 25}`,
          lineage_group: g === 0 ? 'pivot_line' : 'ancestor',
        })
      );
      if (g > 0) {
        chainKinship.push({ from: `gen-${g}`, to: `gen-${g - 1}`, relation: 'parent' });
      }
    }

    // Dual adoptive/biological parents plus unassigned-sex parents for chart 1A/1B
    const adoptedRoot = makePerson('root-a', 'Morgan Lee', {
      branch: 'oakwood',
      lineage_group: 'pivot',
      alt_names: ['Morgan Birch'],
      birth_edtf: '1880',
      death_edtf: '1950',
      primary_place_id: 'pl-london',
    });
    const adoptFather = makePerson('adopt-f', 'Sidney Oakwood', {
      sex: 'U',
      branch: 'oakwood',
      surname: 'Oakwood',
      lineage_group: 'adoptive_family',
      birth_edtf: '1850',
      death_edtf: '1920',
      primary_place_id: 'pl-us',
    });
    const adoptMother = makePerson('adopt-m', 'Taylor Oakwood', {
      sex: 'U',
      branch: 'oakwood',
      surname: 'Oakwood',
      lineage_group: 'adoptive_family',
      birth_edtf: '1852',
      death_edtf: '1924',
      primary_place_id: 'pl-empty',
    });
    const bioFather = makePerson('bio-f', 'Alex Birch', {
      sex: 'M',
      branch: 'birch',
      surname: 'Birch',
      lineage_group: 'biological_line',
      birth_edtf: '1848',
      death_edtf: '1918',
      primary_place_id: 'pl-long-a',
    });
    const bioMother = makePerson('bio-m', 'Zhang Wei', {
      sex: 'F',
      branch: 'birch',
      surname: 'Wei',
      lineage_group: 'biological_line',
      birth_edtf: '1851',
      death_edtf: '1921',
      primary_place_id: 'pl-foreign',
    });
    const adoptOnlyGrandchild = makePerson('adopt-only', 'Jordan Oakwood', {
      branch: 'oakwood',
      lineage_group: 'bio_child',
      birth_edtf: '1905',
      death_edtf: '1980',
    });
    const adoptOnlyParent = makePerson('adopt-only-p', 'Casey Oakwood', {
      branch: 'oakwood',
      lineage_group: 'adoptive_parent',
      birth_edtf: '1875',
      death_edtf: '1945',
    });
    const spouseAnchor = makePerson('spouse-root', 'Riley Garland', {
      sex: 'F',
      branch: 'garland',
      birth_edtf: '1882',
      death_edtf: '1955',
    });
    const spouseParent = makePerson('spouse-p1', 'Drew Garland', {
      sex: 'M',
      branch: 'garland',
      birth_edtf: '1855',
      death_edtf: '1930',
    });
    const spouseBioParent = makePerson('spouse-p2', 'Pat Mercer', {
      sex: 'F',
      branch: 'mercer',
      lineage_group: 'adoptive_garland',
      birth_edtf: '1856',
      death_edtf: '1931',
    });

    const places: Place[] = [
      makePlace('pl-london', 'London', 'London, England'),
      makePlace('pl-us', 'Pine Township', 'Pine Township, County Seat, Michigan, United States'),
      makePlace('pl-empty', 'Empty', '()'),
      makePlace(
        'pl-long-a',
        'VeryLongDistrictTownName',
        'VeryLongDistrictTownName, OuterSubRegion, FarProvince, CountryName'
      ),
      makePlace(
        'pl-long-b',
        'AnotherVeryLongMunicipality',
        'AnotherVeryLongMunicipality, District, Province, Kingdom'
      ),
      makePlace('pl-foreign', 'Hamlet', 'Hamlet, Parish, Sweden'),
    ];

    const events: ArchiveEvent[] = [
      makeEvent('ev-birth-title', 'Birth of Morgan Lee in London', '1880-05-01', {
        category: 'other',
        place_id: 'pl-london',
        participants: [{ person_id: adoptedRoot.id, role: '' }],
      }),
      makeEvent('ev-witness', 'Death witness note', '1950-01-01', {
        category: 'death',
        place_id: 'pl-us',
        participants: [{ person_id: adoptedRoot.id, role: 'witness' }],
      }),
      makeEvent('ev-bio-birth', 'Birth of Alex Birch', '1848-03-01', {
        category: 'birth',
        place_id: 'pl-long-a',
        participants: [{ person_id: bioFather.id, role: 'principal' }],
      }),
      makeEvent('ev-bio-death', 'Death of Alex Birch', '1918-09-01', {
        category: 'death',
        place_id: 'pl-long-b',
        participants: [{ person_id: bioFather.id, role: 'subject' }],
      }),
    ];

    const allPeople = [
      adoptedRoot,
      adoptFather,
      adoptMother,
      bioFather,
      bioMother,
      adoptOnlyGrandchild,
      adoptOnlyParent,
      spouseAnchor,
      spouseParent,
      spouseBioParent,
      ...chainPeople,
    ];
    const allKinship: KinshipEdge[] = [
      { from: adoptFather.id, to: adoptedRoot.id, relation: 'parent' },
      { from: adoptMother.id, to: adoptedRoot.id, relation: 'parent' },
      { from: bioFather.id, to: adoptedRoot.id, relation: 'parent' },
      { from: bioMother.id, to: adoptedRoot.id, relation: 'parent' },
      { from: 'missing-parent-id', to: adoptedRoot.id, relation: 'parent' },
      { from: adoptOnlyParent.id, to: adoptOnlyGrandchild.id, relation: 'parent' },
      { from: adoptedRoot.id, to: spouseAnchor.id, relation: 'spouse' },
      { from: spouseParent.id, to: spouseAnchor.id, relation: 'parent' },
      { from: spouseBioParent.id, to: spouseAnchor.id, relation: 'parent' },
      { from: chainPeople[0]?.id ?? 'gen-0', to: bioFather.id, relation: 'parent' },
      ...chainKinship,
    ];

    const pedigree = buildAhnentafelPedigreeCharts({
      fullPeople: allPeople,
      fullKinship: allKinship,
      scopedPeople: allPeople,
      scopedKinship: allKinship,
      places,
      events,
      rootPersonId: adoptedRoot.id,
      maxCharts: 10,
    });

    const chart1A = pedigree.charts.find((c) => c.chartCode === 'Chart 1A');
    const chart1B = pedigree.charts.find((c) => c.chartCode === 'Chart 1B');
    expect(chart1A).toBeDefined();
    expect(chart1B).toBeDefined();
    expect(chart1A?.slots[0]?.companionChartRef).toContain('Chart 1B');
    expect(chart1B?.slots[0]?.birthNameNote).toBe('b. Morgan Birch');
    expect(chart1A?.slots[0]?.vitalPlaces).toBe('London, England');
    expect(chart1B?.slots.find((s) => s.personId === bioFather.id)?.vitalPlaces?.length).toBeLessThanOrEqual(
      34
    );

    const autoPivot = buildAhnentafelPedigreeCharts({
      fullPeople: [adoptOnlyGrandchild, adoptOnlyParent],
      fullKinship: [{ from: adoptOnlyParent.id, to: adoptOnlyGrandchild.id, relation: 'parent' }],
      scopedPeople: [adoptOnlyGrandchild, adoptOnlyParent],
      scopedKinship: [{ from: adoptOnlyParent.id, to: adoptOnlyGrandchild.id, relation: 'parent' }],
    });
    expect(autoPivot.charts[0]?.connectors[0]?.kind).toBe('adoptive');

    const infantOnly = makePerson('infant-1', 'Infant Oakwood', { birth_edtf: '1900', death_edtf: '1901' });
    const infantChart = buildAhnentafelPedigreeCharts({
      fullPeople: [infantOnly],
      fullKinship: [],
      scopedPeople: [infantOnly],
      scopedKinship: [],
    });
    expect(infantChart.charts).toHaveLength(1);

    // Pack sparse continuation charts into stacked-1plus2 and stacked-2up plates
    const mkChart = (
      chartCode: string,
      parentChartCode: string | undefined,
      slotCount: number,
      maxDepth: 1 | 2 | 3 | 4,
      backRef?: string
    ): AhnentafelPedigreeChart => ({
      chartId: chartCode.toLowerCase().replace(/\s+/g, '-'),
      chartCode,
      title: chartCode,
      subtitle: `${chartCode} subtitle`,
      maxDepth,
      ...(parentChartCode ? { parentChartCode } : {}),
      ...(backRef ? { backRef } : {}),
      rootPersonId: 'root-a',
      slots: Array.from({ length: slotCount }, (_, idx) => ({
        ahnentafelNum: idx + 1,
        col: (idx === 0 ? 0 : idx <= 2 ? 1 : 2) as 0 | 1 | 2 | 3,
        rowInCol: 0,
        personId: `p-${idx}`,
        name: `Person ${idx}`,
        lifespan: '1850–1920',
        branchColor: '#1B2A4A',
        isRedactedLiving: false,
      })),
      connectors: [],
    });

    const packed1Plus2 = packPedigreeChartsIntoPlates([
      mkChart('Chart 1', undefined, 5, 3),
      mkChart('Chart 2', 'Chart 1', 3, 2, '← From Chart 1, #8'),
      mkChart('Chart 3', 'Chart 1', 3, 2, '← From Chart 1, #9'),
      mkChart('Chart 4', 'Chart 1', 3, 2, '← From Chart 1, #10'),
      mkChart('Chart 5', 'Chart 1', 3, 2, '← From Chart 1, #11'),
      mkChart('Chart 6', 'Chart 1', 3, 2, '← From Chart 1, #12'),
    ]);
    expect(packed1Plus2.map((p) => p.layout)).toEqual(['single', 'stacked-1plus2', 'stacked-2up']);
  });

  it('deduplicates same-year residence events using event_kind fallback key', () => {
    const ev1 = makeEvent('ev-1', '1900 residence entry', '1900', {
      category: '',
      event_kind: 'residence_anchor',
      sources: [{ source_id: 'src-1', confidence: 'low' }],
    } as Partial<ArchiveEvent>);
    const ev2 = makeEvent('ev-2', '1900 census enumeration', '1900', {
      category: '',
      event_kind: 'residence_anchor',
      sources: [{ source_id: 'src-2', confidence: 'high' }],
    } as Partial<ArchiveEvent>);
    const deduped = deduplicateChronologicalEvents([ev1, ev2]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.id).toBe('ev-2');
  });

  it('parses PNG, WebP (VP8X/VP8/VP8L), JPEG, data URIs with cache eviction, and image dimension lookups', () => {
    expect(parseImageBytesDimensions(makePngBytes(120, 80))).toEqual({
      width: 120,
      height: 80,
      aspectRatio: 1.5,
    });
    expect(parseImageBytesDimensions(makePngBytes(0, 80))).toBeNull();

    expect(parseImageBytesDimensions(makeWebpVp8xBytes(300, 200))).toEqual({
      width: 300,
      height: 200,
      aspectRatio: 1.5,
    });
    expect(parseImageBytesDimensions(makeWebpVp8Bytes(400, 200))).toEqual({
      width: 400,
      height: 200,
      aspectRatio: 2,
    });
    expect(parseImageBytesDimensions(makeWebpVp8Bytes(0, 200))).toBeNull();
    expect(parseImageBytesDimensions(makeWebpVp8lBytes(160, 160))).toEqual({
      width: 160,
      height: 160,
      aspectRatio: 1,
    });

    expect(parseImageBytesDimensions(makeJpegSof0Bytes(640, 480))).toEqual({
      width: 640,
      height: 480,
      aspectRatio: 1.333,
    });
    expect(
      parseImageBytesDimensions(
        new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
      )
    ).toBeNull();
    expect(
      parseImageBytesDimensions(
        new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
      )
    ).toBeNull();

    const pngB64 = Buffer.from(makePngBytes(200, 100)).toString('base64');
    const shortUri = `data:image/png;base64,${pngB64}`;
    expect(parseImageDataUriDimensions(shortUri)).toEqual({ width: 200, height: 100, aspectRatio: 2 });
    expect(parseImageDataUriDimensions(shortUri)).toEqual({ width: 200, height: 100, aspectRatio: 2 });
    expect(parseImageDataUriDimensions('data:image/png;base64')).toBeNull();

    const longUri = `data:image/png;base64,${pngB64}${'A'.repeat(300)}`;
    expect(parseImageDataUriDimensions(longUri)).toEqual({ width: 200, height: 100, aspectRatio: 2 });

    // Trigger DATA_URI_DIMS_CACHE eviction (>= 512 entries)
    for (let i = 0; i < 515; i += 1) {
      parseImageDataUriDimensions(`data:image/png;base64,evict-${i}`);
    }

    expect(classifyProofPrintLayout(null, 'document_scan', undefined)).toEqual({
      layout: 'landscape-card',
      aspectRatio: 1.45,
    });

    expect(
      lookupImageDimensions('https://archive.example.com/media/my%20scan.png?v=2', {
        'my scan.png': { widthPx: 500, heightPx: 250 },
      })
    ).toEqual({ width: 500, height: 250, aspectRatio: 2 });
  });

  it('selects inline biography proof media with lifespan filtering, source matching, and diversity scoring', () => {
    const preBirthMedia = makeMedia('m-early', 'record_scan', 'media/early.png', {
      date_edtf: '1810',
      person_id: 'p-1',
    });
    const postDeathNonPosthumous = makeMedia('m-late', 'record_scan', 'media/late.png', {
      date_edtf: '1930',
      caption: 'Town parade photo',
      person_id: 'p-1',
    });
    const postDeathProbate = makeMedia('m-probate', 'document_scan', 'media/probate.png', {
      date_edtf: '1912',
      caption: 'Estate probate inventory',
      person_id: 'p-1',
    });
    const otherPersonScan = makeMedia('m-other', 'document_scan', 'media/other.png', {
      person_id: 'p-2',
    });
    const kindlessScan = makeMedia('m-kindless', '' as MediaItem['kind'], 'media/kindless.png', {
      person_id: 'p-1',
    });
    const censusStrip = makeMedia('m-census', 'document_scan', 'media/census.png', {
      caption: '1880 population schedule census',
      person_id: 'p-1',
    });

    const allMedia = [
      preBirthMedia,
      postDeathNonPosthumous,
      postDeathProbate,
      otherPersonScan,
      kindlessScan,
      censusStrip,
    ];
    const mediaById = new Map(allMedia.map((m) => [m.id, m]));
    const mediaBySourceId = new Map<string, readonly MediaItem[]>([
      ['src-shared', [otherPersonScan, postDeathProbate]],
      ['src-other-only', [otherPersonScan]],
    ]);

    const blocks: RenderedNarrativeBlock[] = [
      makeBlock('paragraph', 'Opening line.'),
      makeBlock('paragraph', 'Mid continuation citing probate and census.', {
        proofRefs: [
          { sourceId: 'src-shared', footnoteNum: 1 },
          { sourceId: 'src-other-only', footnoteNum: 2 },
          { sourceId: 'src-direct', mediaId: 'm-kindless', footnoteNum: 3 },
        ],
      }),
      makeBlock('paragraph', 'Later continuation re-citing probate.', {
        proofRefs: [
          { sourceId: 'src-direct', mediaId: 'm-probate', footnoteNum: 4 },
          { sourceId: 'src-direct', mediaId: 'm-census', footnoteNum: 5 },
        ],
      }),
    ];

    const selected = selectInlineBiographyProofMedia({
      personId: 'p-1',
      personBirthYear: 1850,
      personDeathYear: 1910,
      blocks,
      openingBlockCount: 1,
      personMedia: allMedia,
      mediaById,
      mediaBySourceId,
      hasPortraitCameo: true,
      isRenderableUri: (uri) => Boolean(uri),
      maxContinuationExhibits: 4,
    });

    expect(selected.embeddedMediaIds.has('m-early')).toBe(false);
    expect(selected.embeddedMediaIds.has('m-late')).toBe(false);
    expect(selected.embeddedMediaIds.has('m-probate')).toBe(true);
  });

  it('simulates vertical height and paginates biography continuations across narrow, panoramic, and capped event pages', () => {
    expect(
      simulateContinuationVerticalPt([], {
        colCount: 2,
        charsPerColLine: 58,
        contentWidthPt: 500,
        colWidthPt: 240,
        isCompactHeight: false,
        isNarrowPortrait: false,
      })
    ).toBe(0);

    const trailingHeadingItems = [
      { type: 'block' as const, block: makeBlock('paragraph', 'A short paragraph.', { html: '' }) },
      { type: 'block' as const, block: makeBlock('heading', 'Trailing Heading') },
    ];
    const h2 = simulateContinuationVerticalPt(trailingHeadingItems, {
      colCount: 2,
      charsPerColLine: 58,
      contentWidthPt: 500,
      colWidthPt: 240,
      isCompactHeight: false,
      isNarrowPortrait: false,
    });
    expect(h2).toBeGreaterThan(20);

    const headingOnly = simulateContinuationVerticalPt(
      [{ type: 'block' as const, block: makeBlock('heading', 'Lone Heading') }],
      {
        colCount: 2,
        charsPerColLine: 58,
        contentWidthPt: 500,
        colWidthPt: 240,
        isCompactHeight: false,
        isNarrowPortrait: false,
      }
    );
    expect(headingOnly).toBeGreaterThan(10);

    const zeroAspectExhibits: SelectedInlineProofExhibit[] = [
      makeExhibit('ex-pan', 'panoramic-strip', 0, {
        caption: '',
        date_edtf: '1892-01-01',
        provenance: 'Archive Box 4, Folder 2',
      }),
      makeExhibit('ex-por', 'portrait-card', 0, {
        caption: 'Portrait record 1892',
        date_edtf: '1892',
        provenance: 'County Register',
      }),
      makeExhibit('ex-land', 'landscape-card', 0, {
        caption: '',
        date_edtf: undefined,
        provenance: null,
      }),
    ];
    const withExhibits = simulateContinuationVerticalPt(
      zeroAspectExhibits.map((exhibit) => ({ type: 'proof' as const, exhibit })),
      {
        colCount: 1,
        charsPerColLine: 60,
        contentWidthPt: 320,
        colWidthPt: 320,
        isCompactHeight: true,
        isNarrowPortrait: true,
      }
    );
    expect(withExhibits).toBeGreaterThan(200);

    expect(
      paginateBiographyContinuationPages({
        continuationBlocks: [],
        blockIndexOffset: 0,
        continuationExhibits: [],
        overflowEventCount: 0,
      })
    ).toEqual([]);

    const standaloneEvents = paginateBiographyContinuationPages({
      continuationBlocks: [],
      blockIndexOffset: 0,
      continuationExhibits: [],
      overflowEventCount: 40,
      maxColPt: 400,
      charsPerColLine: 62,
    });
    expect(standaloneEvents.length).toBeGreaterThan(1);
    expect(standaloneEvents.reduce((sum, p) => sum + (p.eventCount ?? 0), 0)).toBe(40);

    const blocks = Array.from({ length: 6 }, (_, i) =>
      makeBlock('paragraph', `Biographical paragraph ${i} `.repeat(12))
    );
    const capped = paginateBiographyContinuationPages({
      continuationBlocks: blocks,
      blockIndexOffset: 1,
      continuationExhibits: zeroAspectExhibits,
      overflowEventCount: 25,
      maxPages: 2,
      maxColPt: 500,
      charsPerColLine: 55,
      overflowEventRowHeightsPt: Array.from({ length: 25 }, () => 30),
    });
    expect(capped.length).toBeLessThanOrEqual(2);
    expect(capped.some((p) => p.includeOverflowEvents)).toBe(true);
  });

  it('scopes people, computes sort years, groups chapters, and preserves privacy in safe kinship maps', () => {
    const p1 = makePerson('p-1', 'Sidney Jones', {
      branch: 'other',
      lineage_group: 'oakwood',
      surname: 'Oakwood',
      birth_edtf: '',
      birth_year: null,
    });
    const p2 = makePerson('p-2', 'Alex Garcia', {
      branch: 'other',
      lineage_group: 'sub_oak',
      surname: 'Garcia',
      birth_edtf: '1850',
    });
    const p3 = makePerson('p-3', 'Zhang Wei', {
      branch: 'other',
      lineage_group: 'other_grp',
      surname: 'Oakwood',
      birth_edtf: '1875',
    });
    const pLiving = makePerson('p-live', 'Taylor Brown', {
      is_living: true,
      birth_edtf: '2000',
    });
    const pLivingSanitized = makePerson('p-live', 'Taylor Brown', {
      is_living: true,
      birth_edtf: '2000',
      full_name: 'Taylor Brown',
      primary_place_id: null,
    });
    const pLivingExtra = makePerson('p-live-2', 'Morgan Lee', {
      is_living: true,
      birth_edtf: '1998',
    });

    const events = [
      makeEvent('ev-1', 'Tax record', '1842', { participants: [{ person_id: p1.id, role: 'subject' }] }),
    ];
    const sortYears = buildChronologicalSortYears([p1, p2, p3], [], events);
    expect(sortYears.get(p1.id)).toBe(1842);

    const cfg = makeSiteConfig({
      branches: [
        { id: 'oakwood', label: 'Oakwood Line', description: 'Oakwood settlers', lineageGroups: ['sub_oak'] },
      ] as KinloomSiteConfig['branches'],
    });
    const scoped = selectScopedPeople({
      people: [p1, p2, p3],
      kinship: [
        { from: p1.id, to: p2.id, relation: 'parent' },
        { from: p2.id, to: p1.id, relation: 'parent' },
      ],
      events,
      siteConfig: cfg,
      branchId: 'oakwood',
      rootPersonId: p2.id,
    });
    expect(scoped.people.map((p) => p.id)).toContain(p1.id);

    const fallbackChapters = groupScopedPeopleIntoChapters(
      [p1, makePerson('p-nogrp', 'Jordan', { lineage_group: '' })],
      cfg,
      {
        minimalConfigFallbackFamilyName: 'Oakwood',
      }
    );
    expect(fallbackChapters.length).toBeGreaterThanOrEqual(2);

    const cfgSections = makeSiteConfig({
      branches: [
        { id: 'oakwood', label: 'Oakwood Line', description: 'Oakwood settlers' },
        { id: 'garland', label: 'Garland Line', description: 'Garland settlers' },
      ] as KinloomSiteConfig['branches'],
      lineageSections: [
        { id: 'sec-shared-1', title: 'Oakwood Shared', branchId: 'oakwood', lineageGroups: ['shared'] },
        { id: 'sec-shared-2', title: 'Garland Shared', branchId: 'garland', lineageGroups: ['shared'] },
        { id: 'sec-branch', title: 'Oakwood Branch', branchId: 'oakwood', lineageGroups: [] },
      ] as KinloomSiteConfig['lineageSections'],
    });
    const sectionChapters = groupScopedPeopleIntoChapters(
      [
        makePerson('sp-1', 'Alpha', { branch: 'garland', lineage_group: 'shared' }),
        makePerson('sp-2', 'Beta', { branch: 'oakwood', lineage_group: '' }),
      ],
      cfgSections,
      { useBranchDescriptionFallback: true }
    );
    expect(sectionChapters.find((c) => c.id === 'sec-shared-2')?.people.map((p) => p.id)).toEqual(['sp-1']);
    expect(sectionChapters.find((c) => c.id === 'sec-branch')?.subtitle).toBe('Oakwood settlers');

    const safeMaps = buildSafeAncestralKinshipMaps({
      rawFullPeople: [p1, pLiving, pLivingExtra],
      rawFullKinship: [{ from: p1.id, to: pLiving.id, relation: 'parent' }],
      redactedPeople: [pLivingSanitized],
      includeLiving: true,
      preferRedactedPeopleWhenIncludingLiving: true,
      referenceYear: 2026,
    });
    expect(safeMaps.safeFullPersonById.get('p-live')?.primary_place_id).toBeNull();
    expect(safeMaps.safeFullPersonById.has('p-live-2')).toBe(false);
    expect(safeMaps.safeFullPersonById.has(p1.id)).toBe(true);
  });

  it('prepares book archive with title family extraction, subtitle rewriting, indexing, kinship generations, and place fallbacks', () => {
    const p1 = makePerson('p-1', 'Sidney Jones', {
      birth_edtf: '1850',
      death_edtf: '1920',
      alt_names: ['Sidney Jones', '  ', 'S. Jones'],
      primary_place_id: 'pl-1',
    });
    const pSpouse = makePerson('p-sp', 'Alex Garcia', { birth_edtf: '1852', death_edtf: '1922' });
    const pChild = makePerson('p-ch', 'Zhang Wei', { birth_edtf: '1880', death_edtf: '1950' });
    const pRootlessSpouse = makePerson('p-rs', 'Taylor Brown', { birth_edtf: '1882', death_edtf: '1955' });
    const bundle = makeBundle({
      people: [p1, pSpouse, pChild, pRootlessSpouse],
      kinship: [
        { from: p1.id, to: pChild.id, relation: 'parent' },
        { from: pChild.id, to: pRootlessSpouse.id, relation: 'spouse' },
      ],
      events: [
        makeEvent('ev-unlinked', 'General Archive Note', '1860', { participants: [] }),
        makeEvent('ev-dup', 'Duplicate Participant', '1870', {
          participants: [
            { person_id: p1.id, role: 'subject' },
            { person_id: p1.id, role: 'witness' },
          ],
        }),
      ],
      places: [makePlace('pl-1', 'Millbrook', undefined), makePlace('pl-2', 'Harbor', '')],
      sources: [{ id: 'src-1', title: 'Register' } as unknown as SourceRecord],
      narratives: [
        makeNarrative('n-ded', 'Dedicated Essay', {
          subject_person_id: p1.id,
          person_ids: [p1.id, pChild.id],
        }),
        makeNarrative('n-shared', 'Shared Essay', {
          subject_person_id: undefined,
          person_ids: [p1.id, pChild.id],
        }),
        makeNarrative('n-empty', 'Empty Essay', { subject_person_id: undefined, person_ids: [] }),
      ],
    });

    const cfg = makeSiteConfig({
      site: makeSiteMetadata({
        title: 'Custom Site Title',
        familyName: '',
        description: 'FAMILY HISTORY EXPLORER & Family history explorer',
      }),
    });

    const prepared = prepareBookArchive({
      bundle,
      siteConfig: cfg,
      edition: 'public',
      referenceYear: 2026,
      title: 'The  Oakwood\n  Family Archive',
      useSiteTitleForFamilyNameFallback: true,
      useRedactedPeopleForSubtitleSpan: true,
      rewriteExplorerSubtitle: true,
      excludeLivingFromScopedPeople: false,
      resolveMediaPersonIds,
    });
    expect(prepared.familyName).toContain('Oakwood');
    expect(prepared.subtitle).toContain('FAMILY HISTORY CHRONICLE');
    expect(prepared.subtitle).toContain('Family history chronicle');
    expect(prepared.scopedEvents.some((e) => e.id === 'ev-unlinked')).toBe(true);
    expect(prepared.scopedNarratives.some((n) => n.id === 'n-empty')).toBe(true);

    const preparedFallback = prepareBookArchive({
      bundle,
      siteConfig: makeSiteConfig({
        site: makeSiteMetadata({
          title: '',
          familyName: '',
          description: '',
        }),
      }),
      edition: 'public',
      referenceYear: 2026,
      title: 'The FamilyTree Chronicle',
      useSiteTitleForFamilyNameFallback: true,
      useRedactedPeopleForSubtitleSpan: false,
      rewriteExplorerSubtitle: false,
      excludeLivingFromScopedPeople: false,
      resolveMediaPersonIds,
    });
    expect(preparedFallback.familyName).toBe('Family Archive');

    const indexed = indexScopedBookEntities({
      scopedEvents: prepared.scopedEvents,
      scopedMedia: prepared.scopedMedia,
      scopedNarratives: prepared.scopedNarratives,
    });
    expect(indexed.eventsByPersonId.get(p1.id)).toHaveLength(1);
    expect(indexed.mentioningSubjectNarrativesByPersonId.get(pChild.id)?.map((n) => n.id)).toEqual(['n-ded']);
    expect(indexed.sharedNarrativesByPersonId.get(p1.id)?.map((n) => n.id)).toEqual(['n-shared']);

    const kinshipIndex = buildScopedKinshipIndex({
      people: [p1, pChild, pRootlessSpouse],
      kinship: [
        { from: p1.id, to: pChild.id, relation: 'parent' },
        { from: pChild.id, to: pRootlessSpouse.id, relation: 'spouse' },
      ],
      symmetricSpouses: true,
      includeChildEdges: false,
      computeGenerations: true,
    });
    expect(kinshipIndex.genNum.get(pRootlessSpouse.id)).toBe(2);

    const placesMap = new Map<string, Pick<Place, 'full_name' | 'name'>>([
      ['pl-1', { full_name: '', name: 'Millbrook' }],
      ['pl-2', { full_name: undefined as unknown as string, name: 'Harbor' }],
    ]);
    const collected = collectNormalizedAltNamesAndPlaces({
      person: p1,
      cleanName: 'Sidney Jones',
      personEvents: [{ place_id: 'pl-2' }],
      placeById: placesMap,
      fallbackToPlaceName: true,
    });
    expect(collected.altNamesClean).toEqual(['S. Jones']);
    expect(collected.recordedPlaces).toEqual(['Harbor']);
  });
});

describe('ngsqSequencer uncovered branches', () => {
  it('handles graph aliases, marriage event sorting, duplicate edges, spouse stops, pre-progenitors, and auto prefixes', () => {
    const preParent = makePerson('p-pre', 'Elder Oakwood', { birth_edtf: '1790', death_edtf: '1860' });
    const prog = makePerson('p-prog', 'Sidney Jones', {
      birth_edtf: '1820',
      death_year: null,
      death_edtf: '1890-05-01',
    });
    const progAlias = makePerson('p-prog-dup', 'Sidney Jones', { birth_edtf: '1820', death_edtf: '1890' });
    const sp1 = makePerson('p-sp1', 'Alex Garcia', { sex: 'F', birth_edtf: '1822', death_edtf: '1895' });
    const sp2 = makePerson('p-sp2', 'Taylor Brown', { sex: 'F', birth_edtf: '1825', death_edtf: '1900' });
    const childLiving = makePerson('p-ch-live', 'Zhang Wei', { is_living: true, birth_edtf: '1995' });
    const unplacedA = makePerson('p-un-a', 'Morgan Lee', {
      birth_edtf: '',
      birth_year: null,
      death_edtf: '1950',
    });
    const unplacedB = makePerson('p-un-b', 'Jordan Lee', {
      birth_edtf: '',
      birth_year: null,
      death_edtf: '1952',
    });
    const cycleA = makePerson('p-cyc-a', 'Cycle Alpha', { birth_edtf: '1840', death_edtf: '1910' });
    const cycleB = makePerson('p-cyc-b', 'Cycle Beta', { birth_edtf: '1841', death_edtf: '1911' });

    const people = [preParent, prog, progAlias, sp1, sp2, childLiving, unplacedA, unplacedB, cycleA, cycleB];
    const kinship: KinshipEdge[] = [
      { from: preParent.id, to: prog.id, relation: 'parent' },
      { from: preParent.id, to: prog.id, relation: 'parent' },
      { from: prog.id, to: sp1.id, relation: 'spouse' },
      { from: prog.id, to: sp2.id, relation: 'spouse' },
      { from: prog.id, to: childLiving.id, relation: 'parent' },
      { from: unplacedA.id, to: unplacedB.id, relation: 'spouse' },
      { from: cycleA.id, to: cycleB.id, relation: 'parent' },
      { from: cycleB.id, to: cycleA.id, relation: 'parent' },
      { from: childLiving.id, to: prog.id, relation: 'child' },
    ];
    const events: ArchiveEvent[] = [
      makeEvent('ev-mar-late', 'Married record', '1855', {
        category: 'other',
        participants: [
          { person_id: prog.id, role: 'subject' },
          { person_id: sp2.id, role: 'spouse' },
        ],
      }),
      makeEvent('ev-mar-early', 'Married earlier', '1845', {
        category: 'other',
        participants: [
          { person_id: prog.id, role: 'subject' },
          { person_id: sp2.id, role: 'spouse' },
        ],
      }),
    ];

    const res = sequenceNgsqBook({
      people,
      kinship,
      events,
      siteConfig: makeSiteConfig({
        site: makeSiteMetadata({
          title: 'Oakwood',
          familyName: '',
          description: '',
        }),
      }),
      edition: 'private',
      editionYear: 2026,
      strategy: 'progenitor',
      rootPersonId: prog.id,
      aliases: { 'p-prog-dup': prog.id },
    });

    expect(res.sections[0]?.title).toBe('Family Descendant Register');
    expect(
      res.listedMembers.some(
        (m) => m.canonicalId === childLiving.id && m.statusAtPrint === 'living_child_listed'
      )
    ).toBe(true);
    expect(res.registerByPersonId.get(sp2.id)).toBe('1a');
    expect(res.registerByPersonId.get(sp1.id)).toBe('1b');

    // Hourglass with >20 auto allied ancestral branches (exercises nextAutoAlliedPrefix skipping 'U-')
    const focal = makePerson('hg-focal', 'Sidney Focal', { birth_edtf: '1900', death_edtf: '1980' });
    const hgPeople: Person[] = [focal];
    const hgKinship: KinshipEdge[] = [];
    for (let i = 0; i < 22; i += 1) {
      const parent = makePerson(`hg-p-${i}`, `Parent${i}`, {
        surname: i === 0 ? '' : 'SameLine',
        birth_edtf: `${1870 - i}`,
        death_edtf: `${1940 - i}`,
      });
      hgPeople.push(parent);
      hgKinship.push({ from: parent.id, to: focal.id, relation: 'parent' });
    }
    const hgRes = sequenceNgsqBook({
      people: hgPeople,
      kinship: hgKinship,
      siteConfig: makeSiteConfig({ defaultBranchId: '' }),
      edition: 'public',
      editionYear: 2026,
      strategy: 'hourglass',
      rootPersonId: focal.id,
    });
    expect(hgRes.sections.some((s) => s.trackPrefix === 'V-')).toBe(true);
    expect(hgRes.sections.every((s) => s.sectionKind !== 'ancestral' || s.trackPrefix !== 'U-')).toBe(true);

    // Continuation mode disabled explicitly & progenitor cycle fallback
    const cycleRes = sequenceNgsqBook({
      people: [cycleA, cycleB],
      kinship: [
        { from: cycleA.id, to: cycleB.id, relation: 'parent' },
        { from: cycleB.id, to: cycleA.id, relation: 'parent' },
      ],
      siteConfig: makeSiteConfig(),
      edition: 'public',
      editionYear: 2026,
      strategy: 'progenitor',
      continuationMode: false,
      priorLedger: {
        schemaVersion: 2,
        editionTier: 'public',
        numberingSystem: 'ngsq-modified-register',
        sequences: { '': 1 },
        aliases: {},
        frozenVolumes: [{ volumeNumber: 1, editionYear: 2025, sections: ['s1'], entryCount: 1 }],
        people: {},
      },
    });
    expect(cycleRes.isContinuation).toBe(false);
    expect(cycleRes.focalAnchor).not.toBeNull();
  });

  it('covers hourglass explicit allied tracks matching by branchId and pulling spouses', () => {
    const focal = makePerson('f-1', 'Sidney Jones', {
      birth_edtf: '1900',
      death_edtf: '1980',
      branch: 'main',
    });
    const focalSp = makePerson('f-sp', 'Alex Garcia', {
      birth_edtf: '1902',
      death_edtf: '1982',
      branch: 'main',
    });
    const trackParent = makePerson('tp-1', 'Taylor Brown', {
      birth_edtf: '1870',
      death_edtf: '1940',
      branch: 'birch',
      lineage_group: 'other',
    });
    const trackParentSp = makePerson('tp-sp', 'Zhang Wei', {
      birth_edtf: '1872',
      death_edtf: '1942',
      branch: 'other',
      lineage_group: 'other',
    });
    const res = sequenceNgsqBook({
      people: [focal, focalSp, trackParent, trackParentSp],
      kinship: [
        { from: focal.id, to: focalSp.id, relation: 'spouse' },
        { from: trackParent.id, to: focal.id, relation: 'parent' },
        { from: trackParent.id, to: trackParentSp.id, relation: 'spouse' },
      ],
      siteConfig: makeSiteConfig({
        book: {
          strategy: 'hourglass',
          numbering: 'ngsq-modified-register',
          alliedLines: {
            mode: 'explicit',
            tracks: [
              { id: 'track-birch', prefix: 'B-', label: 'Birch Line', branchId: 'birch', lineageGroups: [] },
            ],
          },
        } as KinloomSiteConfig['book'],
      }),
      edition: 'public',
      editionYear: 2026,
      strategy: 'hourglass',
      rootPersonId: focal.id,
    });
    const birch = res.sections.find((s) => s.id === 'track-birch');
    expect(birch?.entries.map((e) => e.canonicalId)).toEqual(['tp-1', 'tp-sp']);
  });

  it('covers continuation completions, carry-forward households, omitted siblings, new generations, and errata', () => {
    const parent = makePerson('c-par', 'Sidney Oakwood', { birth_edtf: '1920', death_edtf: '1990' });
    const frozenSibOlder = makePerson('c-sib-1', 'Alex Oakwood', { birth_edtf: '1950', death_edtf: '2015' });
    const omittedOlder = makePerson('c-sib-0', 'Morgan Oakwood', { birth_edtf: '1945', death_edtf: '2010' });
    const completedChild = makePerson('c-comp-ch', 'Taylor Oakwood', {
      birth_edtf: '1955',
      death_edtf: '2025',
    });
    const completedSpouse = makePerson('c-comp-sp', 'Zhang Wei', { birth_edtf: '1956', death_edtf: '2025' });
    const carryMinimal = makePerson('c-carry-min', 'Riley Oakwood', { is_living: true, birth_edtf: '1970' });
    const newSpouse = makePerson('c-new-sp', 'Drew Garland', { is_living: true, birth_edtf: '1972' });
    const newLivingRoot = makePerson('c-new-live', 'Casey Oakwood', { is_living: true, birth_edtf: '2010' });
    const listedForErrata = makePerson('c-errata-listed', 'Pat Mercer', {
      is_living: true,
      birth_edtf: '1962',
    });

    const priorLedger: BookLedgerV2 = {
      schemaVersion: 2,
      editionTier: 'private',
      numberingSystem: 'ngsq-modified-register',
      sequences: { '': 10 },
      aliases: {},
      frozenVolumes: [{ volumeNumber: 1, editionYear: 2020, sections: ['sec-1'], entryCount: 6 }],
      people: {
        'c-par': {
          registerNumber: '1',
          highestSpouseSuffix: null,
          appearances: [
            {
              volumeNumber: 1,
              editionYear: 2020,
              sectionId: 'sec-1',
              generation: 1,
              statusAtPrint: 'full_dossier',
            },
          ],
          statusAtPrint: 'full_dossier',
          printedFacts: { displayName: 'Sidney Oakwood', birthYear: 1920, deathYear: 1990 },
        },
        'c-sib-1': {
          registerNumber: '2',
          highestSpouseSuffix: null,
          appearances: [
            {
              volumeNumber: 1,
              editionYear: 2020,
              sectionId: 'sec-1',
              generation: 2,
              statusAtPrint: 'full_dossier',
            },
          ],
          statusAtPrint: 'full_dossier',
          printedFacts: { displayName: 'Alex Oakwood', birthYear: 1950, deathYear: 2015 },
        },
        'c-comp-ch': {
          registerNumber: null,
          listedUnderRegisterNumber: '1',
          highestSpouseSuffix: null,
          appearances: [
            {
              volumeNumber: 1,
              editionYear: 2020,
              sectionId: 'sec-1',
              generation: 2,
              statusAtPrint: 'living_child_listed',
            },
          ],
          statusAtPrint: 'living_child_listed',
          printedFacts: { displayName: 'Taylor Oakwood', birthYear: 1955, deathYear: null },
        },
        'c-comp-sp': {
          registerNumber: null,
          listedUnderRegisterNumber: '2',
          highestSpouseSuffix: null,
          appearances: [
            {
              volumeNumber: 1,
              editionYear: 2020,
              sectionId: 'sec-1',
              generation: 2,
              statusAtPrint: 'living_spouse_listed',
            },
          ],
          statusAtPrint: 'living_spouse_listed',
          printedFacts: { displayName: 'Zhang Wei', birthYear: 1956, deathYear: null },
        },
        'c-carry-min': {
          registerNumber: '3',
          highestSpouseSuffix: null,
          appearances: [
            {
              volumeNumber: 1,
              editionYear: 2020,
              sectionId: 'sec-1',
              generation: 2,
              statusAtPrint: 'living_minimal',
            },
          ],
          statusAtPrint: 'living_minimal',
          printedFacts: { displayName: 'Riley Oakwood', birthYear: 1970, deathYear: null },
        },
        'c-errata-listed': {
          registerNumber: null,
          listedUnderRegisterNumber: '1',
          highestSpouseSuffix: null,
          appearances: [
            {
              volumeNumber: 1,
              editionYear: 2020,
              sectionId: 'sec-1',
              generation: 2,
              statusAtPrint: 'living_child_listed',
            },
          ],
          statusAtPrint: 'living_child_listed',
          printedFacts: { displayName: 'Pat Mercer', birthYear: 1960, deathYear: null },
        },
        'c-missing': {
          registerNumber: '9',
          highestSpouseSuffix: null,
          appearances: [
            {
              volumeNumber: 1,
              editionYear: 2020,
              sectionId: 'sec-1',
              generation: 2,
              statusAtPrint: 'full_dossier',
            },
          ],
          statusAtPrint: 'full_dossier',
          printedFacts: { displayName: 'Missing Person', birthYear: 1940, deathYear: 1995 },
        },
      },
    };

    const res = sequenceNgsqBook({
      people: [
        parent,
        frozenSibOlder,
        omittedOlder,
        completedChild,
        completedSpouse,
        carryMinimal,
        newSpouse,
        newLivingRoot,
        listedForErrata,
      ],
      kinship: [
        { from: parent.id, to: frozenSibOlder.id, relation: 'parent' },
        { from: parent.id, to: omittedOlder.id, relation: 'parent' },
        { from: parent.id, to: completedChild.id, relation: 'parent' },
        { from: parent.id, to: newLivingRoot.id, relation: 'parent' },
        { from: carryMinimal.id, to: newSpouse.id, relation: 'spouse' },
      ],
      siteConfig: makeSiteConfig(),
      edition: 'private',
      editionYear: 2026,
      strategy: 'progenitor',
      priorLedger,
    });

    const completions = res.sections.find((s) => s.sectionKind === 'continuation_completions');
    expect(completions?.entries.map((e) => e.canonicalId)).toEqual(['c-comp-ch', 'c-comp-sp']);
    const carry = res.sections.find((s) => s.sectionKind === 'continuation_carry_forward');
    expect(carry?.entries.map((e) => e.canonicalId)).toEqual(['c-carry-min']);
    const newGen = res.sections.find((s) => s.sectionKind === 'continuation_new_generations');
    expect(newGen?.entries.some((e) => e.canonicalId === omittedOlder.id)).toBe(true);
    expect(res.listedMembers.some((m) => m.canonicalId === newLivingRoot.id)).toBe(true);
    const errata = res.sections.find((s) => s.sectionKind === 'continuation_errata');
    expect(
      errata?.errataEntries?.some((e) => e.personId === 'c-errata-listed' && e.registerNumber === '1')
    ).toBe(true);
  });

  it('packs errata-only sections, splits final volume for extra back matter, and finalizes ledger fallbacks', () => {
    const sections: PackableSection<{
      id: string;
      clusterId: string;
      estimatedLines: number;
      imageCount?: number;
    }>[] = [
      {
        id: 'sec-main',
        title: 'Main',
        subtitle: 'Main section',
        sectionKind: 'descendant',
        trackPrefix: '',
        entries: [
          { id: 'e-1', clusterId: 'c1', estimatedLines: 500, imageCount: 2 },
          { id: 'e-2', clusterId: 'c2', estimatedLines: 500, imageCount: 2 },
          { id: 'e-3', clusterId: 'c3', estimatedLines: 500, imageCount: 2 },
        ],
      },
      {
        id: 'sec-errata',
        title: 'Errata',
        subtitle: 'Corrections',
        sectionKind: 'continuation_errata',
        trackPrefix: '',
        entries: [],
        errataEntries: [
          {
            personId: 'p-1',
            displayName: 'Sidney Jones',
            registerNumber: '1',
            priorVolumeNumber: 1,
            priorEditionYear: 2020,
            changes: ['Birth year updated'],
          },
        ],
      },
    ];

    const packed = packSectionsIntoBalancedVolumes({
      sections,
      targetPagesPerVolume: 60,
      maxPagesPerVolume: 80,
      maxImagesPerVolume: 3,
      finalVolumeExtraBackMatterLines: 1200,
    });
    expect(packed.length).toBeGreaterThanOrEqual(2);
    expect(packed.some((v) => v.sections.some((s) => s.id === 'sec-errata'))).toBe(true);

    const splitSameSection = packSectionsIntoBalancedVolumes({
      sections: [
        {
          id: 'sec-big',
          title: 'Big',
          subtitle: 'Big section',
          sectionKind: 'descendant',
          trackPrefix: '',
          entries: [
            { id: 'b-1', clusterId: 'cb1', estimatedLines: 900, imageCount: 0 },
            { id: 'b-2', clusterId: 'cb2', estimatedLines: 900, imageCount: 0 },
            { id: 'b-3', clusterId: 'cb3', estimatedLines: 400, imageCount: 0 },
          ],
        },
      ],
      targetPagesPerVolume: 40,
      maxPagesPerVolume: 80,
      minTailPages: 10,
      finalVolumeExtraBackMatterLines: 900,
    });
    expect(splitSameSection.length).toBeGreaterThanOrEqual(2);
    expect(splitSameSection[0]?.sections[0]?.title).toContain('(Part 1)');

    const pUnplaced = makePerson('p-unplaced', 'Sidney Jones', { birth_edtf: '1880', death_edtf: '1950' });
    const pListed = makePerson('p-listed', 'Alex Garcia', { is_living: true, birth_edtf: '2005' });
    const seq: NgsqSequencingResult = {
      strategy: 'progenitor',
      edition: 'private',
      editionYear: 2026,
      isContinuation: false,
      nextVolumeNumberStart: 1,
      focalAnchor: { primaryId: pUnplaced.id },
      sections: [
        {
          id: 'sec-missing-vol',
          title: 'Missing',
          subtitle: '',
          sectionKind: 'descendant',
          trackPrefix: '',
          entries: [
            {
              person: pUnplaced,
              canonicalId: pUnplaced.id,
              registerNumber: '1',
              entryKind: 'full_dossier',
              statusAtPrint: 'full_dossier',
              generation: 1,
              isInlinePartner: false,
              clusterId: 'cl-1',
            },
          ],
        },
      ],
      listedMembers: [
        {
          person: pListed,
          canonicalId: pListed.id,
          registerNumber: null,
          listedUnderRegisterNumber: '1',
          sectionId: 'sec-missing-vol',
          generation: 2,
          statusAtPrint: 'living_child_listed',
        },
      ],
      registerByPersonId: new Map([[pUnplaced.id, '1']]),
      statusByPersonId: new Map([
        [pUnplaced.id, 'full_dossier'],
        [pListed.id, 'living_child_listed'],
      ]),
      listedUnderByPersonId: new Map([[pListed.id, '1']]),
      generationByPersonId: new Map([
        [pUnplaced.id, 1],
        [pListed.id, 2],
      ]),
      spousePairs: new Set(),
      highestSpouseSuffixByPersonId: new Map([[pUnplaced.id, null]]),
      sequences: { '': 2 },
      aliases: {},
      renumberedCount: 0,
    };

    const ledger = finalizeBookLedgerWithVolumes({
      sequencing: seq,
      packedVolumes: [
        {
          volumeNumber: 1,
          sections: [],
          sectionIds: [],
          estimatedLines: 0,
          estimatedPages: 0,
          entryCount: 0,
        },
      ],
    });
    expect(ledger.frozenVolumes[0]?.sections).toEqual(['empty']);
    expect(ledger.people[pListed.id]?.listedUnderRegisterNumber).toBe('1');
    expect(ledger.people[pUnplaced.id]?.appearances[0]?.volumeNumber).toBe(1);
  });

  it('builds modern family quick finder with missing volume fallback, shared parents, and empty given_name labels', () => {
    const sharedPar = makePerson('qf-par', 'Elder Oakwood', { birth_edtf: '1880', death_edtf: '1950' });
    const focal = makePerson('qf-focal', 'Sidney Oakwood', {
      given_name: '',
      birth_edtf: '1910',
      death_edtf: '1980',
    });
    const partner = makePerson('qf-part', 'Alex Garcia', {
      given_name: '',
      birth_edtf: '1912',
      death_edtf: '1982',
    });
    const child = makePerson('qf-ch', 'Taylor Oakwood', {
      given_name: '',
      birth_edtf: '1940',
      death_edtf: '2010',
    });
    const grand = makePerson('qf-gc', 'Zhang Wei', { is_living: true, birth_edtf: '1970' });

    const peopleById = new Map([sharedPar, focal, partner, child, grand].map((p) => [p.id, p]));
    const qf = buildModernFamilyQuickFinder({
      peopleById,
      parentsOf: new Map([
        [focal.id, [sharedPar]],
        [partner.id, [sharedPar]],
      ]),
      spousesOf: new Map([[focal.id, [partner]]]),
      childrenOf: new Map([
        [focal.id, [child]],
        [child.id, [grand]],
      ]),
      focalPersonId: focal.id,
      partnerPersonId: partner.id,
      registerByPersonId: new Map([
        [sharedPar.id, '1'],
        [focal.id, '2'],
        [partner.id, '2a'],
        [child.id, '3'],
      ]),
      listedUnderByPersonId: new Map([[grand.id, '99']]),
      volumeByPersonId: new Map([[focal.id, 1]]),
      edition: 'private',
    });
    expect(qf?.groups.find((g) => g.heading === 'Parents & Prior Generation')?.entries).toHaveLength(1);
    expect(qf?.groups.find((g) => g.heading === 'Grandchildren')?.entries[0]?.volumeNumber).toBe(1);
    expect(qf?.groups.find((g) => g.heading === 'Grandchildren')?.entries[0]?.relationLabel).toBe(
      'Child of Taylor Oakwood'
    );
  });
});
