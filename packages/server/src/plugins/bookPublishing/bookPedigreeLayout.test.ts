import { compileArchive, parseKinloomConfig, type RawPerson } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  type AhnentafelConnector,
  type AhnentafelPedigreeChart,
  type AhnentafelSlot,
  type BranchLegendEntry,
  buildAhnentafelPedigreeCharts,
} from './bookDataModel.js';
import {
  computeCompactPedigreeContour,
  packPedigreeChartsIntoPlates,
  renderAhnentafelPedigreeChartSvg,
  renderAhnentafelPedigreePlateSvg,
} from './bookPedigreeLayout.js';
import { BOOK_TRIM_PRESETS, computeInsideGutterIn, POINTS_PER_INCH } from './geometry.js';
import { BOOK_TRIM_PRESET_IDS, type BookTrimPresetId } from './types.js';
import { resolvePedigreeSvgTokens } from './typstEmitter.js';

const SAMPLE_LEGEND: readonly BranchLegendEntry[] = [
  { id: 'navy', label: 'Gilman Colonial Line (1525–1881)', color: '#1B2A4A' },
  { id: 'terracotta', label: 'Maple Zeeland Line (1717–1932)', color: '#8C4A32' },
  { id: 'sage', label: 'Forsbacka Nordic Line (1605–1910)', color: '#2D6A4F' },
  { id: 'ochre', label: 'Alder Colonial Line (1584–1920)', color: '#A87628' },
];

function colOfAhnentafel(ahnNum: number): 0 | 1 | 2 | 3 {
  if (ahnNum <= 1) return 0;
  if (ahnNum <= 3) return 1;
  if (ahnNum <= 7) return 2;
  return 3;
}

function makeSyntheticChart(params: {
  readonly chartCode: string;
  readonly rootName: string;
  readonly ahnentafelNums: readonly number[];
  readonly parentChartCode?: string | undefined;
  readonly backRef?: string | undefined;
  readonly rootPersonId?: string | undefined;
  readonly adoptiveFromRoot?: boolean | undefined;
  readonly continuationOn8?: string | undefined;
  readonly spouseChartRef?: string | undefined;
  readonly companionChartRef?: string | undefined;
  readonly redactedNums?: ReadonlySet<number> | undefined;
}): AhnentafelPedigreeChart {
  const numSet = new Set(params.ahnentafelNums);
  const rootId = params.rootPersonId ?? `p-${params.chartCode.toLowerCase().replaceAll(/\s+/g, '-')}-1`;

  const slots: AhnentafelSlot[] = [...params.ahnentafelNums]
    .toSorted((a, b) => a - b)
    .map((ahnNum, idx) => {
      const col = colOfAhnentafel(ahnNum);
      const colStart = 1 << col;
      const isRedacted = params.redactedNums?.has(ahnNum) ?? false;
      const color = SAMPLE_LEGEND[idx % SAMPLE_LEGEND.length]?.color ?? '#1B2A4A';
      return {
        ahnentafelNum: ahnNum,
        col,
        rowInCol: ahnNum - colStart,
        personId: isRedacted
          ? null
          : ahnNum === 1
            ? rootId
            : `p-${params.chartCode.replaceAll(/\s+/g, '')}-${ahnNum}`,
        name: isRedacted
          ? 'Living — Private'
          : ahnNum === 1
            ? params.rootName
            : `Ancestor #${ahnNum} of ${params.rootName}`,
        birthNameNote:
          ahnNum === 1 && params.backRef?.includes('Adoptive Line') ? 'b. Birth Surname' : undefined,
        lifespan: isRedacted
          ? ''
          : ahnNum % 3 === 0
            ? 'dates unrecorded'
            : `${1850 - col * 30}–${1915 - col * 30}`,
        vitalPlaces: isRedacted ? undefined : 'Caston, Norfolk → Exeter, NH',
        branchColor: isRedacted ? '#9A9284' : color,
        isRedactedLiving: isRedacted,
        marriageTag: ahnNum === 2 ? '2 unions' : undefined,
        parentageKind: col === 1 && params.adoptiveFromRoot ? 'adoptive' : col > 0 ? 'biological' : undefined,
        continuationChartCode: ahnNum === 8 ? params.continuationOn8 : undefined,
        companionChartRef: ahnNum === 1 ? params.companionChartRef : undefined,
        spouseChartRef: ahnNum === 1 ? params.spouseChartRef : undefined,
      };
    });

  const connectors: AhnentafelConnector[] = [];
  for (const slot of slots) {
    if (slot.ahnentafelNum > 1) {
      const childNum = Math.floor(slot.ahnentafelNum / 2);
      if (numSet.has(childNum)) {
        connectors.push({
          childAhnentafel: childNum,
          parentAhnentafel: slot.ahnentafelNum,
          kind: childNum === 1 && params.adoptiveFromRoot ? 'adoptive' : 'biological',
        });
      }
    }
  }

  const maxCol = slots.length > 0 ? Math.max(...slots.map((s) => s.col)) : 0;
  const maxDepth = Math.min(4, Math.max(1, maxCol + 1)) as 1 | 2 | 3 | 4;

  return {
    chartId: `pedigree-${params.chartCode.toLowerCase().replaceAll(/\s+/g, '-')}`,
    chartCode: params.chartCode,
    title: `${params.chartCode}: ${params.rootName}`,
    subtitle: `${maxDepth}-Generation Pedigree · ${slots.length} documented ancestors`,
    maxDepth,
    parentChartCode: params.parentChartCode,
    backRef: params.backRef,
    rootPersonId: rootId,
    slots,
    connectors,
  };
}

function parseViewBox(svg: string): { readonly width: number; readonly height: number } {
  const match = /viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"/.exec(svg);
  expect(match).not.toBeNull();
  return {
    width: Number(match?.[1] ?? 0),
    height: Number(match?.[2] ?? 0),
  };
}

describe('bookPedigreeLayout — compact contour solver, DP plate packer, and trim-adaptive 1:1 SVG', () => {
  it('collapses unpopulated binary subtrees while preserving >= 1.0 same-column delta and >= 0.65 branch separation', () => {
    const emptyChart = makeSyntheticChart({
      chartCode: 'Chart 0',
      rootName: 'Empty',
      ahnentafelNums: [],
    });
    expect(computeCompactPedigreeContour(emptyChart).spanU).toBe(0);

    // Sparse 7-slot 4-generation tree (Timothy Gilman / Joseph Alder topology: #1, #2, #3, #4, #5, #8, #9)
    const sparse7 = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Timothy Gilman',
      ahnentafelNums: [1, 2, 3, 4, 5, 8, 9],
    });
    const sparseContour = computeCompactPedigreeContour(sparse7);

    // Rigid binary grid would produce spanU = 5.5 (#8 at 0.5 to #3 at 6.0); compact contour collapses >55% of the void!
    expect(sparseContour.minU).toBe(0);
    expect(sparseContour.spanU).toBeLessThan(2.5);
    expect(sparseContour.minSameColDeltaU).toBeGreaterThanOrEqual(1.0);

    // Paternal subtree (#2, #4, #5, #8, #9) must sit strictly above maternal leaf (#3) by >= 0.65 units
    const paternalMax = Math.max(...[2, 4, 5, 8, 9].map((n) => sparseContour.uByAhnentafel.get(n) ?? 0));
    const maternalU = sparseContour.uByAhnentafel.get(3) ?? 0;
    expect(maternalU - paternalMax).toBeGreaterThanOrEqual(0.65);

    // Full 15-slot 4-generation chart maintains >= 1.0 same-column separation and disjoint paternal/maternal halves
    const full15 = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Full Ancestor',
      ahnentafelNums: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    });
    const fullContour = computeCompactPedigreeContour(full15);
    expect(fullContour.minSameColDeltaU).toBeGreaterThanOrEqual(1.0);
    expect(fullContour.spanU).toBeGreaterThanOrEqual(7.0);
    const upperHalfMax = Math.max(
      ...[2, 4, 5, 8, 9, 10, 11].map((n) => fullContour.uByAhnentafel.get(n) ?? 0)
    );
    const lowerHalfMin = Math.min(
      ...[3, 6, 7, 12, 13, 14, 15].map((n) => fullContour.uByAhnentafel.get(n) ?? 99)
    );
    expect(lowerHalfMin - upperHalfMax).toBeGreaterThanOrEqual(0.65);
  });

  it('prunes degenerate 1-slot 0-connector stub charts and cleans dangling spouse cross-references', () => {
    const stubOnly = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Gerard Maple',
      ahnentafelNums: [1],
    });
    expect(packPedigreeChartsIntoPlates([stubOnly])).toEqual([]);
    expect(packPedigreeChartsIntoPlates([stubOnly], { trimPreset: 'quarto-8.5x11' })).toEqual([]);

    // Oakwood Vol 4 case: Chart 1 (2 slots, 1 connector) + Chart 2 (1 slot, 0 connectors)
    const chart1 = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Albert Harry Oakwood',
      ahnentafelNums: [1, 2],
      spouseChartRef: 'm. Sylvia Lorraine Shogren · Chart 2 ({{CHART_PG:Chart 2}})',
    });
    const chart2Stub = makeSyntheticChart({
      chartCode: 'Chart 2',
      rootName: 'Sylvia Lorraine Shogren',
      ahnentafelNums: [1],
    });

    const packed = packPedigreeChartsIntoPlates([chart1, chart2Stub], {
      trimPreset: 'quarto-8.5x11',
    });
    expect(packed).toHaveLength(1);
    expect(packed[0]?.layout).toBe('single');
    expect(packed[0]?.charts).toHaveLength(1);
    expect(packed[0]?.charts[0]?.chartCode).toBe('Chart 1');
    // Dangling Chart 2 page-token suffix is stripped cleanly while preserving the spouse note
    expect(packed[0]?.charts[0]?.slots[0]?.spouseChartRef).toBe('m. Sylvia Lorraine Shogren');
  });

  it('preserves default us-letter-landscape affinity tie-breaking on the 3-chart Swedish continuation fixture and packs Portrait into 1 stacked-3up plate', () => {
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Swedish Test Archive',
        familyName: 'Root Family',
        gedcomSourceName: 'SWEDISH_TEST',
      },
      branches: [{ id: 'swedish', label: 'Swedish Line', surnames: ['Root'], lineageGroups: ['direct'] }],
      lineageSections: [],
    });

    const rawPeople: RawPerson[] = [
      {
        id: 'p-root',
        slug: 'p-root',
        full_name: 'Alice Root',
        given_name: 'Alice',
        surname: 'Root',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1920',
        death_edtf: '1999',
        portrait_url: null,
      },
      {
        id: 'p-f',
        slug: 'p-f',
        full_name: 'Father Root',
        given_name: 'Father',
        surname: 'Root',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1890',
        death_edtf: '1960',
        portrait_url: null,
      },
      {
        id: 'p-m',
        slug: 'p-m',
        full_name: 'Mother Root',
        given_name: 'Mother',
        surname: 'Root',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1892',
        death_edtf: '1965',
        portrait_url: null,
      },
      {
        id: 'p-gf1',
        slug: 'p-gf1',
        full_name: 'Paternal GF',
        given_name: 'Paternal',
        surname: 'GF',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1860',
        death_edtf: '1930',
        portrait_url: null,
      },
      {
        id: 'p-gm1',
        slug: 'p-gm1',
        full_name: 'Paternal GM',
        given_name: 'Paternal',
        surname: 'GM',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1862',
        death_edtf: '1932',
        portrait_url: null,
      },
      {
        id: 'p-gf2',
        slug: 'p-gf2',
        full_name: 'Maternal GF',
        given_name: 'Maternal',
        surname: 'GF',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1864',
        death_edtf: '1934',
        portrait_url: null,
      },
      {
        id: 'p-ggf-top',
        slug: 'p-ggf-top',
        full_name: 'Anders Sjogren',
        given_name: 'Anders',
        surname: 'Sjogren',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1830',
        death_edtf: '1895',
        portrait_url: null,
      },
      {
        id: 'p-ggf-bot',
        slug: 'p-ggf-bot',
        full_name: 'Sven Anderson',
        given_name: 'Sven',
        surname: 'Anderson',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1832',
        death_edtf: '1898',
        portrait_url: null,
      },
      {
        id: 'p-tdad',
        slug: 'p-tdad',
        full_name: 'Jan Andersson',
        given_name: 'Jan',
        surname: 'Andersson',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '',
        death_edtf: '',
        portrait_url: null,
      },
      {
        id: 'p-tmom',
        slug: 'p-tmom',
        full_name: 'Maja (Hosum Skattegard)',
        given_name: 'Maja',
        surname: '',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1795',
        death_edtf: '1860',
        portrait_url: null,
      },
      {
        id: 'p-bdad',
        slug: 'p-bdad',
        full_name: 'Anders Svensson',
        given_name: 'Anders',
        surname: 'Svensson',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1800',
        death_edtf: '1870',
        portrait_url: null,
      },
      {
        id: 'p-bmom',
        slug: 'p-bmom',
        full_name: 'Kerstin Nystrom',
        given_name: 'Kerstin',
        surname: 'Nystrom',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1802',
        death_edtf: '1872',
        portrait_url: null,
      },
      {
        id: 'p-bgdad',
        slug: 'p-bgdad',
        full_name: 'Sven Larsson',
        given_name: 'Sven',
        surname: 'Larsson',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        branch: 'swedish',
        birth_edtf: '1770',
        death_edtf: '1840',
        portrait_url: null,
      },
    ];

    const { bundle } = compileArchive({
      people: rawPeople,
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [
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
      ],
      siteConfig,
      mode: 'public',
      generatedAt: '2026-12-08T12:00:00.000Z',
      referenceYear: 2026,
    });

    const { charts } = buildAhnentafelPedigreeCharts({
      fullPeople: bundle.people,
      fullKinship: bundle.kinship,
      scopedPeople: bundle.people,
      scopedKinship: bundle.kinship,
      siteConfig,
      rootPersonId: 'p-root',
    });

    // 1. Omitted options (defaults to us-letter-landscape) preserves exact [single, stacked-2up] grouping
    const defaultPlates = packPedigreeChartsIntoPlates(charts);
    expect(defaultPlates).toHaveLength(2);
    expect(defaultPlates[0]?.layout).toBe('single');
    expect(defaultPlates[1]?.layout).toBe('stacked-2up');
    expect(defaultPlates[1]?.charts.map((c) => c.rootPersonId)).toEqual(['p-ggf-top', 'p-ggf-bot']);
    expect(defaultPlates[1]?.heading).toBe('Ancestor Pedigree — Continuation Charts 2 & 3');

    // 2. Portrait Quarto packs all 3 charts onto 1 stacked-3up plate
    const quartoPlates = packPedigreeChartsIntoPlates(charts, { trimPreset: 'quarto-8.5x11' });
    expect(quartoPlates).toHaveLength(1);
    expect(quartoPlates[0]?.layout).toBe('stacked-3up');
    expect(quartoPlates[0]?.charts).toHaveLength(3);
  });

  it('packs Garland Vol 1 into 1 Portrait Quarto stacked-3up plate, Maple & Oakwood Vol 1 into 1 stacked-2up plate, and Landscape 2-gen trios into stacked-1plus2', () => {
    // Garland Vol 1: Chart 1 (7 slots) + Chart 2 (7 slots, cont from #8) + Chart 3 (4 slots, cont from Chart 2 #8)
    const garland1 = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Timothy Gilman',
      ahnentafelNums: [1, 2, 3, 4, 5, 8, 9],
      continuationOn8: 'Chart 2',
    });
    const bridgeId1 = garland1.slots.find((s) => s.ahnentafelNum === 8)?.personId ?? 'p-bridge-1';
    const garland2 = makeSyntheticChart({
      chartCode: 'Chart 2',
      rootName: 'Edward Gilman',
      rootPersonId: bridgeId1,
      ahnentafelNums: [1, 2, 3, 4, 5, 8, 9],
      parentChartCode: 'Chart 1',
      backRef: '← From Chart 1, #8 ({{CHART_PG:Chart 1}})',
      continuationOn8: 'Chart 3',
    });
    const bridgeId2 = garland2.slots.find((s) => s.ahnentafelNum === 8)?.personId ?? 'p-bridge-2';
    const garland3 = makeSyntheticChart({
      chartCode: 'Chart 3',
      rootName: 'Edward Gilman Sr.',
      rootPersonId: bridgeId2,
      ahnentafelNums: [1, 2, 3, 4],
      parentChartCode: 'Chart 2',
      backRef: '← From Chart 2, #8 ({{CHART_PG:Chart 2}})',
    });

    const garlandQuarto = packPedigreeChartsIntoPlates([garland1, garland2, garland3], {
      trimPreset: 'quarto-8.5x11',
    });
    expect(garlandQuarto).toHaveLength(1);
    expect(garlandQuarto[0]?.layout).toBe('stacked-3up');
    expect(garlandQuarto[0]?.heading).toBe('Ancestor Pedigree — Charts 1, 2 & 3');
    // 7 + 7 + 4 slots minus 2 bridge ancestors repeated as continuation roots = 16 distinct ancestors
    expect(garlandQuarto[0]?.subtitle).toContain('16 documented ancestors across three charts');

    // Maple Vol 1: Chart 1 Johanna Maple (9 slots) + Chart 2 Marinus Maple (3 slots) -> 1 stacked-2up plate on Quarto & Trade 6x9
    const maple1 = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Johanna Maple',
      ahnentafelNums: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      continuationOn8: 'Chart 2',
    });
    const mapleBridge = maple1.slots.find((s) => s.ahnentafelNum === 8)?.personId ?? 'p-marinus';
    const maple2 = makeSyntheticChart({
      chartCode: 'Chart 2',
      rootName: 'Marinus Maple',
      rootPersonId: mapleBridge,
      ahnentafelNums: [1, 2, 3],
      parentChartCode: 'Chart 1',
      backRef: '← From Chart 1, #8 ({{CHART_PG:Chart 1}})',
    });

    for (const preset of ['quarto-8.5x11', 'trade-6x9'] as const) {
      const maplePacked = packPedigreeChartsIntoPlates([maple1, maple2], { trimPreset: preset });
      expect(maplePacked).toHaveLength(1);
      expect(maplePacked[0]?.layout).toBe('stacked-2up');
      expect(maplePacked[0]?.subtitle).toContain('11 documented ancestors across two charts');
    }

    // Oakwood Vol 1: Chart 1 Matts Henriksson Forsbacka (7 slots) + Chart 2 Anna Pehrsdotter (4-slot chain)
    const oakwood1 = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Matts Henriksson Forsbacka',
      ahnentafelNums: [1, 2, 3, 4, 5, 8, 9],
      continuationOn8: 'Chart 2',
    });
    const oakwood2 = makeSyntheticChart({
      chartCode: 'Chart 2',
      rootName: 'Anna Pehrsdotter',
      rootPersonId: oakwood1.slots.find((s) => s.ahnentafelNum === 8)?.personId ?? 'p-anna',
      ahnentafelNums: [1, 2, 4, 8],
      parentChartCode: 'Chart 1',
      backRef: '← From Chart 1, #8 ({{CHART_PG:Chart 1}})',
    });
    const oakwoodPacked = packPedigreeChartsIntoPlates([oakwood1, oakwood2], {
      trimPreset: 'quarto-8.5x11',
    });
    expect(oakwoodPacked).toHaveLength(1);
    expect(oakwoodPacked[0]?.layout).toBe('stacked-2up');

    // Adoptive + Biological companion pair (Chart 1A + Chart 1B) packs cleanly with companion heading
    const comp1A = makeSyntheticChart({
      chartCode: 'Chart 1A',
      rootName: 'Albert Harry Oakwood',
      rootPersonId: 'p-albert',
      ahnentafelNums: [1, 2, 3, 4, 5],
      adoptiveFromRoot: true,
      companionChartRef: 'Biological Line → Chart 1B ({{CHART_PG:Chart 1B}})',
    });
    const comp1B = makeSyntheticChart({
      chartCode: 'Chart 1B',
      rootName: 'Albert Harry Oakwood',
      rootPersonId: 'p-albert',
      ahnentafelNums: [1, 2, 3],
      parentChartCode: 'Chart 1A',
      backRef: '← Adoptive Line · Chart 1A ({{CHART_PG:Chart 1A}})',
    });
    const compPlates = packPedigreeChartsIntoPlates([comp1A, comp1B], {
      trimPreset: 'quarto-8.5x11',
    });
    expect(compPlates).toHaveLength(1);
    expect(compPlates[0]?.layout).toBe('stacked-2up');
    expect(compPlates[0]?.heading).toBe('Ancestor Pedigree — Charts 1A & 1B: Albert Harry Oakwood');
    expect(compPlates[0]?.subtitle).toBe('Adoptive & Biological Lineages · 7 documented ancestors');

    // Landscape stacked-1plus2 when 3 sparse continuations have 2-gen bottom pair
    const contA = makeSyntheticChart({
      chartCode: 'Chart 2',
      rootName: 'Branch A',
      ahnentafelNums: [1, 2, 3, 4],
      parentChartCode: 'Chart 1',
      backRef: '← From Chart 1, #8 ({{CHART_PG:Chart 1}})',
    });
    const contB = makeSyntheticChart({
      chartCode: 'Chart 3',
      rootName: 'Branch B',
      ahnentafelNums: [1, 2, 3],
      parentChartCode: 'Chart 1',
      backRef: '← From Chart 1, #10 ({{CHART_PG:Chart 1}})',
    });
    const contC = makeSyntheticChart({
      chartCode: 'Chart 4',
      rootName: 'Branch C',
      ahnentafelNums: [1, 2, 3],
      parentChartCode: 'Chart 1',
      backRef: '← From Chart 1, #12 ({{CHART_PG:Chart 1}})',
    });
    const landscape1Plus2 = packPedigreeChartsIntoPlates([contA, contB, contC], {
      trimPreset: 'us-letter-landscape',
    });
    expect(landscape1Plus2).toHaveLength(1);
    expect(landscape1Plus2[0]?.layout).toBe('stacked-1plus2');
    const svg1Plus2 = renderAhnentafelPedigreePlateSvg(landscape1Plus2[0]!, SAMPLE_LEGEND, {
      trimPreset: 'us-letter-landscape',
    });
    expect(parseViewBox(svg1Plus2).width).toBe(668);
    expect(parseViewBox(svg1Plus2).height).toBeLessThanOrEqual(418);

    // Two dense 15-slot charts never over-pack onto a single plate
    const denseA = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Dense Root A',
      ahnentafelNums: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    });
    const denseB = makeSyntheticChart({
      chartCode: 'Chart 2',
      rootName: 'Dense Root B',
      ahnentafelNums: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
      parentChartCode: 'Chart 1',
      backRef: '← From Chart 1, #8 ({{CHART_PG:Chart 1}})',
    });
    const densePlates = packPedigreeChartsIntoPlates([denseA, denseB], {
      trimPreset: 'quarto-8.5x11',
    });
    expect(densePlates).toHaveLength(2);
    expect(densePlates.map((p) => p.layout)).toEqual(['single', 'single']);
  });

  it('renders native 1:1 viewBox dimensions, snug single frames, proportional multi-pack bands, 2-row narrow legends, and >= 6.0pt printed type across all 6 trims', () => {
    const expectedDims: Readonly<
      Record<BookTrimPresetId, { readonly width: number; readonly maxH: number }>
    > = {
      'quarto-8.5x11': { width: 500, maxH: 510 },
      'trade-6x9': { width: 336, maxH: 402 },
      'small-9x7-landscape': { width: 524, maxH: 332 },
      'us-letter-landscape': { width: 668, maxH: 418 },
      'photo-10x8-landscape': { width: 596, maxH: 380 },
      'a4-landscape': { width: 718, maxH: 400 },
    };

    // Lone sparse 7-slot chart (Alder Vol 1 topology) with adoptive edge + redacted living bridge
    const loneSparse = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Joseph Alder',
      ahnentafelNums: [1, 2, 3, 4, 5, 8, 9],
      adoptiveFromRoot: true,
      redactedNums: new Set([3]),
      continuationOn8: 'Chart 2',
      spouseChartRef: 'm. Ruth Brinson · Chart 2 ({{CHART_PG:Chart 2}})',
    });

    // Asymmetric 2-up pair (9 slots + 3 slots, Maple Vol 1 topology)
    const asymTop = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Johanna Maple',
      ahnentafelNums: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      continuationOn8: 'Chart 2',
    });
    const asymBot = makeSyntheticChart({
      chartCode: 'Chart 2',
      rootName: 'Marinus Maple',
      rootPersonId: asymTop.slots.find((s) => s.ahnentafelNum === 8)?.personId ?? 'p-marinus',
      ahnentafelNums: [1, 2, 3],
      parentChartCode: 'Chart 1',
      backRef: '← From Chart 1, #8 ({{CHART_PG:Chart 1}})',
    });

    for (const trimPreset of BOOK_TRIM_PRESET_IDS) {
      const spec = expectedDims[trimPreset];
      const trimInfo = BOOK_TRIM_PRESETS[trimPreset];
      const isNarrow = trimInfo.trimWidthIn <= 6.8;
      const isMedium = trimInfo.trimWidthIn <= 8.8;
      const outerMarginIn = isNarrow ? 0.55 : isMedium ? 0.68 : 0.825;
      // Worst-case 610-page volume (1.0in binding gutter)
      const insideGutterIn = Math.max(isNarrow ? 0.65 : 0.875, computeInsideGutterIn(610));
      const liveWidthPt = (trimInfo.trimWidthIn - insideGutterIn - outerMarginIn) * POINTS_PER_INCH;

      // 1. Snug lone single-chart rendering
      const singleSvg = renderAhnentafelPedigreeChartSvg(loneSparse, SAMPLE_LEGEND, {
        trimPreset,
        interiorPageCount: 610,
      });
      const singleBox = parseViewBox(singleSvg);
      expect(singleBox.width).toBe(spec.width);
      expect(singleBox.height).toBeLessThanOrEqual(spec.maxH);
      // Snug frame around 7-slot sparse tree must never bloat to a 418pt empty box
      expect(singleBox.height).toBeLessThan(290);

      // 2. Multi-chart packed rendering across every trim
      const multiPlates = packPedigreeChartsIntoPlates([asymTop, asymBot], {
        trimPreset,
        interiorPageCount: 610,
      });
      for (const plate of multiPlates) {
        const svg = renderAhnentafelPedigreePlateSvg(plate, SAMPLE_LEGEND, {
          trimPreset,
          interiorPageCount: 610,
        });
        const box = parseViewBox(svg);
        expect(box.width).toBe(spec.width);
        expect(box.height).toBeLessThanOrEqual(spec.maxH);

        if ((trimPreset === 'quarto-8.5x11' || trimPreset === 'trade-6x9') && plate.layout !== 'single') {
          // Quarto (~601pt content box) & Trade 6x9 (~478pt content box) multi-packed plates hit 71-86% fill
          const pageContentBoxPt = trimPreset === 'quarto-8.5x11' ? 601 : 478;
          const fillPct = (box.height / pageContentBoxPt) * 100;
          expect(fillPct).toBeGreaterThanOrEqual(70);
          expect(fillPct).toBeLessThanOrEqual(86.5);

          // Demand-proportional divider placement: 9-slot top chart gets > 58% of body height above the gold divider
          const dividerMatch = new RegExp(
            `<line x1="0" y1="(\\d+(?:\\.\\d+)?)" x2="${box.width}" y2="\\1" stroke="#B08D57"`
          ).exec(svg);
          expect(dividerMatch).not.toBeNull();
          const divY = Number(dividerMatch?.[1] ?? 0);
          expect(divY).toBeGreaterThan((box.height - 32) * 0.58);
        }

        // Every font-size in both single and multi-packed SVGs renders >= 6.0pt physical print size
        const cssScale = liveWidthPt / box.width;
        for (const sampleSvg of [singleSvg, svg]) {
          const fontMatches = [...sampleSvg.matchAll(/font-size="(\d+(?:\.\d+)?)"/g)];
          expect(fontMatches.length).toBeGreaterThan(0);
          for (const fm of fontMatches) {
            const rawPt = Number(fm[1]);
            expect(rawPt * cssScale).toBeGreaterThanOrEqual(6.0);
          }

          // Every <rect> stays strictly within [0, width] x [0, height]
          const vb = parseViewBox(sampleSvg);
          for (const rm of sampleSvg.matchAll(
            /<rect x="(-?\d+(?:\.\d+)?)" y="(-?\d+(?:\.\d+)?)" width="(\d+(?:\.\d+)?)" height="(\d+(?:\.\d+)?)"/g
          )) {
            const rx = Number(rm[1]);
            const ry = Number(rm[2]);
            const rw = Number(rm[3]);
            const rh = Number(rm[4]);
            expect(rx).toBeGreaterThanOrEqual(0);
            expect(ry).toBeGreaterThanOrEqual(0);
            expect(rx + rw).toBeLessThanOrEqual(vb.width + 0.2);
            expect(ry + rh).toBeLessThanOrEqual(vb.height + 0.2);
          }

          // Zero same-column card overlap inside every rendered chart region
          const cardRects: Array<{ x: number; y: number; w: number; h: number }> = [];
          for (const cm of sampleSvg.matchAll(
            /<rect x="(\d+(?:\.\d+)?)" y="(\d+(?:\.\d+)?)" width="(\d+(?:\.\d+)?)" height="(\d+(?:\.\d+)?)" rx="1\.5" fill="#(?:FAF8F3|F4EFE6)"/g
          )) {
            cardRects.push({
              x: Number(cm[1]),
              y: Number(cm[2]),
              w: Number(cm[3]),
              h: Number(cm[4]),
            });
          }
          expect(cardRects.length).toBeGreaterThan(0);
          for (let i = 0; i < cardRects.length; i += 1) {
            for (let j = i + 1; j < cardRects.length; j += 1) {
              const a = cardRects[i]!;
              const b = cardRects[j]!;
              if (Math.abs(a.x - b.x) < 1.0 && Math.abs(a.w - b.w) < 1.0) {
                const verticalGap = a.y < b.y ? b.y - (a.y + a.h) : a.y - (b.y + b.h);
                expect(verticalGap).toBeGreaterThanOrEqual(3.0);
              }
            }
          }
        }

        // Narrow trims (width <= 530) render a 2-row footer legend (swatch baseline strictly above connector key baseline)
        if (box.width <= 530) {
          const bioKeyMatch = /<text x="16\.5" y="(\d+(?:\.\d+)?)".*?>Biological<\/text>/.exec(svg);
          const swatchTextMatch =
            /<rect x="2\.0" y="\d+(?:\.\d+)?" width="6\.2" height="6\.2".*?\/><text x="11\.2" y="(\d+(?:\.\d+)?)"/.exec(
              svg
            );
          expect(bioKeyMatch).not.toBeNull();
          expect(swatchTextMatch).not.toBeNull();
          expect(Number(bioKeyMatch?.[1]) - Number(swatchTextMatch?.[1])).toBeGreaterThanOrEqual(11);
        }
      }
    }
  });

  it('exercises compact callout wrapping, spouse abbreviation tiers, subtitle compaction, single-word names, and pruned continuation cleanup', () => {
    const chartA = makeSyntheticChart({
      chartCode: '1',
      rootName: 'Superlongunbrokenarchivalsurnamewithoutspaces',
      ahnentafelNums: [1, 2, 3, 4, 5, 8],
      backRef: '← From Chart 0, #8 (p. 12)',
      continuationOn8: '99',
      spouseChartRef: 'm. Elizabeth Catherine Alexandra Montgomery-Riverbend · Chart 2 ({{CHART_PG:2}})',
      companionChartRef: 'Biological Line → Chart 1B ({{CHART_PG:1B}})',
    });
    const chartB = makeSyntheticChart({
      chartCode: '2',
      rootName: 'Sidney Alexander Bartholomew Montgomery-Jones',
      ahnentafelNums: [1, 2, 3],
      backRef: '← From Chart 1 · Lineage Branch Extension ({{CHART_PG:1}})',
      spouseChartRef: 'm. Zhang Wei Alexander-Riverbend-Longname',
    });
    const chartC = makeSyntheticChart({
      chartCode: '3',
      rootName: 'Alex Garcia',
      ahnentafelNums: [1, 2, 3],
      backRef: '← Ancestral Extension ({{CHART_PG:1}})',
      spouseChartRef: 'm. Morgan Taylor Lee · Chart 4 (Riverbend Supplemental Extension Record)',
    });
    const chartD = makeSyntheticChart({
      chartCode: '4',
      rootName: 'Jordan Brooks',
      ahnentafelNums: [1, 2],
      backRef: '← Supplemental Branch (p. 44)',
    });

    // Include long legend labels to cover branch legend truncation
    const longLegend: readonly BranchLegendEntry[] = [
      { id: 'b1', label: 'Western Riverbend Colonial Archival Line (1620–1890)', color: '#1B2A4A' },
      { id: 'b2', label: '(ParenOnlyLabel)', color: '#8C4A32' },
    ];

    const packed = packPedigreeChartsIntoPlates([chartA, chartB, chartC, chartD], {
      trimPreset: 'trade-6x9',
    });
    expect(packed.length).toBeGreaterThanOrEqual(1);

    // Also render stacked-1plus2 and single narrow boxes directly to exercise all mini-header/callout/spouse tiers
    const manual1Plus2 = {
      plateId: 'plate-manual-1plus2',
      layout: 'stacked-1plus2' as const,
      heading: 'Extended Riverbend Ancestral Pedigree Plate — Very Long Multi-Line Plate Heading',
      subtitle: 'Four-Generation Ancestor Pedigree · 9 documented ancestors · Generations I–IV',
      charts: [chartA, chartB, chartC],
    };
    const narrowSvg = renderAhnentafelPedigreePlateSvg(manual1Plus2, longLegend, {
      trimPreset: 'trade-6x9',
      interiorPageCount: 620,
    });
    expect(narrowSvg).toContain('<svg');
    expect(narrowSvg).toContain('Ch.');

    const tinySvg = renderAhnentafelPedigreeChartSvg(chartD, longLegend, {
      trimPreset: 'trade-6x9',
      interiorPageCount: 620,
    });
    expect(tinySvg).toContain('<svg');
    expect(computeCompactPedigreeContour(chartD).uByAhnentafel.size).toBe(2);

    // Single-chain chart (no two cards share a column -> minSameColDeltaU = Infinity)
    const chainChart = makeSyntheticChart({
      chartCode: 'C1',
      rootName: 'Sidney Jones',
      ahnentafelNums: [1, 2, 4, 8],
    });
    const chainContour = computeCompactPedigreeContour(chainChart);
    expect(chainContour.minSameColDeltaU).toBe(Number.POSITIVE_INFINITY);
    expect(
      renderAhnentafelPedigreeChartSvg(chainChart, longLegend, {
        trimPreset: 'us-letter-landscape',
      })
    ).toContain('<svg');

    // Full 15-slot chart rendered in a tight 9x7 compact landscape box triggers closed-form vertical fit refinement
    const full15Chart = makeSyntheticChart({
      chartCode: 'F1',
      rootName: 'Alex Garcia',
      ahnentafelNums: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
      backRef: '← From Chart 0, #4 (p. 10)',
      spouseChartRef: 'm. Zhang Wei · Chart 2 ({{CHART_PG:2}})',
    });
    const tight15Svg = renderAhnentafelPedigreeChartSvg(full15Chart, longLegend, {
      trimPreset: 'small-9x7-landscape',
      interiorPageCount: 620,
    });
    expect(tight15Svg).toContain('<svg');

    // Exercise subtitle compaction tiers (tier2, tier3, tier4), callout arrow/paren splits,
    // and spouse middle-name abbreviation (abbr & firstLast tiers) on a narrow stacked-3up plate
    const tierCharts = [
      {
        ...makeSyntheticChart({
          chartCode: 'T1',
          rootName: 'Sidney Jones',
          ahnentafelNums: [1, 2, 3],
          backRef: 'Biological Line → Chart 2 (p. 14)',
          spouseChartRef: 'm. Clara Elizabeth Anne Brooks · Chart 5',
        }),
        subtitle: 'Four-Generation Ancestor Pedigree · 7 documented ancestors · Generations I–IV',
      },
      {
        ...makeSyntheticChart({
          chartCode: 'T2',
          rootName: 'Alex Garcia',
          ahnentafelNums: [1, 2, 3],
          backRef: 'From Chart 1 (Western Branch Extension)',
          spouseChartRef: 'm. Morgan Bartholomew Montgomery-Riverbend',
        }),
        subtitle: 'Three-Generation Continuation · 5 documented ancestors',
      },
      {
        ...makeSyntheticChart({
          chartCode: 'T3',
          rootName: 'Zhang Wei',
          ahnentafelNums: [1, 2, 3],
          backRef: 'Chart 12 ({{CHART_PG:12}})',
          spouseChartRef: 'm. Taylor Alexander Lee · Chart 9',
        }),
        subtitle: 'Two-Generation Ancestor Pedigree · 3 documented ancestors',
      },
    ];
    for (const preset of ['trade-6x9', 'small-9x7-landscape', 'quarto-8.5x11'] as const) {
      const stackedSvg = renderAhnentafelPedigreePlateSvg(
        {
          plateId: `plate-tier-${preset}`,
          layout: 'stacked-3up',
          heading: 'Tiered Compaction Test Plate',
          subtitle: 'Three stacked charts',
          charts: tierCharts,
        },
        longLegend,
        {
          trimPreset: preset,
          interiorPageCount: 620,
        }
      );
      expect(stackedSvg).toContain('<svg');
    }

    // Exercise degenerate stub-chart pruning, sanitizeChartAgainstPrunedCodes (continuationChartCode + spouseChartRef),
    // and stacked-3up plate packing with 3+ chart codes (formatCodeList 3-way branch)
    const stubChart: AhnentafelPedigreeChart = {
      ...makeSyntheticChart({ chartCode: 'C9', rootName: 'Solo Stub', ahnentafelNums: [1] }),
      parentChartCode: 'C1',
      backRef: '← From Chart C1, #2',
      connectors: [],
    };
    const mainWithStubRefsBase = makeSyntheticChart({
      chartCode: 'C1',
      rootName: 'Sidney Jones',
      ahnentafelNums: [1, 2, 3],
      spouseChartRef: 'm. Alex Garcia · C9 ({{CHART_PG:C9}})',
    });
    const mainWithStubRefs: AhnentafelPedigreeChart = {
      ...mainWithStubRefsBase,
      slots: mainWithStubRefsBase.slots.map((s) =>
        s.ahnentafelNum === 2 ? { ...s, continuationChartCode: 'C9' } : s
      ),
    };
    const sparseContinuations: AhnentafelPedigreeChart[] = ['C2', 'C3', 'C4'].map((code, idx) => ({
      ...makeSyntheticChart({
        chartCode: code,
        rootName: `Continuation ${idx + 1}`,
        ahnentafelNums: [1, 2, 3],
        backRef: `← From Chart C1, #${idx + 2}`,
      }),
      parentChartCode: 'C1',
    }));
    const packedWithPrune = packPedigreeChartsIntoPlates(
      [mainWithStubRefs, stubChart, ...sparseContinuations],
      { trimPreset: 'quarto-8.5x11' }
    );
    expect(packedWithPrune.some((p) => p.charts.some((c) => c.chartCode === 'C9'))).toBe(false);
    const cleanedC1 = packedWithPrune.flatMap((p) => p.charts).find((c) => c.chartCode === 'C1');
    expect(cleanedC1?.slots.find((s) => s.ahnentafelNum === 2)?.continuationChartCode).toBeUndefined();
    expect(cleanedC1?.slots.find((s) => s.ahnentafelNum === 1)?.spouseChartRef).not.toContain('C9');
    expect(packedWithPrune.some((p) => p.layout === 'stacked-3up')).toBe(true);

    // Exercise rich card typography branches: redacted living on narrow card (<78pt), birthNameNote (short & truncated),
    // vitalPlaces (1-line & 2-line truncated), dates unrecorded -> n.d., fl. italic dates, marriageTag fit/drop,
    // missing personId (no folio), adoptive connector badge (Adopt. vs Adoptive), and 2-line root callout
    const richCardChartBase = makeSyntheticChart({
      chartCode: 'R1',
      rootName: 'Sidney Bartholomew Alexander Jones-Montgomery',
      ahnentafelNums: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
      backRef: '← From Chart 0, #4 · Extended Colonial Ancestral Line (p. 10)',
      spouseChartRef: 'm. Clara Elizabeth Anne Brooks-Riverbend · Chart 8 ({{CHART_PG:8}})',
    });
    const richCardChart: AhnentafelPedigreeChart = {
      ...richCardChartBase,
      slots: richCardChartBase.slots.map((s) => {
        if (s.ahnentafelNum === 2) {
          return {
            ...s,
            isRedactedLiving: true,
            name: 'Living — Private',
          };
        }
        if (s.ahnentafelNum === 3) {
          return {
            ...s,
            name: 'Mary Jones',
            birthNameNote: 'née Very Long Maiden Surname From Colonial Massachusetts Parish',
            lifespan: 'dates unrecorded',
            marriageTag: 'm. 1842 Kent County MI',
            continuationChartCode: 'C2',
          };
        }
        if (s.ahnentafelNum === 4) {
          return {
            ...s,
            name: 'John Jones',
            vitalPlaces: 'Caston, Norfolk, England → Riverbend Township, Kent County, Michigan',
            lifespan: 'fl. 1810',
            marriageTag: 'm. 1812',
            personId: '',
          };
        }
        if (s.ahnentafelNum === 5) {
          return {
            ...s,
            name: 'Elizabeth Catherine Montgomery-Riverbend',
            vitalPlaces: 'Exeter, New Hampshire → Riverbend, Michigan',
            continuationChartCode: 'C3',
          };
        }
        return s;
      }),
      connectors: richCardChartBase.connectors.map((c, idx) =>
        idx === 0 ? { ...c, kind: 'adoptive' as const } : c
      ),
    };
    for (const preset of ['trade-6x9', 'quarto-8.5x11', 'small-9x7-landscape'] as const) {
      const svg = renderAhnentafelPedigreeChartSvg(richCardChart, longLegend, { trimPreset: preset });
      expect(svg).toContain('<svg');
      expect(svg).toContain('Adopt');
    }
    const soloWithCallout = makeSyntheticChart({
      chartCode: 'S1',
      rootName: 'Sidney Jones',
      ahnentafelNums: [1],
      backRef: 'Biological Line → Chart 2 (p. 14)',
    });
    expect(
      renderAhnentafelPedigreeChartSvg(soloWithCallout, longLegend, { trimPreset: 'trade-6x9' })
    ).toContain('<svg');
  });

  it('never picks a stillborn or infant (lifespan <= 1, zero children/spouses) as Chart 1 root when adult ancestors exist', () => {
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Penn Family Archive',
        familyName: 'Penn',
        gedcomSourceName: 'PENN_ARCHIVE',
      },
      branches: [{ id: 'penn', label: 'Penn Line', surnames: ['Penn'] }],
    });
    const rawPeople: RawPerson[] = [
      {
        id: 'p_gp_m',
        slug: 'p-gp-m',
        full_name: 'Arthur Penn',
        given_name: 'Arthur',
        surname: 'Penn',
        alt_names: [],
        sex: 'M',
        birth_edtf: '1830',
        death_edtf: '1902',
        is_living: false,
        lineage_group: 'penn',
        portrait_url: null,
      },
      {
        id: 'p_gp_f',
        slug: 'p-gp-f',
        full_name: 'Martha Brooks',
        given_name: 'Martha',
        surname: 'Brooks',
        alt_names: [],
        sex: 'F',
        birth_edtf: '1834',
        death_edtf: '1908',
        is_living: false,
        lineage_group: 'penn',
        portrait_url: null,
      },
      {
        id: 'p_par_m',
        slug: 'p-par-m',
        full_name: 'Thomas Penn',
        given_name: 'Thomas',
        surname: 'Penn',
        alt_names: [],
        sex: 'M',
        birth_edtf: '1860',
        death_edtf: '1935',
        is_living: false,
        lineage_group: 'penn',
        portrait_url: null,
      },
      {
        id: 'p_par_f',
        slug: 'p-par-f',
        full_name: 'Nora Finch',
        given_name: 'Nora',
        surname: 'Finch',
        alt_names: [],
        sex: 'F',
        birth_edtf: '1864',
        death_edtf: '1941',
        is_living: false,
        lineage_group: 'penn',
        portrait_url: null,
      },
      {
        id: 'p_adult_sib',
        slug: 'p-adult-sib',
        full_name: 'Clara Penn',
        given_name: 'Clara',
        surname: 'Penn',
        alt_names: [],
        sex: 'F',
        birth_edtf: '1888',
        death_edtf: '1970',
        is_living: false,
        lineage_group: 'penn',
        portrait_url: null,
      },
      {
        id: 'p_infant',
        slug: 'p-infant',
        full_name: 'Baby Penn',
        given_name: 'Baby',
        surname: 'Penn',
        alt_names: [],
        sex: 'M',
        birth_edtf: '1896',
        death_edtf: '1896',
        is_living: false,
        lineage_group: 'penn',
        portrait_url: null,
      },
    ];
    const compiled = compileArchive({
      people: rawPeople,
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [
        { from: 'p_gp_m', to: 'p_par_m', relation: 'parent' },
        { from: 'p_gp_f', to: 'p_par_m', relation: 'parent' },
        { from: 'p_par_m', to: 'p_adult_sib', relation: 'parent' },
        { from: 'p_par_f', to: 'p_adult_sib', relation: 'parent' },
        { from: 'p_par_m', to: 'p_infant', relation: 'parent' },
        { from: 'p_par_f', to: 'p_infant', relation: 'parent' },
      ],
      siteConfig,
      mode: 'public',
      generatedAt: '2026-12-15T00:00:00Z',
      referenceYear: 2026,
      maxRevisionId: 1,
    });

    const pedSet = buildAhnentafelPedigreeCharts({
      fullPeople: compiled.bundle.people,
      fullKinship: compiled.bundle.kinship,
      scopedPeople: compiled.bundle.people,
      scopedKinship: compiled.bundle.kinship,
      siteConfig,
    });
    expect(pedSet.charts.length).toBeGreaterThan(0);
    // Must pick adult sibling Clara Penn, NEVER infant Baby Penn (1896-1896)
    expect(pedSet.charts[0]?.rootPersonId).toBe('p_adult_sib');
  });

  it('suppresses redundant same-page back-pointer folios on multi-chart plates while keeping cross-page folios', () => {
    const chart1 = makeSyntheticChart({
      chartCode: 'Chart 1',
      rootName: 'Sidney Jones',
      ahnentafelNums: [1, 2, 3],
    });
    const chart2 = makeSyntheticChart({
      chartCode: 'Chart 2',
      rootName: 'Arthur Jones',
      ahnentafelNums: [1, 2, 3],
      parentChartCode: 'Chart 1',
      backRef: '← From Chart 1, #2 ({{CHART_PG:Chart 1}})',
    });
    const chart3CrossPage = makeSyntheticChart({
      chartCode: 'Chart 3',
      rootName: 'Nora Finch',
      ahnentafelNums: [1, 2, 3],
      parentChartCode: 'Chart 0',
      backRef: '← From Chart 0, #4 ({{CHART_PG:Chart 0}})',
    });

    const samePagePlate = {
      plateId: 'plate-same',
      layout: 'stacked-2up' as const,
      heading: 'Ancestor Pedigree — Charts 1–2',
      subtitle: 'Same-page continuation test',
      charts: [chart1, chart2],
    };
    const samePageSvg = renderAhnentafelPedigreePlateSvg(samePagePlate, SAMPLE_LEGEND, {
      trimPreset: 'quarto-8.5x11',
    });
    expect(samePageSvg).toContain('← From Chart 1, #2');
    expect(samePageSvg).not.toContain('{{CHART_PG:Chart 1}}');

    const crossPagePlate = {
      plateId: 'plate-cross',
      layout: 'single' as const,
      heading: 'Ancestor Pedigree — Chart 3',
      subtitle: 'Cross-page continuation test',
      charts: [chart3CrossPage],
    };
    const crossPageSvg = renderAhnentafelPedigreePlateSvg(crossPagePlate, SAMPLE_LEGEND, {
      trimPreset: 'quarto-8.5x11',
    });
    expect(crossPageSvg).toContain('{{CHART_PG:Chart 0}}');

    // Token resolver also strips same-page folios while preserving cross-page folios
    const resolvedSame = resolvePedigreeSvgTokens(
      '<text>← From Chart 1, #12 ({{CHART_PG:Chart 1}})</text>',
      { 'Chart 1': 'xii' },
      undefined,
      'xii'
    );
    expect(resolvedSame).toBe('<text>← From Chart 1, #12</text>');
    const resolvedCross = resolvePedigreeSvgTokens(
      '<text>← From Chart 1, #12 ({{CHART_PG:Chart 1}})</text>',
      { 'Chart 1': 'xi' },
      undefined,
      'xii'
    );
    expect(resolvedCross).toBe('<text>← From Chart 1, #12 (p.\u00A0xi)</text>');
  });

  it('handles empty chart arrays, dense landscape 2-up/1plus2 rejections, and compact portrait 3-up overflow', () => {
    expect(packPedigreeChartsIntoPlates([])).toEqual([]);

    const dense4Gen = (idx: number) =>
      makeSyntheticChart({
        chartCode: `Chart ${idx}`,
        rootName: `Sidney Jones ${idx}`,
        ahnentafelNums: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
      });
    const compact3Gen = (idx: number) =>
      makeSyntheticChart({
        chartCode: `Chart ${idx}`,
        rootName: `Alex Garcia ${idx}`,
        ahnentafelNums: [1, 2, 3, 4, 5, 6, 7],
      });

    // Landscape dense charts exceed 2-up span/slot limits and 1+2 depth limits -> split cleanly
    const denseLandscape = packPedigreeChartsIntoPlates(
      [dense4Gen(1), dense4Gen(2), dense4Gen(3), compact3Gen(4)],
      { trimPreset: 'us-letter-landscape' }
    );
    expect(denseLandscape.length).toBeGreaterThanOrEqual(3);
    expect(denseLandscape.reduce((sum, p) => sum + p.charts.length, 0)).toBe(4);

    // Narrow trade portrait rejects oversized 3-up stacks when minBodyDemand > maxBodyH
    const tradePortrait = packPedigreeChartsIntoPlates(
      [dense4Gen(1), dense4Gen(2), dense4Gen(3), compact3Gen(4), compact3Gen(5), compact3Gen(6)],
      { trimPreset: 'trade-6x9' }
    );
    expect(tradePortrait.length).toBeGreaterThanOrEqual(2);
    expect(tradePortrait.reduce((sum, p) => sum + p.charts.length, 0)).toBe(6);
  });
});
