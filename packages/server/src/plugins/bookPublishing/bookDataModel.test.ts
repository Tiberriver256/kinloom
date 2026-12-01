import type { KinloomSiteConfig, KinshipEdge, Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildAhnentafelPedigreeCharts,
  buildBranchLegend,
  computeArchiveYearSpan,
  computeGenerationalModel,
  deduplicateChronologicalEvents,
  eventChronologyKey,
  extractEdtfYear,
  packPedigreeChartsIntoPlates,
  paginateBiographyContinuationPages,
  paginateEndnotesByLineBudget,
  parseImageDataUriDimensions,
  selectInlineBiographyProofMedia,
  selectPersonNarratives,
  sortEventsChronologically,
} from './bookDataModel.js';
import {
  formatArchivalDate,
  formatInlineProofCaption,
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
    living: false,
    birth_edtf: birthEdtf ?? undefined,
    death_edtf: undefined,
    branch,
    lineage_group: 'ancestor',
    ...overrides,
  } as unknown as Person;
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
    ] as unknown as KinshipEdge[];

    const scopedKinship: KinshipEdge[] = [
      { from: 'p-1605', to: 'p-1638', relation: 'parent' },
      { from: 'p-1638', to: 'p-1924', relation: 'parent' },
    ] as unknown as KinshipEdge[];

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
    expect(selectPersonNarratives('p-abe', narratives).map((n) => (n as { id: string }).id)).toEqual([
      'n-abe',
    ]);
    expect(selectPersonNarratives('p-rob', narratives).map((n) => (n as { id: string }).id)).toEqual([
      'n-era',
    ]);
    expect(selectPersonNarratives('p-other', narratives)).toEqual([]);
  });

  it('builds dynamic branch legends from siteConfig without hardcoding Lincoln/Hanks', () => {
    const cfg = {
      branches: [
        { id: 'rairdon', label: 'Rairdon Line', lineageGroups: ['adoptive_ancestor'], surnames: ['Rairdon'] },
        {
          id: 'fostrom',
          label: 'Fostrom Line',
          lineageGroups: ['biological_ancestor'],
          surnames: ['Fostrom'],
        },
      ],
    } as unknown as KinloomSiteConfig;

    const { legend, colorForPerson } = buildBranchLegend(
      [makePerson('p1', 'A', '1900', 'rairdon'), makePerson('p2', 'B', '1900', 'fostrom')],
      cfg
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
    ] as unknown as KinshipEdge[];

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
    ] as unknown as KinshipEdge[];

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
      text:
        `${i + 1}. ` +
        'U.S. Federal Census, Osceola County, Michigan, Rose Lake Township, ED 67-14, Sheet 3A. '.repeat(4),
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
    ] as unknown as KinshipEdge[];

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

    const mediaItems = [
      { id: 'med_stone', kind: 'headstone', file: stoneUri, caption: 'VA Marker', source_id: 'src_stone' },
      {
        id: 'med_census',
        kind: 'record_scan',
        file: censusUri,
        caption: '1930 Census',
        source_id: 'src_census',
      },
      {
        id: 'med_cert',
        kind: 'document_scan',
        file: certUri,
        caption: '1931 Death Certificate',
        source_id: 'src_cert',
      },
    ] as unknown as import('@kinloom/core').MediaItem[];

    const md = [
      '## Early Childhood',
      '',
      'Born in 1924.[^src_stone|med_stone] Recorded in 1930.[^src_census|med_census]',
      '',
      '## Great Depression',
      '',
      'Brother died in 1931.[^src_cert|med_cert] ' + 'Archival context sentence. '.repeat(24),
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
    // Trailing dangling heading must be stripped — never orphaned at the bottom of a page!
    for (const pg of contPlans) {
      const last = pg.items[pg.items.length - 1];
      expect(last?.type === 'block' && last.block.kind === 'heading').toBe(false);
    }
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
    const ledgerMedia = {
      id: 'med_1820',
      kind: 'record_scan',
      file: 'http://127.0.0.1:4321/media/census_1820.jpg',
      caption: '1820 U.S. Federal Census, Bullitt County, Kentucky (Sheet 9, stamped pp. 168-169)',
      source_id: 'src_1820',
    } as unknown as import('@kinloom/core').MediaItem;
    const stripMedia = {
      id: 'med_1930_strip',
      kind: 'record_scan',
      file: 'http://127.0.0.1:4321/media/census_1930_strip.jpg',
      caption: '1930 U.S. Federal Census, Osceola County, Michigan',
      source_id: 'src_1930',
    } as unknown as import('@kinloom/core').MediaItem;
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

    const longCap =
      '1820 U.S. Federal Census, Bullitt County, Kentucky (Sheet 9, stamped pp. 168-169, NARA M33 Roll 18): household of Henry Rearaden. ' +
      'Additional historical provenance note that pushes the total caption length well past the 340 character boundary so sentence splitting runs cleanly and does not break inside the stamped pages parenthetical at all.';
    const formatted = formatInlineProofCaption(longCap, 160);
    expect(formatted).toContain('stamped pp.\u00A0168–169, NARA M33 Roll 18)');
    expect(formatted.endsWith('pp.')).toBe(false);
  });

  it('formats EDTF date intervals into clean genealogical ranges without raw slashes', () => {
    expect(formatArchivalDate('1992/2015-04')).toBe('1992–April 2015');
    expect(formatArchivalDate('1997/2002')).toBe('1997–2002');
  });
});
