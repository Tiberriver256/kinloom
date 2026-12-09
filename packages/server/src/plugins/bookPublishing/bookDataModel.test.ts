import type { KinloomSiteConfig, KinshipEdge, MediaItem, Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildAhnentafelPedigreeCharts,
  buildBranchLegend,
  type ContinuationGeometryConfig,
  classifyProofPrintLayout,
  computeArchiveYearSpan,
  computeGenerationalModel,
  deduplicateChronologicalEvents,
  eventChronologyKey,
  extractEdtfYear,
  packPedigreeChartsIntoPlates,
  paginateBiographyContinuationPages,
  paginateEndnotesByLineBudget,
  parseImageBytesDimensions,
  parseImageDataUriDimensions,
  type SelectedInlineProofExhibit,
  selectInlineBiographyProofMedia,
  selectPersonNarratives,
  simulateContinuationVerticalPt,
  sortEventsChronologically,
} from './bookDataModel.js';
import {
  formatArchivalDate,
  formatInlineProofCaption,
  type RenderedNarrativeBlock,
  renderMarkdownBlocksWithProofs,
} from './bookFormatting.js';

function makePerson(
  id: string,
  fullName: string,
  birthEdtf?: string,
  branch = 'rairdon',
  overrides: Partial<Person> = {}
): Person {
  return {
    id,
    slug: id,
    full_name: fullName,
    given_name: fullName.split(' ')[0] ?? fullName,
    surname: fullName.split(' ').slice(-1)[0] ?? '',
    alt_names: [],
    sex: 'M',
    is_living: false,
    birth_edtf: birthEdtf ?? '',
    death_edtf: '',
    portrait_url: null,
    branch,
    lineage_group: 'ancestor',
    birth_year: birthEdtf ? Number.parseInt(birthEdtf.slice(0, 4), 10) || null : null,
    death_year: null,
    event_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

function makeMediaItem(
  id: string,
  kind: MediaItem['kind'],
  file: string,
  caption: string,
  sourceId?: string,
  provenance?: string
): MediaItem {
  return {
    id,
    kind,
    file,
    caption,
    source_id: sourceId ?? null,
    date_edtf: undefined,
    provenance: provenance ?? null,
  };
}

function makeExhibit(
  id: string,
  figNum: number,
  layout: SelectedInlineProofExhibit['layout'],
  aspectRatio: number,
  afterBlockIndex: number,
  caption = 'Original parish register leaf documenting marriage and household bounds.'
): SelectedInlineProofExhibit {
  return {
    media: makeMediaItem(
      id,
      'record_scan',
      `http://127.0.0.1:4321/media/${id}.jpg`,
      caption,
      `src_${id}`,
      'Norfolk Record Office, PD 218/1'
    ),
    figNum,
    footnoteNums: [figNum],
    layout,
    aspectRatio,
    placement: 'continuation-inline',
    afterBlockIndex,
  };
}

function makeParagraphBlock(
  charCount: number,
  seed = 'Archival deed and probate evidence confirms this household. '
): RenderedNarrativeBlock {
  const repeated = seed
    .repeat(Math.ceil(charCount / seed.length))
    .slice(0, charCount)
    .trim();
  return {
    kind: 'paragraph',
    html: `<p class="bio-para">${repeated}</p>`,
    plainText: repeated,
    proofRefs: [],
  };
}

describe('bookDataModel — decoupled genealogical data logic', () => {
  it('parses standard, approximate, uncertain, and open-start/open-end EDTF years cleanly', () => {
    expect(extractEdtfYear(null)).toBeNull();
    expect(extractEdtfYear('')).toBeNull();
    expect(extractEdtfYear('1809-02-12')).toBe(1809);
    expect(extractEdtfYear('1625~')).toBe(1625);
    expect(extractEdtfYear('../1723-10-15')).toBe(1723);
    expect(extractEdtfYear('1942/..')).toBe(1942);

    const span = computeArchiveYearSpan(
      [{ edtf_date: '../1723-10-15' }, { edtf_date: '2026-01-01' }, { edtf_date: '' }],
      [{ birth_edtf: '1605', death_edtf: '1663' }]
    );
    expect(span).toEqual({ earliestYear: '1605', latestYear: '2026' });
    expect(computeArchiveYearSpan([], [])).toEqual({ earliestYear: '—', latestYear: '—' });
  });

  it('sorts dated events chronologically ascending and always places undated events last', () => {
    expect(eventChronologyKey(null)).toBeNull();
    expect(eventChronologyKey('../1723-10-15')).toBe('1723-10-15');
    expect(eventChronologyKey('before 1840')).toBe('1840-99-99');

    const sorted = sortEventsChronologically([
      { edtf_date: '', title: 'Resided in Bagley' },
      { edtf_date: '1934~', title: 'Adoption' },
      { edtf_date: '1924-02-25', title: 'Birth' },
      { edtf_date: '', title: 'Resided in Douglas' },
      { edtf_date: '../1723-10-15', title: 'Early Death' },
    ]);
    expect(sorted.map((e) => e.title)).toEqual([
      'Early Death',
      'Birth',
      'Adoption',
      'Resided in Bagley',
      'Resided in Douglas',
    ]);
  });

  it('preserves modern generations for deceased descendants separated by redacted living bridges', () => {
    // Founder (1605) -> Gen 2 (1638) -> Gen 3 (1924) -> Living Parent (1950, REDACTED) -> Deceased Child (1972)
    const founder = makePerson('p-1605', 'Lars Michelsson', '1605');
    const gen2 = makePerson('p-1638', 'Hans Larsson', '1638');
    const grandparent = makePerson('p-1924', 'Albert Harry Rairdon', '1924');
    const livingParent = makePerson('p-living', 'Living Parent', '1950', 'rairdon', { is_living: true });
    const deceasedChild = makePerson('p-1972', 'Sarah Ann Rairdon', '1972');
    const disconnectedModern = makePerson('p-1940', 'Dennis Leonard Stanley', '1940');

    const fullPeople = [founder, gen2, grandparent, livingParent, deceasedChild, disconnectedModern];
    const scopedPeople = [founder, gen2, grandparent, deceasedChild, disconnectedModern];

    const fullKinship: KinshipEdge[] = [
      { from: 'p-1605', to: 'p-1638', relation: 'parent' },
      { from: 'p-1638', to: 'p-1924', relation: 'parent' },
      { from: 'p-1924', to: 'p-living', relation: 'parent' },
      { from: 'p-living', to: 'p-1972', relation: 'parent' },
    ];

    const scopedKinship: KinshipEdge[] = [
      { from: 'p-1605', to: 'p-1638', relation: 'parent' },
      { from: 'p-1638', to: 'p-1924', relation: 'parent' },
    ];

    const model = computeGenerationalModel({
      fullPeople,
      fullKinship,
      scopedPeople,
      scopedKinship,
    });

    expect(model.generationByPersonId.get('p-1605')).toBe(0);
    expect(model.generationByPersonId.get('p-1638')).toBe(1);
    expect(model.generationByPersonId.get('p-1924')).toBe(2);
    expect(model.generationByPersonId.get('p-1972')).toBe(4);
    expect(model.generationByPersonId.get('p-1940')).toBeGreaterThanOrEqual(2);
    expect(model.parentsByPersonId.get('p-1972')).toBeUndefined();
    expect(model.childrenByPersonId.get('p-1924')).toBeUndefined();
  });

  it('selects dedicated biographies first and never assigns one person’s biography to another', () => {
    const narratives = [
      { id: 'n-era', subject_person_id: undefined, person_ids: ['p-abe', 'p-rob'] },
      { id: 'n-abe', subject_person_id: 'p-abe', person_ids: ['p-abe', 'p-rob'] },
    ];
    expect(selectPersonNarratives('p-abe', narratives).map((n) => n.id)).toEqual(['n-abe']);
    expect(selectPersonNarratives('p-rob', narratives).map((n) => n.id)).toEqual(['n-era']);
    expect(selectPersonNarratives('p-other', narratives)).toEqual([]);
  });

  it('builds dynamic branch legends from siteConfig without hardcoding Lincoln/Hanks', () => {
    const cfg: Pick<KinloomSiteConfig, 'branches'> & Partial<KinloomSiteConfig> = {
      branches: [
        {
          id: 'rairdon',
          label: 'Rairdon Line',
          lineageGroups: ['adoptive_ancestor'],
          surnames: ['Rairdon'],
          supportsDirectMode: true,
        },
        {
          id: 'fostrom',
          label: 'Fostrom Line',
          lineageGroups: ['biological_ancestor'],
          surnames: ['Fostrom'],
          supportsDirectMode: true,
        },
      ],
    };

    const { legend, colorForPerson } = buildBranchLegend(
      [makePerson('p1', 'A', '1900', 'rairdon'), makePerson('p2', 'B', '1900', 'fostrom')],
      cfg as KinloomSiteConfig
    );
    expect(legend.map((l) => l.label)).toEqual(['Rairdon Line', 'Fostrom Line']);
    expect(colorForPerson({ branch: 'rairdon', lineage_group: '' })).not.toBe(
      colorForPerson({ branch: 'fostrom', lineage_group: '' })
    );
  });

  it('builds classical 4-generation Ahnentafel pedigree charts with adoptive/biological separation and continuations', () => {
    // 5-generation adoptive Rairdon line + biological Fostrom companion line
    const albert = makePerson('p-albert', 'Albert Harry Rairdon', '1924-02-25', 'rairdon', {
      sex: 'M',
      death_edtf: '2005-08-24',
      lineage_group: 'pivot_ancestor',
    });
    const harry = makePerson('p-harry', 'Harry Hart Rairdon', '1886-10-11', 'rairdon', {
      sex: 'M',
      death_edtf: '1973-03-16',
      lineage_group: 'adoptive_ancestor',
    });
    const rose = makePerson('p-rose', 'Rose Mabel Potter', '1888-01-01', 'rairdon', {
      sex: 'F',
      death_edtf: '1970-01-01',
      lineage_group: 'adoptive_ancestor',
    });
    const william = makePerson('p-william', 'William Norval Rairdon', '1851-10-10', 'rairdon', {
      sex: 'M',
      death_edtf: '1931-07-17',
      lineage_group: 'adoptive_ancestor',
    });
    const emma = makePerson('p-emma', 'Emma Jane Elwood', '1855-01-23', 'rairdon', {
      sex: 'F',
      death_edtf: '1920-06-20',
      lineage_group: 'adoptive_ancestor',
    });
    const jefferson = makePerson('p-jefferson', 'Jefferson Ross Rardon', '1811', 'rairdon', {
      sex: 'M',
      death_edtf: '1883-06-12',
      lineage_group: 'adoptive_ancestor',
    });
    const fannie = makePerson('p-fannie', 'Fannie Maria Caldwell', '1818-09-09', 'rairdon', {
      sex: 'F',
      death_edtf: '1909-09-16',
      lineage_group: 'adoptive_ancestor',
    });
    // Gen 5 parents of Jefferson -> should trigger a continuation chart from Chart 1, #8!
    const henry = makePerson('p-henry', 'Henry Rariden', '1771', 'rairdon', {
      sex: 'M',
      death_edtf: '1824-07-08',
      lineage_group: 'adoptive_ancestor',
    });
    const jane = makePerson('p-jane', 'Jane Long', '1785', 'rairdon', {
      sex: 'F',
      death_edtf: '1856',
      lineage_group: 'adoptive_ancestor',
    });

    // Biological parents of Albert -> should split cleanly onto companion Chart 1B!
    const john = makePerson('p-john', 'John Jacob Fostrom', '1864-03-29', 'fostrom', {
      sex: 'M',
      death_edtf: '1942-03-04',
      lineage_group: 'biological_ancestor',
    });
    const bertha = makePerson('p-bertha', 'Bertha June Moomey', '1901-05-30', 'fostrom', {
      sex: 'F',
      death_edtf: '1973-09-06',
      lineage_group: 'biological_ancestor',
    });
    const secondSpouse = makePerson('p-spouse2', 'Second Spouse', '1870', 'fostrom', { sex: 'F' });

    const people = [
      albert,
      harry,
      rose,
      william,
      emma,
      jefferson,
      fannie,
      henry,
      jane,
      john,
      bertha,
      secondSpouse,
    ];
    const kinship: KinshipEdge[] = [
      // Adoptive parents of Albert
      { from: 'p-harry', to: 'p-albert', relation: 'parent' },
      { from: 'p-rose', to: 'p-albert', relation: 'parent' },
      // Biological parents of Albert
      { from: 'p-john', to: 'p-albert', relation: 'parent' },
      { from: 'p-bertha', to: 'p-albert', relation: 'parent' },
      // Higher adoptive generations
      { from: 'p-william', to: 'p-harry', relation: 'parent' },
      { from: 'p-emma', to: 'p-harry', relation: 'parent' },
      { from: 'p-jefferson', to: 'p-william', relation: 'parent' },
      { from: 'p-fannie', to: 'p-william', relation: 'parent' },
      { from: 'p-henry', to: 'p-jefferson', relation: 'parent' },
      { from: 'p-jane', to: 'p-jefferson', relation: 'parent' },
      // Remarriage on John Jacob Fostrom (2 spouses)
      { from: 'p-john', to: 'p-bertha', relation: 'spouse' },
      { from: 'p-john', to: 'p-spouse2', relation: 'spouse' },
    ];

    const result = buildAhnentafelPedigreeCharts({
      fullPeople: people,
      fullKinship: kinship,
      scopedPeople: people,
      scopedKinship: kinship,
    });

    // Should produce Chart 1 (Adoptive), Chart 1B (Biological Companion), and Chart 2 (Continuation from Chart 1, #8)
    expect(result.charts.map((c) => c.chartCode)).toEqual(['Chart 1A', 'Chart 1B', 'Chart 2']);

    const chart1 = result.charts[0]!;
    // Exact Ahnentafel slot numbers: #1 Albert, #2 Harry (M), #3 Rose (F), #4 William (M), #5 Emma (F), #8 Jefferson (M), #9 Fannie (F)
    expect(chart1.slots.find((s) => s.ahnentafelNum === 1)?.personId).toBe('p-albert');
    expect(chart1.slots.find((s) => s.ahnentafelNum === 1)?.companionChartRef).toContain(
      'Biological Line → Chart 1B'
    );
    expect(chart1.slots.find((s) => s.ahnentafelNum === 2)?.personId).toBe('p-harry');
    expect(chart1.slots.find((s) => s.ahnentafelNum === 3)?.personId).toBe('p-rose');
    expect(chart1.slots.find((s) => s.ahnentafelNum === 4)?.personId).toBe('p-william');
    expect(chart1.slots.find((s) => s.ahnentafelNum === 5)?.personId).toBe('p-emma');
    expect(chart1.slots.find((s) => s.ahnentafelNum === 8)?.personId).toBe('p-jefferson');
    expect(chart1.slots.find((s) => s.ahnentafelNum === 8)?.continuationChartCode).toBe('Chart 2');
    expect(chart1.slots.find((s) => s.ahnentafelNum === 9)?.personId).toBe('p-fannie');
    // Adoptive connectors on Chart 1 (#1 -> #2 and #1 -> #3)
    expect(chart1.connectors.find((c) => c.childAhnentafel === 1 && c.parentAhnentafel === 2)?.kind).toBe(
      'adoptive'
    );

    const chart1B = result.charts[1]!;
    expect(chart1B.backRef).toContain('Adoptive Line · Chart 1A');
    expect(chart1B.slots.find((s) => s.ahnentafelNum === 2)?.personId).toBe('p-john');
    expect(chart1B.slots.find((s) => s.ahnentafelNum === 2)?.marriageTag).toBe('2 unions');
    expect(chart1B.slots.find((s) => s.ahnentafelNum === 3)?.personId).toBe('p-bertha');
    expect(chart1B.connectors.find((c) => c.childAhnentafel === 1 && c.parentAhnentafel === 2)?.kind).toBe(
      'biological'
    );

    const chart2 = result.charts[2]!;
    expect(chart2.backRef).toContain('← From Chart 1A, #8');
    expect(chart2.slots.find((s) => s.ahnentafelNum === 1)?.personId).toBe('p-jefferson');
    expect(chart2.slots.find((s) => s.ahnentafelNum === 2)?.personId).toBe('p-henry');
    expect(chart2.slots.find((s) => s.ahnentafelNum === 3)?.personId).toBe('p-jane');
  });

  it('preserves orthogonal topology across redacted living bridges without leaking PII', () => {
    const child = makePerson('p-child', 'Sarah Ann Rairdon', '1972', 'rairdon', { sex: 'F' });
    const livingFather = makePerson('p-living-dad', 'Private Living Dad', '1950', 'rairdon', {
      sex: 'M',
      is_living: true,
    });
    const grandpa = makePerson('p-grandpa', 'Albert Harry Rairdon', '1924', 'rairdon', { sex: 'M' });

    const fullPeople = [child, livingFather, grandpa];
    const scopedPeople = [child, grandpa]; // livingFather redacted!
    const fullKinship: KinshipEdge[] = [
      { from: 'p-living-dad', to: 'p-child', relation: 'parent' },
      { from: 'p-grandpa', to: 'p-living-dad', relation: 'parent' },
    ];

    const result = buildAhnentafelPedigreeCharts({
      fullPeople,
      fullKinship,
      scopedPeople,
      scopedKinship: [],
      rootPersonId: 'p-child',
    });

    expect(result.charts).toHaveLength(1);
    const slots = result.charts[0]!.slots;
    const bridge = slots.find((s) => s.ahnentafelNum === 2);
    expect(bridge).toBeDefined();
    expect(bridge?.isRedactedLiving).toBe(true);
    expect(bridge?.personId).toBeNull();
    expect(bridge?.name).toBe('Living — Private');
    expect(bridge?.lifespan).toBe('');
    // Grandfather #4 still connects cleanly behind the redacted bridge!
    expect(slots.find((s) => s.ahnentafelNum === 4)?.personId).toBe('p-grandpa');
  });

  it('paginates long Evidence Explained endnotes dynamically by line budget without dropping or clipping notes', () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({
      id: `s-${i + 1}`,
      text: `${i + 1}. ${'U.S. Federal Census, Osceola County, Michigan, Rose Lake Township, ED 67-14, Sheet 3A. '.repeat(4)}`,
    }));
    const pages = paginateEndnotesByLineBudget(notes, (n) => n.text, {
      charsPerLine: 46,
      maxLinesPerPage: 40,
    });
    expect(pages.length).toBeGreaterThan(1);
    const totalItems = pages.reduce((sum, p) => sum + p.items.length, 0);
    expect(totalItems).toBe(12);
    expect(pages[0]?.startNum).toBe(1);
    expect(pages[1]?.startNum).toBe((pages[0]?.items.length ?? 0) + 1);
  });

  it('wraps long URL/ARK endnote tokens under hanging indent and rebalances runt tail endnote pages', () => {
    // 9 notes of ~10 wrapped lines each under maxLinesPerPage: 42 -> greedy would produce [4, 4, 1] (10-line runt < 0.45 * 42);
    // backward rebalancing pulls from page 2 to produce [4, 3, 2] (>= 20 lines on final page!)
    const notes = Array.from({ length: 9 }, (_, i) => ({
      id: `note-${i + 1}`,
      text: `${i + 1}. Norfolk Archdeaconry Court Probate Register, Will of Edward Gilman of Caston, proved 7 July 1573, https://www.familysearch.org/ark:/61903/3:1:3Q9M-CSN9-G9Z1-8?i=142&cat=278814 accessed 8 December 2026; digital image verified against original folio.`,
    }));
    const pages = paginateEndnotesByLineBudget(notes, (n) => n.text, {
      charsPerLine: 44,
      maxLinesPerPage: 42,
    });

    expect(pages.reduce((acc, p) => acc + p.items.length, 0)).toBe(9);
    const finalPage = pages[pages.length - 1]!;
    expect(finalPage.items.length).toBeGreaterThanOrEqual(2);
    // Verify monotonic 1-based startNum invariant across all rebalanced pages
    let expectedStart = 1;
    for (const pg of pages) {
      expect(pg.startNum).toBe(expectedStart);
      expectedStart += pg.items.length;
    }
  });

  it('deduplicates redundant same-year residence events while preserving distinct life events', () => {
    const events = [
      {
        edtf_date: '1940',
        title: 'Resided in Sidney',
        category: 'residence',
        event_kind: 'point_event' as const,
      },
      {
        edtf_date: '1940',
        title: 'Resided in Sidney Township',
        category: 'residence',
        event_kind: 'point_event' as const,
      },
      {
        edtf_date: '1940',
        title: 'Graduated High School',
        category: 'education',
        event_kind: 'point_event' as const,
      },
      {
        edtf_date: '1950',
        title: 'Resided in Minneapolis',
        category: 'residence',
        event_kind: 'point_event' as const,
      },
    ];
    const deduped = deduplicateChronologicalEvents(events);
    expect(deduped.map((e) => e.title)).toEqual([
      'Resided in Sidney',
      'Graduated High School',
      'Resided in Minneapolis',
    ]);
  });

  it('orders facing sparse continuations top-to-bottom by sourceAhnentafel and packs them into 2-up plates', () => {
    const root = makePerson('p-root', 'Alice Root', '1920', 'swedish', { sex: 'F', death_edtf: '1999' });
    const f = makePerson('p-f', 'Father Root', '1890', 'swedish', { sex: 'M', death_edtf: '1960' });
    const m = makePerson('p-m', 'Mother Root', '1892', 'swedish', { sex: 'F', death_edtf: '1965' });
    const gf1 = makePerson('p-gf1', 'Paternal GF', '1860', 'swedish', { sex: 'M', death_edtf: '1930' });
    const gm1 = makePerson('p-gm1', 'Paternal GM', '1862', 'swedish', { sex: 'F', death_edtf: '1932' });
    const gf2 = makePerson('p-gf2', 'Maternal GF', '1864', 'swedish', { sex: 'M', death_edtf: '1934' });
    const ggfTop = makePerson('p-ggf-top', 'Anders Sjogren', '1830', 'swedish', {
      sex: 'M',
      death_edtf: '1895',
    });
    const ggfBot = makePerson('p-ggf-bot', 'Sven Anderson', '1832', 'swedish', {
      sex: 'M',
      death_edtf: '1898',
    });
    // Top (#8) has 2 parents (fewer ancestors), bottom (#12) has 2 parents + 1 grandparent (more ancestors)
    const tDad = makePerson('p-tdad', 'Jan Andersson', undefined, 'swedish', { sex: 'M' });
    const tMom = makePerson('p-tmom', 'Maja (Hosum Skattegard)', '1795', 'swedish', {
      sex: 'F',
      death_edtf: '1860',
    });
    const bDad = makePerson('p-bdad', 'Anders Svensson', '1800', 'swedish', { sex: 'M', death_edtf: '1870' });
    const bMom = makePerson('p-bmom', 'Kerstin Nystrom', '1802', 'swedish', { sex: 'F', death_edtf: '1872' });
    const bGdad = makePerson('p-bgdad', 'Sven Larsson', '1770', 'swedish', { sex: 'M', death_edtf: '1840' });

    const people = [root, f, m, gf1, gm1, gf2, ggfTop, ggfBot, tDad, tMom, bDad, bMom, bGdad];
    const kinship: KinshipEdge[] = [
      { from: 'p-f', to: 'p-root', relation: 'parent' },
      { from: 'p-m', to: 'p-root', relation: 'parent' },
      { from: 'p-gf1', to: 'p-f', relation: 'parent' },
      { from: 'p-gm1', to: 'p-f', relation: 'parent' },
      { from: 'p-gf2', to: 'p-m', relation: 'parent' },
      { from: 'p-ggf-top', to: 'p-gf1', relation: 'parent' },
      { from: 'p-ggf-bot', to: 'p-gf2', relation: 'parent' },
      { from: 'p-tdad', to: 'p-ggf-top', relation: 'parent' },
      { from: 'p-tmom', to: 'p-ggf-top', relation: 'parent' },
      { from: 'p-bdad', to: 'p-ggf-bot', relation: 'parent' },
      { from: 'p-bmom', to: 'p-ggf-bot', relation: 'parent' },
      { from: 'p-bgdad', to: 'p-bdad', relation: 'parent' },
    ];

    const { charts } = buildAhnentafelPedigreeCharts({
      fullPeople: people,
      fullKinship: kinship,
      scopedPeople: people,
      scopedKinship: kinship,
      rootPersonId: 'p-root',
    });

    // Chart 2 must be #8 Anders Sjögren (top) before Chart 3 #12 Sven Anderson (bottom),
    // preventing diagonal crossing across a facing spread!
    expect(charts.map((c) => c.rootPersonId)).toEqual(['p-root', 'p-ggf-top', 'p-ggf-bot']);
    // Undated parent gets scholarly floruit ("fl. c. 1805") and farm parenthetical moves to vitalPlaces
    const chart2 = charts[1]!;
    expect(chart2.slots.find((s) => s.personId === 'p-tdad')?.lifespan).toBe('fl.\u00A0c.\u00A01805');
    const majaSlot = chart2.slots.find((s) => s.personId === 'p-tmom');
    expect(majaSlot?.name).toBe('Maja');
    expect(majaSlot?.vitalPlaces).toContain('Hosum Skattegård, Sweden');

    const plates = packPedigreeChartsIntoPlates(charts);
    expect(plates).toHaveLength(2);
    expect(plates[0]?.layout).toBe('single');
    expect(plates[1]?.layout).toBe('stacked-2up');
    expect(plates[1]?.charts.map((c) => c.rootPersonId)).toEqual(['p-ggf-top', 'p-ggf-bot']);
  });

  it('parses [^source_id|media_id] inline proof tokens, preserves lowercase c. in headings, and cleans proof captions', () => {
    const md = [
      '## Adoption and Youth (CA. 1934-1942)',
      '',
      'Alfred lived in Tustin in 1930.[^src_1930|med_1930_census][^src_death|med_1931_cert]',
    ].join('\n');
    const blocks = renderMarkdownBlocksWithProofs(md, {
      dropCapFirst: true,
      resolveFootnote: (sid) => (sid === 'src_1930' ? 12 : sid === 'src_death' ? 14 : null),
    });
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.kind).toBe('heading');
    expect(blocks[0]?.html).toContain('<span class="no-caps">c.</span> 1934');
    expect(blocks[1]?.html).toContain('<sup class="cite-ref">12,14</sup>');
    expect(blocks[1]?.proofRefs).toEqual([
      { sourceId: 'src_1930', mediaId: 'med_1930_census', footnoteNum: 12 },
      { sourceId: 'src_death', mediaId: 'med_1931_cert', footnoteNum: 14 },
    ]);
    expect(
      formatInlineProofCaption(
        '1930 U.S. Federal Census, Tustin, Michigan. Stitched header and target household rows; line 18 redacted.'
      )
    ).toBe('1930 U.S. Federal Census, Tustin, Michigan.');
  });

  it('extracts PNG dimensions, selects non-duplicate inline proof exhibits by geometry, and never orphans headings', () => {
    // Build minimal valid PNG headers with exact IHDR dimensions (1600x420 panoramic census, 600x800 portrait cert)
    const makePngDataUri = (w: number, h: number): string => {
      const buf = Buffer.alloc(24);
      buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
      buf.writeUInt32BE(w, 16);
      buf.writeUInt32BE(h, 20);
      return `data:image/png;base64,${buf.toString('base64')}`;
    };

    const censusUri = makePngDataUri(1600, 420);
    const certUri = makePngDataUri(600, 800);
    const stoneUri = makePngDataUri(700, 720);

    expect(parseImageDataUriDimensions(censusUri)).toEqual({ width: 1600, height: 420, aspectRatio: 3.81 });
    expect(parseImageDataUriDimensions(certUri)).toEqual({ width: 600, height: 800, aspectRatio: 0.75 });

    const mediaItems: MediaItem[] = [
      makeMediaItem('med_stone', 'headstone', stoneUri, 'VA Marker', 'src_stone'),
      makeMediaItem('med_census', 'record_scan', censusUri, '1930 Census', 'src_census'),
      makeMediaItem('med_cert', 'document_scan', certUri, '1931 Death Certificate', 'src_cert'),
    ];

    const md = [
      '## Early Childhood',
      '',
      'Born in 1924.[^src_stone|med_stone] Recorded in 1930.[^src_census|med_census]',
      '',
      '## Great Depression',
      '',
      `Brother died in 1931.[^src_cert|med_cert] ${'Archival context sentence. '.repeat(24)}`,
      '',
      '## Dangling Trailing Heading With No Paragraph',
    ].join('\n');

    const blocks = renderMarkdownBlocksWithProofs(md, {
      resolveFootnote: (sid) => (sid === 'src_stone' ? 1 : sid === 'src_census' ? 2 : 3),
    });

    const selection = selectInlineBiographyProofMedia({
      blocks,
      openingBlockCount: 2,
      personMedia: mediaItems,
      mediaById: new Map(mediaItems.map((m) => [m.id, m])),
      mediaBySourceId: new Map(mediaItems.map((m) => [m.source_id!, [m]])),
      hasPortraitCameo: false,
      isRenderableUri: (u) => Boolean(u?.startsWith('data:image/')),
    });

    expect(selection.openerRailExhibit?.media.id).toBe('med_stone');
    expect(selection.openerRailExhibit?.layout).toBe('portrait-card');
    expect(selection.openerMainExhibit?.media.id).toBe('med_census');
    expect(selection.openerMainExhibit?.layout).toBe('panoramic-strip');
    expect(selection.continuationExhibits.map((e) => e.media.id)).toEqual(['med_cert']);
    expect(selection.continuationExhibits[0]?.figNum).toBe(3);

    const contPlans = paginateBiographyContinuationPages({
      continuationBlocks: blocks.slice(2),
      blockIndexOffset: 2,
      continuationExhibits: selection.continuationExhibits,
      overflowEventCount: 3,
    });
    expect(contPlans.length).toBeGreaterThanOrEqual(1);
    expect(contPlans.some((p) => p.includeOverflowEvents)).toBe(true);
    expect(contPlans.reduce((sum, p) => sum + (p.eventCount ?? (p.includeOverflowEvents ? 3 : 0)), 0)).toBe(
      3
    );
    // Trailing dangling heading must be stripped — never orphaned at the bottom of a page!
    for (const pg of contPlans) {
      const last = pg.items[pg.items.length - 1];
      expect(last?.type === 'block' && last.block.kind === 'heading').toBe(false);
    }
  });

  it('packs multiple inline proof exhibits onto one tall Quarto continuation page without single-exhibit lockout', () => {
    const blocks: RenderedNarrativeBlock[] = [
      makeParagraphBlock(420),
      makeParagraphBlock(440),
      makeParagraphBlock(380),
    ];
    const ex1 = makeExhibit('ex_will', 2, 'landscape-card', 1.5, 2);
    const ex2 = makeExhibit('ex_register', 3, 'portrait-card', 0.78, 3);

    const plans = paginateBiographyContinuationPages({
      continuationBlocks: blocks,
      blockIndexOffset: 2,
      continuationExhibits: [ex1, ex2],
      overflowEventCount: 0,
      colCount: 2,
      maxVerticalPt: 606,
      contentHeightPt: 666,
      contentWidthPt: 495,
      colWidthPt: 234,
      charsPerColLine: 48,
    });

    expect(plans).toHaveLength(1);
    const proofIds = plans[0]!.items
      .filter(
        (it): it is Extract<(typeof plans)[number]['items'][number], { type: 'proof' }> => it.type === 'proof'
      )
      .map((it) => it.exhibit.media.id);
    expect(proofIds).toEqual(['ex_will', 'ex_register']);
  });

  it('simulates panoramic column-span:all full-width height and atomic column-break asymmetry to prevent clipping', () => {
    const compactGeom: ContinuationGeometryConfig = {
      colCount: 2,
      charsPerColLine: 49,
      contentWidthPt: 520,
      colWidthPt: 247,
      isCompactHeight: true,
      isNarrowPortrait: false,
    };

    const p1 = makeParagraphBlock(520);
    const pan = makeExhibit('pan_census', 2, 'panoramic-strip', 2.7, 2);
    const card = makeExhibit('card_deed', 3, 'landscape-card', 1.35, 3);
    const p2 = makeParagraphBlock(520);

    // Panoramic strip spans both columns (full vertical height) + card + 2 paragraphs exceeds compact 9x7 341pt budget
    const combinedVertPt = simulateContinuationVerticalPt(
      [
        { type: 'block', block: p1 },
        { type: 'proof', exhibit: pan },
        { type: 'block', block: p2 },
        { type: 'proof', exhibit: card },
      ],
      compactGeom
    );
    expect(combinedVertPt).toBeGreaterThan(341);

    const compactPlans = paginateBiographyContinuationPages({
      continuationBlocks: [p1, p2],
      blockIndexOffset: 2,
      continuationExhibits: [pan, card],
      overflowEventCount: 0,
      colCount: 2,
      maxVerticalPt: 341,
      contentHeightPt: 397,
      contentWidthPt: 520,
      colWidthPt: 247,
      charsPerColLine: 49,
      isCompactHeight: true,
    });

    expect(compactPlans.length).toBeGreaterThanOrEqual(2);
    for (const plan of compactPlans) {
      expect(simulateContinuationVerticalPt(plan.items, compactGeom)).toBeLessThanOrEqual(341);
    }
  });

  it('eliminates prose continuation tail runts by collapsing 1-page fits and rebalancing multi-page prose', () => {
    // Case A: [~55% + ~18%] fits on 1 Quarto page -> collapses to 1 page instead of stranding a tail runt
    const twoMediumParas = [makeParagraphBlock(900), makeParagraphBlock(300)];
    const collapsed = paginateBiographyContinuationPages({
      continuationBlocks: twoMediumParas,
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 0,
      colCount: 2,
      maxVerticalPt: 606,
      contentHeightPt: 666,
      charsPerColLine: 48,
    });
    expect(collapsed).toHaveLength(1);

    // Case B: 7 paragraphs totaling ~1.35 pages on Quarto -> must split into 2 balanced pages (e.g. 4 + 3),
    // NEVER [6 paragraphs (89%), 1 tiny paragraph (16% runt)]!
    const sevenParas = Array.from({ length: 7 }, (_, i) => makeParagraphBlock(i === 6 ? 260 : 820));
    const quartoGeom: ContinuationGeometryConfig = {
      colCount: 2,
      charsPerColLine: 48,
      contentWidthPt: 495,
      colWidthPt: 234,
      isCompactHeight: false,
      isNarrowPortrait: false,
    };
    const balancedTwoPage = paginateBiographyContinuationPages({
      continuationBlocks: sevenParas,
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 0,
      colCount: 2,
      maxVerticalPt: 606,
      contentHeightPt: 666,
      contentWidthPt: 495,
      colWidthPt: 234,
      charsPerColLine: 48,
    });
    expect(balancedTwoPage).toHaveLength(2);
    const lastPageVertPt = simulateContinuationVerticalPt(balancedTwoPage[1]!.items, quartoGeom);
    const lastPageFill = (38 + lastPageVertPt) / 666;
    expect(lastPageFill).toBeGreaterThanOrEqual(0.43);
  });

  it('merges 11+ overflow events onto sparse prose pages, supports partial flow, and splits 26 standalone events 13+13 instead of 24+2', () => {
    // 1. Removes `overflowEventCount <= 10` gate: 14 events (14 * 18.5 = 259pt) merge below short concluding prose on 1 Quarto page!
    const shortTailProse = [makeParagraphBlock(480)];
    const merged14 = paginateBiographyContinuationPages({
      continuationBlocks: shortTailProse,
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 14,
      overflowEventRowHeightsPt: Array.from({ length: 14 }, () => 18.5),
      colCount: 2,
      maxVerticalPt: 606,
      contentHeightPt: 666,
      charsPerColLine: 48,
    });
    expect(merged14).toHaveLength(1);
    expect(merged14[0]?.includeOverflowEvents).toBe(true);
    expect(merged14[0]?.eventStartIndex).toBe(0);
    expect(merged14[0]?.eventCount).toBe(14);

    // 2. Single-column `trade-6x9` (`colCount: 1`) does NOT double event height by `* 2`: 5 events merge below 310pt of prose
    const tradePlans = paginateBiographyContinuationPages({
      continuationBlocks: [makeParagraphBlock(1350)],
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 5,
      overflowEventRowHeightsPt: Array.from({ length: 5 }, () => 22),
      colCount: 1,
      isNarrowPortrait: true,
      maxVerticalPt: 485,
      contentHeightPt: 538,
      charsPerColLine: 63,
    });
    expect(tradePlans).toHaveLength(1);
    expect(tradePlans[0]?.eventCount).toBe(5);

    // 3. Standalone 26 events with 24-row single-page capacity (`maxVerticalPt = 499`, `19 + 24 * 20 = 499`):
    // splits evenly 13 + 13 instead of greedy 24 + 2 runt!
    const split26 = paginateBiographyContinuationPages({
      continuationBlocks: [],
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 26,
      overflowEventRowHeightsPt: Array.from({ length: 26 }, () => 20),
      colCount: 2,
      maxVerticalPt: 499,
      contentHeightPt: 559,
      charsPerColLine: 48,
    });
    expect(split26).toHaveLength(2);
    expect(split26[0]?.eventStartIndex).toBe(0);
    expect(split26[0]?.eventCount).toBe(13);
    expect(split26[1]?.eventStartIndex).toBe(13);
    expect(split26[1]?.eventCount).toBe(13);

    // 4. Partial prefix flow: ~260pt prose page + 26 events (20pt each) under maxVerticalPt=499 ->
    // flows prefix events onto the prose page so remaining events fit on 1 standalone page (2 pages total instead of 3!)
    const partialFlow = paginateBiographyContinuationPages({
      continuationBlocks: [makeParagraphBlock(1600)],
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 26,
      overflowEventRowHeightsPt: Array.from({ length: 26 }, () => 20),
      colCount: 2,
      maxVerticalPt: 499,
      contentHeightPt: 559,
      charsPerColLine: 48,
    });
    expect(partialFlow).toHaveLength(2);
    expect(partialFlow[0]?.items.length).toBeGreaterThan(0);
    expect(partialFlow[0]?.eventCount).toBeGreaterThanOrEqual(3);
    expect(partialFlow[1]?.items).toHaveLength(0);
    expect(partialFlow[1]?.eventStartIndex).toBe(partialFlow[0]?.eventCount);
    expect((partialFlow[0]?.eventCount ?? 0) + (partialFlow[1]?.eventCount ?? 0)).toBe(26);

    // 5. Joint prose + tiny-event tail coupling: when 2 dense prose pages (~95% of maxVerticalPt each) cannot fit 3 events,
    // DP rebalances prose across 3 pages and tucks all 3 events onto Page 3 instead of emitting a 3-event runt leaf!
    const denseProseParas = Array.from({ length: 8 }, () => makeParagraphBlock(1020));
    const coupled = paginateBiographyContinuationPages({
      continuationBlocks: denseProseParas,
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 3,
      overflowEventRowHeightsPt: [20, 20, 20],
      colCount: 2,
      maxVerticalPt: 606,
      contentHeightPt: 666,
      charsPerColLine: 48,
    });
    expect(coupled).toHaveLength(3);
    expect(coupled[2]?.items.length).toBeGreaterThan(0);
    expect(coupled[2]?.eventCount).toBe(3);
  });

  it('prefers higher-confidence primary residence over low-confidence unverified tree entry in the same year', () => {
    const deduped = deduplicateChronologicalEvents([
      {
        edtf_date: '1935',
        title: 'Albert Harry Rairdon resided in Cadillac',
        category: 'residence',
        event_kind: 'residence_anchor',
        sources: [{ confidence: 'low' }],
      },
      {
        edtf_date: '1935',
        title: 'Albert Harry Rairdon resided in Rural',
        category: 'residence',
        event_kind: 'residence_anchor',
        sources: [{ confidence: 'high' }],
      },
    ]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.title).toContain('Rural');
  });

  it('classifies HTTP-hosted proof scans by imageDimensionsByFile and never truncates captions inside parentheses or after pp.', () => {
    const ledgerMedia = makeMediaItem(
      'med_1820',
      'record_scan',
      'http://127.0.0.1:4321/media/census_1820.jpg',
      '1820 U.S. Federal Census, Bullitt County, Kentucky (Sheet 9, stamped pp. 168-169)',
      'src_1820'
    );
    const stripMedia = makeMediaItem(
      'med_1930_strip',
      'record_scan',
      'http://127.0.0.1:4321/media/census_1930_strip.jpg',
      '1930 U.S. Federal Census, Osceola County, Michigan',
      'src_1930'
    );
    const md = [
      '## Opening',
      '',
      'Opening paragraph.',
      '',
      '## 1820 Household',
      '',
      'Recorded in 1820.[^src_1820|med_1820]',
      '',
      '## 1930 Household',
      '',
      'Recorded in 1930.[^src_1930|med_1930_strip]',
    ].join('\n');
    const blocks = renderMarkdownBlocksWithProofs(md, {
      resolveFootnote: (sid) => (sid === 'src_1820' ? 4 : 5),
    });
    const sel = selectInlineBiographyProofMedia({
      blocks,
      openingBlockCount: 2,
      personMedia: [ledgerMedia, stripMedia],
      mediaById: new Map([
        [ledgerMedia.id, ledgerMedia],
        [stripMedia.id, stripMedia],
      ]),
      mediaBySourceId: new Map(),
      hasPortraitCameo: true,
      isRenderableUri: (u) => Boolean(u?.startsWith('http://')),
      imageDimensionsByFile: {
        'census_1820.jpg': { widthPx: 1450, heightPx: 1000 },
        'census_1930_strip.jpg': { widthPx: 2500, heightPx: 900 },
      },
    });
    expect(sel.continuationExhibits.find((e) => e.media.id === 'med_1820')?.layout).toBe('landscape-card');
    expect(sel.continuationExhibits.find((e) => e.media.id === 'med_1930_strip')?.layout).toBe(
      'panoramic-strip'
    );

    const longCap = [
      '1820 U.S. Federal Census, Bullitt County, Kentucky (Sheet 9, stamped pp. 168-169, NARA M33 Roll 18): household of Henry Rearaden.',
      'Additional historical provenance note that pushes the total caption length well past the 340 character boundary so sentence splitting runs cleanly and does not break inside the stamped pages parenthetical at all.',
    ].join(' ');
    const formatted = formatInlineProofCaption(longCap, 160);
    expect(formatted).toContain('stamped pp.\u00A0168–169, NARA M33 Roll 18)');
    expect(formatted.endsWith('pp.')).toBe(false);
  });

  it('formats EDTF date intervals into clean genealogical ranges without raw slashes', () => {
    expect(formatArchivalDate('1992/2015-04')).toBe('1992–April 2015');
    expect(formatArchivalDate('1997/2002')).toBe('1997–2002');
  });

  it('parses PNG, WebP (VP8X/VP8/VP8L), and JPEG image dimensions and classifies proof print layouts', () => {
    // Too short / unknown bytes
    expect(parseImageBytesDimensions(new Uint8Array(10))).toBeNull();
    expect(parseImageBytesDimensions(new Uint8Array(32))).toBeNull();

    // PNG valid and zero-dimension
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngView = new DataView(png.buffer);
    pngView.setUint32(16, 1200, false);
    pngView.setUint32(20, 800, false);
    expect(parseImageBytesDimensions(png)).toEqual({ width: 1200, height: 800, aspectRatio: 1.5 });
    pngView.setUint32(16, 0, false);
    expect(parseImageBytesDimensions(png)).toBeNull();

    // WebP VP8X
    const vp8x = new Uint8Array(30);
    vp8x.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
    vp8x[24] = 99; // width = 100
    vp8x[27] = 49; // height = 50
    expect(parseImageBytesDimensions(vp8x)).toEqual({ width: 100, height: 50, aspectRatio: 2 });

    // WebP VP8 (lossy)
    const vp8 = new Uint8Array(30);
    vp8.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
    const vp8View = new DataView(vp8.buffer);
    vp8View.setUint16(26, 640, true);
    vp8View.setUint16(28, 480, true);
    expect(parseImageBytesDimensions(vp8)).toEqual({ width: 640, height: 480, aspectRatio: 1.333 });

    // WebP VP8L (lossless)
    const vp8l = new Uint8Array(30);
    vp8l.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c]);
    vp8l[21] = 199; // width - 1 = 199 -> 200
    vp8l[22] = 0;
    vp8l[23] = 24; // height - 1 = 96 -> 97
    vp8l[24] = 0;
    expect(parseImageBytesDimensions(vp8l)?.width).toBe(200);

    // JPEG with non-0xff padding, restart marker 0xd0, APP0 skipped, then SOF2 (0xc2)
    const jpg = new Uint8Array(40);
    jpg.set([
      0xff,
      0xd8, // SOI
      0x00, // stray non-0xff byte
      0xff,
      0xff,
      0xd0, // fill + RST0
      0xff,
      0xe0,
      0x00,
      0x04,
      0x00,
      0x00, // APP0 len=4
      0xff,
      0xc2,
      0x00,
      0x0b,
      0x08, // SOF2
      0x03,
      0x20, // height = 800
      0x06,
      0x40, // width = 1600
    ]);
    expect(parseImageBytesDimensions(jpg)).toEqual({ width: 1600, height: 800, aspectRatio: 2 });

    // JPEG hitting EOI (0xd9) and invalid segment length (<2)
    const jpgEoi = new Uint8Array(26);
    jpgEoi.set([0xff, 0xd8, 0xff, 0xd9]);
    expect(parseImageBytesDimensions(jpgEoi)).toBeNull();

    const jpgBadSeg = new Uint8Array(26);
    jpgBadSeg.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01]);
    expect(parseImageBytesDimensions(jpgBadSeg)).toBeNull();

    // parseImageDataUriDimensions edge cases & cache
    expect(parseImageDataUriDimensions('https://archive.example.com/a.png')).toBeNull();
    expect(parseImageDataUriDimensions('data:image/png;base64')).toBeNull();
    expect(parseImageDataUriDimensions('data:image/svg+xml,<svg/>')).toBeNull();
    pngView.setUint32(16, 400, false);
    pngView.setUint32(20, 200, false);
    const paddedPng = new Uint8Array(220);
    paddedPng.set(png);
    const longUri = `data:image/png;base64,${Buffer.from(paddedPng).toString('base64')}`;
    expect(parseImageDataUriDimensions(longUri)).toEqual({ width: 400, height: 200, aspectRatio: 2 });
    expect(parseImageDataUriDimensions(longUri)).toEqual({ width: 400, height: 200, aspectRatio: 2 });

    // classifyProofPrintLayout across dims and caption/kind heuristics
    expect(classifyProofPrintLayout({ width: 2500, height: 900, aspectRatio: 2.778 }).layout).toBe(
      'panoramic-strip'
    );
    expect(classifyProofPrintLayout({ width: 1400, height: 1000, aspectRatio: 1.4 }).layout).toBe(
      'landscape-card'
    );
    expect(classifyProofPrintLayout({ width: 800, height: 1100, aspectRatio: 0.727 }).layout).toBe(
      'portrait-card'
    );
    expect(
      classifyProofPrintLayout(null, 'record_scan', '1900 U.S. Federal Census population schedule').layout
    ).toBe('panoramic-strip');
    expect(classifyProofPrintLayout(null, 'headstone', 'Oakwood marker').layout).toBe('portrait-card');
    expect(classifyProofPrintLayout(null, 'record_scan', 'Michigan Death Certificate').layout).toBe(
      'portrait-card'
    );
    expect(classifyProofPrintLayout(null, 'document_scan', 'Warranty deed ledger').layout).toBe(
      'landscape-card'
    );

    // paginateEndnotesByLineBudget empty + runt tail rebalancing
    expect(paginateEndnotesByLineBudget([], () => '')).toEqual([]);
    const endnotes = [
      ...Array.from(
        { length: 12 },
        (_, i) => `Citation ${i + 1} with enough archival repository text to span two lines comfortably.`
      ),
      'Short final note.',
    ];
    const paged = paginateEndnotesByLineBudget(endnotes, (x) => x, {
      charsPerLine: 40,
      maxLinesPerPage: 34,
      maxItemsPerPage: 16,
    });
    expect(paged.length).toBeGreaterThanOrEqual(2);
    expect(paged[paged.length - 1]!.items.length).toBeGreaterThanOrEqual(2);

    // deduplicateChronologicalEvents confidence ranking (high > medium > low)
    const deduped = deduplicateChronologicalEvents([
      {
        edtf_date: '1920',
        title: '1920 Census residence',
        category: 'residence',
        event_kind: 'point_event',
        sources: [{ confidence: 'low' }],
      },
      {
        edtf_date: '1920',
        title: '1920 Census residence verified',
        category: 'residence',
        event_kind: 'point_event',
        sources: [{ confidence: 'high' }],
      },
      {
        edtf_date: '1920',
        title: '1920 Census residence inferred',
        category: 'residence',
        event_kind: 'point_event',
        sources: [{ confidence: 'inferred' }],
      },
    ]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.title).toContain('verified');

    // buildAhnentafelPedigreeCharts with rich place transitions (US state abbrev, 3-part foreign place, long names, adoptive + living bridge)
    const pRoot = makePerson('pr_root', 'Alex Garcia', '1920', 'rairdon', {
      primary_place_id: 'pl_long_single',
    });
    const pFather = makePerson('pr_father', 'Sidney Jones', '1890', 'rairdon', { primary_place_id: 'pl_us' });
    const pMother = makePerson('pr_mother', 'Living Parent', '1895', 'rairdon', { is_living: true });
    const pGfather = makePerson('pr_gf', 'Karl Sjogren', '1860', 'rairdon', {
      primary_place_id: 'pl_sweden',
    });
    const pGmother = makePerson('pr_gm', 'Anna Nystrom', '1862', 'rairdon', {
      primary_place_id: 'pl_long_birth',
    });
    const places = [
      {
        id: 'pl_us',
        slug: 'pl-us',
        name: 'Allendale Township, Ottawa County, Michigan, United States',
        full_name: 'Allendale Township, Ottawa County, Michigan, United States',
        place_type: 'township',
        lat: 42.9,
        lng: -85.9,
        parent_id: null,
        summary: '',
      },
      {
        id: 'pl_sweden',
        slug: 'pl-sweden',
        name: 'Vasa, Ostrobothnia, Finland',
        full_name: 'Vasa, Ostrobothnia, Finland',
        place_type: 'parish',
        lat: 63.6,
        lng: 22.8,
        parent_id: null,
        summary: '',
      },
      {
        id: 'pl_long_birth',
        slug: 'pl-lb',
        name: 'Very Long Historic Settlement District Name, County, Michigan',
        full_name: 'Very Long Historic Settlement District Name, County, Michigan',
        place_type: 'town',
        lat: 43.0,
        lng: -85.0,
        parent_id: null,
        summary: '',
      },
      {
        id: 'pl_long_death',
        slug: 'pl-ld',
        name: 'Another Very Long Historic Township Name, County, Wisconsin',
        full_name: 'Another Very Long Historic Township Name, County, Wisconsin',
        place_type: 'town',
        lat: 44.0,
        lng: -88.0,
        parent_id: null,
        summary: '',
      },
      {
        id: 'pl_long_single',
        slug: 'pl-ls',
        name: 'Extraordinarily Long Unabbreviated Archival Settlement Name Without Commas',
        full_name: 'Extraordinarily Long Unabbreviated Archival Settlement Name Without Commas',
        place_type: 'town',
        lat: 42.5,
        lng: -85.5,
        parent_id: null,
        summary: '',
      },
    ] as unknown as Parameters<typeof buildAhnentafelPedigreeCharts>[0]['places'];
    const pedigreeEvents = [
      {
        id: 'ev_b1',
        title: 'Born in Sweden',
        category: 'birth',
        edtf_date: '1860',
        place_id: 'pl_sweden',
        participants: [{ person_id: 'pr_gf', role: 'primary' }],
      },
      {
        id: 'ev_d1',
        title: 'Died in Michigan',
        category: 'death',
        edtf_date: '1930',
        place_id: 'pl_us',
        participants: [{ person_id: 'pr_gf', role: 'primary' }],
      },
      {
        id: 'ev_b2',
        title: 'Baptism record',
        category: 'other',
        edtf_date: '1862',
        place_id: 'pl_long_birth',
        participants: [{ person_id: 'pr_gm', role: 'primary' }],
      },
      {
        id: 'ev_d2',
        title: 'Buried at cemetery',
        category: 'burial',
        edtf_date: '1935',
        place_id: 'pl_long_death',
        participants: [{ person_id: 'pr_gm', role: 'primary' }],
      },
    ] as unknown as Parameters<typeof buildAhnentafelPedigreeCharts>[0]['events'];
    const pedKinship: KinshipEdge[] = [
      { from: 'pr_father', to: 'pr_root', relation: 'parent', parentage_kind: 'adoptive' } as KinshipEdge,
      { from: 'pr_mother', to: 'pr_root', relation: 'parent' },
      { from: 'pr_gf', to: 'pr_mother', relation: 'parent' },
      { from: 'pr_gm', to: 'pr_mother', relation: 'parent' },
    ];
    const pedSet = buildAhnentafelPedigreeCharts({
      fullPeople: [pRoot, pFather, pMother, pGfather, pGmother],
      fullKinship: pedKinship,
      scopedPeople: [pRoot, pFather, pGfather, pGmother],
      redactedLivingIds: new Set(['pr_mother']),
      events: pedigreeEvents,
      places,
      siteConfig: {
        branches: [{ id: 'rairdon', label: 'Primary Line', lineageGroups: ['ancestor'], surnames: [] }],
      } as unknown as KinloomSiteConfig,
    });
    expect(pedSet.charts.length).toBeGreaterThanOrEqual(1);
    const allSlots = pedSet.charts.flatMap((c) => c.slots);
    expect(allSlots.some((s) => s.isRedactedLiving)).toBe(true);
    expect(allSlots.some((s) => s.vitalPlaces?.includes('→'))).toBe(true);
  });
});
