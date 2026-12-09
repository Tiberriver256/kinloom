import type { ArchiveEvent, KinloomSiteConfig, KinshipEdge, Person, Place } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  computeBackMatterBoxMetrics,
  estimateWrappedLines,
  packPhotoPlateChunks,
  paginateGazetteerByRowHeight,
  paginateIndexSectionsBalanced,
  paginateScholarlyEndnotes,
  resolveIndexCollationKey,
  splitArchivalPlateCaption,
  splitCitationHtmlAtClauseBoundary,
} from './bookBackMatter.js';
import {
  type AhnentafelPedigreeChart,
  type AhnentafelSlot,
  type BranchLegendEntry,
  buildAhnentafelPedigreeCharts,
} from './bookDataModel.js';
import {
  packPedigreeChartsIntoPlates,
  renderAhnentafelPedigreeChartSvg,
  renderAhnentafelPedigreePlateSvg,
} from './bookPedigreeLayout.js';
import { renderBookMigrationAtlasSvg } from './bookPlates.js';
import { computeInteriorGeometry } from './geometry.js';
import type { RedactedBookArchive } from './privacyGate.js';

function makePedigreeSlot(ahnNum: number, overrides: Partial<AhnentafelSlot> = {}): AhnentafelSlot {
  const col = (ahnNum <= 1 ? 0 : ahnNum <= 3 ? 1 : ahnNum <= 7 ? 2 : 3) as 0 | 1 | 2 | 3;
  const colStart = 1 << col;
  return {
    ahnentafelNum: ahnNum,
    col,
    rowInCol: ahnNum - colStart,
    personId: `per_${ahnNum}`,
    name: `Sidney Ancestor ${ahnNum} Jones`,
    lifespan: '1800–1870',
    branchColor: '#1B2A4A',
    isRedactedLiving: false,
    ...overrides,
  };
}

describe('bookBackMatter branch coverage', () => {
  it('exercises estimateWrappedLines and splitArchivalPlateCaption across all boundary tiers and fallbacks', () => {
    expect(estimateWrappedLines('', 40)).toBe(0);
    expect(estimateWrappedLines('Short', 0)).toBeGreaterThanOrEqual(1);

    expect(splitArchivalPlateCaption('', '')).toEqual({ title: '', context: '' });
    expect(splitArchivalPlateCaption('', 'Fallback Plate Title')).toEqual({
      title: 'Fallback Plate Title',
      context: '',
    });

    // Colon split (priority 1)
    const colon = splitArchivalPlateCaption(
      'Township Plat Map of Sangamon County: Original ink survey drawn by the county surveyor in the autumn of 1854 with parcel numbers.'
    );
    expect(colon.title).toBe('Township Plat Map of Sangamon County');
    expect(colon.context).toContain('Original ink survey');

    // Em-dash split (priority 2)
    const emDash = splitArchivalPlateCaption(
      'Homestead Ledger Entry for Sidney Jones — Recorded in volume four of the land patent register following the spring survey.'
    );
    expect(emDash.title).toBe('Homestead Ledger Entry for Sidney Jones');
    expect(emDash.context).toContain('Recorded in volume four');

    // Semicolon split (priority 3)
    const semi = splitArchivalPlateCaption(
      'Parish Baptismal Register for Zhang Wei; preserved in the municipal archive vault with marginal notes by the parish clerk.'
    );
    expect(semi.title).toBe('Parish Baptismal Register for Zhang Wei');
    expect(semi.context).toContain('preserved in the municipal');

    // Sentence split (priority 4) skipping abbreviation "St." and unbalanced parens
    const sentence = splitArchivalPlateCaption(
      'St. Clair County (Vol. 2) Marriage License. Issued to Alex Garcia and Sidney Jones at the county courthouse during October.'
    );
    expect(sentence.title).toBe('St. Clair County (Vol.\u00A02) Marriage License');
    expect(sentence.context).toContain('Issued to Alex Garcia');

    // Comma split (priority 5) picking the last comma candidate in tier
    const comma = splitArchivalPlateCaption(
      'Cedar Creek Homestead, Western Precinct, Sangamon County surveyed for the spring tax assessment across forty contiguous acres'
    );
    expect(comma.title).toBe('Cedar Creek Homestead, Western Precinct');
    expect(comma.context).toContain('Sangamon County');

    // Word-boundary fallback when no punctuation exists
    const noPunct = splitArchivalPlateCaption(
      'Unpunctuated archival ledger photograph showing the entire northern boundary of the homestead settlement across the valley floor'
    );
    expect(noPunct.title.length).toBeLessThanOrEqual(88);
    expect(noPunct.context.length).toBeGreaterThan(0);

    // Hard 88-char fallback when no spaces exist at all
    const noSpaces = splitArchivalPlateCaption('W'.repeat(120));
    expect(noSpaces.title).toHaveLength(88);
    expect(noSpaces.context).toHaveLength(32);
  });

  it('exercises splitCitationHtmlAtClauseBoundary across tags, parens, abbreviations, Pass 1, Pass 2, and null returns', () => {
    expect(splitCitationHtmlAtClauseBoundary('   ', '1. ', 60, 10)).toBeNull();
    expect(splitCitationHtmlAtClauseBoundary('NoSpacesAtAll', '1. ', 60, 10)).toBeNull();

    // Self-closing tag, nested <em>, parentheses with semicolon/period/comma/space inside parens
    const richCitation =
      'County Clerk, <em>Vital Register</em><br/> (note: St. Clair; Vol. 2, entry 4), ' +
      'recording Sidney Jones and Alex Garcia in the third precinct of Springfield, Illinois; ' +
      'preserved on microfilm roll 42 at the State Historical Library, with extensive clerk marginalia ' +
      'confirming the residence transfer and property boundaries across multiple adjoining parcels in 1884.';

    const split1 = splitCitationHtmlAtClauseBoundary(richCitation, '12. ', 42, 6, 2);
    expect(split1).not.toBeNull();
    expect(split1?.part1Html.length).toBeGreaterThan(0);
    expect(split1?.part2Html.length).toBeGreaterThan(0);

    // Pass 2 fallback: long unbreakable <em>...</em> spanning the tail window
    const longInlineEm =
      'Introductory clause naming Sidney Jones, Alex Garcia, and Zhang Wei in 1870; ' +
      `<em>${'unbreakable italic archival title phrase '.repeat(14)}</em> trailing archive note for verification of continuation lines.`;
    const split2 = splitCitationHtmlAtClauseBoundary(longInlineEm, '4. ', 40, 12, 1.5);
    expect(split2).not.toBeNull();

    // Very short citation cannot satisfy minPartLines for both halves -> null
    expect(splitCitationHtmlAtClauseBoundary('Short one; short two.', '1. ', 80, 10, 4)).toBeNull();
  });

  it('exercises resolveIndexCollationKey across person, place, Dutch proclitics, ordinals, and numeric-only terms', () => {
    expect(resolveIndexCollationKey('   ', 'place')).toEqual({ displayTerm: '', letter: 'A', sortKey: '' });

    expect(resolveIndexCollationKey('Unknown, Maja', 'person').displayTerm).toBe('Maja (1747–1815)');
    expect(resolveIndexCollationKey('Unknown, Alex', 'person').displayTerm).toBe('Alex (—)');
    expect(resolveIndexCollationKey('Hogkull, Sidney A', 'person').displayTerm).toBe('Högkull, Sidney A.');
    expect(resolveIndexCollationKey('Nystrom, Sjogren', 'person').displayTerm).toBe('Nyström, Sjögren');

    const withCity = resolveIndexCollationKey('1132 Alpine Ave NW, Grand Rapids, Michigan, USA', 'place');
    expect(withCity.displayTerm).toBe('Grand Rapids, Michigan — 1132 Alpine Ave NW');
    expect(withCity.letter).toBe('G');

    const streetOnly = resolveIndexCollationKey('420 Oak Street', 'place');
    expect(streetOnly.displayTerm).toBe('Oak Street — 420');
    expect(streetOnly.letter).toBe('O');

    const dutchS = resolveIndexCollationKey("'s-Gravenhage, Netherlands", 'place');
    expect(dutchS.displayTerm.startsWith('’s-')).toBe(true);
    expect(dutchS.letter).toBe('G');

    const dutchT = resolveIndexCollationKey("'t Hof, Zeeland", 'place');
    expect(dutchT.letter).toBe('H');

    const ordinal = resolveIndexCollationKey('4th Street NW', 'place');
    expect(ordinal.letter).toBe('F');

    const nonOrdinalNum = resolveIndexCollationKey('999th Maple Lane', 'place');
    expect(nonOrdinalNum.letter).toBe('M');

    const pureNumeric = resolveIndexCollationKey('1234', 'place');
    expect(pureNumeric.letter).toBe('#');
  });

  it('exercises photo plate packing, gazetteer pagination, endnote pagination, and index balancing on narrow and wide trims', () => {
    const narrowGeom = computeInteriorGeometry({
      trimPreset: 'trade-6x9',
      binding: 'hardcover-casewrap-matte',
      paperStock: '80lb-coated-white-color',
      interiorPageCount: 200,
    });
    const wideGeom = computeInteriorGeometry({
      trimPreset: 'photo-10x8-landscape',
      binding: 'hardcover-casewrap-matte',
      paperStock: '80lb-coated-white-color',
      interiorPageCount: 200,
    });
    const narrowMetrics = computeBackMatterBoxMetrics(narrowGeom);
    const wideMetrics = computeBackMatterBoxMetrics(wideGeom);

    expect(packPhotoPlateChunks([], narrowGeom)).toEqual([]);
    const packed = packPhotoPlateChunks(
      [
        {
          id: 'm1',
          caption:
            'Portrait of Sidney Jones: Taken at the studio in 1882 with full family inscription on reverse.',
          date_edtf: '1882',
          provenance: 'Studio Archive',
        },
        {
          id: 'm2',
          caption: 'Panoramic homestead view across the valley',
          date_edtf: '1890',
        },
        {
          id: 'm3',
          caption: 'Brief caption',
        },
      ],
      wideGeom
    );
    expect(packed.length).toBeGreaterThanOrEqual(1);

    expect(paginateGazetteerByRowHeight([], narrowGeom)).toEqual([]);

    const gazPlaces = Array.from({ length: 14 }, (_, i) => ({
      id: `plc_${i}`,
      name: `Town ${i}`,
      full_name: `Town ${i}, County ${i}, Illinois`,
      place_type: 'town' as const,
      lat: 39.8 + i * 0.05,
      lng: -89.6 - i * 0.05,
      summary: `Detailed historical gazetteer note for Town ${i}, County ${i}, Illinois. `.repeat(3),
    }));
    const gazPages = paginateGazetteerByRowHeight(gazPlaces, narrowGeom, {
      hasThumbnail: (p) => p.id.endsWith('0') || p.id.endsWith('2'),
      getRefsLabel: () => '3 people · 5 events',
    });
    expect(gazPages.length).toBeGreaterThanOrEqual(2);

    const citations = Array.from({ length: 24 }, (_, i) => ({
      id: `src_${i}`,
      html: `<em>Archival Record ${i + 1}</em>; ${'documented clerk entry for Sidney Jones and Alex Garcia, '.repeat(i === 5 ? 16 : 3)}Springfield, Illinois.`,
      plainText: `Archival Record ${i + 1}; ${'documented clerk entry for Sidney Jones and Alex Garcia, '.repeat(i === 5 ? 16 : 3)}Springfield, Illinois.`,
    }));
    const endnoteResult = paginateScholarlyEndnotes(citations, narrowGeom, (item) => ({
      html: item.html,
      text: item.plainText,
    }));
    expect(endnoteResult.pages.length).toBeGreaterThanOrEqual(2);

    const indexEntries = Array.from({ length: 40 }, (_, i) => ({
      term: `${String.fromCharCode(65 + (i % 10))}ncestor, Sidney ${i}`,
      category: 'person' as const,
      pages: [10 + i, 11 + i],
    }));
    const indexResult = paginateIndexSectionsBalanced(indexEntries, narrowGeom);
    expect(indexResult.pages.length).toBeGreaterThanOrEqual(1);
    expect(narrowMetrics.contContentHeightPt).toBeGreaterThan(0);
    expect(wideMetrics.contContentHeightPt).toBeGreaterThan(0);
  });
});

describe('bookPedigreeLayout branch coverage', () => {
  it('exercises callout wrapping, spouse abbreviation, legend truncation, and stacked-1plus2 packing on narrow trade-6x9', () => {
    const longLegend: readonly BranchLegendEntry[] = [
      { id: 'b1', label: 'Extraordinarily Long Synthetic Colonial Line (1500–1900)', color: '#1B2A4A' },
      { id: 'b2', label: 'UnbrokenSingleWordBranchNameExceedingTwentyFourCharacters', color: '#8C4A32' },
    ];

    const chart1: AhnentafelPedigreeChart = {
      chartId: 'chart-1',
      chartCode: 'Chart 1',
      title: 'Pedigree of Sidney Bartholomew Alexander Maximilian Jones with Very Long Heading Text',
      subtitle: 'Four-Generation Ancestor Pedigree · 15 documented ancestors · Generations I–IV',
      maxDepth: 4,
      rootPersonId: 'per_1',
      backRef:
        '← From Chart 0, #8 (Very Long Ancestral Reference Name) · Continued from Volume I ({{CHART_PG:Chart 0}})',
      slots: [
        makePedigreeSlot(1, {
          name: 'SidneySupercalifragilisticexpialidocious',
          spouseChartRef:
            'm. Alexandra Elizabeth Catherine Montgomery-Garcia · Chart 2 ({{CHART_PG:Chart 2}})',
          companionChartRef: 'Biological Line → Chart 1B ({{CHART_PG:Chart 1B}})',
          continuationChartCode: undefined,
        }),
        makePedigreeSlot(2, {
          name: 'Bartholomew Alexander Maximilian Fitzwilliam-Jones Jr.',
        }),
        makePedigreeSlot(3, {
          name: 'Catherine Elizabeth Montgomery-Garcia',
        }),
        makePedigreeSlot(4),
        makePedigreeSlot(5),
        makePedigreeSlot(6),
        makePedigreeSlot(7),
        makePedigreeSlot(8, { continuationChartCode: 'Chart 2' }),
      ],
      connectors: [
        { childAhnentafel: 1, parentAhnentafel: 2, kind: 'biological' },
        { childAhnentafel: 1, parentAhnentafel: 3, kind: 'adoptive' },
        { childAhnentafel: 2, parentAhnentafel: 4, kind: 'biological' },
        { childAhnentafel: 2, parentAhnentafel: 5, kind: 'biological' },
        { childAhnentafel: 3, parentAhnentafel: 6, kind: 'biological' },
        { childAhnentafel: 3, parentAhnentafel: 7, kind: 'biological' },
        { childAhnentafel: 4, parentAhnentafel: 8, kind: 'biological' },
      ],
    };

    const chart2: AhnentafelPedigreeChart = {
      chartId: 'chart-2',
      chartCode: 'Chart 2',
      title: 'Continuation of Alex Garcia',
      subtitle: 'Two-Generation Continuation · 3 documented ancestors',
      maxDepth: 2,
      rootPersonId: 'per_10',
      backRef: '← From Chart 1, #8 ({{CHART_PG:Chart 1}})',
      slots: [
        makePedigreeSlot(1, {
          name: 'Alex Garcia',
          spouseChartRef: 'm. Maria Elena Josefina Magdalena Rodriguez-Hernandez',
        }),
        makePedigreeSlot(2),
        makePedigreeSlot(3),
      ],
      connectors: [
        { childAhnentafel: 1, parentAhnentafel: 2, kind: 'biological' },
        { childAhnentafel: 1, parentAhnentafel: 3, kind: 'biological' },
      ],
    };

    const chart3: AhnentafelPedigreeChart = {
      ...chart2,
      chartId: 'chart-3',
      chartCode: 'Chart 3',
      title: 'Continuation of Zhang Wei',
      rootPersonId: 'per_20',
      backRef: '← From Chart 1, #10 (No token plain parens reference)',
      slots: [
        makePedigreeSlot(1, {
          name: 'Zhang Wei',
          spouseChartRef: 'm. Mei Lin Chen · Extraordinarily Long Plain Text Spouse Cross Reference Note',
        }),
        makePedigreeSlot(2),
        makePedigreeSlot(3),
      ],
    };

    const plates = packPedigreeChartsIntoPlates([chart1, chart2, chart3], {
      trimPreset: 'trade-6x9',
      interiorPageCount: 220,
    });
    expect(plates.length).toBeGreaterThanOrEqual(1);

    for (const plate of plates) {
      const svg = renderAhnentafelPedigreePlateSvg(plate, longLegend, {
        trimPreset: 'trade-6x9',
        interiorPageCount: 220,
      });
      expect(svg).toContain('<svg');
    }

    const singleSvg = renderAhnentafelPedigreeChartSvg(chart1, longLegend, {
      trimPreset: 'trade-6x9',
      interiorPageCount: 220,
    });
    expect(singleSvg).toContain('<svg');
  });

  it('exercises buildAhnentafelPedigreeCharts across empty, 6-generation continuation, redacted living bridge, and multiple trims', () => {
    const emptySet = buildAhnentafelPedigreeCharts({
      fullPeople: [],
      fullKinship: [],
      scopedPeople: [],
    });
    expect(emptySet.charts).toEqual([]);

    const makeGenPerson = (
      id: string,
      name: string,
      birthYear: number | null,
      overrides: Partial<Person> = {}
    ): Person => ({
      id,
      slug: id,
      gedcom_xref: `@${id}@`,
      full_name: name,
      given_name: name.split(' ')[0] ?? name,
      surname: name.split(' ').slice(-1)[0] ?? 'Jones',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'jones_main',
      branch: 'jones',
      birth_edtf: birthYear ? `${birthYear}` : '',
      death_edtf: birthYear ? `${birthYear + 68}` : '',
      portrait_url: null,
      extensions: {},
      has_primary_source: true,
      birth_year: birthYear,
      death_year: birthYear ? birthYear + 68 : null,
      event_count: 2,
      media_count: 0,
      primary_place_id: null,
      ...overrides,
    });

    const people: Person[] = [
      makeGenPerson('g0', 'Sidney Jones', 1940, { sex: 'M' }),
      makeGenPerson('g0_spouse', 'Alex Garcia', 1942, {
        sex: 'F',
        lineage_group: 'garcia_main',
        branch: 'garcia',
      }),
      makeGenPerson('g1_f', 'Living Bridge Jones', 1915, { is_living: true }),
      makeGenPerson('g1_m', 'Martha Jones', 1918, { sex: 'F' }),
      makeGenPerson('g2_ff', 'Arthur Jones', 1885),
      makeGenPerson('g2_fm', 'Clara Jones', 1888, { sex: 'F' }),
      makeGenPerson('g2_mf', 'Henry Garcia', 1890, { lineage_group: 'garcia_main', branch: 'garcia' }),
      makeGenPerson('g2_mm', 'Elena Garcia', 1892, {
        sex: 'F',
        lineage_group: 'garcia_main',
        branch: 'garcia',
      }),
      makeGenPerson('g3_fff', 'Samuel Jones', 1855),
      makeGenPerson('g3_ffm', 'Hannah Jones', 1858, { sex: 'F' }),
      makeGenPerson('g4_ffff', 'William Jones', 1825),
      makeGenPerson('g4_fffm', 'Sarah Jones', 1828, { sex: 'F' }),
      makeGenPerson('g5_fffff', 'Thomas Jones', null),
      makeGenPerson('g5_ffffm', 'Mary Jones', null, { sex: 'F' }),
    ];

    const kinship: KinshipEdge[] = [
      { from: 'g0', to: 'g0_spouse', relation: 'spouse' },
      { from: 'g1_f', to: 'g0', relation: 'parent' },
      { from: 'g1_m', to: 'g0', relation: 'parent' },
      { from: 'g2_ff', to: 'g1_f', relation: 'parent' },
      { from: 'g2_fm', to: 'g1_f', relation: 'parent' },
      { from: 'g2_mf', to: 'g1_m', relation: 'parent' },
      { from: 'g2_mm', to: 'g1_m', relation: 'parent' },
      { from: 'g3_fff', to: 'g2_ff', relation: 'parent' },
      { from: 'g3_ffm', to: 'g2_ff', relation: 'parent' },
      { from: 'g4_ffff', to: 'g3_fff', relation: 'parent' },
      { from: 'g4_fffm', to: 'g3_fff', relation: 'parent' },
      { from: 'g5_fffff', to: 'g4_ffff', relation: 'parent' },
      { from: 'g5_ffffm', to: 'g4_ffff', relation: 'parent' },
    ];

    const pedigreeSet = buildAhnentafelPedigreeCharts({
      fullPeople: people,
      fullKinship: kinship,
      scopedPeople: people.filter((p) => !p.is_living),
      redactedLivingIds: new Set(['g1_f']),
      rootPersonId: 'g0',
      maxCharts: 6,
    });
    expect(pedigreeSet.charts.length).toBeGreaterThanOrEqual(2);

    for (const trimPreset of ['quarto-8.5x11', 'us-letter-landscape', 'small-9x7-landscape'] as const) {
      const plates = packPedigreeChartsIntoPlates(pedigreeSet.charts, { trimPreset, interiorPageCount: 180 });
      for (const plate of plates) {
        expect(renderAhnentafelPedigreePlateSvg(plate, pedigreeSet.branchLegend, { trimPreset })).toContain(
          '<svg'
        );
      }
    }
  });

  it('exercises renderBookMigrationAtlasSvg Lower Michigan detail inset, dual viewport, and multi-trim branches', () => {
    const person: Person = {
      id: 'per_atlas_1',
      slug: 'sidney-atlas',
      gedcom_xref: '@I900@',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'jones_main',
      branch: 'jones',
      birth_edtf: '1820',
      death_edtf: '1895',
      portrait_url: null,
      extensions: {},
      has_primary_source: true,
      birth_year: 1820,
      death_year: 1895,
      event_count: 15,
      media_count: 0,
      primary_place_id: 'plc_mi_0',
    };

    const michiganPlaces: Place[] = Array.from({ length: 11 }, (_, i) => ({
      id: `plc_mi_${i}`,
      slug: `mi-town-${i}`,
      name: `MiTown ${i}`,
      full_name: `MiTown ${i}, Michigan`,
      place_type: 'town',
      lat: 42.15 + i * 0.19,
      lng: -86.1 + (i % 4) * 0.72,
      parent_id: null,
      summary: `Lower Michigan stop ${i}`,
    }));

    const continentalPlaces: Place[] = [
      {
        id: 'plc_boston',
        slug: 'boston',
        name: 'Boston',
        full_name: 'Boston, Massachusetts',
        place_type: 'town',
        lat: 42.36,
        lng: -71.06,
        parent_id: null,
        summary: 'Eastern hub',
      },
      {
        id: 'plc_springfield',
        slug: 'springfield',
        name: 'Springfield',
        full_name: 'Springfield, Illinois',
        place_type: 'town',
        lat: 39.78,
        lng: -89.65,
        parent_id: null,
        summary: 'Midwest hub',
      },
      {
        id: 'plc_cemetery',
        slug: 'oakwood-cemetery',
        name: 'Oakwood Cemetery',
        full_name: 'Oakwood Cemetery, Michigan',
        place_type: 'town',
        lat: 42.95,
        lng: -85.65,
        parent_id: null,
        summary: 'Sub-municipal site filtered via extensions',
        extensions: { site_kind: 'cemetery' },
      },
    ];

    const europePlaces: Place[] = [
      {
        id: 'plc_rotterdam',
        slug: 'rotterdam',
        name: 'Rotterdam',
        full_name: 'Rotterdam, Netherlands',
        place_type: 'town',
        lat: 51.92,
        lng: 4.48,
        parent_id: null,
        summary: 'European origin 1',
      },
      {
        id: 'plc_gothenburg',
        slug: 'gothenburg',
        name: 'Gothenburg',
        full_name: 'Gothenburg, Sweden',
        place_type: 'town',
        lat: 57.71,
        lng: 11.97,
        parent_id: null,
        summary: 'European origin 2',
      },
    ];

    const allPlaces = [...europePlaces, ...continentalPlaces, ...michiganPlaces];
    const events: ArchiveEvent[] = allPlaces.map((pl, idx) => ({
      id: `evt_atlas_${idx}`,
      title: `Move to ${pl.name}`,
      scope: 'personal',
      event_kind: 'point_event',
      category: 'migration',
      edtf_date: `${1825 + idx * 4}`,
      alternate_dates: [],
      place_id: pl.id,
      place_precision: 'city',
      summary: `Settled in ${pl.name}`,
      severity_rank: 1,
      participants: [{ person_id: person.id, role: 'primary' }],
      sources: [],
      has_primary_source: true,
      time_min: 1825 + idx * 4,
      time_max: 1825 + idx * 4,
      display_date: `${1825 + idx * 4}`,
      year: 1825 + idx * 4,
      place_ancestors: [],
    }));

    const siteConfig = {
      site: { title: 'Synthetic Atlas Archive', familyName: 'Jones Family', accentColor: '#1B2A4A' },
      privacy: { stripLivingPortraits: true, stripLivingResidenceSpans: true },
      branches: [],
      lineageSections: [],
      migrationEras: [
        { id: 'e1', label: 'Early', startYear: 1800, endYear: 1859, color: '#1B2A4A' },
        { id: 'e2', label: 'Later', startYear: 1860, endYear: 1920, color: '#8C4A32' },
      ],
    } as unknown as KinloomSiteConfig;

    const fullArchive = {
      people: [person],
      places: allPlaces,
      events,
      sources: [],
      kinship: [],
      narratives: [],
      media: [],
      residence_spans: [],
      place_ancestors: {},
      redactedLivingIds: new Set<string>(),
      redactedLivingCount: 0,
    } as unknown as RedactedBookArchive;

    for (const trimPreset of [
      'trade-6x9',
      'small-9x7-landscape',
      'quarto-8.5x11',
      'us-letter-landscape',
    ] as const) {
      const res = renderBookMigrationAtlasSvg(fullArchive, [person], siteConfig, { trimPreset });
      expect(res.svg).toContain('LOWER MICHIGAN DETAIL');
      expect(res.svg).toContain('TRANS-ATLANTIC ORIGINS');
    }

    const americasOnlyArchive = {
      ...fullArchive,
      places: [...continentalPlaces, ...michiganPlaces],
      events: events.filter(
        (e) => !e.place_id?.startsWith('plc_rotterdam') && !e.place_id?.startsWith('plc_gothenburg')
      ),
    } as unknown as RedactedBookArchive;
    const miOnlyTrade = renderBookMigrationAtlasSvg(americasOnlyArchive, [person], siteConfig, {
      trimPreset: 'trade-6x9',
    });
    expect(miOnlyTrade.svg).toContain('LOWER MICHIGAN DETAIL');
    const miOnlyLand = renderBookMigrationAtlasSvg(americasOnlyArchive, [person], siteConfig, {
      trimPreset: 'us-letter-landscape',
    });
    expect(miOnlyLand.svg).toContain('LOWER MICHIGAN DETAIL');
  });
});
