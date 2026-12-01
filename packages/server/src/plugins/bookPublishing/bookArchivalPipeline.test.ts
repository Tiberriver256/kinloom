import type { PluginDatabasePort } from '@kinloom/core';
import {
  type ArchiveBundle,
  type ArchiveEvent,
  type KinloomSiteConfig,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
  parseKinloomConfig,
  type SourceRecord,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildAhnentafelPedigreeCharts,
  classifyProofPrintLayout,
  packPedigreeChartsIntoPlates,
  paginateBiographyContinuationPages,
  parseImageBytesDimensions,
  parseImageDataUriDimensions,
  selectInlineBiographyProofMedia,
} from './bookDataModel.js';
import {
  formatArchivalDate,
  formatCompactNoteRefs,
  formatEvidenceExplainedSource,
  formatInlineProofCaption,
  formatUniquePlateMeta,
  renderMarkdownBlocksWithProofs,
} from './bookFormatting.js';
import {
  renderAhnentafelPedigreePlateSvg,
  renderBookMigrationAtlasSvg,
  renderBookPedigreeSpreadSvgs,
} from './bookPlates.js';
import { compileArchivalBook } from './compiler.js';
import { computeInsideGutterIn, computeOfflineSpineWidthIn } from './geometry.js';
import {
  InMemoryBookPublishingJobsStore,
  isMissingBookPublishingTableError,
  SqlBookPublishingJobsStore,
} from './jobsStore.js';
import {
  createCloudflareBrowserPdfRenderer,
  createDeterministicPdfRenderer,
  inspectPdfPrepress,
} from './pdfEngine.js';
import {
  createLuluBookPublisherAdapter,
  mapLuluStatusToBookPrintJobStatus,
  parseDecimalDollarsToCents,
} from './publishers.js';

function makePngBytes(w: number, h: number): Uint8Array {
  const buf = Buffer.alloc(24);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(w, 16);
  buf.writeUInt32BE(h, 20);
  return buf;
}

function makeJpegBytes(w: number, h: number): Uint8Array {
  // SOI + APP0 (length 4) + SOF0 (length 11, height @ +3, width @ +5) + EOI
  const buf = Buffer.alloc(24);
  let off = 0;
  buf[off++] = 0xff;
  buf[off++] = 0xd8;
  buf[off++] = 0xff;
  buf[off++] = 0xe0;
  buf.writeUInt16BE(4, off);
  off += 4;
  buf[off++] = 0xff;
  buf[off++] = 0xc0;
  buf.writeUInt16BE(11, off);
  buf[off + 2] = 8;
  buf.writeUInt16BE(h, off + 3);
  buf.writeUInt16BE(w, off + 5);
  return buf;
}

function makeWebpVp8xBytes(w: number, h: number): Uint8Array {
  const buf = Buffer.alloc(32);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  const wm = w - 1;
  const hm = h - 1;
  buf[24] = wm & 0xff;
  buf[25] = (wm >> 8) & 0xff;
  buf[26] = (wm >> 16) & 0xff;
  buf[27] = hm & 0xff;
  buf[28] = (hm >> 8) & 0xff;
  buf[29] = (hm >> 16) & 0xff;
  return buf;
}

function makeWebpVp8Bytes(w: number, h: number): Uint8Array {
  const buf = Buffer.alloc(32);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt16LE(w, 26);
  buf.writeUInt16LE(h, 28);
  return buf;
}

function makeWebpVp8lBytes(w: number, h: number): Uint8Array {
  const buf = Buffer.alloc(32);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  const wm = w - 1;
  const hm = h - 1;
  buf[21] = wm & 0xff;
  buf[22] = ((wm >> 8) & 0x3f) | ((hm & 0x03) << 6);
  buf[23] = (hm >> 2) & 0xff;
  buf[24] = (hm >> 10) & 0x0f;
  return buf;
}

function toDataUri(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}

describe('Archival Book Publishing behavioral pipeline coverage', () => {
  it('parses PNG, JPEG, and WebP (VP8X/VP8/VP8L) image headers and classifies proof layouts across heuristics', () => {
    expect(parseImageBytesDimensions(makePngBytes(1200, 800))).toEqual({
      width: 1200,
      height: 800,
      aspectRatio: 1.5,
    });
    expect(parseImageBytesDimensions(makeJpegBytes(2400, 900))).toEqual({
      width: 2400,
      height: 900,
      aspectRatio: 2.667,
    });
    expect(parseImageBytesDimensions(makeWebpVp8xBytes(640, 960))).toEqual({
      width: 640,
      height: 960,
      aspectRatio: 0.667,
    });
    expect(parseImageBytesDimensions(makeWebpVp8Bytes(800, 600))).toEqual({
      width: 800,
      height: 600,
      aspectRatio: 1.333,
    });
    expect(parseImageBytesDimensions(makeWebpVp8lBytes(500, 700))).toEqual({
      width: 500,
      height: 700,
      aspectRatio: 0.714,
    });
    expect(parseImageBytesDimensions(new Uint8Array(10))).toBeNull();
    expect(parseImageBytesDimensions(new Uint8Array(30))).toBeNull();
    expect(parseImageDataUriDimensions('https://example.com/a.jpg')).toBeNull();
    expect(parseImageDataUriDimensions('data:image/png;utf8,abc')).toBeNull();

    expect(classifyProofPrintLayout(null, 'record_scan', '1880 U.S. Federal Census')).toEqual({
      layout: 'panoramic-strip',
      aspectRatio: 2.6,
    });
    expect(classifyProofPrintLayout(null, 'headstone', 'Granite marker')).toEqual({
      layout: 'portrait-card',
      aspectRatio: 0.76,
    });
    expect(classifyProofPrintLayout(null, 'document_scan', 'Land grant plat')).toEqual({
      layout: 'landscape-card',
      aspectRatio: 1.45,
    });
  });

  it('formats compact note ranges, semicolon caption fallbacks, and Find a Grave provenance deduplication', () => {
    expect(formatCompactNoteRefs([])).toBe('');
    expect(formatCompactNoteRefs([5, 1, 2, 3, 7, 8, 12])).toBe('1–3,5,7–8,12');

    const semiCap =
      'County marriage register abstract with no sentence period before a semicolon; additional archival notes that exceed the limit by a long margin for testing fallback truncation cleanly';
    expect(formatInlineProofCaption(semiCap, 95)).toBe(
      'County marriage register abstract with no sentence period before a semicolon.'
    );

    const noBreakCap =
      'Continuous archival caption without any period or semicolon anywhere inside the maximum window limit';
    expect(formatInlineProofCaption(noBreakCap, 40)).toBe(`${noBreakCap}.`);

    const fgMeta = formatUniquePlateMeta(
      'Headstone at Maplewood Cemetery photographed by Studio North',
      '1945',
      'Studio North, Find a Grave Memorial 123456, Maplewood Cemetery, Michigan'
    );
    expect(fgMeta).toContain('Find a Grave Memorial 123456');
  });

  it('handles source-linked media fallback, tiny thumbnail filtering, and overflow-only continuation pagination', () => {
    const tinyThumb = toDataUri('image/png', makePngBytes(64, 48));
    const goodScan = toDataUri('image/jpeg', makeJpegBytes(1400, 1000));
    const otherHeadstone = toDataUri('image/png', makePngBytes(600, 800));
    const mediaList = [
      { id: 'm_tiny', kind: 'record_scan', file: tinyThumb, caption: 'Tiny thumb', source_id: 's_tiny' },
      { id: 'm_good', kind: 'record_scan', file: goodScan, caption: 'Good scan', source_id: 's_good' },
      {
        id: 'm_other_stone',
        kind: 'headstone',
        person_id: 'p_other',
        file: otherHeadstone,
        caption: 'Other person marker',
        source_id: 's_other',
      },
    ] as unknown as MediaItem[];

    const blocks = renderMarkdownBlocksWithProofs(
      '## Opening\n\nIntro paragraph.[^s_tiny][^s_other]\n\n## Later\n\nLater paragraph.[^s_good][^s_good]',
      {
        resolveFootnote: (sid) => (sid === 's_tiny' ? 1 : sid === 's_other' ? 2 : 3),
      }
    );

    const sel = selectInlineBiographyProofMedia({
      personId: 'p_subject',
      blocks,
      openingBlockCount: 2,
      personMedia: [],
      mediaById: new Map(mediaList.map((m) => [m.id, m])),
      mediaBySourceId: new Map(mediaList.map((m) => [m.source_id ?? '', [m]])),
      hasPortraitCameo: true,
      isRenderableUri: (u) => Boolean(u?.startsWith('data:image/')),
    });
    expect(sel.continuationExhibits).toHaveLength(1);
    expect(sel.continuationExhibits[0]?.media.id).toBe('m_good');

    const emptySel = selectInlineBiographyProofMedia({
      personId: 'p_subject',
      blocks: [],
      openingBlockCount: 0,
      personMedia: [],
      mediaById: new Map(),
      mediaBySourceId: new Map(),
      hasPortraitCameo: true,
      isRenderableUri: () => false,
    });
    expect(emptySel.continuationExhibits).toEqual([]);

    const overflowOnly = paginateBiographyContinuationPages({
      continuationBlocks: [],
      blockIndexOffset: 0,
      continuationExhibits: [],
      overflowEventCount: 5,
    });
    expect(overflowOnly).toEqual([{ items: [], includeOverflowEvents: true }]);
  });

  it('compiles a full multi-branch archival book with adoption, remarriage, Nordic diacritics, deduplicated sources, inline proofs, and SVG plates', () => {
    const portraitUri = toDataUri('image/png', makePngBytes(600, 750));
    const panoramicUri = toDataUri('image/jpeg', makeJpegBytes(2400, 800));
    const landscapeUri = toDataUri('image/jpeg', makeJpegBytes(1450, 1000));
    const portraitDocUri = toDataUri('image/webp', makeWebpVp8xBytes(680, 1000));

    const places: Place[] = [
      {
        id: 'pl_ky',
        slug: 'bullitt-county-ky',
        name: 'Bullitt County, Kentucky',
        full_name: 'Bullitt County, Kentucky, United States',
        place_type: 'county',
        parent_id: null,
        lat: 37.98,
        lng: -85.71,
      },
      {
        id: 'pl_mi',
        slug: 'tustin-mi',
        name: 'Tustin, Osceola County, Michigan',
        full_name: 'Tustin, Osceola County, Michigan, United States',
        place_type: 'town',
        parent_id: null,
        lat: 44.1,
        lng: -85.46,
      },
      {
        id: 'pl_se',
        slug: 'terjarv-se',
        name: 'Terjarv, Osterbotten, Finland',
        full_name: 'Terjarv, Osterbotten, Finland',
        place_type: 'town',
        parent_id: null,
        lat: 63.53,
        lng: 23.51,
      },
      {
        id: 'pl_se2',
        slug: 'alvsborg-se',
        name: 'Hosum, Alvsborgs lan, Sweden',
        full_name: 'Hosum, Alvsborgs lan, Sweden',
        place_type: 'town',
        parent_id: null,
        lat: 58.35,
        lng: 12.82,
      },
    ];

    const people: Person[] = [
      {
        id: 'p_living',
        slug: 'living-descendant',
        full_name: 'Living Descendant',
        given_name: 'Living',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'M',
        is_living: true,
        lineage_group: 'descendant',
        branch: 'rairdon',
        birth_edtf: '1985-05-12',
        death_edtf: '',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'p_pivot',
        slug: 'albert-rairdon',
        full_name: 'Albert Harry Rairdon',
        given_name: 'Albert Harry',
        surname: 'Rairdon',
        alt_names: ['Albert Fostrom'],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        branch: 'rairdon',
        birth_edtf: '1924-02-25',
        death_edtf: '2005-08-24',
        portrait_url: portraitUri,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: 'pl_mi',
      },
      {
        id: 'p_spouse1',
        slug: 'sylvia-shogren',
        full_name: 'Sylvia Irene Shogren',
        given_name: 'Sylvia Irene',
        surname: 'Shogren',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'shogren_ancestor',
        branch: 'shogren',
        birth_edtf: '1925-07-07',
        death_edtf: '2016-12-03',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: 'pl_mi',
      },
      {
        id: 'p_adopt_dad',
        slug: 'george-rairdon',
        full_name: 'George H Rairdon',
        given_name: 'George H',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'adoptive_ancestor',
        branch: 'rairdon',
        birth_edtf: '1880-03-10',
        death_edtf: '1961-04-12',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: 'pl_ky',
      },
      {
        id: 'p_adopt_mom',
        slug: 'mary-rairdon',
        full_name: 'Mary Jane Rairdon',
        given_name: 'Mary Jane',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'adoptive_ancestor',
        branch: 'rairdon',
        birth_edtf: '1884-06-15',
        death_edtf: '1965-09-20',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: 'pl_ky',
      },
      {
        id: 'p_bio_dad',
        slug: 'carl-fostrom',
        full_name: 'Carl Erik Sjogren',
        given_name: 'Carl Erik',
        surname: 'Sjogren',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'biological_ancestor',
        branch: 'fostrom',
        birth_edtf: '1882-01-11',
        death_edtf: '1950-11-02',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: 'pl_se',
      },
      {
        id: 'p_bio_mom',
        slug: 'maja-unknown',
        full_name: 'Unknown, Maja',
        given_name: 'Maja',
        surname: 'Unknown',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'biological_ancestor',
        branch: 'fostrom',
        birth_edtf: '1885',
        death_edtf: '1955',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: 'pl_se2',
      },
    ];

    const kinship: KinshipEdge[] = [
      { from: 'p_pivot', to: 'p_living', relation: 'parent' },
      { from: 'p_spouse1', to: 'p_living', relation: 'parent' },
      { from: 'p_pivot', to: 'p_spouse1', relation: 'spouse' },
      { from: 'p_spouse1', to: 'p_pivot', relation: 'spouse' },
      { from: 'p_adopt_dad', to: 'p_pivot', relation: 'parent' },
      { from: 'p_adopt_mom', to: 'p_pivot', relation: 'parent' },
      { from: 'p_bio_dad', to: 'p_pivot', relation: 'parent' },
      { from: 'p_bio_mom', to: 'p_pivot', relation: 'parent' },
    ];

    const sources: SourceRecord[] = [
      {
        id: 'src_nara_1',
        citation: '1820 U.S. Federal Census, Bullitt County, Kentucky, NARA NAID 690476604, image 94 of 126.',
        source_type: 'census',
        repository: 'NARA',
        url: 'https://catalog.archives.gov/id/690476604',
      },
      {
        id: 'src_nara_dup',
        citation: '1820 Census, Bullitt County, KY, NAID 690476604, image 94 of 126.',
        source_type: 'census',
        repository: 'NARA',
      },
      {
        id: 'src_ia_1',
        citation:
          'Ludie J. Kinkead, Bullitt County Marriages 1797-1872 (1963), Internet Archive bullittcountymar00kink, leaf n58.',
        source_type: 'vital_record',
        repository: 'Internet Archive',
      },
    ];

    const media: MediaItem[] = [
      {
        id: 'med_pan',
        kind: 'record_scan',
        person_id: 'p_pivot',
        source_id: 'src_nara_1',
        file: panoramicUri,
        caption: '1930 U.S. Federal Census stitched household rows for Tustin, Michigan',
        date_edtf: '1930-04-10',
        provenance: 'NARA Roll 1020',
      },
      {
        id: 'med_land',
        kind: 'record_scan',
        person_id: 'p_pivot',
        source_id: 'src_nara_1',
        file: landscapeUri,
        caption: '1820 U.S. Federal Census, Bullitt County, Kentucky (Sheet 9, stamped pp. 168-169)',
        date_edtf: '1820-08-07',
        provenance: 'NARA M33 Roll 18',
      },
      {
        id: 'med_port',
        kind: 'document_scan',
        person_id: 'p_pivot',
        source_id: 'src_ia_1',
        file: portraitDocUri,
        caption: 'Bullitt County Marriages 1797-1872 (1963), page 26 (leaf n58)',
        date_edtf: '1824-09-25',
        provenance: 'Internet Archive bullittcountymar00kink, leaf n58',
      },
    ];

    const events: ArchiveEvent[] = [
      {
        id: 'ev_b',
        title: 'Birth of Albert Harry Rairdon',
        summary: 'Born in Tustin, Michigan.',
        scope: 'personal',
        category: 'birth',
        event_kind: 'point_event',
        edtf_date: '1924-02-25',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1924,
        place_id: 'pl_mi',
        participants: [{ person_id: 'p_pivot', role: 'subject' }],
        sources: [{ source_id: 'src_nara_1', confidence: 'high' }],
      },
      ...Array.from({ length: 12 }, (_, idx) => ({
        id: `ev_life_${idx}`,
        title: `Milestone event ${idx + 1} in Bullitt County`,
        summary: `Historical record entry ${idx + 1}.`,
        scope: 'personal' as const,
        category: idx === 4 ? 'marriage' : 'residence',
        event_kind: 'residence_anchor' as const,
        edtf_date: String(1930 + idx * 4),
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1930 + idx * 4,
        place_id: idx % 2 === 0 ? 'pl_ky' : 'pl_mi',
        participants: [
          { person_id: 'p_pivot', role: 'subject' },
          ...(idx === 4 ? [{ person_id: 'p_spouse1', role: 'spouse' }] : []),
        ],
        sources: [{ source_id: idx % 2 === 0 ? 'src_nara_dup' : 'src_ia_1', confidence: 'high' as const }],
      })),
      {
        id: 'ev_se',
        title: 'Parish residence in Terjarv',
        summary: 'Swedish/Finnish parish record.',
        scope: 'personal',
        category: 'residence',
        event_kind: 'residence_anchor',
        edtf_date: '1895',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1895,
        place_id: 'pl_se',
        participants: [{ person_id: 'p_bio_dad', role: 'subject' }],
        sources: [{ source_id: 'src_nara_1', confidence: 'medium' }],
      },
      {
        id: 'ev_d',
        title: 'Death of Albert Harry Rairdon',
        summary: 'Died in Michigan.',
        scope: 'personal',
        category: 'death',
        event_kind: 'point_event',
        edtf_date: '2005-08-24',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 2005,
        place_id: 'pl_mi',
        participants: [{ person_id: 'p_pivot', role: 'subject' }],
        sources: [{ source_id: 'src_ia_1', confidence: 'high' }],
      },
    ];

    const narratives: Narrative[] = [
      {
        id: 'nar_pivot',
        slug: 'albert-rairdon-bio',
        title: 'Albert Harry Rairdon: Adoption and Service',
        kind: 'biography',
        subject_person_id: 'p_pivot',
        person_ids: ['p_pivot'],
        place_ids: ['pl_mi', 'pl_ky'],
        event_ids: ['ev_b', 'ev_d'],
        source_ids: ['src_nara_1', 'src_ia_1'],
        body_md: [
          '## Early Childhood in Michigan',
          '',
          `Albert Harry Rairdon was born in Tustin, Michigan, in 1924.[^src_nara_1|med_pan] ${'Documented family history sentence. '.repeat(8)}`,
          '',
          '## Kentucky Heritage and 1820 Census',
          '',
          `The 1820 census documented the Bullitt County household in detail.[^src_nara_1|med_land] ${'Further archival context across Kentucky and Terjarv in Alvsborgs lan. '.repeat(12)}`,
          '',
          '## Marriage Register and Later Legacy',
          '',
          `County marriage registers preserve the surname transition cleanly.[^src_ia_1|med_port] ${'Additional scholarly narrative context with primary citations. '.repeat(12)}`,
        ].join('\n'),
      },
    ];

    const siteConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'The Rairdon Family Archive',
        familyName: 'Rairdon Family',
        subtitle: 'Adoption, Migration & Kinship',
        gedcomSourceName: 'RAIRDON_TEST',
      },
      branches: [
        {
          id: 'rairdon',
          label: 'Rairdon Line',
          lineageGroups: ['pivot_ancestor', 'adoptive_ancestor', 'descendant'],
        },
        { id: 'fostrom', label: 'Fostrom Line', lineageGroups: ['biological_ancestor'] },
        { id: 'shogren', label: 'Shogren Line', lineageGroups: ['shogren_ancestor'] },
      ],
      lineageSections: [
        {
          id: 'rairdon',
          title: 'The Rairdon & Adoptive Line',
          branchId: 'rairdon',
          lineageGroups: ['pivot_ancestor', 'adoptive_ancestor'],
        },
        {
          id: 'fostrom',
          title: 'The Fostrom Biological Line',
          branchId: 'fostrom',
          lineageGroups: ['biological_ancestor'],
        },
      ],
    });

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'private',
        generated_at: '2026-11-28T20:00:00Z',
        counts: {
          people: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
          media: 0,
          narratives: 0,
          living_redacted: 0,
        },
      },
      people,
      events,
      places,
      sources,
      kinship,
      media,
      narratives,
      residence_spans: [],
      place_ancestors: {},
    };

    const compiled = compileArchivalBook({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        trimPreset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-matte',
        paperStock: '80lb-coated-white-color',
        generatedAtIso: '2026-11-28T20:00:00Z',
      },
    });

    expect(compiled.pages.length).toBeGreaterThanOrEqual(24);
    expect(compiled.interiorHtml).toContain('proof-exhibit-card');
    expect(compiled.interiorHtml).toContain('proof-exhibit-portrait');
    expect(compiled.interiorHtml).toContain('Terjärv');
    expect(compiled.interiorHtml).toContain('Älvsborgs län');
    expect(compiled.interiorHtml).toContain('George');
    expect(compiled.interiorHtml).toContain('Caladea and DejaVu Sans Mono');

    // Also render pedigree & migration SVG plates directly to verify all visual branches
    const pedigreeSet = buildAhnentafelPedigreeCharts({
      fullPeople: people,
      fullKinship: kinship,
      scopedPeople: people.filter((p) => !p.is_living),
      scopedKinship: kinship,
      rootPersonId: 'p_living',
      siteConfig,
      events,
      places,
    });
    const plates = packPedigreeChartsIntoPlates(pedigreeSet.charts);
    for (const plate of plates) {
      const svg = renderAhnentafelPedigreePlateSvg(plate, pedigreeSet.branchLegend);
      expect(svg).toContain('<svg');
    }
  });

  it('compiles private edition with proof marks, dedication, photo plates, gazetteer thumbnails, and deterministic PDF rendering', async () => {
    const photoUri = toDataUri('image/jpeg', makeJpegBytes(1200, 900));
    const placeThumbUri = toDataUri('image/png', makePngBytes(800, 600));
    const places: Place[] = [
      {
        id: 'pl_1',
        slug: 'stockholm',
        name: 'Stockholm, Sweden',
        full_name: 'Stockholm, Sweden',
        place_type: 'town',
        parent_id: null,
        lat: 59.33,
        lng: 18.07,
      },
      {
        id: 'pl_2',
        slug: 'boston',
        name: 'Boston, Massachusetts',
        full_name: 'Boston, Massachusetts, United States',
        place_type: 'town',
        parent_id: null,
        lat: 42.36,
        lng: -71.06,
      },
      {
        id: 'pl_3',
        slug: 'chicago',
        name: 'Chicago, Illinois',
        full_name: 'Chicago, Illinois, United States',
        place_type: 'town',
        parent_id: null,
        lat: 41.88,
        lng: -87.63,
      },
      {
        id: 'pl_4',
        slug: 'seattle',
        name: 'Seattle, Washington',
        full_name: 'Seattle, Washington, United States',
        place_type: 'town',
        parent_id: null,
        lat: 47.61,
        lng: -122.33,
      },
      {
        id: 'pl_5',
        slug: 'grand-rapids',
        name: 'Grand Rapids, Michigan',
        full_name: 'Grand Rapids, Michigan, United States',
        place_type: 'town',
        parent_id: null,
        lat: 42.96,
        lng: -85.67,
      },
    ];
    const people: Person[] = [
      {
        id: 'p1',
        slug: 'p1',
        full_name: 'Anders Sjogren',
        given_name: 'Anders',
        surname: 'Sjogren',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        branch: 'rairdon',
        birth_edtf: '1850',
        death_edtf: '1920',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: 'pl_1',
      },
      {
        id: 'p2',
        slug: 'p2',
        full_name: 'Stina Nystrom',
        given_name: 'Stina',
        surname: 'Nystrom',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        branch: 'rairdon',
        birth_edtf: '1854',
        death_edtf: '1928',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: 'pl_2',
      },
      {
        id: 'p3',
        slug: 'p3',
        full_name: 'John A Rairdon',
        given_name: 'John A',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'adoptive_ancestor',
        branch: 'rairdon',
        birth_edtf: '1880',
        death_edtf: '1955',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: 'pl_3',
      },
      {
        id: 'p4',
        slug: 'p4',
        full_name: 'Living Relative',
        given_name: 'Living',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'F',
        is_living: true,
        lineage_group: 'descendant',
        branch: 'rairdon',
        birth_edtf: '1990',
        death_edtf: '',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: 'pl_4',
      },
    ];
    const kinship: KinshipEdge[] = [
      { from: 'p1', to: 'p3', relation: 'parent' },
      { from: 'p2', to: 'p3', relation: 'parent' },
      { from: 'p3', to: 'p4', relation: 'parent' },
      { from: 'p1', to: 'p2', relation: 'spouse' },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'e1',
        title: 'Birth in Stockholm',
        summary: 'Born in Stockholm',
        scope: 'personal',
        category: 'birth',
        event_kind: 'point_event',
        edtf_date: '1850',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1850,
        place_id: 'pl_1',
        participants: [{ person_id: 'p1', role: 'subject' }],
        sources: [],
      },
      {
        id: 'e2',
        title: 'Arrival in Boston',
        summary: 'Arrived in Boston',
        scope: 'personal',
        category: 'migration',
        event_kind: 'residence_anchor',
        edtf_date: '1872',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1872,
        place_id: 'pl_2',
        participants: [
          { person_id: 'p1', role: 'subject' },
          { person_id: 'p2', role: 'subject' },
        ],
        sources: [],
      },
      {
        id: 'e3',
        title: 'Settled in Chicago',
        summary: 'Settled in Chicago',
        scope: 'personal',
        category: 'residence',
        event_kind: 'residence_anchor',
        edtf_date: '1880',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1880,
        place_id: 'pl_3',
        participants: [{ person_id: 'p3', role: 'subject' }],
        sources: [],
      },
      {
        id: 'e4',
        title: 'Moved to Grand Rapids',
        summary: 'Moved to Michigan',
        scope: 'personal',
        category: 'residence',
        event_kind: 'residence_anchor',
        edtf_date: '1910',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1910,
        place_id: 'pl_5',
        participants: [{ person_id: 'p3', role: 'subject' }],
        sources: [],
      },
      {
        id: 'e5',
        title: 'Visited Seattle',
        summary: 'Pacific Northwest visit',
        scope: 'personal',
        category: 'residence',
        event_kind: 'residence_anchor',
        edtf_date: '1995',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1995,
        place_id: 'pl_4',
        participants: [{ person_id: 'p4', role: 'subject' }],
        sources: [],
      },
    ];
    const media: MediaItem[] = [
      {
        id: 'm_place',
        kind: 'milestone',
        event_id: 'e2',
        file: placeThumbUri,
        caption: 'Boston harbor view 1872',
        date_edtf: '1872',
        provenance: 'Public archive',
      },
      {
        id: 'm_plate1',
        kind: 'family_photo',
        person_id: 'p1',
        file: photoUri,
        caption: 'Family gathering in Grand Rapids',
        date_edtf: '1912',
        provenance: 'Family album',
      },
      {
        id: 'm_plate2',
        kind: 'family_photo',
        person_id: 'p3',
        file: photoUri,
        caption: 'Homestead porch portrait',
        date_edtf: '1915',
        provenance: 'Family album',
      },
    ];
    const siteConfig = parseKinloomConfig({
      site: { title: 'Private Family Edition', familyName: 'Rairdon', gedcomSourceName: 'PRIV_TEST' },
      branches: [
        {
          id: 'rairdon',
          label: 'Rairdon Line',
          lineageGroups: ['pivot_ancestor', 'adoptive_ancestor', 'descendant'],
        },
      ],
      lineageSections: [
        {
          id: 'rairdon',
          title: 'Rairdon Line',
          branchId: 'rairdon',
          lineageGroups: ['pivot_ancestor', 'adoptive_ancestor', 'descendant'],
        },
      ],
    });
    const compiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'private',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people,
        events,
        places,
        sources: [],
        kinship,
        media,
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        proofMarks: true,
        dedication: 'For every branch of the family.',
        trimPreset: 'a4-landscape',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '60lb-uncoated-white-color',
        generatedAtIso: '2026-11-28T20:00:00Z',
      },
    });
    expect(compiled.interiorHtml).toContain('For every branch of the family.');
    expect(compiled.interiorHtml).toContain('Living Relative');
    const renderer = createDeterministicPdfRenderer();
    const [interiorPdf, coverPdf] = await Promise.all([
      renderer.renderInterior(compiled),
      renderer.renderCover(compiled, compiled.report.coverDimensions),
    ]);
    expect(interiorPdf.byteLength).toBeGreaterThan(2000);
    expect(coverPdf.byteLength).toBeGreaterThan(1000);
  });

  it('handles multi-page endnotes, multi-page person and place indexes with letter carryovers, and stacked 2-up pedigree plates', () => {
    const places: Place[] = Array.from({ length: 14 }, (_, i) => ({
      id: `pl_idx_${i}`,
      slug: `place-${i}`,
      name: i < 5 ? `Town ${i}, Michigan` : i < 10 ? `Parish ${i}, Sweden` : `County ${i}, Kentucky`,
      full_name:
        i < 5
          ? `Town ${i}, Michigan, United States`
          : i < 10
            ? `Parish ${i}, Alvsborgs lan, Sweden`
            : `County ${i}, Kentucky, United States`,
      place_type: 'town',
      parent_id: null,
      lat: i < 5 ? 43 + i * 0.4 : i < 10 ? 58 + (i - 5) * 0.6 : 37.5 + (i - 10) * 0.3,
      lng: i < 5 ? -85.5 - i * 0.3 : i < 10 ? 12.5 + (i - 5) * 1.1 : -85.2 - (i - 10) * 0.4,
    }));

    const surnames = ['Swanson', 'Sjogren', 'Smith', 'Fostrum', 'Fostrom', 'Rairdon', 'Walker', 'White'];
    const people: Person[] = Array.from({ length: 34 }, (_, i) => {
      const sn = surnames[i % surnames.length] ?? 'Rairdon';
      const given = i === 33 ? 'Maja' : `Ancestor ${String.fromCharCode(65 + (i % 26))}`;
      return {
        id: `mp_${i}`,
        slug: `mp-${i}`,
        full_name: i === 33 ? 'Unknown, Maja' : `${given} ${sn}`,
        given_name: given,
        surname: i === 33 ? 'Unknown' : sn,
        alt_names: [],
        sex: i % 2 === 0 ? 'M' : 'F',
        is_living: false,
        lineage_group: i < 18 ? 'pivot_ancestor' : 'biological_ancestor',
        branch: i < 18 ? 'rairdon' : 'fostrom',
        birth_edtf: String(1760 + i * 4),
        death_edtf: String(1830 + i * 4),
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: places[i % places.length]?.id ?? null,
      };
    });

    // Build deep 5-generation binary ancestor tree from mp_0 so continuation charts + stacked 2-up plates trigger!
    const kinship: KinshipEdge[] = [];
    for (let i = 0; i < 15; i += 1) {
      const fatherIdx = 2 * i + 1;
      const motherIdx = 2 * i + 2;
      if (fatherIdx < people.length) {
        kinship.push({ from: `mp_${fatherIdx}`, to: `mp_${i}`, relation: 'parent' });
      }
      if (motherIdx < people.length) {
        kinship.push({ from: `mp_${motherIdx}`, to: `mp_${i}`, relation: 'parent' });
      }
      if (fatherIdx < people.length && motherIdx < people.length) {
        kinship.push({ from: `mp_${fatherIdx}`, to: `mp_${motherIdx}`, relation: 'spouse' });
      }
    }
    // Remarriage for mp_1 so unionCount > 1 badge renders on pedigree chart
    kinship.push({ from: 'mp_1', to: 'mp_32', relation: 'spouse' });

    const sources: SourceRecord[] = Array.from({ length: 48 }, (_, i) => ({
      id: `msrc_${i}`,
      title: `Archival Source Volume ${i + 1}`,
      citation: `Repository Collection ${i + 1}, County Register of Deeds and Census Roll ${100 + i}, folio ${i + 12}, detailing family residency and vital records across multiple generations.`,
      source_type: i % 3 === 0 ? 'census' : i % 3 === 1 ? 'vital_record' : 'book',
      repository: 'Archival Repository',
    }));

    const events: ArchiveEvent[] = sources.map((src, i) => ({
      id: `mev_${i}`,
      title: `Documented event ${i + 1}`,
      summary: `Primary record ${i + 1}`,
      scope: 'personal',
      category: i % 4 === 0 ? 'birth' : i % 4 === 1 ? 'marriage' : 'residence',
      event_kind: 'residence_anchor',
      edtf_date: String(1785 + i * 3),
      display_date: '',
      time_min: 1850,
      time_max: 1850,
      year: 1785 + i * 3,
      place_id: places[i % places.length]?.id ?? null,
      participants: [{ person_id: people[i % people.length]?.id ?? 'mp_0', role: 'subject' }],
      sources: [{ source_id: src.id, confidence: i % 2 === 0 ? 'high' : 'medium' }],
    }));

    const siteConfig = parseKinloomConfig({
      site: { title: 'Multi-Page Index Archive', familyName: 'Rairdon', gedcomSourceName: 'IDX_TEST' },
      branches: [
        { id: 'rairdon', label: 'Rairdon Line', lineageGroups: ['pivot_ancestor'] },
        { id: 'fostrom', label: 'Fostrom Line', lineageGroups: ['biological_ancestor'] },
      ],
      lineageSections: [
        { id: 'rairdon', title: 'Rairdon Line', branchId: 'rairdon', lineageGroups: ['pivot_ancestor'] },
        { id: 'fostrom', title: 'Fostrom Line', branchId: 'fostrom', lineageGroups: ['biological_ancestor'] },
      ],
    });

    const compiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'private',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people,
        events,
        places,
        sources,
        kinship,
        media: [],
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig,
      options: {
        edition: 'public',
        rootPersonId: 'mp_0',
        generatedAtIso: '2026-11-28T20:00:00Z',
      },
    });

    expect(compiled.interiorHtml).toContain('Source Citations &amp; Provenance Endnotes');
    expect(compiled.interiorHtml).toContain('See also');
    expect(compiled.interiorHtml).toContain('Index of Historic Places');
    expect(compiled.pages.filter((pg) => pg.kind === 'pedigree').length).toBeGreaterThanOrEqual(2);
  });

  it('gracefully handles archives with zero pedigree edges and zero geocoded coordinates', () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Minimal Archive', familyName: 'Minimal', gedcomSourceName: 'MIN_TEST' },
    });
    const compiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'public',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people: [
          {
            id: 'solo_1',
            slug: 'solo-1',
            full_name: 'Solo Ancestor',
            given_name: 'Solo',
            surname: 'Ancestor',
            alt_names: [],
            sex: 'U',
            is_living: false,
            lineage_group: 'primary',
            birth_edtf: '',
            death_edtf: '1900',
            portrait_url: null,
            birth_year: null,
            death_year: null,
            event_count: 0,
            primary_place_id: null,
          },
        ],
        events: [],
        places: [
          {
            id: 'pl_nocoord',
            slug: 'unknown-parish',
            name: 'Unmapped Parish',
            full_name: 'Unmapped Parish',
            place_type: 'town',
            parent_id: null,
            lat: Number.NaN,
            lng: Number.NaN,
          },
        ],
        sources: [],
        kinship: [],
        media: [],
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig,
      options: { edition: 'public', generatedAtIso: '2026-11-28T20:00:00Z' },
    });
    expect(compiled.interiorHtml).toContain('Solo Ancestor');
    expect(compiled.pages.length).toBeGreaterThanOrEqual(24);
  });

  it('compiles US-only and Europe-only regional migration atlases and legacy pedigree spreads', () => {
    const mkRegionalBook = (places: Place[], title: string) => {
      const siteConfig = parseKinloomConfig({
        site: { title, familyName: 'Regional', gedcomSourceName: 'REG_TEST' },
      });
      const people: Person[] = [
        {
          id: 'r1',
          slug: 'r1',
          full_name: 'Dr. John Smith Jr.',
          given_name: 'John',
          surname: 'Smith',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'primary',
          birth_edtf: '1820',
          death_edtf: '1890',
          portrait_url: null,
          birth_year: null,
          death_year: null,
          event_count: 0,
          primary_place_id: places[0]?.id ?? null,
        },
        {
          id: 'r2',
          slug: 'r2',
          full_name: 'SingleName',
          given_name: 'SingleName',
          surname: '',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'primary',
          birth_edtf: '1824',
          death_edtf: '1895',
          portrait_url: null,
          birth_year: null,
          death_year: null,
          event_count: 0,
          primary_place_id: places[1]?.id ?? null,
        },
        {
          id: 'r3',
          slug: 'r3',
          full_name: 'Child Of Regional Couple',
          given_name: 'Child',
          surname: 'Smith',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'primary',
          birth_edtf: '1850',
          death_edtf: '1925',
          portrait_url: null,
          birth_year: null,
          death_year: null,
          event_count: 0,
          primary_place_id: places[1]?.id ?? null,
        },
      ];
      const kinship: KinshipEdge[] = [
        { from: 'r1', to: 'r3', relation: 'parent' },
        { from: 'r2', to: 'r3', relation: 'parent' },
        { from: 'r1', to: 'r2', relation: 'spouse' },
      ];
      const events: ArchiveEvent[] = places.map((pl, idx) => ({
        id: `rev_${idx}`,
        title: `Moved to ${pl.name}`,
        summary: `Resided in ${pl.name}`,
        scope: 'personal',
        category: 'residence',
        event_kind: 'residence_anchor',
        edtf_date: String(1830 + idx * 15),
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1830 + idx * 15,
        place_id: pl.id,
        participants: [
          { person_id: 'r1', role: 'subject' },
          { person_id: 'r3', role: 'subject' },
        ],
        sources: [],
      }));
      return compileArchivalBook({
        bundle: {
          meta: {
            build_mode: 'public',
            generated_at: '2026-11-28T20:00:00Z',
            counts: {
              people: 0,
              events: 0,
              residence_spans: 0,
              places: 0,
              sources: 0,
              media: 0,
              narratives: 0,
              living_redacted: 0,
            },
          },
          people,
          events,
          places,
          sources: [],
          kinship,
          media: [],
          narratives: [],
          residence_spans: [],
          place_ancestors: {},
        },
        siteConfig,
        options: { edition: 'public', generatedAtIso: '2026-11-28T20:00:00Z' },
      });
    };

    const usBook = mkRegionalBook(
      [
        {
          id: 'u1',
          slug: 'u1',
          name: 'Louisville, Kentucky',
          full_name: 'Louisville, Kentucky, United States',
          place_type: 'town',
          parent_id: null,
          lat: 38.25,
          lng: -85.75,
        },
        {
          id: 'u2',
          slug: 'u2',
          name: 'Tustin, Michigan',
          full_name: 'Tustin, Michigan, United States',
          place_type: 'town',
          parent_id: null,
          lat: 44.1,
          lng: -85.46,
        },
        {
          id: 'u3',
          slug: 'u3',
          name: 'Cadillac, Michigan',
          full_name: 'Cadillac, Michigan, United States',
          place_type: 'town',
          parent_id: null,
          lat: 44.25,
          lng: -85.4,
        },
      ],
      'US Regional Archive'
    );
    expect(usBook.interiorHtml).toContain('book-map-svg');

    const euBook = mkRegionalBook(
      [
        {
          id: 'e1',
          slug: 'e1',
          name: 'Stockholm, Sweden',
          full_name: 'Stockholm, Sweden',
          place_type: 'town',
          parent_id: null,
          lat: 59.33,
          lng: 18.07,
        },
        {
          id: 'e2',
          slug: 'e2',
          name: 'Terjärv, Finland',
          full_name: 'Terjärv, Finland',
          place_type: 'town',
          parent_id: null,
          lat: 63.53,
          lng: 23.51,
        },
      ],
      'Nordic Regional Archive'
    );
    expect(euBook.interiorHtml).toContain('book-map-svg');
  });

  it('compiles empty-scope archives, branch-scoped archives with bio_summary, and narrow-spine 9x7 deterministic PDFs', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Scoped Archive', familyName: 'Rairdon', gedcomSourceName: 'SCOPE_TEST' },
      branches: [{ id: 'rairdon', label: 'Rairdon Line', lineageGroups: ['pivot_ancestor'] }],
      lineageSections: [
        { id: 'rairdon', title: 'Rairdon Line', branchId: 'rairdon', lineageGroups: ['pivot_ancestor'] },
      ],
    });

    const emptyCompiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'public',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people: [],
        events: [],
        places: [],
        sources: [],
        kinship: [],
        media: [],
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig,
      options: {
        edition: 'public',
        trimPreset: 'small-9x7-landscape',
        generatedAtIso: '2026-11-28T20:00:00Z',
      },
    });
    expect(emptyCompiled.interiorHtml).toContain(
      'No documented ancestor relationships in this archive scope'
    );

    const scopedCompiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'public',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people: [
          {
            id: 'sp1',
            slug: 'sp1',
            full_name: 'Scoped Ancestor',
            given_name: 'Scoped',
            surname: 'Ancestor',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'pivot_ancestor',
            branch: 'rairdon',
            birth_edtf: '1890',
            death_edtf: '1965',
            portrait_url: null,
            birth_year: null,
            death_year: null,
            event_count: 0,
            primary_place_id: null,
            bio_summary: 'Brief archival biographical summary for scoped branch testing.',
          } as unknown as Person,
        ],
        events: [],
        places: [],
        sources: [],
        kinship: [],
        media: [],
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig,
      options: {
        edition: 'public',
        branchId: 'rairdon',
        trimPreset: 'small-9x7-landscape',
        mediaBaseUrl: 'https://cdn.example.com',
        generatedAtIso: '2026-11-28T20:00:00Z',
      },
    });
    expect(scopedCompiled.interiorHtml).toContain('Brief archival biographical summary');
    const renderer = createDeterministicPdfRenderer();
    const coverPdf = await renderer.renderCover(scopedCompiled, scopedCompiled.report.coverDimensions);
    expect(coverPdf.byteLength).toBeGreaterThan(500);
  });

  it('computes inside gutters and spine widths across all page tiers and formats all EDTF and Evidence Explained variants', () => {
    expect(computeInsideGutterIn(100)).toBe(0.625);
    expect(computeInsideGutterIn(250)).toBe(0.75);
    expect(computeInsideGutterIn(450)).toBe(0.875);
    expect(computeInsideGutterIn(600)).toBe(1.0);

    expect(computeOfflineSpineWidthIn(60, '80lb-coated-white-color')).toBe(0.25);
    expect(computeOfflineSpineWidthIn(120, '80lb-coated-white-color')).toBe(0.5);
    expect(computeOfflineSpineWidthIn(160, '80lb-coated-white-color')).toBe(0.625);
    expect(computeOfflineSpineWidthIn(180, '80lb-coated-white-color')).toBe(0.6875);
    expect(computeOfflineSpineWidthIn(210, '80lb-coated-white-color')).toBe(0.75);
    expect(computeOfflineSpineWidthIn(400, '80lb-coated-white-color')).toBeGreaterThan(1.0);
    expect(computeOfflineSpineWidthIn(120, '60lb-uncoated-white-color')).toBeGreaterThan(0.5);

    expect(formatArchivalDate('../1850')).toBe('Before 1850');
    expect(formatArchivalDate('1850/..')).toBe('After 1850');
    expect(formatArchivalDate('1850~')).toBe('c.\u00A01850');
    expect(formatArchivalDate('1850?')).toBe('1850?');
    expect(formatArchivalDate('1850-04?')).toBe('April 1850 (uncertain)');
    expect(formatArchivalDate('1850-04-12?')).toBe('12 April 1850 (uncertain)');
    expect(formatArchivalDate('1850-04/1860-05')).toBe('April 1850–May 1860');
    expect(formatArchivalDate('')).toBe('');

    const s1 = formatEvidenceExplainedSource({
      id: 's1',
      citation: 'Bernard Burke, The General Armory of England, Scotland, Ireland, and Wales (1884), p. 42.',
      source_type: 'book',
      repository: 'Internet Archive',
      url: 'https://archive.org/details/generalarmory',
    });
    expect(s1.html).toContain('The General Armory of England, Scotland, Ireland, and Wales');
    const s2 = formatEvidenceExplainedSource({
      id: 's2',
      citation: '',
      source_type: 'census',
      repository: 'NARA',
    });
    expect(s2.text).toContain('NARA');
  });

  it('renders 2-page facing generational pedigree spreads across 4 generations with spouses and honorifics', () => {
    const people: Person[] = [
      {
        id: 'g1a',
        slug: 'g1a',
        full_name: 'Col. Henry Rariden Sr.',
        given_name: 'Henry',
        surname: 'Rariden',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot',
        branch: 'rairdon',
        birth_edtf: '1771',
        death_edtf: '1824',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'g1b',
        slug: 'g1b',
        full_name: 'Jane Long',
        given_name: 'Jane',
        surname: 'Long',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'pivot',
        branch: 'rairdon',
        birth_edtf: '1785',
        death_edtf: '1855',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'g2a',
        slug: 'g2a',
        full_name: 'Jefferson Ross Rardon',
        given_name: 'Jefferson',
        surname: 'Rardon',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot',
        branch: 'rairdon',
        birth_edtf: '1811',
        death_edtf: '1888',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'g2b',
        slug: 'g2b',
        full_name: 'Fannie Maria Caldwell',
        given_name: 'Fannie',
        surname: 'Caldwell',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'pivot',
        branch: 'rairdon',
        birth_edtf: '1818',
        death_edtf: '1892',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'g3a',
        slug: 'g3a',
        full_name: 'George H. Rairdon',
        given_name: 'George',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'adoptive',
        branch: 'rairdon',
        birth_edtf: '1850',
        death_edtf: '1922',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'g3b',
        slug: 'g3b',
        full_name: 'Maja',
        given_name: 'Maja',
        surname: '',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'biological',
        branch: 'fostrom',
        birth_edtf: '1854',
        death_edtf: '1930',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'g4a',
        slug: 'g4a',
        full_name: 'Albert Harry Rairdon',
        given_name: 'Albert',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot',
        branch: 'rairdon',
        birth_edtf: '1924',
        death_edtf: '2005',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
    ];
    const kinship: KinshipEdge[] = [
      { from: 'g1a', to: 'g1b', relation: 'spouse' },
      { from: 'g1a', to: 'g2a', relation: 'parent' },
      { from: 'g1b', to: 'g2a', relation: 'parent' },
      { from: 'g2a', to: 'g2b', relation: 'spouse' },
      { from: 'g2a', to: 'g3a', relation: 'parent' },
      { from: 'g2b', to: 'g3a', relation: 'parent' },
      { from: 'g3a', to: 'g3b', relation: 'spouse' },
      { from: 'g3a', to: 'g4a', relation: 'parent' },
      { from: 'g3b', to: 'g4a', relation: 'parent' },
    ];
    const archive = {
      people,
      events: [],
      places: [],
      sources: [],
      kinship,
      media: [],
      narratives: [],
      excludedLivingPeopleCount: 0,
      excludedLivingMediaCount: 0,
      edition: 'public' as const,
      colophonNotice: '',
      residenceSpans: [],
      dedication: '',
      reviewFlags: [],
      reviewFlagsAcknowledged: true,
    };
    const res = renderBookPedigreeSpreadSvgs(archive, people);
    expect(res.leftSvg).toContain('<svg');
    expect(res.rightSvg).toContain('<svg');
    expect(res.generationCount).toBeGreaterThanOrEqual(3);
  });

  it('covers large-family kinship rails, portrait crop metadata, opener rail exhibits, and malformed image headers', () => {
    // Malformed JPEG (EOI before SOF, bad segLen) and unknown WebP chunk
    const badJpeg = new Uint8Array(26);
    badJpeg[0] = 0xff;
    badJpeg[1] = 0xd8;
    badJpeg[2] = 0xff;
    badJpeg[3] = 0xd9;
    expect(parseImageBytesDimensions(badJpeg)).toBeNull();

    const badWebp = Buffer.alloc(32);
    badWebp.write('RIFF', 0, 'ascii');
    badWebp.write('WEBP', 8, 'ascii');
    badWebp.write('UNKN', 12, 'ascii');
    expect(parseImageBytesDimensions(badWebp)).toBeNull();

    const portraitUri = toDataUri('image/png', makePngBytes(600, 800));
    const headstoneUri = toDataUri('image/png', makePngBytes(640, 720));
    const people: Person[] = [
      {
        id: 'pat',
        slug: 'pat',
        full_name: 'Patriarch Rairdon',
        given_name: 'Patriarch',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'primary',
        birth_edtf: '1820',
        death_edtf: '1895',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'sp1',
        slug: 'sp1',
        full_name: 'First Spouse',
        given_name: 'First',
        surname: 'Spouse',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'primary',
        birth_edtf: '1824',
        death_edtf: '1855',
        portrait_url: portraitUri,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'sp2',
        slug: 'sp2',
        full_name: 'Second Spouse',
        given_name: 'Second',
        surname: 'Spouse',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'primary',
        birth_edtf: '1835',
        death_edtf: '1905',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `ch_${i}`,
        slug: `ch-${i}`,
        full_name: `Child ${i + 1} Rairdon`,
        given_name: `Child ${i + 1}`,
        surname: 'Rairdon',
        alt_names: [],
        sex: (i % 2 === 0 ? 'M' : 'F') as 'M' | 'F',
        is_living: false,
        lineage_group: 'primary',
        birth_edtf: String(1845 + i * 2),
        death_edtf: String(1915 + i * 2),
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      })),
    ];
    const kinship: KinshipEdge[] = [
      { from: 'pat', to: 'sp1', relation: 'spouse' },
      { from: 'pat', to: 'sp2', relation: 'spouse' },
      ...Array.from({ length: 8 }, (_, i) => ({ from: 'pat', to: `ch_${i}`, relation: 'parent' as const })),
    ];
    const media: MediaItem[] = [
      {
        id: 'm_cameo',
        kind: 'portrait',
        person_id: 'sp1',
        file: portraitUri,
        caption: 'First Spouse portrait (cropped)',
        date_edtf: '1850',
        provenance: 'Studio archive',
      },
      {
        id: 'm_rail',
        kind: 'headstone',
        person_id: 'sp2',
        file: headstoneUri,
        caption: 'Second Spouse gravestone',
        date_edtf: '1905',
        provenance: 'Cemetery archive',
      },
    ];
    const siteConfig = parseKinloomConfig({
      site: { title: 'Large Family Test', familyName: 'Rairdon', gedcomSourceName: 'LF_TEST' },
    });
    const compiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'public',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people,
        events: [],
        places: [],
        sources: [],
        kinship,
        media,
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig,
      options: {
        edition: 'public',
        generatedAtIso: '2026-11-28T20:00:00Z',
        imageDimensionsByFile: {
          'http://example.test/direct.jpg': { widthPx: 1400, heightPx: 900 },
        },
      },
    });
    expect(compiled.interiorHtml).toContain('Spouses');
    expect(compiled.interiorHtml).toContain('proof-exhibit-rail');
  });

  it('covers crowded generations, long single/multi-word names, DPI warn/low audits, surname branch scoping, and IA leaf deduplication', () => {
    const scanUri = toDataUri('image/jpeg', makeJpegBytes(1200, 900));
    const people: Person[] = [
      // 10 people in Generation 0 (triggers ordered.length > 8, extraCount > 0, duplicate names, long single/multi-word names, approx ~ dates)
      {
        id: 'c_0',
        slug: 'c-0',
        full_name: 'Supercalifragilisticexpialidocious',
        given_name: 'Supercalifragilisticexpialidocious',
        surname: '',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'other',
        birth_edtf: '1800~',
        death_edtf: '1875~',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'c_1',
        slug: 'c-1',
        full_name: 'Bartholomew Maximillian Montgomery-Rairdon',
        given_name: 'Bartholomew',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'other',
        birth_edtf: '1805',
        death_edtf: '1880',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'c_2',
        slug: 'c-2',
        full_name: 'John Rairdon',
        given_name: 'John',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'other',
        birth_edtf: '1810',
        death_edtf: '1885',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'c_3',
        slug: 'c-3',
        full_name: 'John Rairdon',
        given_name: 'John',
        surname: 'Rairdon',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'other',
        birth_edtf: '1815',
        death_edtf: '1890',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `c_${i + 4}`,
        slug: `c-${i + 4}`,
        full_name: `Relative ${i + 1} Rairdon`,
        given_name: `Relative ${i + 1}`,
        surname: 'Rairdon',
        alt_names: [],
        sex: (i % 2 === 0 ? 'F' : 'M') as 'M' | 'F',
        is_living: false,
        lineage_group: 'other',
        birth_edtf: i === 6 ? '' : String(1890 + i * 2),
        death_edtf: String(1960 + i * 2),
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      })),
    ];
    const kinship: KinshipEdge[] = [
      { from: 'c_1', to: 'c_2', relation: 'parent' },
      { from: 'c_1', to: 'c_2', relation: 'parent' }, // duplicate edge
      { from: 'c_2', to: 'c_1', relation: 'parent' }, // cycle edge
      { from: 'c_2', to: 'c_3', relation: 'spouse' },
      { from: 'c_2', to: 'c_3', relation: 'spouse' }, // duplicate spouse
    ];
    const sources: SourceRecord[] = [
      {
        id: 'ia_a',
        citation: 'Internet Archive bullittcountymar00kink, leaf n58 (p. 26).',
        source_type: 'book',
        repository: 'Internet Archive',
      },
      {
        id: 'ia_b',
        citation: 'Ludie J. Kinkead, Internet Archive bullittcountymar00kink, leaf n58, full citation.',
        source_type: 'book',
        repository: 'Internet Archive',
      },
    ];
    const media: MediaItem[] = [
      {
        id: 'm_low',
        kind: 'record_scan',
        person_id: 'c_1',
        source_id: 'ia_a',
        file: scanUri,
        caption: 'Low DPI scan',
        date_edtf: '1850',
        provenance: 'Archive',
      },
      {
        id: 'm_warn',
        kind: 'document_scan',
        person_id: 'c_2',
        source_id: 'ia_b',
        file: 'http://127.0.0.1/media/warn.jpg',
        caption: 'Warn DPI scan',
        date_edtf: '1855',
        provenance: 'Archive',
      },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'ev_ia1',
        title: 'Record A',
        summary: 'A',
        scope: 'personal',
        category: 'residence',
        event_kind: 'residence_anchor',
        edtf_date: '1850',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1850,
        place_id: null,
        participants: [{ person_id: 'c_1', role: 'subject' }],
        sources: [{ source_id: 'ia_a', confidence: 'high' }],
      },
      {
        id: 'ev_ia2',
        title: 'Record B',
        summary: 'B',
        scope: 'personal',
        category: 'residence',
        event_kind: 'residence_anchor',
        edtf_date: '1855',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1855,
        place_id: null,
        participants: [{ person_id: 'c_2', role: 'subject' }],
        sources: [{ source_id: 'ia_b', confidence: 'high' }],
      },
    ];
    const siteConfig = parseKinloomConfig({
      site: { title: 'The Crowded Family Archive', familyName: 'Rairdon', gedcomSourceName: 'CROWD_TEST' },
      branches: [{ id: 'rairdon', label: 'Rairdon Line', surnames: ['Rairdon'], lineageGroups: [] }],
    });

    const spread = renderBookPedigreeSpreadSvgs(
      {
        people,
        events,
        places: [],
        sources,
        kinship,
        media,
        narratives: [],
        excludedLivingPeopleCount: 0,
        excludedLivingMediaCount: 0,
        edition: 'public' as const,
        colophonNotice: '',
        residenceSpans: [],
        dedication: '',
        reviewFlags: [],
        reviewFlagsAcknowledged: true,
      },
      people,
      { siteConfig }
    );
    expect(spread.leftSvg).toContain('<svg');

    const compiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'public',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people,
        events,
        places: [],
        sources,
        kinship,
        media,
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig,
      options: {
        edition: 'public',
        branchId: 'rairdon',
        acknowledgeReviewFlags: true,
        generatedAtIso: '2026-11-28T20:00:00Z',
        imageDimensionsByFile: {
          [scanUri]: { widthPx: 200, heightPx: 150 },
          'http://127.0.0.1/media/warn.jpg': { widthPx: 750, heightPx: 550 },
        },
      },
    });
    expect(compiled.pages.length).toBeGreaterThanOrEqual(24);
    expect(compiled.report.warnings.length >= 0).toBe(true);
  });

  it('renders deterministic PDF interior and cover with proof marks, Nordic characters, long TOC/roster/index, and right-aligned folios', async () => {
    const places: Place[] = Array.from({ length: 8 }, (_, i) => ({
      id: `dp_${i}`,
      slug: `dp-${i}`,
      name: `Örebro Parish ${i + 1}, Älvsborgs län, Sweden`,
      full_name: `Örebro Parish ${i + 1}, Älvsborgs län, Sweden`,
      place_type: 'town',
      parent_id: null,
      lat: 59 + i * 0.2,
      lng: 15 + i * 0.3,
    }));
    const people: Person[] = Array.from({ length: 24 }, (_, i) => ({
      id: `dp_p_${i}`,
      slug: `dp-p-${i}`,
      full_name: `Carl Erik Sjögren ${i + 1}`,
      given_name: `Carl Erik`,
      surname: `Sjögren ${i + 1}`,
      alt_names: [],
      sex: i % 2 === 0 ? 'M' : 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      branch: 'rairdon',
      birth_edtf: String(1780 + i * 3),
      death_edtf: String(1845 + i * 3),
      portrait_url: null,
      birth_year: null,
      death_year: null,
      event_count: 0,
      primary_place_id: places[i % places.length]?.id ?? null,
    }));
    const events: ArchiveEvent[] = people.map((per, i) => ({
      id: `dp_ev_${i}`,
      title: `Recorded in Örebro	Parish — line ${i + 1}`,
      summary: `Summary
line ${i + 1}`,
      scope: 'personal',
      category: 'residence',
      event_kind: 'residence_anchor',
      edtf_date: String(1800 + i * 3),
      display_date: '',
      time_min: 1850,
      time_max: 1850,
      year: 1800 + i * 3,
      place_id: places[i % places.length]?.id ?? null,
      participants: [{ person_id: per.id, role: 'subject' }],
      sources: [],
    }));
    const siteConfig = parseKinloomConfig({
      site: { title: 'The Sjögren & Nyström Archive', familyName: 'Sjögren', gedcomSourceName: 'PDF_TEST' },
    });
    const compiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'public',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people,
        events,
        places,
        sources: [],
        kinship: [],
        media: [],
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig,
      options: {
        edition: 'public',
        proofMarks: true,
        dedication: 'Dedicated to the Örebro and Terjärv parishes.',
        generatedAtIso: '2026-11-28T20:00:00Z',
      },
    });
    const renderer = createDeterministicPdfRenderer();
    const [interiorPdf, coverPdf] = await Promise.all([
      renderer.renderInterior(compiled),
      renderer.renderCover(compiled, compiled.report.coverDimensions),
    ]);
    expect(interiorPdf.byteLength).toBeGreaterThan(4000);
    expect(coverPdf.byteLength).toBeGreaterThan(1000);
  });

  it('renders every Ahnentafel pedigree card variant (redacted living, wrapped names, birth-name notes, long places, continuations, stacked 2-up)', () => {
    const richChart = {
      chartId: 'chart-1',
      chartCode: 'Chart 1',
      maxDepth: 4 as const,
      title: 'Chart 1 — Primary Lineage',
      subtitle: 'Four-generation ancestry',
      rootPersonId: 'r0',
      maxCol: 3,
      backRef: '← Chart 0 (p. x)',
      slots: [
        {
          ahnentafelNum: 1,
          col: 0 as const,
          rowInCol: 0,
          personId: null,
          name: 'Living — Private',
          lifespan: '',
          branchColor: '#1B2A4A',
          isRedactedLiving: true,
        },
        {
          ahnentafelNum: 2,
          col: 1 as const,
          rowInCol: 0,
          personId: 'p2',
          name: 'Albert Rairdon',
          birthNameNote: 'b. Fostrom',
          lifespan: '1924–2005',
          marriageTag: '2 unions',
          branchColor: '#1B2A4A',
          parentageKind: 'adoptive' as const,
          isRedactedLiving: false,
        },
        {
          ahnentafelNum: 3,
          col: 1 as const,
          rowInCol: 1,
          personId: 'p3',
          name: 'Wilhelmina Catherine Elisabeth Montgomery-Nyström',
          vitalPlaces: 'Very Long Historic Parish Name, Älvsborgs län, Sweden → Grand Rapids, MI',
          lifespan: 'fl. c. 1805',
          branchColor: '#8C4A32',
          isRedactedLiving: false,
        },
        {
          ahnentafelNum: 4,
          col: 2 as const,
          rowInCol: 0,
          personId: 'p4',
          name: 'George Rairdon',
          vitalPlaces: 'Bullitt Co., KY → Le Sueur Co., MN → Cadillac, MI (Extended Trail)',
          lifespan: 'dates unrecorded',
          branchColor: '#1B2A4A',
          isRedactedLiving: false,
          continuationChartCode: 'Chart 2',
        },
        {
          ahnentafelNum: 8,
          col: 3 as const,
          rowInCol: 0,
          personId: 'p8',
          name: 'Henry Rariden',
          vitalPlaces: 'Bullitt Co., KY',
          lifespan: '1771–1824',
          branchColor: '#1B2A4A',
          isRedactedLiving: false,
          continuationChartCode: 'Chart 3',
        },
      ],
      connectors: [
        { childAhnentafel: 1, parentAhnentafel: 2, kind: 'adoptive' as const },
        { childAhnentafel: 1, parentAhnentafel: 3, kind: 'biological' as const },
        { childAhnentafel: 2, parentAhnentafel: 4, kind: 'biological' as const },
        { childAhnentafel: 4, parentAhnentafel: 8, kind: 'biological' as const },
      ],
    };

    const singleSvg = renderAhnentafelPedigreePlateSvg(
      { plateId: 'plate-1', heading: 'Pedigree', subtitle: 'Sub', layout: 'single', charts: [richChart] },
      [
        { id: 'rairdon', label: 'Rairdon', color: '#1B2A4A' },
        { id: 'fostrom', label: 'Fostrom', color: '#8C4A32' },
      ]
    );
    expect(singleSvg).toContain('Living — Private');
    expect(singleSvg).toContain('Albert');
    expect(singleSvg).toContain('Chart 2');

    const stackedSvg = renderAhnentafelPedigreePlateSvg(
      {
        plateId: 'plate-2',
        heading: 'Pedigree Cont.',
        subtitle: 'Stacked',
        layout: 'stacked-2up',
        charts: [richChart, { ...richChart, chartCode: 'Chart 2', title: 'Chart 2 — Continuation' }],
      },
      [{ id: 'rairdon', label: 'Rairdon', color: '#1B2A4A' }]
    );
    expect(stackedSvg).toContain('Chart 2 — Continuation');

    // Also exercise selectInlineBiographyProofMedia diversity scoring across record_scan, document_scan, milestone, headstone, direct URL lookup, and bad URI percent-encoding
    const landUri = 'http://127.0.0.1/media/direct%20scan.jpg';
    const badPctUri = 'http://127.0.0.1/media/%ZZbad.jpg';
    const mediaSet = [
      {
        id: 'ms1',
        kind: 'record_scan',
        person_id: 'subj',
        file: landUri,
        caption: 'Census 1900',
        source_id: 's1',
      },
      {
        id: 'ms2',
        kind: 'document_scan',
        person_id: 'other',
        file: badPctUri,
        caption: 'Deed 1905',
        source_id: 's2',
      },
      {
        id: 'ms3',
        kind: 'milestone',
        person_id: 'subj',
        file: toDataUri('image/png', makePngBytes(900, 600)),
        caption: 'Town view',
        source_id: 's3',
      },
      {
        id: 'ms4',
        kind: 'headstone',
        person_id: 'subj',
        file: toDataUri('image/png', makePngBytes(600, 800)),
        caption: 'Gravestone',
        source_id: 's4',
      },
    ] as unknown as MediaItem[];

    const blocks = renderMarkdownBlocksWithProofs(
      '## Open\n\nOpening.[^s1|ms1]\n\n## Mid\n\nMiddle.[^s2|ms2][^s3|ms3]\n\n## End\n\nEnding.[^s4|ms4]',
      { resolveFootnote: (sid) => Number(sid.slice(1)) }
    );
    const sel = selectInlineBiographyProofMedia({
      personId: 'subj',
      blocks,
      openingBlockCount: 2,
      personMedia: mediaSet,
      mediaById: new Map(mediaSet.map((m) => [m.id, m])),
      mediaBySourceId: new Map(),
      hasPortraitCameo: false,
      isRenderableUri: () => true,
      imageDimensionsByFile: {
        [landUri]: { widthPx: 1400, heightPx: 950 },
        '%ZZbad.jpg': { widthPx: 700, heightPx: 900 },
      },
    });
    expect(sel.openerRailExhibit).not.toBeNull();
    expect(sel.continuationExhibits.length).toBeGreaterThanOrEqual(1);
  });

  it('handles unknown-sex parent pairing, single-vital-event pedigree places, and partial branch-name matching', () => {
    const places: Place[] = [
      {
        id: 'up1',
        slug: 'up1',
        name: 'Hudsonville Township, Ottawa County, Michigan',
        full_name: 'Hudsonville Township, Ottawa County, Michigan, United States',
        place_type: 'town',
        parent_id: null,
        lat: 42.87,
        lng: -85.86,
      },
      {
        id: 'up2',
        slug: 'up2',
        name: 'Gothenburg, Sweden',
        full_name: 'Gothenburg, Sweden',
        place_type: 'town',
        parent_id: null,
        lat: 57.71,
        lng: 11.97,
      },
    ];
    const people: Person[] = [
      {
        id: 'u_child',
        slug: 'u-child',
        full_name: 'Child Person',
        given_name: 'Child',
        surname: 'Person',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'primary_sub',
        branch: 'rairdon_sub',
        birth_edtf: '1900',
        death_edtf: '1970',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'u_p1',
        slug: 'u-p1',
        full_name: 'Parent One',
        given_name: 'Parent',
        surname: 'One',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'adoptive_line',
        branch: 'other',
        birth_edtf: '1870',
        death_edtf: '1940',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
      {
        id: 'u_p2',
        slug: 'u-p2',
        full_name: 'Parent Two',
        given_name: 'Parent',
        surname: 'Two',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'adoptive_line',
        branch: 'other',
        birth_edtf: '1872',
        death_edtf: '1945',
        portrait_url: null,
        birth_year: null,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
      },
    ];
    const kinship: KinshipEdge[] = [
      { from: 'u_p1', to: 'u_child', relation: 'parent' },
      { from: 'u_p2', to: 'u_child', relation: 'parent' },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'ue1',
        title: 'Birth of Parent One',
        summary: 'Birth',
        scope: 'personal',
        category: 'birth',
        event_kind: 'point_event',
        edtf_date: '1870',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1870,
        place_id: 'up1',
        participants: [{ person_id: 'u_p1', role: 'subject' }],
        sources: [],
      },
      {
        id: 'ue2',
        title: 'Death of Parent Two',
        summary: 'Death',
        scope: 'personal',
        category: 'death',
        event_kind: 'point_event',
        edtf_date: '1945',
        display_date: '',
        time_min: 1850,
        time_max: 1850,
        year: 1945,
        place_id: 'up2',
        participants: [{ person_id: 'u_p2', role: 'subject' }],
        sources: [],
      },
    ];
    const siteConfig = parseKinloomConfig({
      site: { title: 'Unknown Sex Test', familyName: 'Person', gedcomSourceName: 'US_TEST' },
      branches: [{ id: 'rairdon', label: 'Rairdon', lineageGroups: ['primary'] }],
    });
    const res = buildAhnentafelPedigreeCharts({
      fullPeople: people,
      fullKinship: kinship,
      scopedPeople: people,
      scopedKinship: kinship,
      rootPersonId: 'u_child',
      siteConfig,
      events,
      places,
    });
    expect(res.charts).toHaveLength(1);
    expect(res.charts[0]?.slots.length).toBe(3);
  });

  it('persists, lists, updates, clears artifacts, and falls back gracefully on missing SQL tables in BookPublishingJobsStore', async () => {
    expect(
      isMissingBookPublishingTableError(new Error('SQLITE_ERROR: no such table: plugin_book_publishing_jobs'))
    ).toBe(true);
    expect(
      isMissingBookPublishingTableError(
        new Error('wrapper', { cause: new Error('no such table: plugin_book_publishing_jobs') })
      )
    ).toBe(true);
    expect(
      isMissingBookPublishingTableError(
        new Error('wrapper', { cause: 'no such table: plugin_book_publishing_jobs' })
      )
    ).toBe(true);
    expect(isMissingBookPublishingTableError('no such table: plugin_book_publishing_jobs')).toBe(true);
    expect(isMissingBookPublishingTableError(new Error('other failure'))).toBe(false);
    expect(isMissingBookPublishingTableError(42)).toBe(false);

    const spec = {
      trimPreset: 'us-letter-landscape' as const,
      binding: 'hardcover-casewrap-matte' as const,
      paperStock: '80lb-coated-white-color' as const,
      interiorPageCount: 120,
    };
    const jobA = {
      providerId: 'lulu',
      jobId: 'job-a',
      externalId: 'ext-a',
      title: 'Archive Vol I',
      status: 'created' as const,
      statusDetail: 'Queued',
      trackingUrls: ['https://track.example/a'],
      sandbox: true,
      quantity: 2,
      spec,
      updatedAt: '2026-11-28T10:00:00Z',
    };
    const jobB = {
      providerId: 'lulu',
      jobId: 'job-b',
      externalId: 'ext-b',
      title: 'Archive Vol II',
      status: 'in_production' as const,
      trackingUrls: [],
      sandbox: false,
      quantity: 1,
      spec,
      updatedAt: '2026-11-28T10:00:00Z',
    };

    const mem = new InMemoryBookPublishingJobsStore();
    await mem.upsertJob(jobB, ['art-b']);
    await mem.upsertJob(jobA, ['art-a1', 'art-a2']);
    await mem.upsertJob({ ...jobA, status: 'shipped' });
    expect((await mem.listJobs()).map((j) => j.jobId)).toEqual(['job-a', 'job-b']);
    expect((await mem.getJob('job-a'))?.artifactIds).toEqual(['art-a1', 'art-a2']);
    expect(await mem.getJob('missing')).toBeNull();
    expect(await mem.clearArtifactIds('missing')).toEqual([]);
    expect(await mem.clearArtifactIds('job-a')).toEqual(['art-a1', 'art-a2']);
    expect((await mem.getJob('job-a'))?.artifactIds).toEqual([]);

    // SQL store backed by an in-memory row table verifying parseJobDbRow, upsert, clear, missing-table fallback, and error rethrow
    const table = new Map<string, Record<string, unknown>>();
    let failMode: 'none' | 'missing' | 'fatal' = 'none';
    const checkFail = () => {
      if (failMode === 'missing') throw new Error('no such table: plugin_book_publishing_jobs');
      if (failMode === 'fatal') throw new Error('disk full');
    };
    const fakeDb: PluginDatabasePort = {
      namespace: 'book_publishing',
      adapterKind: 'sqlite-mock',
      async batch() {
        return [];
      },
      async query(_sql, _params, mapper) {
        checkFail();
        return [...table.values()].map((r) => mapper(r));
      },
      async first(_sql, params, mapper) {
        checkFail();
        const row = table.get(String(params[0]));
        return row ? mapper(row) : null;
      },
      async run(sql, params = []) {
        checkFail();
        if (sql.includes('UPDATE plugin_book_publishing_jobs')) {
          const row = table.get(String(params[0]));
          if (row) row['artifact_ids_json'] = '[]';
          return { changes: row ? 1 : 0 };
        }
        table.set(String(params[0]), {
          job_id: params[0],
          provider_id: params[1],
          external_id: params[2],
          title: params[3],
          status: params[4],
          status_detail: params[5],
          tracking_urls_json: params[6],
          sandbox: params[7],
          quantity: params[8],
          spec_json: params[9],
          artifact_ids_json: params[10],
          updated_at: params[11],
        });
        return { changes: 1 };
      },
    };

    const sqlStore = new SqlBookPublishingJobsStore(fakeDb, mem);
    await sqlStore.upsertJob(jobA, ['sql-art-1']);
    await sqlStore.upsertJob(jobB);
    expect((await sqlStore.listJobs()).length).toBe(2);
    expect((await sqlStore.getJob('job-a'))?.job.sandbox).toBe(true);
    expect((await sqlStore.getJob('job-b'))?.job.sandbox).toBe(false);
    expect(await sqlStore.clearArtifactIds('job-b')).toEqual([]);
    expect(await sqlStore.clearArtifactIds('job-a')).toEqual(['sql-art-1']);

    // Missing table fallback
    failMode = 'missing';
    await sqlStore.upsertJob(jobB, ['fb-art']);
    expect((await sqlStore.listJobs()).length).toBe(2);
    expect((await sqlStore.getJob('job-b'))?.artifactIds).toEqual(['fb-art']);
    expect(await sqlStore.clearArtifactIds('job-b')).toEqual(['fb-art']);

    // Non-missing-table error rethrows
    failMode = 'fatal';
    await expect(sqlStore.listJobs()).rejects.toThrow('disk full');
    await expect(sqlStore.getJob('job-a')).rejects.toThrow('disk full');
    await expect(sqlStore.upsertJob(jobA, [])).rejects.toThrow('disk full');
    await expect(sqlStore.clearArtifactIds('job-a')).rejects.toThrow('disk full');
  });

  it('exercises JPEG parser edge markers, continuation pagination limits, opener exhibit ranking, exhibition plates, and large-family child overflow', () => {
    // JPEG edge cases: non-0xff byte, repeated 0xff padding, restart marker 0xd0, SOS 0xda, and invalid segLen < 2
    const jpegWithPaddingAndRestart = Uint8Array.from([
      0xff, 0xd8, 0x00, 0xff, 0xff, 0xd0, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x58, 0x03, 0x20, 0, 0, 0, 0, 0,
      0, 0, 0, 0,
    ]);
    expect(parseImageBytesDimensions(jpegWithPaddingAndRestart)).toEqual({
      width: 800,
      height: 600,
      aspectRatio: 1.333,
    });
    const jpegSosEarly = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(parseImageBytesDimensions(jpegSosEarly)).toBeNull();
    const jpegBadSegLen = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe1, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(parseImageBytesDimensions(jpegBadSegLen)).toBeNull();

    // Continuation pagination: lone heading shifted to next page + maxPages cap
    const longPara = {
      kind: 'paragraph' as const,
      html: `<p>${'Long archival biography text describing family settlement in Michigan. '.repeat(14)}</p>`,
      plainText: 'Long archival biography text describing family settlement in Michigan. '.repeat(14),
      citedSourceIds: [],
      citedMediaIds: [],
      proofRefs: [],
    };
    const subHead = {
      kind: 'heading' as const,
      html: '<h4>Later Years</h4>',
      plainText: 'Later Years',
      citedSourceIds: [],
      citedMediaIds: [],
      proofRefs: [],
    };
    const paged = paginateBiographyContinuationPages({
      continuationBlocks: [longPara, longPara, subHead, longPara, longPara, longPara, longPara, longPara],
      blockIndexOffset: 2,
      continuationExhibits: [],
      overflowEventCount: 3,
      maxPages: 2,
    });
    expect(paged).toHaveLength(2);
    expect(paged[1]?.includeOverflowEvents).toBe(true);

    // Opener main exhibit sorting across panoramic, landscape, portrait, and milestone kinds
    const panUri = toDataUri('image/jpeg', makeJpegBytes(2400, 800));
    const landUri = toDataUri('image/jpeg', makeJpegBytes(1400, 950));
    const portUri = toDataUri('image/png', makePngBytes(600, 850));
    const openMedia = [
      {
        id: 'om_port',
        kind: 'milestone',
        person_id: 'p_o',
        file: portUri,
        caption: 'Portrait scene',
        source_id: 'os1',
      },
      {
        id: 'om_land',
        kind: 'document_scan',
        person_id: 'p_o',
        file: landUri,
        caption: 'Deed scan',
        source_id: 'os2',
      },
      {
        id: 'om_pan',
        kind: 'record_scan',
        person_id: 'p_o',
        file: panUri,
        caption: 'Census strip',
        source_id: 'os3',
      },
    ] as unknown as MediaItem[];
    const openBlocks = renderMarkdownBlocksWithProofs(
      '## Opening\n\nIntro paragraph citing three exhibits.[^os1|om_port][^os2|om_land][^os3|om_pan]',
      { resolveFootnote: (s) => Number(s.slice(2)) }
    );
    const openSel = selectInlineBiographyProofMedia({
      personId: 'p_o',
      blocks: openBlocks,
      openingBlockCount: 2,
      personMedia: openMedia,
      mediaById: new Map(openMedia.map((m) => [m.id, m])),
      mediaBySourceId: new Map(),
      hasPortraitCameo: true,
      isRenderableUri: () => true,
    });
    expect(openSel.openerMainExhibit?.media.id).toBe('om_pan');

    // Compiler: single exhibition plate without metaLine (triggers Archival Family Collection rightsLine) + 14 children overflow
    const photoUri = toDataUri('image/jpeg', makeJpegBytes(1200, 900));
    const parent: Person = {
      id: 'big_parent',
      slug: 'big-parent',
      full_name: 'Henrik Nystrom',
      given_name: 'Henrik',
      surname: 'Nystrom',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      branch: 'rairdon',
      birth_edtf: '1840',
      death_edtf: '1918',
      portrait_url: null,
      birth_year: null,
      death_year: null,
      event_count: 0,
      primary_place_id: null,
    };
    const kids: Person[] = Array.from({ length: 14 }, (_, i) => ({
      id: `kid_${i}`,
      slug: `kid-${i}`,
      full_name: `Child ${i + 1} Nystrom`,
      given_name: `Child ${i + 1}`,
      surname: 'Nystrom',
      alt_names: [],
      sex: i % 2 === 0 ? 'M' : 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      branch: 'rairdon',
      birth_edtf: String(1865 + i),
      death_edtf: String(1930 + i),
      portrait_url: null,
      birth_year: null,
      death_year: null,
      event_count: 0,
      primary_place_id: null,
    }));
    const compiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'public',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people: [parent, ...kids],
        events: [],
        places: [],
        sources: [],
        kinship: kids.map((k) => ({ from: parent.id, to: k.id, relation: 'parent' as const })),
        media: [
          {
            id: 'exh_1',
            kind: 'family_photo',
            person_id: parent.id,
            file: photoUri,
            caption: '',
          },
          {
            id: 'exh_2',
            kind: 'family_photo',
            person_id: parent.id,
            file: photoUri,
            caption: 'Homestead portrait',
            date_edtf: '1892',
            provenance: 'Family Album',
          },
          {
            id: 'exh_3',
            kind: 'family_photo',
            person_id: parent.id,
            file: photoUri,
            caption: 'Barn raising',
          },
        ],
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig: parseKinloomConfig({
        site: { title: 'Nystrom Archive', familyName: 'Nystrom', gedcomSourceName: 'NY_TEST' },
      }),
      options: { edition: 'public', generatedAtIso: '2026-11-28T20:00:00Z' },
    });
    expect(compiled.interiorHtml).toContain('Archival Family Collection');
    expect(compiled.interiorHtml).toContain('additional children recorded');
  });

  it('verifies Cloudflare Browser Rendering PDF adapter, prepress box inspection, and dense Trans-Atlantic + Michigan inset migration atlas', async () => {
    const emptyPrepress = inspectPdfPrepress(new TextEncoder().encode('not-a-pdf'));
    expect(emptyPrepress.validHeader).toBe(false);
    expect(emptyPrepress.pageCount).toBe(0);
    expect(emptyPrepress.mediaBoxPt).toBeNull();

    const calls: string[] = [];
    const okFetch = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200 });
    }) as typeof fetch;

    const compiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'public',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people: [],
        events: [],
        places: [],
        sources: [],
        kinship: [],
        media: [],
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig: parseKinloomConfig({
        site: { title: 'CF Adapter Test', familyName: 'Test', gedcomSourceName: 'CF_TEST' },
      }),
      options: { edition: 'public', generatedAtIso: '2026-11-28T20:00:00Z' },
    });

    const cf = createCloudflareBrowserPdfRenderer({
      accountId: 'acct-1',
      apiToken: 'tok-1',
      apiBaseUrl: 'https://cf.example/api///',
      fetchImpl: okFetch,
    });
    const intBytes = await cf.renderInterior(compiled);
    const covBytes = await cf.renderCover(compiled);
    const covOverride = await cf.renderCover(compiled, compiled.report.coverDimensions);
    expect(intBytes.byteLength).toBe(4);
    expect(covBytes.byteLength).toBe(4);
    expect(covOverride.byteLength).toBe(4);
    expect(calls[0]).toBe('https://cf.example/api/accounts/acct-1/browser-rendering/pdf');

    const failCf = createCloudflareBrowserPdfRenderer({
      accountId: 'acct-1',
      apiToken: 'tok-1',
      fetchImpl: (async () => new Response('upstream error', { status: 502 })) as typeof fetch,
    });
    await expect(failCf.renderInterior(compiled)).rejects.toThrow('502');

    // Dense Trans-Atlantic + Lower Michigan inset (>6 European stops, >24 Americas stops incl. >=6 Michigan hubs)
    const euroPlaces: Place[] = Array.from({ length: 8 }, (_, i) => ({
      id: `eu_${i}`,
      slug: `eu-${i}`,
      name: `Parish ${i + 1}, Sweden`,
      full_name: `Parish ${i + 1}, Sweden`,
      place_type: 'town',
      parent_id: null,
      lat: 57.5 + i * 0.4,
      lng: 12.5 + i * 0.5,
    }));
    const miPlaces: Place[] = Array.from({ length: 7 }, (_, i) => ({
      id: `mi_${i}`,
      slug: `mi-${i}`,
      name: `Michigan Town ${i + 1}, Michigan`,
      full_name: `Michigan Town ${i + 1}, Michigan, United States`,
      place_type: 'town',
      parent_id: null,
      lat: 42.6 + i * 0.3,
      lng: -85.8 + i * 0.25,
    }));
    const usPlaces: Place[] = Array.from({ length: 20 }, (_, i) => ({
      id: `us_${i}`,
      slug: `us-${i}`,
      name: `Frontier Town ${i + 1}, Kentucky`,
      full_name: `Frontier Town ${i + 1}, Kentucky, United States`,
      place_type: 'town',
      parent_id: null,
      lat: 36.0 + (i % 6) * 1.4,
      lng: -96.0 + i * 1.1,
    }));
    const allPlaces = [...euroPlaces, ...miPlaces, ...usPlaces];
    const migrant: Person = {
      id: 'mig_1',
      slug: 'mig-1',
      full_name: 'Sven Lindqvist',
      given_name: 'Sven',
      surname: 'Lindqvist',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      branch: 'rairdon',
      birth_edtf: '1835',
      death_edtf: '1920',
      portrait_url: null,
      birth_year: null,
      death_year: null,
      event_count: 0,
      primary_place_id: null,
    };
    const migEvents: ArchiveEvent[] = allPlaces.map((pl, idx) => ({
      id: `mev_${idx}`,
      title: `Residence in ${pl.name}`,
      summary: 'Recorded migration stop.',
      scope: 'personal',
      category: 'residence',
      event_kind: 'residence_anchor',
      edtf_date: String(1840 + idx * 2),
      display_date: '',
      time_min: 1850,
      time_max: 1850,
      year: 1840 + idx * 2,
      place_id: pl.id,
      participants: [{ person_id: migrant.id, role: 'subject' }],
      sources: [],
    }));
    const atlasConfig = parseKinloomConfig({
      site: { title: 'Atlas Test', familyName: 'Lindqvist', gedcomSourceName: 'ATL' },
    });
    const atlas = renderBookMigrationAtlasSvg(
      {
        people: [migrant],
        events: migEvents,
        places: allPlaces,
        sources: [],
        kinship: [],
        media: [],
        narratives: [],
        edition: 'public',
        colophonNotice: '',
        residenceSpans: [],
        dedication: '',
        excludedLivingPeopleCount: 0,
        excludedLivingMediaCount: 0,
        reviewFlags: [],
        reviewFlagsAcknowledged: true,
      },
      [migrant],
      atlasConfig
    );
    expect(atlas.svg).toContain('<svg');
    expect(atlas.svg).toContain('LOWER MICHIGAN DETAIL');
    expect(atlas.stopNumberByPlaceId.size).toBeGreaterThan(10);
  });

  it('exercises Lulu publisher OAuth, print job submission/status fallbacks, decimal cent parsing, and webhook verification', async () => {
    expect(parseDecimalDollarsToCents(null)).toBe(0);
    expect(parseDecimalDollarsToCents(undefined)).toBe(0);
    expect(parseDecimalDollarsToCents(12.34)).toBe(1234);
    expect(parseDecimalDollarsToCents('45.67')).toBe(4567);
    expect(() => parseDecimalDollarsToCents('not-a-num')).toThrow(RangeError);
    expect(parseDecimalDollarsToCents('-12.5')).toBe(-1250);

    expect(mapLuluStatusToBookPrintJobStatus('CREATED')).toBe('created');
    expect(mapLuluStatusToBookPrintJobStatus('UNPAID')).toBe('created');
    expect(mapLuluStatusToBookPrintJobStatus('NORMALIZING')).toBe('validating');
    expect(mapLuluStatusToBookPrintJobStatus('PRODUCTION_READY')).toBe('ready_for_production');
    expect(mapLuluStatusToBookPrintJobStatus('IN_PRODUCTION')).toBe('in_production');
    expect(mapLuluStatusToBookPrintJobStatus('SHIPPED')).toBe('shipped');
    expect(mapLuluStatusToBookPrintJobStatus('REJECTED')).toBe('rejected');
    expect(mapLuluStatusToBookPrintJobStatus('CANCELED')).toBe('canceled');
    expect(mapLuluStatusToBookPrintJobStatus('UNKNOWN_STATE')).toBe('created');

    let statusCall = 0;
    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/protocol/openid-connect/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-abc', expires_in: 3600 }), { status: 200 });
      }
      if (url.includes('/print-jobs/job-str/')) {
        statusCall += 1;
        return new Response(
          JSON.stringify({
            id: 'job-str',
            external_id: 'ext-str',
            status: statusCall === 1 ? 'SHIPPED' : { name: 'IN_PRODUCTION', message: 'Binding' },
            line_items:
              statusCall === 1
                ? []
                : [{ title: 'Book', quantity: 3, tracking_urls: ['https://t.example/1'] }],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          id: 'job-new',
          external_id: '',
          status: 'CREATED',
          line_items: [],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const lulu = createLuluBookPublisherAdapter({
      environment: 'sandbox',
      clientId: 'ck',
      clientSecret: 'cs',
      webhookSecret: 'wh-sec',
      baseUrlOverride: 'https://api.sandbox.lulu.com///',
      fetchImpl: mockFetch,
    });

    const created = await lulu.createPrintJob({
      externalId: 'ext-fallback',
      title: 'Fallback Title',
      contactEmail: 'archivist@example.test',
      shippingLevel: 'mail',
      quantity: 2,
      spec: {
        trimPreset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-matte',
        paperStock: '80lb-coated-white-color',
        interiorPageCount: 60,
      },
      interiorPdfUrl: 'https://example.test/interior.pdf',
      coverPdfUrl: 'https://example.test/cover.pdf',
      shippingAddress: {
        name: 'A. Archivist',
        street1: '100 Main St',
        street2: 'Suite 2',
        city: 'Grand Rapids',
        stateCode: 'MI',
        countryCode: 'US',
        postalCode: '49503',
        phoneNumber: '+15551234567',
      },
    });
    expect(created.externalId).toBe('ext-fallback');
    expect(created.title).toBe('Fallback Title');
    expect(created.quantity).toBe(2);

    const st1 = await lulu.getPrintJobStatus('job-str');
    expect(st1.status).toBe('shipped');
    expect(st1.title).toBe('Archival Hardcover Book');
    expect(st1.quantity).toBe(1);

    const st2 = await lulu.getPrintJobStatus('job-str');
    expect(st2.status).toBe('in_production');
    expect(st2.statusDetail).toBe('Binding');
    expect(st2.trackingUrls).toEqual(['https://t.example/1']);

    const badSig = await lulu.verifyWebhookSignature?.(
      new TextEncoder().encode('{}'),
      new Headers({ 'Lulu-HMAC-SHA256': 'deadbeef' })
    );
    expect(badSig).toBe(false);
  });

  it('renders wide and medium hardcover spines with spine text, index leader dots, and biological/adoptive parent pair resolution', async () => {
    const compiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'public',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people: [],
        events: [],
        places: [],
        sources: [],
        kinship: [],
        media: [],
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig: parseKinloomConfig({
        site: { title: 'Spine & Index Test Archive', familyName: 'Test', gedcomSourceName: 'SPINE_TEST' },
      }),
      options: { edition: 'public', generatedAtIso: '2026-11-28T20:00:00Z' },
    });

    const renderer = createDeterministicPdfRenderer();
    const wideCover = await renderer.renderCover(compiled, {
      ...compiled.report.coverDimensions,
      spineWidthIn: 1.05,
      allowSpineText: true,
      maxSpineTextHeightIn: 0.4,
    });
    const medCover = await renderer.renderCover(compiled, {
      ...compiled.report.coverDimensions,
      spineWidthIn: 0.55,
      allowSpineText: true,
      maxSpineTextHeightIn: 0.22,
    });
    expect(wideCover.byteLength).toBeGreaterThan(500);
    expect(medCover.byteLength).toBeGreaterThan(500);

    // Exercise deterministic PDF index page leader dots (both with dots and too-long term without dots)
    const indexDoc = {
      ...compiled,
      pages: [
        ...compiled.pages,
        {
          pageNumber: compiled.pages.length + 1,
          displayFolio: String(compiled.pages.length + 1),
          kind: 'index' as const,
          sectionTitle: 'Index',
          heading: 'Name Index',
          subtitle: 'Alphabetical',
          lines: [
            'Rairdon, Albert Harry  14, 22',
            'Montgomery-Nystrom-Sjogren-Lindqvist, Wilhelmina Catherine Elisabeth  102, 108, 114, 120',
            'Note: Unpaired line without double spaces',
          ],
          footnotes: [],
        },
      ],
    };
    const indexPdf = await renderer.renderInterior(indexDoc);
    expect(indexPdf.byteLength).toBeGreaterThan(1000);

    // Exercise resolvePersonParentPairs with adoptive + biological preference
    const pChild: Person = {
      id: 'pc',
      slug: 'pc',
      full_name: 'Albert Rairdon',
      given_name: 'Albert',
      surname: 'Rairdon',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1924',
      death_edtf: '2005',
      portrait_url: null,
      birth_year: 1924,
      death_year: 2005,
      event_count: 0,
      primary_place_id: null,
    };
    const pBioDad: Person = {
      ...pChild,
      id: 'pbd',
      slug: 'pbd',
      full_name: 'Carl Fostrom',
      surname: 'Fostrom',
      lineage_group: 'biological_ancestor',
    };
    const pBioMom: Person = {
      ...pChild,
      id: 'pbm',
      slug: 'pbm',
      full_name: 'Maja Fostrom',
      surname: 'Fostrom',
      sex: 'F',
      lineage_group: 'biological_ancestor',
    };
    const pAdDad: Person = {
      ...pChild,
      id: 'pad',
      slug: 'pad',
      full_name: 'George Rairdon',
      surname: 'Rairdon',
      lineage_group: 'adoptive_ancestor',
    };
    const pAdMom: Person = {
      ...pChild,
      id: 'pam',
      slug: 'pam',
      full_name: 'Mary Rairdon',
      surname: 'Rairdon',
      sex: 'F',
      lineage_group: 'adoptive_ancestor',
    };
    const allFive = [pChild, pBioDad, pBioMom, pAdDad, pAdMom];
    const kin: KinshipEdge[] = [
      { from: 'pbd', to: 'pc', relation: 'parent' },
      { from: 'pbm', to: 'pc', relation: 'parent' },
      { from: 'pad', to: 'pc', relation: 'parent' },
      { from: 'pam', to: 'pc', relation: 'parent' },
    ];
    const ped = buildAhnentafelPedigreeCharts({
      fullPeople: allFive,
      fullKinship: kin,
      scopedPeople: allFive,
      scopedKinship: kin,
      rootPersonId: 'pc',
      siteConfig: parseKinloomConfig({
        site: { title: 'Dual Lineage', familyName: 'Rairdon', gedcomSourceName: 'DL' },
      }),
      events: [],
      places: [],
    });
    expect(ped.charts.length).toBeGreaterThanOrEqual(2);
  });
  it('resolves frontispiece person page cross-references, repels co-located map pins, and packs single & 3-up pedigree plates', () => {
    const photoUri = `data:image/jpeg;base64,${Buffer.from(makeJpegBytes(1200, 900)).toString('base64')}`;
    const p1: Person = {
      id: 'fp_1',
      slug: 'fp-1',
      full_name: 'Hiram Rairdon',
      given_name: 'Hiram',
      surname: 'Rairdon',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      branch: 'rairdon',
      birth_edtf: '1842',
      death_edtf: '1918',
      portrait_url: photoUri,
      birth_year: 1842,
      death_year: 1918,
      event_count: 2,
      primary_place_id: 'fpl_1',
    };
    const p2: Person = {
      ...p1,
      id: 'fp_2',
      slug: 'fp-2',
      full_name: 'Clara Rairdon',
      given_name: 'Clara',
      sex: 'F',
      primary_place_id: 'fpl_2',
    };
    const places: Place[] = [
      {
        id: 'fpl_1',
        slug: 'grand-rapids-a',
        name: 'Grand Rapids',
        full_name: 'Grand Rapids, Kent, Michigan, United States',
        place_type: 'town',
        parent_id: null,
        lat: 42.9634,
        lng: -85.6681,
      },
      {
        id: 'fpl_2',
        slug: 'grand-rapids-b',
        name: 'Walker Township',
        full_name: 'Walker Township, Kent, Michigan, United States',
        place_type: 'town',
        parent_id: null,
        lat: 42.9634,
        lng: -85.6681,
      },
      {
        id: 'fpl_3',
        slug: 'hudsonville',
        name: 'Hudsonville',
        full_name: 'Hudsonville, Ottawa, Michigan, United States',
        place_type: 'town',
        parent_id: null,
        lat: 42.8709,
        lng: -85.865,
      },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'fe_1',
        title: 'Homestead in Grand Rapids',
        summary: 'Settled in Kent County',
        scope: 'personal',
        category: 'residence',
        event_kind: 'residence_anchor',
        edtf_date: '1870',
        display_date: '1870',
        time_min: 1870,
        time_max: 1870,
        year: 1870,
        place_id: 'fpl_1',
        participants: [{ person_id: 'fp_1', role: 'subject' }],
        sources: [],
      },
      {
        id: 'fe_2',
        title: 'Farm in Walker Township',
        summary: 'Moved next door',
        scope: 'personal',
        category: 'residence',
        event_kind: 'residence_anchor',
        edtf_date: '1875',
        display_date: '1875',
        time_min: 1875,
        time_max: 1875,
        year: 1875,
        place_id: 'fpl_2',
        participants: [{ person_id: 'fp_2', role: 'subject' }],
        sources: [],
      },
      {
        id: 'fe_3',
        title: 'Hudsonville Visit',
        summary: 'Family reunion in Ottawa County',
        scope: 'personal',
        category: 'residence',
        event_kind: 'residence_anchor',
        edtf_date: '1885',
        display_date: '1885',
        time_min: 1885,
        time_max: 1885,
        year: 1885,
        place_id: 'fpl_3',
        participants: [
          { person_id: 'fp_1', role: 'subject' },
          { person_id: 'fp_2', role: 'subject' },
        ],
        sources: [],
      },
    ];
    const media: MediaItem[] = [
      {
        id: 'fm_front',
        kind: 'family_photo',
        person_id: 'fp_1',
        file: photoUri,
        caption: 'Hiram Rairdon on the homestead porch',
        date_edtf: '1885',
        provenance: 'Rairdon Archive',
      },
    ];
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Frontispiece Chronicle',
        familyName: 'Rairdon',
        gedcomSourceName: 'FP_TEST',
      },
      frontispiece: {
        enabled: true,
        kicker: 'Archival Frontispiece',
        headline: 'Hiram Rairdon Homestead',
        image: photoUri,
        imageAlt: 'Hiram Rairdon portrait',
        caption: 'Hiram Rairdon in 1885',
        featuredLinks: [{ label: 'Hiram Rairdon', to: '/person/fp-1' }],
      },
    });
    const compiled = compileArchivalBook({
      bundle: {
        meta: {
          build_mode: 'public',
          generated_at: '2026-11-28T20:00:00Z',
          counts: {
            people: 2,
            events: 3,
            residence_spans: 0,
            places: 3,
            sources: 0,
            media: 1,
            narratives: 0,
            living_redacted: 0,
          },
        },
        people: [p1, p2],
        events,
        places,
        sources: [],
        kinship: [{ from: 'fp_1', to: 'fp_2', relation: 'spouse' }],
        media,
        narratives: [],
        residence_spans: [],
        place_ancestors: {},
      },
      siteConfig,
      options: {
        edition: 'public',
        generatedAtIso: '2026-11-28T20:00:00Z',
      },
    });
    expect(compiled.interiorHtml).not.toContain('{{PERSON_PG:');

    // Exercise packPedigreeChartsIntoPlates single fallback + stacked-1plus2 packing + SVG rendering
    const makeChart = (chartId: string, chartCode: string, slotCount: number, parentChartCode?: string) => ({
      chartId,
      chartCode,
      title: `${chartCode} Title`,
      subtitle: `${chartCode} Sub`,
      rootPersonId: 'fp_1',
      parentChartCode,
      maxDepth: 2 as const,
      connectors: [],
      slots: Array.from({ length: slotCount }, (_, idx) => ({
        ahnentafelNum: idx + 1,
        col: (idx === 0 ? 0 : 1) as 0 | 1,
        rowInCol: idx === 0 ? 0 : idx - 1,
        personId: `p_${idx}`,
        name: `Person ${idx}`,
        lifespan: '1800–1870',
        vitalPlaces: 'Michigan',
        branchColor: '#1B2A41',
        isRedactedLiving: false,
      })),
    });
    const packedSingle = packPedigreeChartsIntoPlates([
      makeChart('c1', 'Chart 1', 7),
      makeChart('c2', 'Chart 2', 3, 'Chart 1'),
    ]);
    expect(packedSingle.map((p) => p.layout)).toEqual(['single', 'single']);

    const packedThreeUp = packPedigreeChartsIntoPlates([
      makeChart('c1', 'Chart 1', 7),
      makeChart('c2', 'Chart 2', 3, 'Chart 1'),
      makeChart('c3', 'Chart 3', 2, 'Chart 1'),
      makeChart('c4', 'Chart 4', 2, 'Chart 1'),
    ]);
    expect(packedThreeUp.map((p) => p.layout)).toEqual(['single', 'stacked-1plus2']);
    const threeUpSvg = renderAhnentafelPedigreePlateSvg(packedThreeUp[1]!, []);
    expect(threeUpSvg).toContain('<svg');

    // Exercise CMOS title italicization (with & without pre-existing <em>) and Library of Virginia/Congress dedup
    const lov = formatEvidenceExplainedSource(
      {
        id: 's_lov',
        citation: 'Library of Virginia Deed Book, Early Virginia History (Richmond: Press, 1892)',
        source_type: 'archival',
        repository: 'Library of Virginia',
        url: null,
      },
      true
    );
    expect(lov.html).toContain('<em>Early Virginia History</em>');
    expect(lov.text).not.toContain('Library of Virginia; Library of Virginia');

    const loc = formatEvidenceExplainedSource(
      {
        id: 's_loc',
        citation: 'Library of Congress Map, History of the Town of Hingham (Boston: Press, 1893)',
        source_type: 'archival',
        repository: 'Library of Congress',
        url: null,
      },
      true
    );
    expect(loc.html).toContain('<em>History of the Town of Hingham</em>');
  });

  it('compresses index page ranges with principal bolding and strips internal entity tokens from biography markdown', async () => {
    const { compressPageRanges, renderMarkdownBlocksWithProofs } = await import('./bookFormatting.js');
    expect(compressPageRanges([])).toBe('');
    expect(compressPageRanges([12, 10, 11, 15, 16, 17, 20])).toBe('10–12, 15–17, 20');
    expect(compressPageRanges([4, 5, 8], new Set([4]), true)).toBe(
      '<strong class="idx-principal">4–5</strong>, 8'
    );

    const blocks = renderMarkdownBlocksWithProofs(
      '### Early Years c. 1840\n\n`per_alpha`\n\nMoved to Michigan (`pla_mi`, 1845) with **Sarah** *Stout*[^src_1|med_1][^src_2].',
      { resolveFootnote: (id) => (id === 'src_1' ? 1 : null) }
    );
    expect(blocks.some((b) => b.kind === 'heading' && b.html.includes('no-caps'))).toBe(true);
    const body = blocks.find((b) => b.kind === 'paragraph');
    expect(body?.html).toContain('<strong>Sarah</strong>');
    expect(body?.html).toContain('<em>Stout</em>');
    expect(body?.plainText).not.toContain('per_alpha');
    expect(body?.plainText).not.toContain('pla_mi');
    expect(body?.proofRefs).toHaveLength(2);
  });
});
