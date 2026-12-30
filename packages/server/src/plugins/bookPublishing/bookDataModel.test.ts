import type {
  ArchiveBundle,
  ArchiveEvent,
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
  buildAhnentafelPedigreeCharts,
  buildBranchLegend,
  buildSafeAncestralKinshipMaps,
  buildScopedKinshipIndex,
  type ContinuationGeometryConfig,
  classifyProofPrintLayout,
  collectNormalizedAltNamesAndPlaces,
  collectPersonSiblings,
  compareEdtfDates,
  comparePeopleChronologically,
  computeArchiveYearSpan,
  computeGenerationalModel,
  deduplicateChronologicalEvents,
  extractEdtfYear,
  filterExhibitionPhotoPlates,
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
  selectPersonNarratives,
  selectScopedPeople,
  simulateContinuationVerticalPt,
  sortEventsChronologically,
} from './bookDataModel.js';
import {
  formatInlineProofCaption,
  type RenderedNarrativeBlock,
  renderMarkdownBlocksWithProofs,
} from './bookMarkdownProofs.js';
import { formatVitalCoverageNote, normalizeEventTitleProse } from './bookPersonFormatting.js';
import { formatArchivalDate } from './bookTypography.js';

function makePerson(
  id: string,
  fullName: string,
  birthEdtf?: string,
  branch = 'oakwood',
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
    const grandparent = makePerson('p-1924', 'Albert Harry Oakwood', '1924');
    const livingParent = makePerson('p-living', 'Living Parent', '1950', 'oakwood', { is_living: true });
    const deceasedChild = makePerson('p-1972', 'Sarah Ann Oakwood', '1972');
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
          id: 'oakwood',
          label: 'Oakwood Line',
          lineageGroups: ['adoptive_ancestor'],
          surnames: ['Oakwood'],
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
      [makePerson('p1', 'A', '1900', 'oakwood'), makePerson('p2', 'B', '1900', 'fostrom')],
      cfg as KinloomSiteConfig
    );
    expect(legend.map((l) => l.label)).toEqual(['Oakwood Line', 'Fostrom Line']);
    expect(colorForPerson({ branch: 'oakwood', lineage_group: '' })).not.toBe(
      colorForPerson({ branch: 'fostrom', lineage_group: '' })
    );
  });

  it('builds classical 4-generation Ahnentafel pedigree charts with adoptive/biological separation and continuations', () => {
    // 5-generation adoptive Oakwood line + biological Fostrom companion line
    const albert = makePerson('p-albert', 'Albert Harry Oakwood', '1924-02-25', 'oakwood', {
      sex: 'M',
      death_edtf: '2005-08-24',
      lineage_group: 'pivot_ancestor',
    });
    const harry = makePerson('p-harry', 'Harry Hart Oakwood', '1886-10-11', 'oakwood', {
      sex: 'M',
      death_edtf: '1973-03-16',
      lineage_group: 'adoptive_ancestor',
    });
    const rose = makePerson('p-rose', 'Clara Mae Mercer', '1888-01-01', 'oakwood', {
      sex: 'F',
      death_edtf: '1970-01-01',
      lineage_group: 'adoptive_ancestor',
    });
    const william = makePerson('p-william', 'William Norval Oakwood', '1851-10-10', 'oakwood', {
      sex: 'M',
      death_edtf: '1931-07-17',
      lineage_group: 'adoptive_ancestor',
    });
    const emma = makePerson('p-emma', 'Emma Jane Elwood', '1855-01-23', 'oakwood', {
      sex: 'F',
      death_edtf: '1920-06-20',
      lineage_group: 'adoptive_ancestor',
    });
    const jefferson = makePerson('p-jefferson', 'Jefferson Ross Oakwood', '1811', 'oakwood', {
      sex: 'M',
      death_edtf: '1883-06-12',
      lineage_group: 'adoptive_ancestor',
    });
    const fannie = makePerson('p-fannie', 'Martha Maria Mercer', '1818-09-09', 'oakwood', {
      sex: 'F',
      death_edtf: '1909-09-16',
      lineage_group: 'adoptive_ancestor',
    });
    // Gen 5 parents of Jefferson -> should trigger a continuation chart from Chart 1, #8!
    const henry = makePerson('p-henry', 'Henry Oakwood', '1771', 'oakwood', {
      sex: 'M',
      death_edtf: '1824-07-08',
      lineage_group: 'adoptive_ancestor',
    });
    const jane = makePerson('p-jane', 'Jane Long', '1785', 'oakwood', {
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
    const bertha = makePerson('p-bertha', 'Hannah June Garland', '1901-05-30', 'fostrom', {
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
    const child = makePerson('p-child', 'Sarah Ann Oakwood', '1972', 'oakwood', { sex: 'F' });
    const livingFather = makePerson('p-living-dad', 'Private Living Dad', '1950', 'oakwood', {
      sex: 'M',
      is_living: true,
    });
    const grandpa = makePerson('p-grandpa', 'Albert Harry Oakwood', '1924', 'oakwood', { sex: 'M' });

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
        title: 'Albert Harry Oakwood resided in Cadillac',
        category: 'residence',
        event_kind: 'residence_anchor',
        sources: [{ confidence: 'low' }],
      },
      {
        edtf_date: '1935',
        title: 'Albert Harry Oakwood resided in Rural',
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

  it('parses PNG, WebP (VP8X/VP8/VP8L), JPEG SOF0/SOF2 headers, invalid buffers, data URIs, and classifies proof layouts', () => {
    expect(parseImageBytesDimensions(new Uint8Array(10))).toBeNull();

    // WebP VP8X (600x400)
    const vp8x = new Uint8Array(32);
    const dvX = new DataView(vp8x.buffer);
    dvX.setUint32(0, 0x52494646, false); // RIFF
    dvX.setUint32(8, 0x57454250, false); // WEBP
    vp8x.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
    const wMinus1 = 599;
    const hMinus1 = 399;
    vp8x[24] = wMinus1 & 0xff;
    vp8x[25] = (wMinus1 >> 8) & 0xff;
    vp8x[26] = (wMinus1 >> 16) & 0xff;
    vp8x[27] = hMinus1 & 0xff;
    vp8x[28] = (hMinus1 >> 8) & 0xff;
    vp8x[29] = (hMinus1 >> 16) & 0xff;
    expect(parseImageBytesDimensions(vp8x)).toEqual({ width: 600, height: 400, aspectRatio: 1.5 });

    // WebP VP8 lossy (800x300)
    const vp8 = new Uint8Array(32);
    const dv8 = new DataView(vp8.buffer);
    dv8.setUint32(0, 0x52494646, false);
    dv8.setUint32(8, 0x57454250, false);
    vp8.set([0x56, 0x50, 0x38, 0x20], 12); // 'VP8 '
    dv8.setUint16(26, 800, true);
    dv8.setUint16(28, 300, true);
    expect(parseImageBytesDimensions(vp8)).toEqual({ width: 800, height: 300, aspectRatio: 2.667 });

    // WebP VP8L lossless (100x200 -> width-1=99, height-1=199)
    const vp8l = new Uint8Array(32);
    const dvL = new DataView(vp8l.buffer);
    dvL.setUint32(0, 0x52494646, false);
    dvL.setUint32(8, 0x57454250, false);
    vp8l.set([0x56, 0x50, 0x38, 0x4c], 12); // 'VP8L'
    const wm = 99;
    const hm = 199;
    vp8l[21] = wm & 0xff;
    vp8l[22] = ((wm >> 8) & 0x3f) | ((hm & 0x03) << 6);
    vp8l[23] = (hm >> 2) & 0xff;
    vp8l[24] = (hm >> 10) & 0x0f;
    expect(parseImageBytesDimensions(vp8l)).toEqual({ width: 100, height: 200, aspectRatio: 0.5 });

    // JPEG with filler bytes, RST0 marker, APP0 segment, then SOF2 (0xC2) 1200x800
    const jpeg = new Uint8Array(40);
    const dvJ = new DataView(jpeg.buffer);
    jpeg[0] = 0xff;
    jpeg[1] = 0xd8; // SOI
    jpeg[2] = 0x00; // skipped non-0xFF noise byte
    jpeg[3] = 0xff;
    jpeg[4] = 0xff; // pad byte
    jpeg[5] = 0xd0; // RST0 standalone marker
    jpeg[6] = 0xff;
    jpeg[7] = 0xe0; // APP0
    dvJ.setUint16(8, 4, false); // segLen 4 -> skips to offset 12
    jpeg[12] = 0xff;
    jpeg[13] = 0xc2; // SOF2
    dvJ.setUint16(14, 11, false);
    dvJ.setUint16(17, 800, false); // height
    dvJ.setUint16(19, 1200, false); // width
    expect(parseImageBytesDimensions(jpeg)).toEqual({ width: 1200, height: 800, aspectRatio: 1.5 });

    // Truncated / EOI JPEG returns null
    const eoiJpeg = new Uint8Array(26);
    eoiJpeg[0] = 0xff;
    eoiJpeg[1] = 0xd8;
    eoiJpeg[2] = 0xff;
    eoiJpeg[3] = 0xd9;
    expect(parseImageBytesDimensions(eoiJpeg)).toBeNull();

    // parseImageDataUriDimensions edge cases & cache hit
    expect(parseImageDataUriDimensions('https://archive.example.org/a.png')).toBeNull();
    expect(parseImageDataUriDimensions('data:image/png;base64')).toBeNull();
    expect(parseImageDataUriDimensions('data:image/svg+xml,<svg/>')).toBeNull();
    const vp8xUri = `data:image/webp;base64,${Buffer.from(vp8x).toString('base64')}`;
    expect(parseImageDataUriDimensions(vp8xUri)).toEqual({ width: 600, height: 400, aspectRatio: 1.5 });
    expect(parseImageDataUriDimensions(vp8xUri)).toEqual({ width: 600, height: 400, aspectRatio: 1.5 });

    // classifyProofPrintLayout across numeric aspect ratios and caption/kind heuristics
    expect(classifyProofPrintLayout({ width: 2500, height: 1000, aspectRatio: 2.5 })).toEqual({
      layout: 'panoramic-strip',
      aspectRatio: 2.5,
    });
    expect(classifyProofPrintLayout({ width: 1400, height: 1000, aspectRatio: 1.4 })).toEqual({
      layout: 'landscape-card',
      aspectRatio: 1.4,
    });
    expect(classifyProofPrintLayout({ width: 800, height: 1000, aspectRatio: 0.8 })).toEqual({
      layout: 'portrait-card',
      aspectRatio: 0.8,
    });
    expect(classifyProofPrintLayout(null, 'record_scan', '1900 U.S. Census population schedule')).toEqual({
      layout: 'panoramic-strip',
      aspectRatio: 2.6,
    });
    expect(classifyProofPrintLayout(null, 'headstone', 'Riverbend marker')).toEqual({
      layout: 'portrait-card',
      aspectRatio: 0.76,
    });
    expect(classifyProofPrintLayout(null, 'document_scan', 'Township map sketch')).toEqual({
      layout: 'landscape-card',
      aspectRatio: 1.45,
    });
  });

  it('enforces maxPages caps in paginateBiographyContinuationPages', () => {
    // Continuation pagination with explicit maxPages caps: forceEventsOntoLastProse, allowedStandalone=0, and allowedStandalone=1 merge
    const longBlocks: RenderedNarrativeBlock[] = Array.from({ length: 14 }, (_, idx) => ({
      kind: 'paragraph',
      html: `<p class="bio-para">Archival narrative block ${idx} documenting Sidney Jones and Alex Garcia in Riverbend Township across census and deed records. ${'Additional verified context for archival prose layout. '.repeat(6)}</p>`,
      plainText: `Archival narrative block ${idx} documenting Sidney Jones and Alex Garcia in Riverbend Township across census and deed records. ${'Additional verified context for archival prose layout. '.repeat(6)}`,
      proofRefs: [],
    }));
    const narrowGeom: ContinuationGeometryConfig = {
      colCount: 1,
      charsPerColLine: 52,
      contentWidthPt: 320,
      colWidthPt: 320,
      isCompactHeight: false,
      isNarrowPortrait: true,
    };

    const cap1 = paginateBiographyContinuationPages({
      continuationBlocks: longBlocks,
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 30,
      overflowEventRowHeightsPt: Array.from({ length: 30 }, () => 18),
      maxVerticalPt: 420,
      colCount: narrowGeom.colCount,
      charsPerColLine: narrowGeom.charsPerColLine,
      contentWidthPt: narrowGeom.contentWidthPt,
      colWidthPt: narrowGeom.colWidthPt,
      isCompactHeight: narrowGeom.isCompactHeight,
      isNarrowPortrait: narrowGeom.isNarrowPortrait,
      maxPages: 1,
    });
    expect(cap1).toHaveLength(1);
    expect(cap1[0]?.includeOverflowEvents).toBe(true);
    expect(cap1[0]?.eventCount).toBe(30);

    const cap2 = paginateBiographyContinuationPages({
      continuationBlocks: longBlocks.slice(0, 5),
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 55,
      overflowEventRowHeightsPt: Array.from({ length: 55 }, () => 22),
      maxVerticalPt: 360,
      colCount: narrowGeom.colCount,
      charsPerColLine: narrowGeom.charsPerColLine,
      contentWidthPt: narrowGeom.contentWidthPt,
      colWidthPt: narrowGeom.colWidthPt,
      isCompactHeight: narrowGeom.isCompactHeight,
      isNarrowPortrait: narrowGeom.isNarrowPortrait,
      maxPages: 2,
    });
    expect(cap2.length).toBeLessThanOrEqual(2);
    expect(cap2.reduce((sum, p) => sum + (p.eventCount ?? 0), 0)).toBe(55);

    // selectInlineBiographyProofMedia edge cases: cameo skip, wrong-person headstone skip,
    // tiny thumbnail skip, URL-encoded basename & malformed %ZZ fallback, and repeated inline citations
    const cameo = makeMediaItem('m_cameo', 'portrait', 'http://archive.example/cameo.jpg', 'Cameo');
    const otherHeadstone = {
      ...makeMediaItem('m_other_hs', 'headstone', 'http://archive.example/other.jpg', 'Other marker'),
      person_id: 'per_someone_else',
    };
    const tinyThumb = makeMediaItem('m_tiny', 'record_scan', 'http://archive.example/tiny.jpg', 'Tiny thumb');
    const encodedScan = makeMediaItem(
      'm_enc',
      'record_scan',
      'http://archive.example/media/scan%20file.jpg?v=1',
      'Riverbend deed scan',
      'src_enc'
    );
    const malformedUriScan = makeMediaItem(
      'm_bad_pct',
      'document_scan',
      'http://archive.example/media/bad%ZZname.jpg',
      'Riverbend tax ledger',
      'src_bad'
    );

    const blocksForEdge = renderMarkdownBlocksWithProofs(
      [
        'Opening paragraph referencing deed.[^src_enc|m_enc][^src_other|m_other_hs][^src_tiny|m_tiny]',
        'Second opening paragraph.[^src_bad|m_bad_pct]',
        'Continuation paragraph re-citing the same deed.[^src_enc|m_enc][^src_enc]',
        'Fourth paragraph with earlier continuation citation.[^src_bad]',
      ].join('\n\n'),
      {
        resolveFootnote: (s) => (s === 'src_enc' ? 1 : s === 'src_bad' ? 2 : 3),
      }
    );
    const edgeSel = selectInlineBiographyProofMedia({
      personId: 'per_target',
      cameoMediaId: 'm_cameo',
      blocks: blocksForEdge,
      openingBlockCount: 2,
      personMedia: [cameo, otherHeadstone, tinyThumb, encodedScan, malformedUriScan],
      mediaById: new Map([
        [cameo.id, cameo],
        [otherHeadstone.id, otherHeadstone],
        [tinyThumb.id, tinyThumb],
        [encodedScan.id, encodedScan],
        [malformedUriScan.id, malformedUriScan],
      ]),
      mediaBySourceId: new Map([['src_bad', [malformedUriScan]]]),
      hasPortraitCameo: true,
      isRenderableUri: (u) => Boolean(u?.startsWith('http://')),
      imageDimensionsByFile: {
        'http://archive.example/tiny.jpg': { widthPx: 40, heightPx: 40 },
        'scan file.jpg': { widthPx: 1400, heightPx: 900 },
        'bad%ZZname.jpg': { widthPx: 800, heightPx: 1100 },
      },
    });
    expect(edgeSel.embeddedMediaIds.has('m_cameo')).toBe(false);
    expect(edgeSel.embeddedMediaIds.has('m_other_hs')).toBe(false);
    expect(edgeSel.embeddedMediaIds.has('m_tiny')).toBe(false);
    expect(edgeSel.embeddedMediaIds.has('m_enc')).toBe(true);
    expect(edgeSel.embeddedMediaIds.has('m_bad_pct')).toBe(true);

    // Opener left-rail scoring (hasPortraitCameo: false), opener main scoring, and multi-candidate continuation diversity
    const railHeadstone = {
      ...makeMediaItem('m_rail_hs', 'headstone', 'http://archive.example/hs.jpg', 'Marker', 'src_r1'),
      person_id: 'per_target',
    };
    const railRec = makeMediaItem(
      'm_rail_rec',
      'record_scan',
      'http://archive.example/r1.jpg',
      'Vital',
      'src_r2'
    );
    const railDoc = makeMediaItem(
      'm_rail_doc',
      'document_scan',
      'http://archive.example/d1.jpg',
      'Deed',
      'src_r3'
    );
    const wideStrip = makeMediaItem(
      'm_wide',
      'record_scan',
      'http://archive.example/w1.jpg',
      '1880 Census',
      'src_w1'
    );
    const contA = {
      ...makeMediaItem('m_ca', 'record_scan', 'http://archive.example/ca.jpg', 'Tax roll', 'src_ca'),
      person_id: 'per_target',
    };
    const contB = makeMediaItem(
      'm_cb',
      'document_scan',
      'http://archive.example/cb.jpg',
      'Plat map',
      'src_cb'
    );
    const contC = makeMediaItem(
      'm_cc',
      'milestone',
      'http://archive.example/cc.jpg',
      'School ledger',
      'src_cc'
    );

    const richBlocks = renderMarkdownBlocksWithProofs(
      [
        'Opening one.[^src_r1|m_rail_hs][^src_r2|m_rail_rec][^src_w1|m_wide][^src_r3|m_rail_doc]',
        'Opening two.',
        'Continuation block one.[^src_ca|m_ca][^src_cc|m_cc]',
        'Intermediate narrative paragraph.',
        'Continuation block three.[^src_cb|m_cb]',
      ].join('\n\n'),
      { resolveFootnote: (s) => s.length }
    );
    const richSel = selectInlineBiographyProofMedia({
      personId: 'per_target',
      blocks: richBlocks,
      openingBlockCount: 2,
      personMedia: [railHeadstone, railRec, railDoc, wideStrip, contA, contB, contC],
      mediaById: new Map(
        [railHeadstone, railRec, railDoc, wideStrip, contA, contB, contC].map((m) => [m.id, m])
      ),
      mediaBySourceId: new Map(),
      hasPortraitCameo: false,
      isRenderableUri: (u) => Boolean(u?.startsWith('http://')),
      imageDimensionsByFile: {
        'http://archive.example/hs.jpg': { widthPx: 700, heightPx: 900 },
        'http://archive.example/r1.jpg': { widthPx: 900, heightPx: 800 },
        'http://archive.example/d1.jpg': { widthPx: 850, heightPx: 850 },
        'http://archive.example/w1.jpg': { widthPx: 2600, heightPx: 900 },
        'http://archive.example/ca.jpg': { widthPx: 2400, heightPx: 900 },
        'http://archive.example/cb.jpg': { widthPx: 1400, heightPx: 1000 },
        'http://archive.example/cc.jpg': { widthPx: 800, heightPx: 1000 },
      },
    });
    expect(richSel.openerRailExhibit?.media.id).toBe('m_rail_hs');
    expect(richSel.openerMainExhibit?.media.id).toBe('m_wide');
    expect(richSel.continuationExhibits.length).toBeGreaterThanOrEqual(2);

    // Reserve sole exhibit for short continuation when not explicitly piped in opener
    const soleBlocks = renderMarkdownBlocksWithProofs(
      'Opening prose.\n\nSecond opening.\n\nShort continuation prose.[^src_ca|m_ca]',
      { resolveFootnote: () => 1 }
    );
    const soleSel = selectInlineBiographyProofMedia({
      personId: 'per_target',
      blocks: soleBlocks,
      openingBlockCount: 2,
      personMedia: [contA],
      mediaById: new Map([[contA.id, contA]]),
      mediaBySourceId: new Map(),
      hasPortraitCameo: false,
      isRenderableUri: (u) => Boolean(u?.startsWith('http://')),
      imageDimensionsByFile: { 'http://archive.example/ca.jpg': { widthPx: 1000, heightPx: 900 } },
    });
    expect(soleSel.openerRailExhibit).toBeNull();
    expect(soleSel.continuationExhibits).toHaveLength(1);
  });

  it('compacts pedigree places across US state abbreviations, 3-part foreign places, long spans, and unmapped branches', () => {
    const pRoot = makePerson('p_r', 'Sidney Jones', '1880', 'custom-branch', {
      primary_place_id: 'pl_long_single',
      lineage_group: 'pivot_root',
    });
    const pFather = makePerson('p_f', 'Alex Jones', '1850', 'unmapped-a', { sex: 'M' });
    const pMother = makePerson('p_m', 'Zhang Wei', '1854', 'unmapped-b', { sex: 'F' });
    const pGrandpa = makePerson('p_gf', 'Morgan Jones', '1820', 'unmapped-a', { sex: 'M' });
    const pSpouse = makePerson('p_sp', 'Taylor Brooks', '1882', 'unmapped-c', { sex: 'F' });

    const places = [
      {
        id: 'pl_us',
        slug: 'riverbend-mi',
        name: 'Riverbend Township, Michigan, United States',
        full_name: 'Riverbend Township, Michigan, United States',
        place_type: 'town' as const,
        lat: 42.9,
        lng: -85.6,
        parent_id: null,
        summary: '',
      },
      {
        id: 'pl_eu',
        slug: 'caston-uk',
        name: 'Caston, Norfolk, England',
        full_name: 'Caston, Norfolk, England',
        place_type: 'town' as const,
        lat: 52.5,
        lng: 0.9,
        parent_id: null,
        summary: '',
      },
      {
        id: 'pl_long_a',
        slug: 'long-a',
        name: 'Northern Riverbend Valley Settlement, Massachusetts, USA',
        full_name: 'Northern Riverbend Valley Settlement, Massachusetts, USA',
        place_type: 'town' as const,
        lat: 42.3,
        lng: -71.0,
        parent_id: null,
        summary: '',
      },
      {
        id: 'pl_long_b',
        slug: 'long-b',
        name: 'Southern Oakridge County Courthouse District, California, USA',
        full_name: 'Southern Oakridge County Courthouse District, California, USA',
        place_type: 'town' as const,
        lat: 37.7,
        lng: -122.4,
        parent_id: null,
        summary: '',
      },
      {
        id: 'pl_long_single',
        slug: 'long-single',
        name: 'Extraordinarily Long Historic Riverbend County Township Precinct',
        full_name: 'Extraordinarily Long Historic Riverbend County Township Precinct',
        place_type: 'town' as const,
        lat: 42.8,
        lng: -85.5,
        parent_id: null,
        summary: '',
      },
    ];

    const events = [
      {
        id: 'e_f_b',
        title: 'Baptized in Caston',
        scope: 'personal' as const,
        event_kind: 'point_event' as const,
        category: 'other',
        edtf_date: '1850',
        alternate_dates: [],
        place_id: 'pl_eu',
        place_precision: 'city' as const,
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'p_f', role: 'primary' }],
        sources: [],
        has_primary_source: true,
        time_min: 1850,
        time_max: 1850,
        display_date: '1850',
        year: 1850,
        place_ancestors: [],
      },
      {
        id: 'e_f_d',
        title: 'Buried in Riverbend',
        scope: 'personal' as const,
        event_kind: 'point_event' as const,
        category: 'burial',
        edtf_date: '1918',
        alternate_dates: [],
        place_id: 'pl_us',
        place_precision: 'city' as const,
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'p_f', role: 'primary' }],
        sources: [],
        has_primary_source: true,
        time_min: 1918,
        time_max: 1918,
        display_date: '1918',
        year: 1918,
        place_ancestors: [],
      },
      {
        id: 'e_m_b',
        title: 'Born in valley',
        scope: 'personal' as const,
        event_kind: 'point_event' as const,
        category: 'birth',
        edtf_date: '1854',
        alternate_dates: [],
        place_id: 'pl_long_a',
        place_precision: 'city' as const,
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'p_m', role: 'primary' }],
        sources: [],
        has_primary_source: true,
        time_min: 1854,
        time_max: 1854,
        display_date: '1854',
        year: 1854,
        place_ancestors: [],
      },
      {
        id: 'e_m_d',
        title: 'Died in west',
        scope: 'personal' as const,
        event_kind: 'point_event' as const,
        category: 'death',
        edtf_date: '1922',
        alternate_dates: [],
        place_id: 'pl_long_b',
        place_precision: 'city' as const,
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'p_m', role: 'primary' }],
        sources: [],
        has_primary_source: true,
        time_min: 1922,
        time_max: 1922,
        display_date: '1922',
        year: 1922,
        place_ancestors: [],
      },
    ];

    const kinship: KinshipEdge[] = [
      { from: 'p_f', to: 'p_r', relation: 'parent' },
      { from: 'p_r', to: 'p_m', relation: 'child' },
      { from: 'p_gf', to: 'p_f', relation: 'parent' },
      { from: 'p_r', to: 'p_sp', relation: 'spouse' },
    ];

    const people = [pRoot, pFather, pMother, pGrandpa, pSpouse];
    const genModel = computeGenerationalModel({
      fullPeople: people,
      fullKinship: kinship,
      scopedPeople: people,
      scopedKinship: kinship,
    });
    expect(genModel.generationCount).toBe(3);

    const legendWithConfig = buildBranchLegend(people, {
      branches: [{ id: 'custom-branch', label: 'Custom Branch', surnames: ['Jones'], lineageGroups: [] }],
    } as unknown as KinloomSiteConfig);
    expect(legendWithConfig.legend.length).toBe(1);
    const legendDynamic = buildBranchLegend(people);
    expect(legendDynamic.legend.length).toBeGreaterThanOrEqual(3);

    const pedSet = buildAhnentafelPedigreeCharts({
      fullPeople: people,
      fullKinship: kinship,
      scopedPeople: people,
      places,
      events,
      rootPersonId: 'p_r',
    });
    expect(pedSet.charts.length).toBeGreaterThanOrEqual(1);
    const fatherSlot = pedSet.charts[0]?.slots.find((s) => s.personId === 'p_f');
    expect(fatherSlot?.vitalPlaces).toBe('Caston → Riverbend Twp., MI');
    const rootSlot = pedSet.charts[0]?.slots.find((s) => s.personId === 'p_r');
    expect(rootSlot?.vitalPlaces?.endsWith('…')).toBe(true);
  });

  it('resolves dynamic branch colors across lineage_group, substring, and fallback matches, plus unknown-sex and adoptive-only parent pairs', () => {
    const cfg = {
      branches: [
        {
          id: 'riverbend',
          label: 'Riverbend',
          lineageGroups: ['founder_line'],
          surnames: ['Jones'],
          supportsDirectMode: true,
        },
        {
          id: 'oak_valley',
          label: 'Oak Valley',
          lineageGroups: ['valley_group'],
          surnames: ['Garcia'],
          supportsDirectMode: true,
        },
      ],
    } as KinloomSiteConfig;
    const colorMap = buildBranchLegend([], cfg);
    const riverbendColor = colorMap.legend[0]!.color;
    const oakColor = colorMap.legend[1]!.color;
    // Exact lineage_group match when branch misses
    expect(colorMap.colorForPerson({ branch: 'unlisted', lineage_group: 'founder_line' })).toBe(
      riverbendColor
    );
    // Partial substring match on branch (bKey.includes(k) and k.includes(bKey))
    expect(colorMap.colorForPerson({ branch: 'riverbend_north', lineage_group: '' })).toBe(riverbendColor);
    expect(colorMap.colorForPerson({ branch: 'oak', lineage_group: '' })).toBe(oakColor);
    // Partial substring match on lineage_group (gKey.includes(k) and k.includes(gKey))
    expect(colorMap.colorForPerson({ branch: '', lineage_group: 'valley_group_ext' })).toBe(oakColor);
    expect(colorMap.colorForPerson({ branch: '', lineage_group: 'valley' })).toBe(oakColor);
    // Fallback to palette[0] when nothing matches
    expect(colorMap.colorForPerson({ branch: 'completely_unknown', lineage_group: 'none' })).toMatch(/^#/);

    // Auto-derived branch colors when siteConfig.branches is empty
    const emptyCfg = { branches: [] } as unknown as KinloomSiteConfig;
    const autoMap = buildBranchLegend(
      [
        { ...makePerson('p_a', 'Sidney Jones', '1850', 'north_wing'), branch: 'north_wing' },
        { ...makePerson('p_b', 'Alex Garcia', '1860', ''), branch: '' },
        {
          ...makePerson('p_c', 'Zhang Wei', '1870', 'south_line'),
          branch: undefined,
          lineage_group: 'south_line',
        },
      ],
      emptyCfg
    );
    expect(autoMap.legend.length).toBeGreaterThanOrEqual(2);
    expect(autoMap.colorForPerson({ branch: 'north_wing', lineage_group: '' })).toMatch(/^#/);

    // Unknown-sex parents (both 'U') + adoptive-only parents crossing vs staying inside adoptive group
    const childCross: Person = {
      ...makePerson('p_child_cross', 'Sidney Cross', '1920', 'primary'),
      death_edtf: '1990',
      lineage_group: 'primary',
    };
    const adoptParent1: Person = {
      ...makePerson('p_adopt_u1', 'Jordan Adoptive', '1890', 'adoptive'),
      sex: 'U',
      death_edtf: '1960',
      lineage_group: 'adoptive_line',
    };
    const adoptParent2: Person = {
      ...makePerson('p_adopt_u2', 'Casey Adoptive', '1892', 'adoptive'),
      sex: 'U',
      death_edtf: '1965',
      lineage_group: 'adoptive_line',
    };
    const childInsideAdopt: Person = {
      ...makePerson('p_child_inside', 'Morgan Adoptive', '1922', 'adoptive'),
      death_edtf: '1992',
      lineage_group: 'adoptive_line',
    };
    const bioM1: Person = {
      ...makePerson('p_bio_m1', 'Arthur Bio', '1888', 'other_branch'),
      sex: 'M',
      death_edtf: '1955',
    };
    const bioM2: Person = {
      ...makePerson('p_bio_m2', 'Thomas Bio', '1891', 'other_branch'),
      sex: 'M',
      death_edtf: '1958',
    };
    const people = [childCross, adoptParent1, adoptParent2, childInsideAdopt, bioM1, bioM2];
    const kinship: KinshipEdge[] = [
      { from: 'p_adopt_u1', to: 'p_child_cross', relation: 'parent' },
      { from: 'p_adopt_u2', to: 'p_child_cross', relation: 'parent' },
      { from: 'p_adopt_u1', to: 'p_child_inside', relation: 'parent' },
      { from: 'p_bio_m1', to: 'p_child_inside', relation: 'parent' },
      { from: 'p_bio_m2', to: 'p_child_inside', relation: 'parent' },
      { from: 'p_missing_parent', to: 'p_child_cross', relation: 'parent' },
    ];

    const crossCharts = buildAhnentafelPedigreeCharts({
      fullPeople: people,
      fullKinship: kinship,
      scopedPeople: people,
      places: [],
      events: [],
      rootPersonId: 'p_child_cross',
    });
    expect(crossCharts.charts[0]?.slots.some((s) => s.personId === 'p_adopt_u1')).toBe(true);
    expect(crossCharts.charts[0]?.slots.some((s) => s.personId === 'p_adopt_u2')).toBe(true);

    const dualCharts = buildAhnentafelPedigreeCharts({
      fullPeople: people,
      fullKinship: kinship,
      scopedPeople: people,
      places: [],
      events: [],
      rootPersonId: 'p_child_inside',
    });
    expect(dualCharts.charts.length).toBeGreaterThanOrEqual(2);

    // Exercise paginateBiographyContinuationPages tail-slice merge (rawSlices > allowedStandalone > 0) and oversized single-event overflow penalty
    const sampleBlocks: RenderedNarrativeBlock[] = Array.from({ length: 14 }, (_, idx) => ({
      kind: 'paragraph',
      html: `<p>${`Archival record paragraph ${idx + 1} for Sidney Jones in Riverbend Township. `.repeat(6)}</p>`,
      plainText: `Archival record paragraph ${idx + 1} for Sidney Jones in Riverbend Township. `.repeat(6),
      proofRefs: [],
    }));
    const mergedStandaloneCap = paginateBiographyContinuationPages({
      continuationBlocks: sampleBlocks.slice(0, 2),
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 38,
      overflowEventRowHeightsPt: [320, ...Array.from({ length: 37 }, () => 18)],
      maxVerticalPt: 260,
      colCount: 2,
      charsPerColLine: 44,
      contentWidthPt: 460,
      colWidthPt: 220,
      isCompactHeight: false,
      isNarrowPortrait: false,
      maxPages: 2,
    });
    expect(mergedStandaloneCap.length).toBeLessThanOrEqual(2);
    expect(mergedStandaloneCap.reduce((sum, p) => sum + (p.eventCount ?? 0), 0)).toBe(38);
  });

  it('parses and compares EDTF prefixes, qualifiers, wildcards, BCE years, and missing dates numerically', () => {
    expect(parseEdtfSortDate('')).toBeNull();
    expect(parseEdtfSortDate('   ')).toBeNull();
    expect(parseEdtfSortDate('../..')).toBeNull();
    expect(parseEdtfSortDate('/')).toBeNull();
    expect(parseEdtfSortDate('unknown')).toBeNull();
    expect(parseEdtfSortDate('..1617-12-26')).toEqual({ year: 1617, month: 12, day: 26 });
    expect(parseEdtfSortDate('/1695')).toEqual({ year: 1695, month: null, day: null });
    expect(parseEdtfSortDate('1525~')).toEqual({ year: 1525, month: null, day: null });
    expect(parseEdtfSortDate('~1648')).toEqual({ year: 1648, month: null, day: null });
    expect(parseEdtfSortDate('1710?')).toEqual({ year: 1710, month: null, day: null });
    expect(parseEdtfSortDate('1710%')).toEqual({ year: 1710, month: null, day: null });
    expect(parseEdtfSortDate('198X')).toEqual({ year: 1980, month: null, day: null });
    expect(parseEdtfSortDate('18XX')).toEqual({ year: 1800, month: null, day: null });
    expect(parseEdtfSortDate('1850-03')).toEqual({ year: 1850, month: 3, day: null });
    expect(parseEdtfSortDate('1850-XX')).toEqual({ year: 1850, month: null, day: null });
    expect(parseEdtfSortDate('1850-04-XX')).toEqual({ year: 1850, month: 4, day: null });
    expect(parseEdtfSortDate('1850-13-01')).toEqual({ year: 1850, month: null, day: null });
    expect(parseEdtfSortDate('1850-04-45')).toEqual({ year: 1850, month: 4, day: null });
    expect(parseEdtfSortDate('-0500')).toEqual({ year: -500, month: null, day: null });
    expect(parseEdtfSortDate('-0044-03-15')).toEqual({ year: -44, month: 3, day: 15 });
    expect(parseEdtfSortDate('1695/1702')).toEqual({ year: 1695, month: null, day: null });
    expect(parseEdtfSortDate('1850-03-14T12:00:00Z')).toEqual({ year: 1850, month: 3, day: 14 });
    expect(parseEdtfSortDate('c. 1648')).toEqual({ year: 1648, month: null, day: null });

    const rawDates = [
      '',
      '1710?',
      '..1617-12-26',
      '/1700',
      '1648',
      '1617-01-05',
      '1525~',
      '/1695',
      '-0500',
      '1617-01-03',
    ];
    expect([...rawDates].toSorted((a, b) => compareEdtfDates(a, b))).toEqual([
      '-0500',
      '1525~',
      '1617-01-03',
      '1617-01-05',
      '..1617-12-26',
      '1648',
      '/1695',
      '/1700',
      '1710?',
      '',
    ]);
    expect(compareEdtfDates('', '')).toBe(0);
    expect(compareEdtfDates('1648', '1648~')).toBe(0);

    const datedSameYear = makePerson('p-a', 'Alex Garcia', '1648-05-01', 'oakwood', { birth_year: null });
    const undatedSameYear = makePerson('p-b', 'Alex Garcia', '', 'oakwood', { birth_year: null });
    const sameNameLaterId = makePerson('p-c', 'Alex Garcia', '1648-05-01', 'oakwood', { birth_year: null });
    const sortYears = new Map<string, number>([
      ['p-a', 1648],
      ['p-b', 1648],
      ['p-c', 1648],
    ]);
    expect(comparePeopleChronologically(datedSameYear, undatedSameYear, sortYears)).toBeLessThan(0);
    expect(comparePeopleChronologically(undatedSameYear, datedSameYear, sortYears)).toBeGreaterThan(0);
    expect(comparePeopleChronologically(datedSameYear, sameNameLaterId, sortYears)).toBeLessThan(0);
  });

  it('scopes people by branchId and rootPersonId ancestor traversal and sorts oldest-to-youngest', () => {
    const grandparent = makePerson('p-gp', 'Sidney Jones', '1810-03-01', 'oakwood', {
      lineage_group: 'founders',
    });
    const parent = makePerson('p-par', 'Alex Garcia', '1840-06-12', 'oakwood', {
      lineage_group: 'settlers',
    });
    const child = makePerson('p-ch', 'Zhang Wei', '1870-09-20', 'pine', {
      surname: 'Jones',
      lineage_group: 'modern',
    });
    const unrelated = makePerson('p-unrel', 'Morgan Reed', '1825-01-01', 'cedar', {
      lineage_group: 'collateral',
    });

    const kinship: KinshipEdge[] = [
      { from: 'p-gp', to: 'p-par', relation: 'parent' },
      { from: 'p-par', to: 'p-ch', relation: 'parent' },
    ];
    const siteConfig = {
      branches: [
        {
          id: 'oakwood',
          label: 'Oakwood Line',
          lineageGroups: ['founders'],
          surnames: ['Jones'],
        },
      ],
      lineageSections: [],
    } as unknown as KinloomSiteConfig;

    // Branch filter matches by branch, lineageGroups, and configured surnames
    const branchScoped = selectScopedPeople({
      people: [child, unrelated, parent, grandparent],
      kinship,
      events: [],
      siteConfig,
      branchId: 'oakwood',
    });
    expect(branchScoped.people.map((p) => p.id)).toEqual(['p-gp', 'p-par', 'p-ch']);
    expect(branchScoped.sortYears.get('p-gp')).toBe(1810);

    // Root ancestor BFS retains root + ancestors only, sorted oldest-to-youngest
    const ancestorScoped = selectScopedPeople({
      people: [child, unrelated, parent, grandparent],
      kinship,
      events: [],
      siteConfig,
      rootPersonId: 'p-par',
    });
    expect(ancestorScoped.people.map((p) => p.id)).toEqual(['p-gp', 'p-par']);
  });

  it('groups scoped people into chapters with shared-branch guards and optional minimal-config fallback', () => {
    const p1 = makePerson('p-1', 'Sidney Jones', '1820', 'oakwood', { lineage_group: 'shared-group' });
    const p2 = makePerson('p-2', 'Alex Garcia', '1825', 'pine', { lineage_group: 'shared-group' });
    const p3 = makePerson('p-3', 'Zhang Wei', '1830', 'cedar', { lineage_group: 'other' });

    const configuredSite = {
      branches: [
        { id: 'oakwood', label: 'Oakwood', description: 'Oakwood branch description' },
        { id: 'pine', label: 'Pine', description: 'Pine branch description' },
      ],
      lineageSections: [
        {
          id: 'sec-oak',
          title: 'Oakwood -> Founders',
          branchId: 'oakwood',
          lineageGroups: ['shared-group'],
        },
        {
          id: 'sec-pine',
          title: 'Pine Founders',
          subtitle: 'Explicit pine subtitle',
          branchId: 'pine',
          lineageGroups: ['shared-group'],
        },
      ],
    } as unknown as KinloomSiteConfig;

    // With branch description fallback enabled (IR compiler mode)
    const irChapters = groupScopedPeopleIntoChapters([p1, p2, p3], configuredSite, {
      minimalConfigFallbackFamilyName: 'Jones',
      useBranchDescriptionFallback: true,
    });
    expect(irChapters.map((c) => c.id)).toEqual(['sec-oak', 'sec-pine', 'collateral-and-additional']);
    expect(irChapters[0]?.title).toBe('Oakwood → Founders');
    expect(irChapters[0]?.subtitle).toBe('Oakwood branch description');
    expect(irChapters[0]?.people.map((p) => p.id)).toEqual(['p-1']);
    expect(irChapters[1]?.people.map((p) => p.id)).toEqual(['p-2']);
    expect(irChapters[2]?.people.map((p) => p.id)).toEqual(['p-3']);

    // Without branch description fallback (HTML/EPUB compiler mode)
    const htmlChapters = groupScopedPeopleIntoChapters([p1, p2], configuredSite);
    expect(htmlChapters[0]?.subtitle).toBe('Biographical dossiers and archival records');

    // Empty lineageSections: minimal-config fallback vs default chronicle fallback
    const minimalSite = {
      branches: [{ id: 'shared-group', label: 'Shared Branch Label' }],
      lineageSections: [],
    } as unknown as KinloomSiteConfig;

    const singleGroupFallback = groupScopedPeopleIntoChapters([p1, p2], minimalSite, {
      minimalConfigFallbackFamilyName: 'Jones',
    });
    expect(singleGroupFallback).toHaveLength(1);
    expect(singleGroupFallback[0]?.title).toBe('Jones Biographical Chronicles');

    const multiGroupFallback = groupScopedPeopleIntoChapters([p1, p2, p3], minimalSite, {
      minimalConfigFallbackFamilyName: 'Jones',
    });
    expect(multiGroupFallback.map((c) => c.title)).toEqual(['Shared Branch Label', 'other']);

    const htmlEmptySections = groupScopedPeopleIntoChapters([p1, p2], minimalSite);
    expect(htmlEmptySections).toHaveLength(1);
    expect(htmlEmptySections[0]?.id).toBe('chronicle');
    expect(htmlEmptySections[0]?.title).toBe('Documented Family Lineage');
  });

  it('builds privacy-safe ancestral kinship maps with configurable living-person handling', () => {
    const deceasedParent = makePerson('p-dec', 'Sidney Jones', '1910-04-01', 'oakwood', {
      death_edtf: '1985-06-01',
      death_year: 1985,
      is_living: false,
    });
    const rawLivingChild = makePerson('p-liv', 'Alex Garcia', '1990-05-15', 'oakwood', {
      is_living: true,
      portrait_url: 'https://archive.example.com/private-portrait.jpg',
    });
    const sanitizedLivingChild = makePerson('p-liv', 'Alex Garcia', '1990', 'oakwood', {
      is_living: true,
      portrait_url: null,
    });
    const rawOnlyLiving = makePerson('p-raw-liv', 'Zhang Wei', '2000-02-02', 'oakwood', {
      is_living: true,
    });
    const rawOnlyEffectiveLiving = makePerson('p-raw-eff-liv', 'Jordan Lee', '1995-07-04', 'oakwood', {
      is_living: false,
      death_year: null,
      portrait_url: 'https://archive.example.com/private-effective-living.jpg',
    });

    const kinship: KinshipEdge[] = [
      { from: 'p-dec', to: 'p-liv', relation: 'parent' },
      { from: 'p-dec', to: 'p-liv', relation: 'parent' }, // duplicate edge should be deduplicated
      { from: 'p-dec', to: 'p-raw-liv', relation: 'parent' },
      { from: 'p-dec', to: 'p-raw-eff-liv', relation: 'parent' },
    ];
    const privacyConfig = {
      livingCutoffYears: 110,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
    } as unknown as KinloomSiteConfig['privacy'];

    // Public mode (includeLiving: false): excludes all living people and edges involving them
    const publicMaps = buildSafeAncestralKinshipMaps({
      rawFullPeople: [deceasedParent, rawLivingChild, rawOnlyLiving, rawOnlyEffectiveLiving],
      rawFullKinship: kinship,
      redactedPeople: [deceasedParent],
      includeLiving: false,
      preferRedactedPeopleWhenIncludingLiving: true,
      privacyConfig,
      referenceYear: 2026,
    });
    expect(publicMaps.redactedFullLivingIds.has('p-liv')).toBe(true);
    expect(publicMaps.redactedFullLivingIds.has('p-raw-eff-liv')).toBe(true);
    expect(publicMaps.safeFullPersonById.has('p-dec')).toBe(true);
    expect(publicMaps.safeFullPersonById.has('p-liv')).toBe(false);
    expect(publicMaps.safeFullPersonById.has('p-raw-eff-liv')).toBe(false);
    expect(publicMaps.safeFullChildrenOf.get('p-dec')).toBeUndefined();

    // Private mode preferring Tier-2-sanitized redactedPeople (bookIrCompiler.ts)
    const irPrivateMaps = buildSafeAncestralKinshipMaps({
      rawFullPeople: [deceasedParent, rawLivingChild, rawOnlyLiving, rawOnlyEffectiveLiving],
      rawFullKinship: kinship,
      redactedPeople: [deceasedParent, sanitizedLivingChild],
      includeLiving: true,
      preferRedactedPeopleWhenIncludingLiving: true,
      privacyConfig,
      referenceYear: 2026,
    });
    expect(irPrivateMaps.safeFullPersonById.get('p-liv')?.portrait_url).toBeNull();
    expect(irPrivateMaps.safeFullPersonById.has('p-raw-liv')).toBe(false);
    expect(irPrivateMaps.safeFullPersonById.has('p-raw-eff-liv')).toBe(false);
    expect(irPrivateMaps.safeFullChildrenOf.get('p-dec')?.map((p) => p.id)).toEqual(['p-liv']);
    expect(irPrivateMaps.safeFullParentsOf.get('p-liv')?.map((p) => p.id)).toEqual(['p-dec']);

    // Private mode reading rawFullPeople directly (compiler.ts)
    const htmlPrivateMaps = buildSafeAncestralKinshipMaps({
      rawFullPeople: [deceasedParent, rawLivingChild, rawOnlyLiving],
      rawFullKinship: kinship,
      includeLiving: true,
      preferRedactedPeopleWhenIncludingLiving: false,
      privacyConfig,
      referenceYear: 2026,
    });
    expect(htmlPrivateMaps.safeFullPersonById.get('p-liv')?.portrait_url).toBe(
      'https://archive.example.com/private-portrait.jpg'
    );
    expect(htmlPrivateMaps.safeFullPersonById.has('p-raw-liv')).toBe(true);
    expect(htmlPrivateMaps.safeFullChildrenOf.get('p-dec')?.map((p) => p.id)).toEqual(['p-liv', 'p-raw-liv']);
  });

  it('handles repeated edge dots and section arrows in linear time without ReDoS', () => {
    expect(parseEdtfSortDate('..1895')).toEqual({ year: 1895, month: null, day: null });
    expect(parseEdtfSortDate('1895..')).toEqual({ year: 1895, month: null, day: null });
    expect(parseEdtfSortDate('..1895-04..')).toEqual({ year: 1895, month: 4, day: null });
    expect(parseEdtfSortDate('...')).toBeNull();
    expect(parseEdtfSortDate(`a${'.'.repeat(40_000)}b`)).toBeNull();

    const person = makePerson('p1', 'Alex Garcia', '1880', 'north', {
      branch: 'north',
      lineage_group: 'shared-group',
    });
    const siteConfig = {
      branches: [{ id: 'north', label: 'North Branch' }],
      lineageSections: [
        {
          id: 'sec-arrows',
          title: '  Oakwood  ->   Riverbend->Harbor  ',
          branchId: 'north',
          lineageGroups: ['shared-group'],
        },
        {
          id: 'sec-spaces',
          title: `${' '.repeat(40_000)}x`,
          branchId: 'south',
          lineageGroups: ['other'],
        },
      ],
    } as unknown as KinloomSiteConfig;

    const otherPerson = makePerson('p2', 'Sidney Jones', '1885', 'south', {
      branch: 'south',
      lineage_group: 'other',
    });
    const chapters = groupScopedPeopleIntoChapters([person, otherPerson], siteConfig);
    expect(chapters[0]?.title).toBe('  Oakwood → Riverbend → Harbor  ');
    expect(chapters[1]?.title).toBe(`${' '.repeat(40_000)}x`);
  });

  it('looks up image dimensions via direct match, query-stripped/decoded basenames, and data URI fallback', () => {
    // 1x1 PNG header with 400x300 IHDR dimensions
    const pngBytes = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBytes, 0);
    pngBytes.writeUInt32BE(13, 8);
    pngBytes.write('IHDR', 12, 'ascii');
    pngBytes.writeUInt32BE(400, 16);
    pngBytes.writeUInt32BE(300, 20);
    const pngDataUri = `data:image/png;base64,${pngBytes.toString('base64')}`;

    const dimMap = {
      'https://archive.example.com/media/exact.jpg': { widthPx: 1200, heightPx: 800 },
      'family photo.jpg': { widthPx: 900, heightPx: 600 },
      'raw%ZZname.jpg': { widthPx: 640, heightPx: 480 },
      'zero.jpg': { widthPx: 0, heightPx: 400 },
    } as const;

    expect(lookupImageDimensions('https://archive.example.com/media/exact.jpg', dimMap)).toEqual({
      width: 1200,
      height: 800,
      aspectRatio: 1.5,
    });
    expect(lookupImageDimensions('https://archive.example.com/media/family%20photo.jpg?v=2', dimMap)).toEqual(
      {
        width: 900,
        height: 600,
        aspectRatio: 1.5,
      }
    );
    expect(lookupImageDimensions('https://archive.example.com/media/raw%ZZname.jpg?cache=1', dimMap)).toEqual(
      {
        width: 640,
        height: 480,
        aspectRatio: 1.333,
      }
    );
    expect(lookupImageDimensions('zero.jpg', dimMap)).toBeNull();
    expect(lookupImageDimensions(pngDataUri, dimMap)).toEqual({
      width: 400,
      height: 300,
      aspectRatio: 1.333,
    });
    expect(lookupImageDimensions(pngDataUri)).toEqual({
      width: 400,
      height: 300,
      aspectRatio: 1.333,
    });
  });

  it('prepares book archives and indexes entities in both compileBookIr and compileArchivalBook modes', () => {
    const deceased = makePerson('p-dec', 'Sidney Jones', '1880', 'oakwood', {
      death_edtf: '1950',
      death_year: 1950,
    });
    const otherBranchDeceased = makePerson('p-other-dec', 'Zhang Wei', '1885', 'riverbend', {
      death_edtf: '1960',
      death_year: 1960,
    });
    const living = makePerson('p-liv', 'Alex Garcia', '1990', 'oakwood', {
      is_living: true,
    });
    const mediaPrimary: MediaItem = {
      ...makeMediaItem('m-1', 'portrait', 'media/sidney.jpg', 'Sidney portrait', 'src-1'),
      person_id: 'p-dec',
    };
    const mediaSecondaryOnly: MediaItem = {
      ...makeMediaItem('m-2', 'milestone', 'media/group.jpg', 'Group photo', 'src-1'),
      person_id: 'p-other-dec',
      person_ids: ['p-dec'],
    };
    const singlePersonNarrative: Narrative = {
      id: 'nar-single',
      title: 'Sidney Memoir',
      slug: 'sidney-memoir',
      body_md: 'Archival memoir.',
      person_ids: ['p-dec'],
      place_ids: [],
      event_ids: [],
      source_ids: ['src-1'],
    };
    const subjectNarrative: Narrative = {
      id: 'nar-subj',
      title: 'Subject Essay',
      slug: 'subject-essay',
      body_md: 'Essay mentioning living relative.',
      subject_person_id: 'p-dec',
      person_ids: ['p-dec', 'p-liv'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };
    const event: ArchiveEvent = {
      id: 'ev-1',
      title: 'Resided in Oakwood',
      scope: 'personal',
      event_kind: 'point_event',
      category: 'residence',
      edtf_date: '1910',
      display_date: '1910',
      time_min: 1910,
      time_max: 1910,
      year: 1910,
      place_id: 'pl-1',
      summary: 'Resided in Oakwood.',
      participants: [
        { person_id: 'p-dec', role: 'principal' },
        { person_id: 'p-dec', role: 'witness' },
      ],
      sources: [],
    };
    const place: Place = {
      id: 'pl-1',
      slug: 'fayette-county',
      name: 'Fayette County',
      full_name: 'Fayette County, Kentucky, United States',
      place_type: 'county',
      parent_id: null,
      lat: 38.04,
      lng: -84.5,
    };
    const source: SourceRecord = {
      id: 'src-1',
      source_type: 'census',
      citation: '1910 Census, Fayette County',
    };
    const bundle: ArchiveBundle = {
      people: [deceased, otherBranchDeceased, living],
      kinship: [{ from: 'p-dec', to: 'p-liv', relation: 'parent' }],
      events: [event],
      places: [place],
      sources: [source],
      media: [mediaPrimary, mediaSecondaryOnly],
      narratives: [singlePersonNarrative, subjectNarrative],
      residence_spans: [],
    } as unknown as ArchiveBundle;
    const siteConfig = {
      site: {
        title: 'Jones Family History',
        familyName: '',
        description: 'Interactive Family History Explorer',
      },
      privacy: {
        livingCutoffYears: 110,
        privateEditionShowLivingBirthYear: true,
      },
    } as unknown as KinloomSiteConfig;

    // Mode A: compileBookIr options
    const irPrepared = prepareBookArchive({
      bundle,
      siteConfig,
      edition: 'private',
      referenceYear: 2026,
      branchId: 'oakwood',
      includeLiving: true,
      acknowledgeReviewFlags: true,
      useSiteTitleForFamilyNameFallback: true,
      formatDefaultTitle: (fam) => `${fam} — Archival Family History`,
      formatDefaultSubtitle: () => 'A Documented Genealogy & Biographical Chronicle',
      useRedactedPeopleForSubtitleSpan: true,
      rewriteExplorerSubtitle: true,
      excludeLivingFromScopedPeople: true,
      resolveMediaPersonIds,
    });
    expect(irPrepared.familyName).toBe('Jones Family History');
    expect(irPrepared.subtitle).toBe('Interactive Family History Chronicle');
    expect(irPrepared.scopedPeople.map((p) => p.id)).toEqual(['p-dec']);
    expect(irPrepared.livingScopedPeople.map((p) => p.id)).toEqual(['p-liv']);
    expect(irPrepared.personById.has('p-liv')).toBe(true);
    expect(irPrepared.scopedMedia.map((m) => m.id)).toEqual(['m-1', 'm-2']);

    // Title-derived familyName extraction (including word-boundary, newline, and linear-time adversarial whitespace cases)
    const makeTitlePrepared = (title: string) =>
      prepareBookArchive({
        bundle,
        siteConfig,
        edition: 'public',
        referenceYear: 2026,
        title,
        useSiteTitleForFamilyNameFallback: false,
        useRedactedPeopleForSubtitleSpan: false,
        rewriteExplorerSubtitle: false,
        excludeLivingFromScopedPeople: false,
        resolveMediaPersonIds,
      });
    expect(makeTitlePrepared('The Jones & Garcia Family of Oakwood').familyName).toBe(
      'Jones & Garcia Family'
    );
    expect(makeTitlePrepared('  the   Jones\nFamily Chronicle').familyName).toBe('Jones Family');
    expect(makeTitlePrepared('The Jones\nGarcia Family').familyName).toBe('Family Archive');
    expect(makeTitlePrepared('The Jones FamilyTree').familyName).toBe('Family Archive');
    expect(makeTitlePrepared('The Jones Family-Tree').familyName).toBe('Jones Family');
    const adversarialStart = performance.now();
    expect(makeTitlePrepared(`the ${'  '.repeat(20_000)}x`).familyName).toBe('Family Archive');
    expect(makeTitlePrepared(`the a${' '.repeat(20_000)}x`).familyName).toBe('Family Archive');
    expect(performance.now() - adversarialStart).toBeLessThan(2000);

    const irIndexed = indexScopedBookEntities({
      scopedEvents: irPrepared.scopedEvents,
      scopedMedia: irPrepared.scopedMedia,
      scopedNarratives: irPrepared.scopedNarratives,
      treatSinglePersonNarrativeAsDedicated: true,
      resolveMediaPersonIds,
    });
    expect(irIndexed.eventsByPersonId.get('p-dec')?.length).toBe(1);
    expect(irIndexed.primaryMediaByPersonId.get('p-dec')?.map((m) => m.id)).toEqual(['m-1']);
    expect(irIndexed.allLinkedMediaByPersonId.get('p-dec')?.map((m) => m.id)).toEqual(['m-1', 'm-2']);
    expect(irIndexed.mediaBySourceId.get('src-1')?.map((m) => m.id)).toEqual(['m-1', 'm-2']);
    expect(irIndexed.mediaIdsByFile.get('media/sidney.jpg')).toEqual(['m-1']);
    expect(irIndexed.dedicatedNarrativesByPersonId.get('p-dec')?.map((n) => n.id)).toEqual([
      'nar-single',
      'nar-subj',
    ]);
    expect(irIndexed.sharedNarrativesByPersonId.size).toBe(0);
    expect(irIndexed.mentioningSubjectNarrativesByPersonId.get('p-liv')?.map((n) => n.id)).toEqual([
      'nar-subj',
    ]);

    // Mode B: compileArchivalBook options
    const htmlPrepared = prepareBookArchive({
      bundle,
      siteConfig,
      edition: 'private',
      referenceYear: 2026,
      branchId: 'oakwood',
      includeLiving: true,
      acknowledgeReviewFlags: true,
      useSiteTitleForFamilyNameFallback: false,
      formatDefaultTitle: (fam) => `${fam} Family Archive`,
      formatDefaultSubtitle: (fam) => `An Archival Monograph of the ${fam} Lineage`,
      useRedactedPeopleForSubtitleSpan: false,
      rewriteExplorerSubtitle: false,
      excludeLivingFromScopedPeople: false,
      resolveMediaPersonIds: (m) => (m.person_id ? [m.person_id] : []),
    });
    expect(htmlPrepared.familyName).toBe('Family Archive');
    expect(htmlPrepared.subtitle).toBe('Interactive Family History Explorer');
    expect(htmlPrepared.scopedPeople.map((p) => p.id)).toEqual(['p-dec', 'p-liv']);
    expect(htmlPrepared.livingScopedPeople).toEqual([]);
    // Only m-1 matches because compileArchivalBook checks m.person_id exclusively
    expect(htmlPrepared.scopedMedia.map((m) => m.id)).toEqual(['m-1']);

    const htmlIndexed = indexScopedBookEntities({
      scopedEvents: htmlPrepared.scopedEvents,
      scopedMedia: htmlPrepared.scopedMedia,
      scopedNarratives: htmlPrepared.scopedNarratives,
      treatSinglePersonNarrativeAsDedicated: false,
    });
    expect(htmlIndexed.dedicatedNarrativesByPersonId.get('p-dec')?.map((n) => n.id)).toEqual(['nar-subj']);
    expect(htmlIndexed.sharedNarrativesByPersonId.get('p-dec')?.map((n) => n.id)).toEqual(['nar-single']);
  });

  it('builds scoped kinship index in both unidirectional and bidirectional/child-edge modes', () => {
    const parent = makePerson('p-1', 'Sidney Jones', '1860');
    const child = makePerson('p-2', 'Zhang Wei', '1890');
    const spouse = makePerson('p-3', 'Alex Garcia', '1892');
    const kinship: KinshipEdge[] = [
      { from: 'p-2', to: 'p-1', relation: 'child' },
      { from: 'p-2', to: 'p-3', relation: 'spouse' },
    ];

    const irKinship = buildScopedKinshipIndex({
      kinship,
      people: [parent, child, spouse],
      includeChildEdges: true,
      symmetricSpouses: true,
    });
    expect(irKinship.parentsOf.get('p-2')?.map((p) => p.id)).toEqual(['p-1']);
    expect(irKinship.childrenOf.get('p-1')?.map((p) => p.id)).toEqual(['p-2']);
    expect(irKinship.spousesOf.get('p-2')?.map((p) => p.id)).toEqual(['p-3']);
    expect(irKinship.spousesOf.get('p-3')?.map((p) => p.id)).toEqual(['p-2']);
    expect(irKinship.spousePairs.has('p-2::p-3')).toBe(true);
    expect(irKinship.spousePairs.has('p-3::p-2')).toBe(true);
    expect(irKinship.genNum.size).toBe(0);

    const htmlKinship = buildScopedKinshipIndex({
      kinship: [
        { from: 'p-1', to: 'p-2', relation: 'parent' },
        { from: 'p-3', to: 'p-1', relation: 'child' },
        { from: 'p-3', to: 'p-2', relation: 'spouse' },
      ],
      people: [parent, child, spouse],
      includeChildEdges: false,
      symmetricSpouses: false,
      computeGenerations: true,
    });
    expect(htmlKinship.parentsOf.get('p-3')).toBeUndefined();
    expect(htmlKinship.spousesOf.get('p-3')?.map((p) => p.id)).toEqual(['p-2']);
    expect(htmlKinship.spousesOf.get('p-2')).toBeUndefined();
    expect(htmlKinship.genNum.get('p-1')).toBe(1);
    expect(htmlKinship.genNum.get('p-2')).toBe(2);
    // Spouse without recorded parents aligns to spouse's generation
    expect(htmlKinship.genNum.get('p-3')).toBe(2);
  });

  it('normalizes event titles, siblings, alt names/places, vital notes, and exhibition photo plates', () => {
    // 1. normalizeEventTitleProse
    expect(
      normalizeEventTitleProse('Resided in Rural and Graduated from Academy in Fayette', {
        cleanPlaceName: 'Fayette County',
        baseCounty: 'Fayette',
      })
    ).toBe('resided in rural township and graduated from Academy in Fayette County');
    expect(
      normalizeEventTitleProse('Attended school in Vastergotland', {
        restoreNordicDiacritics: true,
      })
    ).toBe('attended school in Västergötland');
    expect(
      normalizeEventTitleProse('Attended school in Vastergotland', {
        restoreNordicDiacritics: false,
      })
    ).toBe('attended school in Vastergotland');

    // 2. collectPersonSiblings
    const par = makePerson('p-par', 'Parent Jones', '1850');
    const self = makePerson('p-self', 'Self Jones', '1880');
    const olderSib = makePerson('p-older', 'Older Jones', '1875');
    const youngerSib = makePerson('p-younger', 'Younger Jones', '1885');
    const siblings = collectPersonSiblings({
      personId: self.id,
      parents: [par],
      childrenOf: new Map([[par.id, [self, youngerSib]]]),
      safeFullChildrenOf: new Map([[par.id, [youngerSib, olderSib]]]),
    });
    expect(siblings.map((s) => s.id)).toEqual(['p-older', 'p-younger']);

    // 3. collectNormalizedAltNamesAndPlaces
    const placeMap = new Map<string, Pick<Place, 'full_name' | 'name'>>([
      ['pl-us', { name: 'Springfield', full_name: 'Springfield, Illinois, United States' }],
      ['pl-name-only', { name: 'Vastergotland', full_name: undefined as unknown as string }],
    ]);
    const personForPlaces = makePerson('p-alt', 'Sidney Jones', '1880', 'oakwood', {
      alt_names: ['Sidney Jones', 'Sid Jones', ''],
      primary_place_id: 'pl-us',
    });
    const eventsForPlaces: Pick<ArchiveEvent, 'place_id'>[] = [{ place_id: 'pl-name-only' }];
    const withFallback = collectNormalizedAltNamesAndPlaces({
      person: personForPlaces,
      cleanName: 'Sidney Jones',
      personEvents: eventsForPlaces,
      placeById: placeMap,
      fallbackToPlaceName: true,
    });
    expect(withFallback.altNamesClean).toEqual(['Sid Jones']);
    expect([...withFallback.recordedPlaceIds]).toEqual(['pl-us', 'pl-name-only']);
    expect(withFallback.recordedPlaces).toEqual(['Springfield, Illinois', 'Västergötland']);

    const withoutFallback = collectNormalizedAltNamesAndPlaces({
      person: personForPlaces,
      cleanName: 'Sidney Jones',
      personEvents: eventsForPlaces,
      placeById: placeMap,
      fallbackToPlaceName: false,
    });
    expect(withoutFallback.recordedPlaces).toEqual(['Springfield, Illinois']);

    // 4. formatVitalCoverageNote (all 4 branches)
    expect(formatVitalCoverageNote({ birth_edtf: '1880', death_edtf: '1950' })).toBe(
      'Birth and mortality dates documented in archival registers.'
    );
    expect(formatVitalCoverageNote({ birth_edtf: '1880', death_edtf: '' })).toBe(
      'Birth date documented in civil/parish registers; subsequent death or marriage entry not yet located in extant records.'
    );
    expect(formatVitalCoverageNote({ birth_edtf: '', death_edtf: '1950' })).toBe(
      'Death/burial entry documented; birth register entry remains unlocated.'
    );
    expect(formatVitalCoverageNote({ birth_edtf: '', death_edtf: '' })).toBe(
      'Vital dates unrecorded in extant indexed registers; identity established via kinship records.'
    );

    // 5. filterExhibitionPhotoPlates
    const candidates: MediaItem[] = [
      makeMediaItem('m-ok', 'milestone', 'https://archive.example.com/ok.jpg', 'OK photo'),
      makeMediaItem('m-cameo', 'portrait', 'https://archive.example.com/cameo.jpg', 'Cameo'),
      makeMediaItem('m-embedded', 'milestone', 'https://archive.example.com/emb.jpg', 'Embedded'),
      makeMediaItem('m-scan', 'record_scan', 'https://archive.example.com/scan.jpg', 'Scan'),
      makeMediaItem('m-doc', 'document_scan', 'https://archive.example.com/doc.jpg', 'Doc'),
      makeMediaItem('m-stone', 'headstone', 'https://archive.example.com/stone.jpg', 'Headstone'),
      makeMediaItem('m-bad', 'milestone', 'javascript:alert(1)', 'Bad URI'),
    ];
    const filtered = filterExhibitionPhotoPlates({
      media: candidates,
      isRenderableFile: (uri) => uri.startsWith('https://'),
      embeddedMediaIds: new Set(['m-embedded']),
      cameoMediaId: 'm-cameo',
    });
    expect(filtered.map((m) => m.id)).toEqual(['m-ok']);
  });

  it('paginates long 1-col and 2-col continuation biographies with headings, proof blocks, exhibits, and multi-page standalone events', () => {
    const richBlocks: RenderedNarrativeBlock[] = [];
    for (let i = 0; i < 42; i += 1) {
      if (i % 7 === 0) {
        richBlocks.push({
          kind: 'heading',
          html: `<h3>Chapter Section ${i + 1}</h3>`,
          plainText: `Chapter Section ${i + 1}`,
          proofRefs: [],
        });
      } else if (i % 7 === 3) {
        richBlocks.push({
          kind: 'blockquote',
          html: `<aside class="proof-box"><p>${`Direct evidence from original parish register entry ${i}. `.repeat(4)}</p></aside>`,
          plainText: `Direct evidence from original parish register entry ${i}. `.repeat(4),
          proofRefs: [{ sourceId: `src-${i}`, footnoteNum: i }],
        });
      } else {
        richBlocks.push({
          kind: 'paragraph',
          html: `<p>${`Archival narrative paragraph ${i + 1} documenting Sidney Jones and Alex Garcia in Riverbend Township. `.repeat(5)}</p>`,
          plainText:
            `Archival narrative paragraph ${i + 1} documenting Sidney Jones and Alex Garcia in Riverbend Township. `.repeat(
              5
            ),
          proofRefs: i % 7 === 2 ? [{ sourceId: `src-${i + 1}`, footnoteNum: i + 1 }] : [],
        });
      }
    }

    const twoColPages = paginateBiographyContinuationPages({
      continuationBlocks: richBlocks,
      blockIndexOffset: 3,
      continuationExhibits: [],
      overflowEventCount: 28,
      overflowEventRowHeightsPt: Array.from({ length: 28 }, (_, idx) => (idx % 5 === 0 ? 48 : 24)),
      maxVerticalPt: 340,
      colCount: 2,
      charsPerColLine: 42,
      contentWidthPt: 460,
      colWidthPt: 220,
      isCompactHeight: false,
      isNarrowPortrait: false,
    });
    expect(twoColPages.length).toBeGreaterThanOrEqual(4);
    expect(twoColPages.reduce((sum, p) => sum + (p.eventCount ?? 0), 0)).toBe(28);

    const oneColPages = paginateBiographyContinuationPages({
      continuationBlocks: richBlocks.slice(0, 22),
      blockIndexOffset: 1,
      continuationExhibits: [],
      overflowEventCount: 16,
      overflowEventRowHeightsPt: Array.from({ length: 16 }, () => 34),
      maxVerticalPt: 280,
      colCount: 1,
      charsPerColLine: 68,
      contentWidthPt: 330,
      colWidthPt: 330,
      isCompactHeight: true,
      isNarrowPortrait: true,
    });
    expect(oneColPages.length).toBeGreaterThanOrEqual(3);
    expect(oneColPages.reduce((sum, p) => sum + (p.eventCount ?? 0), 0)).toBe(16);
  });
});
