import zlib from 'node:zlib';
import {
  type ArchiveBundle,
  type ArchiveEvent,
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIntermediateRepresentation,
  type BookIrCitationRef,
  type BookIrIndexTarget,
  type BookIrPersonDossier,
  type BookIrVolume,
  escapeXml,
  type KinloomSiteConfig,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
  type SourceRecord,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import {
  buildEpubBundleReadmeText,
  buildEpubBundleZip,
  buildFallbackEpubCoverPng,
  buildFallbackEpubCoverPngAsync,
  buildShelfCoverSvg,
  computeEpubCrc32,
  type EpubResolvedMediaAsset,
  emitEpubFromBookIr,
  emitEpubFromBookIrAsync,
  sha256HexSync,
  validateEpubPackage,
  validateEpubPackageAsync,
} from './epubFromIr.js';
import {
  emitMultiVolumeEpubSet,
  emitMultiVolumeEpubSetAsync,
  planEpubVolumes,
  sliceBookIrForEpubVolume,
} from './epubVolumePlanner.js';
import {
  buildChronologicalChapters,
  DEFAULT_UNPROBED_IMAGE_BYTES,
  doesPersonMatchLineageSection,
  estimateRenderableImageBytes,
  filterBundleForBookVolume,
  planArchivalBookVolumes,
} from './volumePlanner.js';

interface ParsedZipEntry {
  readonly name: string;
  readonly method: number;
  readonly data: Uint8Array;
}

const DECODER = new TextDecoder();
const ENCODER = new TextEncoder();

function readZipEntries(zipBytes: Uint8Array): Map<string, ParsedZipEntry> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const entries = new Map<string, ParsedZipEntry>();
  let offset = 0;

  while (offset + 30 <= zipBytes.byteLength) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = DECODER.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const raw = zipBytes.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? new Uint8Array(zlib.inflateRawSync(raw)) : raw;
    entries.set(name, { name, method, data });
    offset = dataStart + compressedSize;
  }

  return entries;
}

function buildTestZip(
  entries: readonly { readonly name: string; readonly data: Uint8Array; readonly method?: number }[]
): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = ENCODER.encode(entry.name);
    const method = entry.method ?? 0;
    const payload = entry.data;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint16(12, 0x5821, true);
    lv.setUint32(18, payload.byteLength, true);
    lv.setUint32(22, payload.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    localParts.push(local, payload);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0x5821, true);
    cv.setUint32(20, payload.byteLength, true);
    cv.setUint32(24, payload.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.byteLength + payload.byteLength;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + eocd.byteLength);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}

function makeFakeJpeg(seed: number, sizeBytes = 48): Uint8Array {
  const out = new Uint8Array(Math.max(16, sizeBytes));
  out[0] = 0xff;
  out[1] = 0xd8;
  out[2] = 0xff;
  out[3] = 0xe0;
  for (let i = 4; i < out.length - 2; i += 1) {
    out[i] = (seed * 29 + i * 13) & 0xff;
  }
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

function makeFakePng(seed: number, sizeBytes = 48): Uint8Array {
  const out = new Uint8Array(Math.max(32, sizeBytes));
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  for (let i = 8; i < out.length; i += 1) {
    out[i] = (seed * 17 + i) & 0xff;
  }
  return out;
}

function makeFakeWebp(): Uint8Array {
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 0x0e,
    0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a,
  ]);
}

function makeMinimalSiteConfig(): KinloomSiteConfig {
  return {
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
    branches: [
      {
        id: 'alder',
        label: 'Alder Line',
        surnames: ['Alder'],
        lineageGroups: ['alder_main'],
        supportsDirectMode: true,
      },
      {
        id: 'mercer',
        label: 'Mercer Line',
        surnames: ['Mercer'],
        lineageGroups: ['mercer_main'],
        supportsDirectMode: true,
      },
    ],
    lineageSections: [
      {
        id: 'alder_main',
        title: 'Alder Line',
        lineageGroups: ['alder_main'],
        branchId: 'alder',
      },
      {
        id: 'shared_a',
        title: 'Shared A',
        lineageGroups: ['shared_grp'],
        branchId: 'alder',
      },
      {
        id: 'shared_b',
        title: 'Shared B',
        lineageGroups: ['shared_grp'],
        branchId: 'mercer',
      },
      {
        id: 'branch_only',
        title: 'Branch Only',
        lineageGroups: [],
        branchId: 'mercer',
      },
    ],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: {
      centerLat: 39.78,
      centerLng: -89.65,
      zoom: 7,
      minSpanDeg: 1.0,
    },
    privacy: {
      livingCutoffYears: 101,
      privateModeShowsBirthYear: true,
      privateModeShowsBirthDate: false,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
      markGedcomLivingConfidential: true,
    },
  };
}

function makePerson(id: string, name: string, overrides: Partial<Person> = {}): Person {
  return {
    id,
    slug: id.replaceAll('_', '-'),
    gedcom_xref: `@I${id}@`,
    full_name: name,
    given_name: name.split(' ')[0] ?? name,
    surname: name.split(' ').at(-1) ?? 'Alder',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'alder_main',
    branch: 'alder',
    birth_edtf: '1850',
    death_edtf: '1920',
    portrait_url: null,
    extensions: {},
    has_primary_source: true,
    birth_year: 1850,
    death_year: 1920,
    event_count: 1,
    media_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

function makeEmptyBundle(overrides: Partial<ArchiveBundle> = {}): ArchiveBundle {
  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-12-20T00:00:00Z',
      counts: {
        people: overrides.people?.length ?? 0,
        living_redacted: 0,
        places: overrides.places?.length ?? 0,
        events: overrides.events?.length ?? 0,
        residence_spans: 0,
        sources: overrides.sources?.length ?? 0,
        media: overrides.media?.length ?? 0,
        narratives: overrides.narratives?.length ?? 0,
      },
    },
    people: [],
    places: [],
    place_ancestors: {},
    residence_spans: [],
    events: [],
    sources: [],
    media: [],
    kinship: [],
    narratives: [],
    ...overrides,
  };
}

function makeDossier(
  overrides: Partial<BookIrPersonDossier> & { readonly id: string; readonly displayName: string }
): BookIrPersonDossier {
  return {
    sortName: overrides.displayName,
    lifespan: '1850–1920',
    birthYear: 1850,
    deathYear: 1920,
    parentNames: [],
    spouseNames: [],
    childNames: [],
    biographyParagraphs: [],
    events: [],
    media: [],
    citationIndices: [],
    estimatedLines: 10,
    ...overrides,
  };
}

function makeIr(
  overrides: Partial<BookIntermediateRepresentation> & { readonly volumes: readonly BookIrVolume[] }
): BookIntermediateRepresentation {
  return {
    schemaVersion: BOOK_IR_SCHEMA_VERSION,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    contentHash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    title: 'Alder Archive',
    subtitle: 'Synthetic archive monograph for branch testing',
    familyName: 'Alder',
    edition: 'public',
    generatedAt: '2026-12-20T00:00:00Z',
    privacyNotice: 'Synthetic public-domain fixture.',
    stats: {
      includedPeople: 0,
      excludedLivingPeople: 0,
      includedEvents: 0,
      includedPlaces: 0,
      includedSources: 0,
      includedMedia: 0,
      excludedLivingMedia: 0,
    },
    gazetteer: [],
    endnotes: [],
    ...overrides,
  };
}

describe('epubFromIr uncovered branch behaviors', () => {
  it('computes deterministic SHA-256 digests and generates fallback PNG covers with and without CompressionStream', async () => {
    const sample = ENCODER.encode('kinloom-sha256-branch-test');
    expect(sha256HexSync(sample)).toHaveLength(64);
    expect(sha256HexSync(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );

    const tinyPng = buildFallbackEpubCoverPng(10, 12);
    expect(tinyPng[0]).toBe(0x89);
    const largeAsyncPng = await buildFallbackEpubCoverPngAsync(64, 96);
    expect(largeAsyncPng[0]).toBe(0x89);

    const saved = globalThis.CompressionStream;
    try {
      // Simulate a runtime without Web CompressionStream.
      (globalThis as { CompressionStream?: unknown }).CompressionStream = undefined;
      const fallbackAsync = await buildFallbackEpubCoverPngAsync(48, 72);
      expect(fallbackAsync[0]).toBe(0x89);
    } finally {
      globalThis.CompressionStream = saved;
    }
  });

  it('builds shelf cover SVGs for single-line, two-line, three-line titles and multi-volume badges', () => {
    const base = makeIr({
      edition: 'private',
      editionLabel: undefined,
      editionYear: undefined,
      generatedAt: 'not-a-date',
      volumes: [],
    });
    const oneLine = buildShelfCoverSvg({ ...base, title: 'Short Title', subtitle: 'A concise subtitle' });
    expect(oneLine).toContain('Private Family Edition');
    expect(oneLine).toContain('Short Title');

    const twoLine = buildShelfCoverSvg({
      ...base,
      edition: 'public',
      title: 'The Alder Chronicle of Springfield County',
      subtitle:
        'A long synthetic archival subtitle spanning multiple wrapped lines so subtitle wrapping hits truncation and compact spacing in multi-volume mode and single volume mode alike with extra trailing words to definitely exceed six full wrapped lines of text on the cover SVG plate',
    });
    expect(twoLine).toContain('Public Archival Edition');
    expect(twoLine).toContain('…');

    const threeLine = buildShelfCoverSvg(
      {
        ...base,
        title: 'Comprehensive Historical Monograph of the Extended Alder and Mercer Lineages',
        subtitle:
          'Word1 Word2 Word3 Word4 Word5 Word6 Word7 Word8 Word9 Word10 Word11 Word12 Word13 Word14 Word15 Word16 Word17 Word18 Word19 Word20 Word21 Word22 Word23 Word24 Word25 Word26 Word27 Word28',
      },
      'Collector Edition',
      { volumeNumber: 2, totalVolumes: 3, yearSpanLabel: '1820–1910' }
    );
    expect(threeLine).toContain('VOLUME 2 OF 3');
    expect(threeLine).toContain('1820–1910');

    const badgeNoYear = buildShelfCoverSvg(base, undefined, { volumeNumber: 1, totalVolumes: 2 });
    expect(badgeNoYear).toContain('VOLUME 1 OF 2');
    expect(badgeNoYear).not.toContain('1820–1910');
  });

  it('handles rich dossier markup, media normalization, data URIs, stubs, errata, living units, and index variants', async () => {
    const pngBytes = makeFakePng(1, 80);
    const jpegBytes = makeFakeJpeg(2, 80);
    const webpBytes = makeFakeWebp();
    const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00]);
    const validPngB64 = Buffer.from(pngBytes).toString('base64');
    const validJpgB64 = Buffer.from(jpegBytes).toString('base64');
    const validGifB64 = Buffer.from(gifBytes).toString('base64');
    const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>').toString(
      'base64'
    );
    const webpB64 = Buffer.from(webpBytes).toString('base64');

    const pSidney = makeDossier({
      id: 'p/sidney:1',
      displayName: 'Sidney Jones',
      dossierNumber: 1,
      registerNumber: '1',
      birthYear: 1840,
      deathYear: 1910,
      portraitFile: `data:image/jpg;base64,${validJpgB64}`,
      errataNotes: ['Updated baptismal year from 1841 to 1840'],
      lineageContext: {
        kickerLabel: 'Core Line',
        summaryText: 'Fallback summary',
        anchorPersonId: 'p_alex',
        summarySegments: [
          { text: 'Bold', bold: true },
          { text: ' ', middot: true },
          { text: 'Italic', italic: true },
          { text: ' Alex Garcia', personRefId: 'p_alex', personInScope: true },
          { text: ' Remote Kin', personRefId: 'p_remote', personInScope: true },
        ],
        descentTrail: [
          { personId: 'p_alex', shortName: 'Alex' },
          { personId: 'p_remote', shortName: 'Remote' },
        ],
        twoHopRelatives: {
          label: 'Grandparents (2-Hop)',
          links: [{ personId: 'p_gp', displayName: 'Morgan Lee', inScope: false }],
        },
      },
      kinship: {
        parents: [
          { personId: 'p_bp1', displayName: 'Bio Parent', inScope: false },
          { personId: 'p_ap1', displayName: 'Adoptive Parent', isAdoptive: true, inScope: false },
        ],
        spouses: [
          { personId: 'p_alex', displayName: 'Alex Garcia', inScope: true, marriageDateLabel: '1865' },
        ],
        children: [{ personId: 'p_child', displayName: 'Taylor Brown', inScope: false }],
        siblings: [{ personId: 'p_sib', displayName: 'Rowan Alder', inScope: false }],
        halfSiblings: [{ personId: 'p_hs', displayName: 'Casey Lin', inScope: false }],
      },
      narrativeBlocks: [
        { kind: 'heading', plainText: 'Early Years', runs: [{ kind: 'text', text: 'Early Years' }] },
        {
          kind: 'blockquote',
          plainText: 'Quoted record',
          runs: [
            { kind: 'text', text: 'BoldItalic', bold: true, italic: true },
            { kind: 'text', text: ' Bold ', bold: true },
            { kind: 'text', text: 'Italic ', italic: true },
            { kind: 'fig-callout', text: 'Fig. 1', figNums: [1] },
            { kind: 'fig-callout', text: 'Fig. 99', figNums: [99] },
            { kind: 'cite', citationIndices: [] },
            { kind: 'cite', citationIndices: [1, 1, 999] },
          ],
        },
        {
          kind: 'paragraph',
          plainText: 'c. 1860 note',
          dropCap: true,
          runs: [{ kind: 'text', text: 'c. 1860 record note.' }],
        },
      ],
      inlineExhibits: [
        {
          figNum: 1,
          mediaId: 'm1',
          file: `data:image/gif;base64,${validGifB64}`,
          placement: 'rail',
          layout: 'portrait-card',
          aspectRatio: 0.8,
          footnoteNums: [1, 999],
          provenanceLine: '',
          caption: '',
        },
        {
          figNum: 2,
          mediaId: 'm2',
          file: `data:image/svg+xml;base64,${svgB64}`,
          placement: 'continuation',
          layout: 'landscape-card',
          aspectRatio: 1.5,
          footnoteNums: [1],
          provenanceLine: 'Archive A',
          caption: 'Evening Star clipping',
        },
        {
          figNum: 3,
          mediaId: 'm3',
          file: `data:image/webp;base64,${webpB64}`,
          placement: 'continuation',
          layout: 'landscape-card',
          aspectRatio: 1.5,
          footnoteNums: [],
          provenanceLine: '',
          caption: 'Rejected webp',
        },
        {
          figNum: 4,
          mediaId: 'm4',
          file: 'data:image/png;base64,!!!invalid!!!',
          placement: 'continuation',
          layout: 'landscape-card',
          aspectRatio: 1.5,
          footnoteNums: [],
          provenanceLine: '',
          caption: 'Bad data uri',
        },
      ],
      events: [
        {
          id: 'ev1',
          kind: 'residence',
          dateLabel: 'c. 1870',
          sortYear: 1870,
          description: 'Lived on Oak Street',
          placeName: 'Springfield',
          placeIds: ['plc_1'],
          citationIndices: [1],
        },
        {
          id: 'ev2',
          kind: 'census',
          dateLabel: '1880',
          sortYear: 1880,
          placeName: 'Unlinked Town',
          citationIndices: [],
        },
        {
          id: 'ev3',
          kind: 'birth',
          dateLabel: '1840',
          sortYear: 1840,
          titleLabel: 'Recorded birth',
          placeLabel: 'Springfield',
          confidenceLabel: 'Inferred',
          confidenceTier: 'inferred',
          citationIndices: [1],
        },
      ],
      personExhibitionPlates: [
        {
          plateNumber: 1,
          mediaId: 'pp1',
          file: '/media/plate-1.jpg',
          title: 'Homestead, ”',
          context: 'in 1892',
          metaLine: 'Chicago Tribune',
          rightsLine: '',
        },
        {
          plateNumber: 2,
          mediaId: 'pp2',
          file: '/media/plate-2.png',
          title: '',
          context: 'Photographed in Springfield',
          metaLine: '',
          rightsLine: 'Public domain',
        },
        {
          plateNumber: 3,
          mediaId: 'pp3',
          file: '/media/plate-3.bin',
          title: 'Normal Title',
          context: 'A full sentence context',
          metaLine: '',
          rightsLine: '',
        },
      ],
      citationIndices: [1, 2, 3],
    });

    const pAlex = makeDossier({
      id: 'p_alex',
      displayName: 'Alex Garcia',
      dossierNumber: 2,
      portraitFile: `data:image/png;base64,${validPngB64}`,
      biographyParagraphs: [
        'Paragraph fallback when narrativeBlocks is absent.',
        'Second fallback paragraph.',
      ],
      lineageContext: {
        kickerLabel: 'Branch',
        summaryText: 'Plain summary without segments.',
        anchorPersonId: 'p_alex',
        twoHopRelatives: {
          label: 'Parents-in-law (2-Hop)',
          links: [{ personId: 'p_inlaw', displayName: 'Jordan Park', inScope: false }],
        },
      },
      kinship: {
        parents: [
          { personId: 'p_adopt_only', displayName: 'Adoptive Only', isAdoptive: true, inScope: false },
        ],
        spouses: [],
        children: [],
      },
      inlineExhibits: [
        {
          figNum: 1,
          mediaId: 'ma1',
          file: '/media/plate-1.jpg',
          placement: 'rail',
          layout: 'portrait-card',
          aspectRatio: 0.9,
          footnoteNums: [1, 2],
          provenanceLine: 'Archive B',
          caption: 'Rail exhibit without blocks',
        },
      ],
      citationIndices: [1],
    });

    const pStub = makeDossier({
      id: '!!!',
      displayName: 'Zhang Wei',
      stubContext: {
        leadSegments: [
          { text: 'Lead bold italic', bold: true, italic: true },
          { text: '', middot: true },
          { text: 'Ref Sidney', personRefId: 'p/sidney:1', personInScope: true },
        ],
        rows: [{ label: 'Record', segments: [{ text: 'Plain row', italic: true }] }],
        citedSources: [
          {
            citationNum: 1,
            formattedText: 'Note one',
            formattedHtml: '<em>Evening Star</em> &amp; &nbsp;<>unclosed <em>text',
          },
          {
            citationNum: 999,
            formattedText: 'Missing note',
            formattedHtml: '<em></em>plain &#160; &#39; &quot; &lt; &gt;',
          },
          { citationNum: null, formattedText: 'Unnumbered', formattedHtml: 'Unnumbered' },
        ],
        archivalScans: ['Folio 12 scan'],
      },
      citationIndices: [1],
    });

    const pLivingMin = makeDossier({
      id: 'p_liv_min',
      displayName: 'Taylor Brown',
      entryKind: 'living_minimal',
      registerNumber: '4',
      continuationCitation: 'Continued from Vol. I',
      kinship: {
        parents: [],
        spouses: [
          {
            personId: 'p_sp1',
            displayName: 'Spouse One',
            lifespan: 'b. 1980',
            registerNumber: '4a',
            inScope: false,
          },
          { personId: 'p_sp2', displayName: 'Spouse Two', inScope: false },
        ],
        children: [
          {
            personId: 'p_ch1',
            displayName: 'Child One',
            numeral: 'i.',
            lifespan: 'b. 2005',
            registerNumber: '5',
            inScope: false,
          },
          { personId: 'p_ch2', displayName: 'Child Two', inScope: false },
        ],
      },
    });

    const endnotes: BookIrCitationRef[] = [
      {
        index: 1,
        sourceId: 's1',
        title: 'Title One',
        formattedText: 'Formatted one',
        formattedHtml: '<em>Title One</em> &amp; Record',
        url: 'https://archive.example.com/record/1',
      },
      {
        index: 2,
        sourceId: 's2',
        title: 'Fallback Title',
        author: 'County Clerk',
        date: '1880',
        url: 'ftp://archive.example.com/ignored',
      },
      {
        index: 3,
        sourceId: 's3',
        title: 'Unlinked Note',
      },
    ];

    const indexEntries: BookIrIndexTarget[] = [
      {
        term: 'Alder, Multiple',
        category: 'person',
        letter: 'A',
        sortKey: 'alder-multiple',
        principalPersonIds: ['p/sidney:1', 'p_alex'],
        mentioningPersonIds: ['!!!'],
      },
      {
        term: 'Garcia, Cross',
        category: 'person',
        letter: 'G',
        sortKey: 'garcia-cross',
        principalPersonId: 'p_remote',
        mentioningPersonIds: [],
      },
      {
        term: 'Living, Entry',
        category: 'person',
        letter: 'L',
        sortKey: 'living-entry',
        livingLedgerPersonId: 'liv_1',
        mentioningPersonIds: [],
      },
      {
        term: 'Unlinked, Mention',
        category: 'person',
        letter: 'U',
        sortKey: 'unlinked-mention',
        mentioningPersonIds: ['p_alex'],
      },
      {
        term: 'Orphan, Term',
        category: 'person',
        letter: 'O',
        sortKey: 'orphan-term',
        mentioningPersonIds: [],
      },
      {
        term: 'Springfield',
        category: 'place',
        letter: 'S',
        sortKey: 'springfield',
        principalPlaceId: 'plc_1',
        mentioningPersonIds: ['p_alex', '!!!'],
      },
    ];

    const vol: BookIrVolume = {
      volumeNumber: 1,
      totalVolumes: 1,
      volumeTitle: 'Alder Archive',
      yearSpan: '1840–1920',
      personRangeLabel: 'Sidney Jones – Taylor Brown',
      chapters: [
        {
          id: 'ch1',
          number: 1,
          title: 'First Chapter',
          errataEntries: [
            {
              personId: 'p/sidney:1',
              displayName: 'Sidney Jones',
              registerNumber: '1',
              priorVolumeNumber: 1,
              priorEditionYear: 2024,
              changes: ['Corrected date'],
            },
          ],
          people: [pSidney, pAlex, pStub, pLivingMin],
        },
      ],
      photoPlates: [],
      galleryPlates: [
        {
          plateNumber: 10,
          mediaId: 'g1',
          file: '/media/plate-1.jpg',
          title: '',
          context: 'Outside town hall',
          metaLine: '',
          rightsLine: 'Public domain',
        },
        {
          plateNumber: 11,
          mediaId: 'g2',
          file: '/media/plate-2.png',
          title: 'Town Square',
          context: '',
          metaLine: 'Courtesy archive.example.com',
          rightsLine: '',
        },
      ],
      pedigreePlatesByTrim: {
        'trade-6x9': [
          {
            plateId: 'ped1',
            heading: 'Pedigree One',
            subtitle: 'Ancestors',
            chartCodes: ['A1'],
            svg: '<?xml version="1.0"?><svg-ignore/><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80" aria-label="Pedigree &amp; Chart"><text><tspan>p. n</tspan> = Biographical dossier · </text><text>   </text><text>Keep</text></svg>',
          },
        ],
      },
      migrationAtlasByTrim: {
        'trade-6x9': {
          heading: 'Migration Atlas',
          subtitle: 'Stops',
          stopCount: 1,
          geolocatedPlaceCount: 1,
          segmentCount: 0,
          svg: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><title>Existing</title><circle cx="10" cy="10" r="5" fill="#9A7434"/></svg>',
          stopNumberByPlaceId: { plc_1: 1 },
          stopColorByPlaceId: { plc_1: '#9A7434' },
        },
      },
      estimatedPages: 20,
      personCount: 4,
    };

    const ir = makeIr({
      edition: 'private',
      familyName: '!!!',
      generatedAt: 'invalid-iso',
      digitalArchive: {
        url: 'https://archive.example.com',
        displayUrl: 'archive.example.com',
        accessScope: 'private-origin',
      },
      frontispiece: {
        mediaId: 'fp',
        file: '/media/plate-1.jpg',
        caption: 'Frontispiece caption',
        metaParts: [],
        linkedPersonId: 'p_remote',
        maxWidthIn: 4,
      },
      quickFinder: {
        heading: 'Quick Finder',
        subtitle: 'Locate relatives',
        focalCoupleLabel: 'Sidney & Alex',
        focalPersonId: 'p/sidney:1',
        groups: [
          {
            heading: 'Core',
            entries: [
              {
                personId: 'p/sidney:1',
                displayName: 'Sidney Jones',
                relationLabel: 'Self',
                registerNumber: '1',
                volumeNumber: 1,
              },
              {
                personId: 'p_remote',
                displayName: 'Remote Kin',
                relationLabel: 'Cousin',
                lifespan: '1855–1920',
                registerNumber: '9',
                volumeNumber: 2,
              },
            ],
          },
        ],
      },
      overview: {
        heading: 'Overview',
        subtitle: 'Milestones only',
        timelineSvgByTrim: {},
        milestonesByTrim: {
          'trade-6x9': [{ id: 'ms1', year: '1860', body: 'Moved west' }],
        },
      },
      gazetteer: [
        {
          id: 'plc_1',
          name: 'Springfield',
          stopNumber: 1,
          stopColor: '#9A7434',
          thumbnailFile: '/media/plate-2.png',
          linkedPeopleCount: 2,
          linkedPersonIds: ['p/sidney:1', 'p_alex'],
        },
        {
          id: 'plc_2',
          name: 'Oak Ridge',
          stopColor: 'not-a-hex',
          summary: 'Quiet valley.',
          linkedPeopleCount: 0,
        },
      ],
      livingLedger: [
        {
          id: 'liv_1',
          displayName: 'Morgan Lee',
          givenName: 'Morgan',
          surname: 'Lee',
          birthYear: 1995,
          generationRoman: 'V',
          parents: [{ personId: 'p/sidney:1', displayName: 'Sidney Jones', inScope: true }],
          spouses: [
            {
              personId: 'p_remote',
              displayName: 'Remote Kin',
              inScope: true,
              lifespan: 'b. 1994',
              registerNumber: '12',
            },
            { personId: 'p_ext', displayName: 'External Partner', inScope: false },
          ],
          children: [{ personId: 'p_ch', displayName: 'Child Lee', inScope: false }],
          siblings: [],
        },
      ],
      indexEntries,
      endnotes,
      volumes: [vol],
    });

    const resolveMediaAsset = (file: string): EpubResolvedMediaAsset | null => {
      if (file === '/media/plate-1.jpg') return { bytes: jpegBytes, mediaType: 'image/jpg' };
      if (file === '/media/plate-2.png') return { bytes: pngBytes, mediaType: 'application/octet-stream' };
      if (file === '/media/plate-3.bin') return { bytes: makeFakeJpeg(9, 64), mediaType: '' };
      return null;
    };

    const compiled = emitEpubFromBookIr(ir, {
      resolveMediaAsset,
      coverImage: { bytes: webpBytes, mediaType: 'image/webp' },
      onWebpMedia: 'skip',
      deflateRaw: (u) => zlib.deflateRawSync(u),
      volumeContext: {
        volumeNumber: 1,
        totalVolumes: 2,
        personVolumeMap: new Map([['p_remote', 2]]),
      },
      rasterizeSvgPlate: (svg) => {
        if (svg.includes('Kinloom Archival Press Crest')) return Promise.resolve(null);
        return pngBytes;
      },
    });

    expect(compiled.filename).toBe('kinloom-book-vol-01.epub');
    expect(compiled.warnings?.some((w) => w.includes('webp'))).toBe(true);

    const validation = validateEpubPackage(compiled.bytes, {
      inflateRaw: (c) => new Uint8Array(zlib.inflateRawSync(c)),
    });
    expect(validation.valid).toBe(true);

    const entries = readZipEntries(compiled.bytes);
    const ch1 = DECODER.decode(entries.get('OEBPS/ch-001.xhtml')?.data ?? new Uint8Array());
    expect(ch1).toContain('Additions &amp; Corrections');
    expect(ch1).toContain('Biological Parent');
    expect(ch1).toContain('Adoptive Parent');
    expect(ch1).toContain('Half-Sibling');
    expect(ch1).toContain('Grandparents (2-Hop)');
    expect(ch1).toContain('Parents-in-law (2-Hop)');
    expect(ch1).toContain('Archival update:');
    expect(ch1).toContain('Taylor Brown');

    const opf = DECODER.decode(entries.get('OEBPS/content.opf')?.data ?? new Uint8Array());
    expect(opf).toContain('2026-01-01T00:00:00Z');
    expect(opf).toContain('belongs-to-collection');

    expect(() =>
      emitEpubFromBookIr(ir, {
        resolveMediaAsset,
        coverImage: { bytes: webpBytes, mediaType: 'image/webp' },
        onWebpMedia: 'throw',
      })
    ).toThrow(/webp/i);
  });

  it('exercises async emission with deflateRawAsync fallback, rasterizer normalization, and SVG edge cases', async () => {
    const pngBytes = makeFakePng(3, 64);
    const jpegBytes = makeFakeJpeg(4, 64);
    const webpBytes = makeFakeWebp();
    const ir = makeIr({
      overview: {
        heading: 'Timeline',
        subtitle: 'Span',
        timelineSvgByTrim: {
          'trade-6x9':
            '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40"/></svg>',
        },
        milestonesByTrim: {},
      },
      pedigreePlatesByTrim: {
        'trade-6x9': [
          {
            plateId: 'p1',
            heading: 'P1',
            subtitle: 'Sub',
            chartCodes: ['1'],
            svg: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
          },
          {
            plateId: 'p2',
            heading: 'P2',
            subtitle: 'Sub',
            chartCodes: ['2'],
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">',
          },
        ],
      },
      migrationAtlasByTrim: {
        'trade-6x9': {
          heading: 'Atlas',
          subtitle: 'Sub',
          stopCount: 1,
          geolocatedPlaceCount: 1,
          segmentCount: 0,
          svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"/>',
          stopNumberByPlaceId: {},
          stopColorByPlaceId: {},
        },
      },
      volumes: [
        {
          volumeNumber: 1,
          totalVolumes: 1,
          volumeTitle: 'Alder Archive',
          yearSpan: '1850',
          personRangeLabel: 'Sidney Jones',
          chapters: [],
          photoPlates: [],
          estimatedPages: 4,
          personCount: 0,
        },
      ],
    });

    const rasterCalls: number[] = [];
    const compiled = await emitEpubFromBookIrAsync(ir, {
      deflateRawAsync: async () => null,
      rasterizeSvgPlate: async () => {
        rasterCalls.push(1);
        const n = rasterCalls.length;
        if (n === 1) return jpegBytes;
        if (n === 2) return webpBytes;
        if (n === 3) return { bytes: pngBytes, mediaType: 'image/png' };
        if (n === 4) return { bytes: new Uint8Array(0), mediaType: 'image/png' };
        return new Uint8Array([1, 2, 3, 4]);
      },
    });
    expect(compiled.bytes.byteLength).toBeGreaterThan(100);
    const asyncVal = await validateEpubPackageAsync(compiled.bytes);
    expect(asyncVal.valid).toBe(true);

    // Trigger deflateRaw fallback when CompressionStream is absent.
    const savedCS = globalThis.CompressionStream;
    try {
      (globalThis as { CompressionStream?: unknown }).CompressionStream = undefined;
      const syncFallback = vi.fn((u: Uint8Array) => zlib.deflateRawSync(u));
      const fallbackRes = await emitEpubFromBookIrAsync(ir, { deflateRaw: syncFallback });
      expect(syncFallback).toHaveBeenCalled();
      expect(
        (
          await validateEpubPackageAsync(fallbackRes.bytes, {
            inflateRaw: (c) => new Uint8Array(zlib.inflateRawSync(c)),
          })
        ).valid
      ).toBe(true);
    } finally {
      globalThis.CompressionStream = savedCS;
    }

    // Cover with Buffer fallback when atob is absent.
    const savedAtob = globalThis.atob;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      const b64Png = Buffer.from(pngBytes).toString('base64');
      const dataUriIr = makeIr({
        frontispiece: {
          mediaId: 'fp',
          file: `data:image/png;base64,${b64Png}`,
          caption: 'Buffer decode test',
          metaParts: ['Springfield'],
          maxWidthIn: 4,
        },
        volumes: [],
      });
      const out = emitEpubFromBookIr(dataUriIr);
      expect(out.embeddedImageCount).toBeGreaterThanOrEqual(2);
    } finally {
      globalThis.atob = savedAtob;
    }
  });

  it('builds bundle readme text with optional editionLabel, yearSpan, and customReadmeText', () => {
    const fakeVol = { volumeNumber: 1, totalVolumes: 1, bytes: new Uint8Array(1024), yearSpan: '1840–1910' };
    const readme = buildEpubBundleReadmeText([fakeVol], {
      title: 'Alder Set',
      familyName: 'Alder',
      editionLabel: 'Public Edition',
    });
    expect(readme).toContain('Edition: Public Edition');
    expect(readme).toContain('(1840–1910)');

    const readmeBare = buildEpubBundleReadmeText(
      [{ volumeNumber: 1, totalVolumes: 1, bytes: new Uint8Array(10) }],
      {
        title: 'Alder Set',
        familyName: 'Alder',
      }
    );
    expect(readmeBare).not.toContain('Edition:');

    const bundle = buildEpubBundleZip([fakeVol], {
      title: 'Alder Set',
      familyName: 'Alder',
      customReadmeText: 'Custom guide text',
    });
    expect(bundle.readmeText).toBe('Custom guide text');
  });

  it('reports every structural, compression, WebP, manifest, and link validation failure accurately', async () => {
    expect(validateEpubPackage(new Uint8Array(5)).valid).toBe(false);
    expect((await validateEpubPackageAsync(new Uint8Array(5))).valid).toBe(false);
    expect(validateEpubPackage(new Uint8Array(40)).valid).toBe(false);

    // Truncated local entry
    const truncated = new Uint8Array(40);
    const tv = new DataView(truncated.buffer);
    tv.setUint32(0, 0x04034b50, true);
    tv.setUint32(18, 500, true);
    tv.setUint16(26, 4, true);
    expect(validateEpubPackage(truncated).errors[0]).toContain('truncated');

    // Method 8 without inflateRaw, with throwing inflateRaw, and unsupported method 99
    const deflatedPayload = zlib.deflateRawSync(ENCODER.encode('hello world hello world'));
    const method8Zip = buildTestZip([{ name: 'mimetype', data: deflatedPayload, method: 8 }]);
    expect(validateEpubPackage(method8Zip).errors.some((e) => e.includes('deflate'))).toBe(true);
    expect(
      validateEpubPackage(method8Zip, {
        inflateRaw: () => {
          throw new Error('boom');
        },
      }).errors.some((e) => e.includes('Failed to inflate'))
    ).toBe(true);
    expect(
      (
        await validateEpubPackageAsync(method8Zip, {
          inflateRaw: () => {
            throw new Error('boom');
          },
        })
      ).errors.some((e) => e.includes('Failed to inflate'))
    ).toBe(true);

    const method99Zip = buildTestZip([
      { name: 'mimetype', data: ENCODER.encode('application/epub+zip'), method: 99 },
    ]);
    expect(
      validateEpubPackage(method99Zip).errors.some((e) => e.includes('Unsupported ZIP compression method 99'))
    ).toBe(true);
    expect(
      (await validateEpubPackageAsync(method99Zip)).errors.some((e) =>
        e.includes('Unsupported ZIP compression method 99')
      )
    ).toBe(true);

    // Missing container.xml, missing OPF, WebP manifest item without href, missing nav/ncx, UID mismatch, bad links
    const badContentZip = buildTestZip([
      { name: 'wrong-first', data: ENCODER.encode('x') },
      { name: 'META-INF/container.xml', data: ENCODER.encode('<container/>') },
      { name: 'OEBPS/bad.webp', data: makeFakeWebp() },
    ]);
    const badContentRes = validateEpubPackage(badContentZip);
    expect(badContentRes.valid).toBe(false);
    expect(badContentRes.webpEntries).toContain('OEBPS/bad.webp');
    expect(badContentRes.errors.some((e) => e.includes('rootfile full-path'))).toBe(true);

    const badOpfZip = buildTestZip([
      { name: 'mimetype', data: ENCODER.encode('application/epub+zip') },
      {
        name: 'META-INF/container.xml',
        data: ENCODER.encode(
          '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'
        ),
      },
      {
        name: 'OEBPS/content.opf',
        data: ENCODER.encode(
          '<package><metadata><dc:identifier>uid-1</dc:identifier></metadata><manifest><item id="w1" media-type="image/webp"/><item id="m1" href="missing.xhtml" media-type="application/xhtml+xml"/></manifest><spine/></package>'
        ),
      },
      {
        name: 'OEBPS/nav.xhtml',
        data: ENCODER.encode(
          '<html><body><a href="./missing.xhtml">x</a><a href="/OEBPS/nav.xhtml#nope">y</a><a href="https://archive.example.com">ext</a><a href="mailto:steward@example.org">mail</a><a href="../OEBPS/nav.xhtml?q=1">ok</a></body></html>'
        ),
      },
      {
        name: 'OEBPS/toc.ncx',
        data: ENCODER.encode(
          '<ncx><head><meta name="dtb:uid" content="uid-2"/></head><navPoint><content src="nav.xhtml#missing"/></navPoint></ncx>'
        ),
      },
    ]);
    const badOpfRes = validateEpubPackage(badOpfZip, { maxBytes: 10 });
    expect(badOpfRes.valid).toBe(false);
    expect(badOpfRes.webpEntries).toContain('manifest:w1');
    expect(badOpfRes.errors.some((e) => e.includes('maxBytes'))).toBe(true);
    expect(badOpfRes.errors.some((e) => e.includes('toc="ncx"'))).toBe(true);
    expect(badOpfRes.errors.some((e) => e.includes('epub:type="toc"'))).toBe(true);
    expect(badOpfRes.errors.some((e) => e.includes('<navMap>'))).toBe(true);
    expect(badOpfRes.errors.some((e) => e.includes('dtb:uid'))).toBe(true);
    expect(badOpfRes.brokenLinks.length).toBeGreaterThanOrEqual(3);

    const noContainerZip = buildTestZip([{ name: 'mimetype', data: ENCODER.encode('wrong-mime') }]);
    const noContainerRes = validateEpubPackage(noContainerZip);
    expect(noContainerRes.errors.some((e) => e.includes('Missing required META-INF/container.xml'))).toBe(
      true
    );
    expect(noContainerRes.errors.some((e) => e.includes('application/epub+zip'))).toBe(true);

    // Async validate with DecompressionStream missing
    const savedDS = globalThis.DecompressionStream;
    try {
      (globalThis as { DecompressionStream?: unknown }).DecompressionStream = undefined;
      const dsRes = await validateEpubPackageAsync(method8Zip);
      expect(dsRes.errors.some((e) => e.includes('Failed to inflate'))).toBe(true);
    } finally {
      globalThis.DecompressionStream = savedDS;
    }
  });

  it('validates OPF manifest items in linear time without ReDoS on unclosed item tags', () => {
    const buildOpfZip = (opfXml: string) =>
      buildTestZip([
        { name: 'mimetype', data: ENCODER.encode('application/epub+zip') },
        {
          name: 'META-INF/container.xml',
          data: ENCODER.encode(
            '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'
          ),
        },
        { name: 'OEBPS/content.opf', data: ENCODER.encode(opfXml) },
        { name: 'OEBPS/nav.xhtml', data: ENCODER.encode('<nav epub:type="toc"></nav>') },
        {
          name: 'OEBPS/toc.ncx',
          data: ENCODER.encode(
            '<ncx><head><meta name="dtb:uid" content="uid-1"/></head><navMap></navMap></ncx>'
          ),
        },
      ]);

    const unclosedSpacesZip = buildOpfZip(
      `<package><metadata><dc:identifier>uid-1</dc:identifier></metadata><manifest><item${' '.repeat(2000)}a`
    );
    const repeatedOpenZip = buildOpfZip(
      `<package><metadata><dc:identifier>uid-1</dc:identifier></metadata><manifest>${'<item '.repeat(2000)}`
    );

    const t0 = performance.now();
    const res1 = validateEpubPackage(unclosedSpacesZip);
    const res2 = validateEpubPackage(repeatedOpenZip);
    const elapsedMs = performance.now() - t0;

    expect(res1.valid).toBe(false);
    expect(res2.valid).toBe(false);
    expect(elapsedMs).toBeLessThan(100);

    // Ensure valid self-closing and open/close <item> tags still parse identically
    const validItemsZip = buildOpfZip(
      `<package><metadata><dc:identifier>uid-1</dc:identifier></metadata><manifest><items id="ignored"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" /><item id="bad" href="missing.webp" media-type="image/webp"></item></manifest><spine toc="ncx"/></package>`
    );
    const parsed = validateEpubPackage(validItemsZip);
    expect(parsed.hasNavXhtml).toBe(true);
    expect(parsed.hasTocNcx).toBe(true);
    expect(parsed.webpEntries).toContain('manifest:missing.webp');
    expect(parsed.brokenLinks).toContain('OEBPS/content.opf -> missing.webp');
  });
});

describe('epubVolumePlanner uncovered branch behaviors', () => {
  it('plans empty, single-volume, cached-media, data-URI, and multi-volume chapter/unit/spouse splits', () => {
    const emptyPlan = planEpubVolumes(makeIr({ volumes: [] }));
    expect(emptyPlan.totalVolumes).toBe(1);
    expect(emptyPlan.volumes[0]?.personRangeLabel).toBe('Empty volume');

    const p1 = makeDossier({
      id: 'p1',
      displayName: 'Sidney Jones',
      birthYear: 1850,
      deathYear: 1850,
      registerNumber: '1',
      portraitFile: '/img/shared.jpg',
      partnerOfPersonId: 'p2',
      vitalPlaceIds: ['plc_1'],
      inlineExhibits: [
        {
          figNum: 1,
          mediaId: 'm1',
          file: '/img/shared.jpg',
          placement: 'continuation',
          layout: 'landscape-card',
          aspectRatio: 1.5,
          footnoteNums: [1],
          provenanceLine: 'P',
          caption: 'C',
        },
        {
          figNum: 2,
          mediaId: 'm2',
          file: 'data:image/png;base64,AAAA',
          placement: 'continuation',
          layout: 'landscape-card',
          aspectRatio: 1.5,
          footnoteNums: [],
          provenanceLine: '',
          caption: '',
        },
        {
          figNum: 3,
          mediaId: 'm3',
          file: 'data:image/png',
          placement: 'continuation',
          layout: 'landscape-card',
          aspectRatio: 1.5,
          footnoteNums: [],
          provenanceLine: '',
          caption: '',
        },
      ],
      personExhibitionPlates: [
        {
          plateNumber: 1,
          mediaId: 'pp1',
          file: '/img/plate.jpg',
          title: 'Plate',
          context: 'Ctx',
          metaLine: '',
          rightsLine: '',
          mentionedPlaceIds: ['plc_1'],
        },
      ],
      narrativeBlocks: [
        {
          kind: 'paragraph',
          plainText: 'Narrative text.',
          runs: [
            { kind: 'text', text: 'Narrative text.' },
            { kind: 'cite', citationIndices: [1] },
          ],
          mentionedPlaceIds: ['plc_1'],
        },
      ],
      stubContext: {
        rows: [{ label: 'Note', segments: [{ text: 'Row text' }], placeIds: ['plc_1'] }],
        citedSources: [{ citationNum: 1, formattedText: 'Src 1', formattedHtml: 'Src 1' }],
        archivalScans: ['Scan 1'],
        scanPlaceIds: ['plc_2'],
      },
      events: [
        {
          id: 'e1',
          kind: 'birth',
          dateLabel: '1850',
          sortYear: 1850,
          placeIds: ['plc_1'],
          citationIndices: [1],
        },
      ],
      kinship: {
        parents: [],
        spouses: [{ personId: 'p2', displayName: 'Alex Garcia', inScope: true }],
        children: [],
      },
      citationIndices: [1],
    });
    const p2 = makeDossier({
      id: 'p2',
      displayName: 'Alex Garcia',
      birthYear: 1860,
      deathYear: 1845,
      registerNumber: '2',
      isInlinePartner: true,
      partnerOfPersonId: 'p1',
      portraitFile: '/img/missing.jpg',
      citationIndices: [2],
    });
    const p3 = makeDossier({
      id: 'p3',
      displayName: 'Zhang Wei',
      birthYear: 1870,
      deathYear: 1930,
      registerNumber: '3',
      portraitFile: '/img/big-1.jpg',
      citationIndices: [3],
    });
    const p4 = makeDossier({
      id: 'p4',
      displayName: 'Morgan Lee',
      birthYear: 1880,
      deathYear: 1940,
      registerNumber: '4',
      portraitFile: '/img/big-2.jpg',
      citationIndices: [4],
    });

    const ir = makeIr({
      gazetteer: [
        {
          id: 'plc_1',
          name: 'Springfield',
          thumbnailFile: '/img/gaz.jpg',
          summary: 'Town',
          linkedPeopleCount: 1,
          linkedPersonIds: ['p1', 'p1'],
        },
        { id: 'plc_2', name: 'Oak Ridge', linkedPeopleCount: 0 },
      ],
      endnotes: [
        { index: 1, sourceId: 's1', title: 'S1' },
        { index: 2, sourceId: 's2', title: 'S2' },
        { index: 3, sourceId: 's3', title: 'S3' },
        { index: 4, sourceId: 's4', title: 'S4' },
      ],
      volumes: [
        {
          volumeNumber: 1,
          totalVolumes: 1,
          volumeTitle: 'Vol 1',
          yearSpan: '1845–1940',
          personRangeLabel: 'Sidney Jones – Morgan Lee',
          chapters: [
            { id: 'ch1', number: 1, title: 'Ch 1', people: [p1, p2] },
            { id: 'ch2', number: 2, title: 'Ch 2', people: [p3] },
            { id: 'ch3', number: 3, title: 'Ch 3', people: [p4] },
          ],
          galleryPlates: [
            {
              plateNumber: 1,
              mediaId: 'gp1',
              file: '/img/unattr.jpg',
              title: 'Unattr',
              context: '',
              metaLine: '',
              rightsLine: '',
            },
            {
              plateNumber: 2,
              mediaId: 'gp2',
              file: '/img/attr.jpg',
              title: 'Attr',
              context: '',
              metaLine: '',
              rightsLine: '',
              mentionedPersonIds: ['p1', 'p1', 'p3'],
            },
          ],
          photoPlates: [],
          estimatedPages: 20,
          personCount: 4,
        },
      ],
    });

    // Map media measurements + resolveMediaAsset fallback + missing file
    const mediaMap = new Map<string, number | { readonly bytes: number; readonly sha256?: string }>([
      ['/img/shared.jpg', { bytes: 200_000, sha256: 'abc' }],
      ['/img/plate.jpg', { bytes: 200_000 }],
      ['/img/big-1.jpg', 250_000],
    ]);
    const planMap = planEpubVolumes(ir, {
      mediaBytesByFile: mediaMap,
      resolveMediaAsset: (file) => {
        if (file === '/img/big-2.jpg') return { bytes: makeFakeJpeg(1, 250_000), mediaType: 'image/jpeg' };
        if (file === '/img/missing.jpg') return null;
        return null;
      },
      maxBytes: 420_000,
    });
    expect(planMap.totalVolumes).toBeGreaterThanOrEqual(2);

    // Oversized spouse pair + oversized single dossier triggers warnings and subdivision
    const hugePlan = planEpubVolumes(ir, {
      mediaBytesByFile: {
        '/img/shared.jpg': 300_000,
        '/img/plate.jpg': 300_000,
        '/img/big-1.jpg': 300_000,
        '/img/big-2.jpg': 300_000,
      },
      maxBytes: 350_000,
    });
    expect(hugePlan.warnings.length).toBeGreaterThan(0);

    // Single-volume slicing returns original IR; unknown volume throws
    const singlePlan = planEpubVolumes(ir, { maxBytes: 50_000_000 });
    expect(sliceBookIrForEpubVolume(ir, singlePlan, 1)).toBe(ir);
    expect(() => sliceBookIrForEpubVolume(ir, planMap, 99)).toThrow(/not found/);
  });

  it('slices private-edition multi-volume IR with living ledger, index, plates, and emits sync & async sets', async () => {
    const p1 = makeDossier({
      id: 'p1',
      displayName: 'Sidney Jones',
      registerNumber: '1',
      portraitFile: '/media/p1.jpg',
      narrativeBlocks: [
        { kind: 'paragraph', plainText: 'Note', runs: [{ kind: 'cite', citationIndices: [2, 99] }] },
      ],
      inlineExhibits: [
        {
          figNum: 1,
          mediaId: 'ex1',
          file: '/media/p1.jpg',
          placement: 'continuation',
          layout: 'landscape-card',
          aspectRatio: 1.5,
          footnoteNums: [2],
          provenanceLine: '',
          caption: 'Ex 1',
        },
      ],
      stubContext: {
        rows: [],
        citedSources: [
          { citationNum: 2, formattedText: 'S2', formattedHtml: 'S2' },
          { citationNum: null, formattedText: 'None', formattedHtml: 'None' },
        ],
        archivalScans: [],
      },
      citationIndices: [2],
    });
    const p2 = makeDossier({
      id: 'p2',
      displayName: 'Alex Garcia',
      registerNumber: '2',
      portraitFile: '/media/p2.webp',
      citationIndices: [1],
    });

    const ir = makeIr({
      edition: 'private',
      frontispiece: { mediaId: 'fp', file: '/media/fp.jpg', caption: 'FP', metaParts: [], maxWidthIn: 4 },
      gazetteer: [
        {
          id: 'plc_1',
          name: 'Town 1',
          thumbnailFile: '/media/gaz1.jpg',
          linkedPeopleCount: 1,
          linkedPersonIds: ['p1'],
        },
      ],
      livingLedger: [
        {
          id: 'liv_conn',
          displayName: 'Taylor Brown',
          givenName: 'Taylor',
          surname: 'Brown',
          birthYear: 1995,
          parents: [{ personId: 'p1', displayName: 'Sidney Jones', inScope: true }],
          spouses: [],
          children: [],
          siblings: [],
        },
        {
          id: 'liv_orphan',
          displayName: 'Morgan Lee',
          givenName: 'Morgan',
          surname: 'Lee',
          birthYear: 2000,
          parents: [],
          spouses: [],
          children: [],
          siblings: [],
        },
      ],
      indexEntries: [
        {
          term: 'Jones',
          category: 'person',
          letter: 'J',
          sortKey: 'jones',
          principalPersonId: 'p1',
          mentioningPersonIds: [],
        },
        {
          term: 'Pair',
          category: 'person',
          letter: 'P',
          sortKey: 'pair',
          principalPersonIds: ['p2'],
          mentioningPersonIds: [],
        },
        { term: 'Mention', category: 'person', letter: 'M', sortKey: 'mention', mentioningPersonIds: ['p1'] },
        {
          term: 'Living',
          category: 'person',
          letter: 'L',
          sortKey: 'living',
          livingLedgerPersonId: 'liv_orphan',
          mentioningPersonIds: [],
        },
        {
          term: 'Town',
          category: 'place',
          letter: 'T',
          sortKey: 'town',
          principalPlaceId: 'plc_1',
          mentioningPersonIds: [],
        },
        {
          term: 'Unused',
          category: 'person',
          letter: 'U',
          sortKey: 'unused',
          mentioningPersonIds: ['nonexistent'],
        },
      ],
      endnotes: [
        { index: 1, sourceId: 's1', title: 'S1' },
        { index: 2, sourceId: 's2', title: 'S2' },
      ],
      volumes: [
        {
          volumeNumber: 1,
          totalVolumes: 2,
          volumeTitle: 'V1',
          yearSpan: '1850',
          personRangeLabel: 'Sidney Jones',
          registerRangeLabel: '#1',
          chapters: [{ id: 'c1', number: 1, title: 'C1', people: [p1] }],
          galleryPlates: [
            {
              plateNumber: 1,
              mediaId: 'gp',
              file: '/media/gp.jpg',
              title: 'GP',
              context: '',
              metaLine: '',
              rightsLine: '',
            },
          ],
          photoPlates: [],
          estimatedPages: 12,
          personCount: 1,
        },
        {
          volumeNumber: 2,
          totalVolumes: 2,
          volumeTitle: 'V2',
          yearSpan: '1860',
          personRangeLabel: 'Alex Garcia',
          chapters: [{ id: 'c2', number: 2, title: 'C2', people: [p2] }],
          photoPlates: [],
          estimatedPages: 12,
          personCount: 1,
        },
      ],
    });

    let resolverSeed = 10;
    const bytesByFile = new Map<string, Uint8Array>();
    const resolver = (f: string): EpubResolvedMediaAsset | null => {
      if (f === '/media/p2.webp') return { bytes: makeFakeWebp(), mediaType: 'image/webp' };
      let data = bytesByFile.get(f);
      if (!data) {
        resolverSeed += 1;
        data = makeFakeJpeg(resolverSeed, 220_000);
        bytesByFile.set(f, data);
      }
      return { bytes: data, mediaType: 'image/jpeg' };
    };

    const setSync = emitMultiVolumeEpubSet(ir, {
      resolveMediaAsset: resolver,
      maxBytes: 420_000,
      includeBundleZip: false,
      coverImageForVolume: () => ({ bytes: makeFakePng(7, 64), mediaType: 'image/png' }),
    });
    expect(setSync.volumes.length).toBeGreaterThanOrEqual(2);
    expect(setSync.bundleZip).toBeUndefined();
    expect(setSync.warnings.some((w) => w.includes('webp'))).toBe(true);

    const setAsync = await emitMultiVolumeEpubSetAsync(ir, {
      resolveMediaAsset: resolver,
      maxBytes: 420_000,
      coverImageForVolume: async () => ({ bytes: makeFakePng(8, 64), mediaType: 'image/png' }),
    });
    expect(setAsync.volumes.length).toBeGreaterThanOrEqual(2);
    expect(setAsync.bundleZip).toBeDefined();
    expect(setAsync.warnings.some((w) => w.includes('webp'))).toBe(true);

    const singleAsync = await emitMultiVolumeEpubSetAsync(ir, {
      resolveMediaAsset: () => ({ bytes: makeFakeJpeg(1, 100), mediaType: 'image/jpeg' }),
      maxBytes: 50_000_000,
      volumeContext: { volumeNumber: 1, totalVolumes: 1 },
    });
    expect(singleAsync.volumes).toHaveLength(1);
  });

  it('nudges spouse pairs across adjacent PDF volume boundaries to keep partners united', () => {
    const mk = (id: string, name: string, file: string, spouseId?: string) =>
      makeDossier({
        id,
        displayName: name,
        portraitFile: file,
        kinship: spouseId
          ? {
              parents: [],
              spouses: [{ personId: spouseId, displayName: spouseId, inScope: true }],
              children: [],
            }
          : undefined,
      });

    // Two PDF volumes that each fit <= maxBytes individually? No, make one oversized to hit Path 3.
    const ir = makeIr({
      volumes: [
        {
          volumeNumber: 1,
          totalVolumes: 2,
          volumeTitle: 'V1',
          yearSpan: '1850',
          personRangeLabel: 'A – B',
          chapters: [
            {
              id: 'c1',
              number: 1,
              title: 'C1',
              people: [mk('a1', 'Sidney Jones', '/n/a1.jpg'), mk('a2', 'Alex Garcia', '/n/a2.jpg', 'b1')],
            },
          ],
          photoPlates: [],
          estimatedPages: 10,
          personCount: 2,
        },
        {
          volumeNumber: 2,
          totalVolumes: 2,
          volumeTitle: 'V2',
          yearSpan: '1860',
          personRangeLabel: 'C – D',
          chapters: [
            {
              id: 'c2',
              number: 2,
              title: 'C2',
              people: [mk('b1', 'Zhang Wei', '/n/b1.jpg', 'a2'), mk('b2', 'Morgan Lee', '/n/b2.jpg')],
            },
          ],
          photoPlates: [],
          estimatedPages: 10,
          personCount: 2,
        },
      ],
    });

    // L2R smaller: a1=10k, a2=10k, b1=10k, b2=10k with maxBytes=420_000 -> wait, need > maxBytes total and 1 vol > maxBytes
    const l2rPlan = planEpubVolumes(ir, {
      mediaBytesByFile: {
        '/n/a1.jpg': 120_000,
        '/n/a2.jpg': 60_000,
        '/n/b1.jpg': 10_000,
        '/n/b2.jpg': 10_000,
      },
      maxBytes: 300_000,
    });
    // a2 and b1 should end up together in one volume when they fit.
    const a2Id = 'a2';
    const b1Id = 'b1';
    expect(l2rPlan.personVolumeMap[a2Id]).toBe(l2rPlan.personVolumeMap[b1Id]);

    const r2lPlan = planEpubVolumes(ir, {
      mediaBytesByFile: {
        '/n/a1.jpg': 10_000,
        '/n/a2.jpg': 10_000,
        '/n/b1.jpg': 60_000,
        '/n/b2.jpg': 120_000,
      },
      maxBytes: 300_000,
    });
    expect(r2lPlan.personVolumeMap[a2Id]).toBe(r2lPlan.personVolumeMap[b1Id]);

    // One-sided L2R only (right bucket cannot donate b1 into left without exceeding maxBytes)
    const l2rOnly = planEpubVolumes(ir, {
      mediaBytesByFile: {
        '/n/a1.jpg': 10_000,
        '/n/a2.jpg': 20_000,
        '/n/b1.jpg': 90_000,
        '/n/b2.jpg': 10_000,
      },
      maxBytes: 310_000,
    });
    expect(l2rOnly.totalVolumes).toBeGreaterThanOrEqual(2);
  });
});

describe('volumePlanner uncovered branch behaviors', () => {
  it('handles image byte estimation edge cases and lineage section branch disambiguation', () => {
    expect(estimateRenderableImageBytes('data:image/png')).toBe(0);
    expect(estimateRenderableImageBytes('data:image/png;base64,iVBORw0KGgo=')).toBeGreaterThan(0);
    expect(estimateRenderableImageBytes('/img/a.jpg', { 'img/a.jpg': 4096 })).toBe(4096);
    expect(estimateRenderableImageBytes('img/b.jpg', { '/img/b.jpg': 2048 })).toBe(2048);
    expect(estimateRenderableImageBytes('/img/missing.jpg')).toBe(DEFAULT_UNPROBED_IMAGE_BYTES);
    expect(estimateRenderableImageBytes('not-a-uri')).toBe(0);

    const siteConfig = makeMinimalSiteConfig();
    const sections = siteConfig.lineageSections;
    const sharedA = sections[1];
    const branchOnly = sections[3];
    if (!sharedA || !branchOnly) throw new Error('missing test sections');

    expect(
      doesPersonMatchLineageSection({ lineage_group: 'shared_grp', branch: 'alder' }, sharedA, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'shared_grp', branch: 'mercer' }, sharedA, sections)
    ).toBe(false);
    expect(doesPersonMatchLineageSection({ lineage_group: '', branch: 'mercer' }, branchOnly, sections)).toBe(
      true
    );
  });

  it('merges tiny century buckets and labels undated/single-year chronological chapters', () => {
    expect(buildChronologicalChapters([], [], [])).toEqual([]);

    const people: Person[] = [
      makePerson('p1', 'Early One', { birth_year: 1790, birth_edtf: '1790' }),
      makePerson('p2', 'Mid One', { birth_year: 1850, birth_edtf: '1850' }),
      makePerson('p3', 'Mid Two', { birth_year: 1855, birth_edtf: '1855' }),
      makePerson('p4', 'Mid Three', { birth_year: 1860, birth_edtf: '1860' }),
      makePerson('p5', 'Late One', { birth_year: 1920, birth_edtf: '1920' }),
      makePerson('p6', 'Undated One', { birth_year: null, birth_edtf: '' }),
    ];
    const chapters = buildChronologicalChapters(people, [], []);
    expect(chapters.length).toBeGreaterThanOrEqual(1);
    expect(chapters[0]?.people.length).toBeGreaterThanOrEqual(3);

    const undatedOnly = buildChronologicalChapters(
      [
        makePerson('u1', 'Undated A', {
          birth_year: null,
          birth_edtf: '',
          death_year: null,
          death_edtf: '',
        }),
        makePerson('u2', 'Undated B', {
          birth_year: null,
          birth_edtf: '',
          death_year: null,
          death_edtf: '',
        }),
        makePerson('u3', 'Undated C', {
          birth_year: null,
          birth_edtf: '',
          death_year: null,
          death_edtf: '',
        }),
      ],
      [],
      []
    );
    expect(undatedOnly[0]?.title).toContain('Documented Family Chronicle');

    // Multiple centuries where tail is undated and has 3+ entries
    const withUndatedChapter = buildChronologicalChapters(
      [
        makePerson('c1', 'C1', { birth_year: 1810, birth_edtf: '1810' }),
        makePerson('c2', 'C2', { birth_year: 1820, birth_edtf: '1820' }),
        makePerson('c3', 'C3', { birth_year: 1830, birth_edtf: '1830' }),
        makePerson('c4', 'C4', {
          birth_year: null,
          birth_edtf: '',
          death_year: null,
          death_edtf: '',
        }),
        makePerson('c5', 'C5', {
          birth_year: null,
          birth_edtf: '',
          death_year: null,
          death_edtf: '',
        }),
        makePerson('c6', 'C6', {
          birth_year: null,
          birth_edtf: '',
          death_year: null,
          death_edtf: '',
        }),
      ],
      [],
      []
    );
    expect(withUndatedChapter.some((c) => c.title.includes('Additional Documented Relatives'))).toBe(true);

    // Exercise century ordinal branches across 14th-22nd centuries (3 people per century so none merge)
    const centuries = [1350, 1450, 1550, 1650, 1750, 1850, 1950, 2050];
    const multiCentury: Person[] = centuries.flatMap((base, ci) =>
      [0, 1, 2].map((k) =>
        makePerson(`cen_${ci}_${k}`, `Member ${ci}-${k}`, {
          birth_year: base + k * 5,
          birth_edtf: `${base + k * 5}`,
          death_year: base + 60,
          death_edtf: `${base + 60}`,
        })
      )
    );
    const multiCh = buildChronologicalChapters(multiCentury, [], []);
    expect(multiCh.length).toBeGreaterThanOrEqual(6);
  });

  it('filters bundles using object source refs, inline citation media tokens, place ancestors, and preserves ancestralContext', () => {
    const p1 = makePerson('p1', 'Sidney Jones', { primary_place_id: 'plc_1' });
    const p2 = makePerson('p2', 'Alex Garcia');
    const plc1: Place = {
      id: 'plc_1',
      slug: 'springfield',
      name: 'Springfield',
      full_name: 'Springfield, IL',
      place_type: 'town',
      lat: 39.78,
      lng: -89.65,
      parent_id: 'plc_anc',
      summary: 'Capital city',
    };
    const plcAnc: Place = {
      id: 'plc_anc',
      slug: 'illinois',
      name: 'Illinois',
      full_name: 'Illinois, USA',
      place_type: 'state',
      lat: 40.0,
      lng: -89.0,
      parent_id: null,
      summary: 'State',
    };
    const src1: SourceRecord = {
      id: 'src_1',
      citation: 'Record 1',
      author: 'Clerk',
      publisher: null,
      source_type: 'census',
      repository: 'Archive',
      url: null,
      has_primary_source: true,
    };
    const src2: SourceRecord = {
      id: 'src_2',
      citation: 'Record 2',
      author: null,
      publisher: null,
      source_type: 'vital',
      repository: 'Archive',
      url: null,
      has_primary_source: true,
    };
    const med1: MediaItem = {
      id: 'med_1',
      file: '/media/scan.jpg',
      kind: 'record_scan',
      caption: 'Scan',
      person_ids: [],
      event_id: 'evt_1',
      source_id: 'src_2',
    };
    const evt1: ArchiveEvent = {
      id: 'evt_1',
      title: 'Record',
      scope: 'personal',
      event_kind: 'point_event',
      category: 'life_milestone',
      edtf_date: '1870',
      alternate_dates: [],
      place_id: 'plc_1',
      place_precision: 'city',
      summary: 'Event',
      severity_rank: 1,
      participants: [{ person_id: 'p1', role: 'primary' }],
      sources: [{ source_id: 'src_1', confidence: 'high', citation_detail: 'p.1' }],
      has_primary_source: true,
      time_min: 1870,
      time_max: 1870,
      display_date: '1870',
      year: 1870,
      place_ancestors: ['plc_anc'],
    };
    const nar1: Narrative = {
      id: 'nar_1',
      slug: 'n1',
      kind: 'biography',
      subject_person_id: 'p1',
      title: 'Bio',
      summary: 'Sum',
      body_md: '## Subhead\nProse with [@src_1|med_1] and `per_p1`.',
      date_edtf: '1870',
      person_ids: ['p1'],
      place_ids: ['plc_anc'],
      event_ids: ['evt_1'],
      source_ids: ['src_1'],
      updated_at: '2026-01-01T00:00:00Z',
      has_primary_source: true,
      extensions: {},
    };

    const bundle = makeEmptyBundle({
      people: [p1, p2],
      places: [plc1, plcAnc],
      sources: [src1, src2],
      media: [med1],
      events: [evt1],
      narratives: [nar1],
    });

    const scoped1 = filterBundleForBookVolume(bundle, ['p1']);
    expect(scoped1.people).toHaveLength(1);
    expect(scoped1.sources.map((s) => s.id).sort()).toEqual(['src_1', 'src_2']);
    expect(scoped1.places.map((p) => p.id).sort()).toEqual(['plc_1', 'plc_anc']);
    expect(scoped1.media?.map((m) => m.id)).toEqual(['med_1']);

    const scoped2 = filterBundleForBookVolume(scoped1, ['p1']);
    expect(scoped2.ancestralContext?.people).toHaveLength(2);

    // Exercise collectSourceRefs with `{ id }` object and non-array input
    const evtMixed = {
      ...evt1,
      id: 'evt_mixed',
      sources: [{ id: 'src_2' }, 'src_1'] as unknown as ArchiveEvent['sources'],
    };
    const narBadRefs = {
      ...nar1,
      id: 'nar_bad',
      source_ids: null as unknown as Narrative['source_ids'],
    };
    const mixedScoped = filterBundleForBookVolume(
      makeEmptyBundle({
        people: [p1, p2],
        sources: [src1, src2],
        events: [evtMixed],
        narratives: [narBadRefs],
      }),
      ['p1']
    );
    expect(mixedScoped.sources.map((s) => s.id).sort()).toEqual(['src_1', 'src_2']);
  });

  it('plans volumes with media overflow, spouse-pair boundary nudges, branch filtering, and empty results', () => {
    const siteConfig = makeMinimalSiteConfig();
    const livingOnly = makeEmptyBundle({
      people: [makePerson('liv1', 'Living One', { is_living: true })],
    });
    const emptyPlan = planArchivalBookVolumes({ bundle: livingOnly, siteConfig });
    expect(emptyPlan.totalPeopleCount).toBe(0);
    expect(emptyPlan.volumes).toEqual([]);

    const privatePlan = planArchivalBookVolumes({
      bundle: livingOnly,
      siteConfig,
      options: { edition: 'private', includeLiving: true, branchId: 'alder' },
    });
    expect(privatePlan.totalPeopleCount).toBe(1);

    // Media-overflow multi-volume plan with spouse pair at the split boundary and multiple media kinds
    const people = Array.from({ length: 10 }, (_, i) =>
      makePerson(`p_${i + 1}`, `Relative ${i + 1} Alder`, {
        birth_year: 1798 + i * 20,
        birth_edtf: `${1798 + i * 20}`,
        event_count: 10,
        primary_place_id: 'plc_1',
        portrait_url: `/media/portrait_${i + 1}.jpg`,
      })
    );
    const sources: SourceRecord[] = [
      {
        id: 'src_1',
        citation: 'Archive Record 1',
        author: 'Clerk',
        publisher: null,
        source_type: 'census',
        repository: 'Repo',
        url: null,
        has_primary_source: true,
      },
    ];
    const places: Place[] = [
      {
        id: 'plc_1',
        slug: 'springfield',
        name: 'Springfield',
        full_name: 'Springfield, IL',
        place_type: 'town',
        lat: 39.78,
        lng: -89.65,
        parent_id: null,
        summary: 'City',
      },
    ];
    const media: MediaItem[] = people.flatMap((p, i): MediaItem[] => [
      {
        id: `m_p_${i}`,
        file: `/media/portrait_${i + 1}.jpg`,
        kind: 'portrait',
        caption: 'Portrait',
        person_ids: [p.id],
        source_id: 'src_1',
      },
      {
        id: `m_b_${i}`,
        file: `/media/ex_${i + 1}.jpg`,
        kind: 'family_photo',
        caption: 'Photo',
        person_ids: [p.id],
      },
      {
        id: `m_bad_${i}`,
        file: 'invalid-path',
        kind: 'family_photo',
        caption: 'Bad',
        person_ids: [p.id],
      },
    ]);
    const mediaBytesByFile: Record<string, number> = {};
    for (let i = 1; i <= 10; i += 1) {
      mediaBytesByFile[`/media/portrait_${i}.jpg`] = 4_000_000;
      mediaBytesByFile[`/media/ex_${i}.jpg`] = 4_000_000;
    }

    const bundle = makeEmptyBundle({
      people,
      sources,
      places,
      media,
      kinship: [{ from: 'p_5', to: 'p_6', relation: 'spouse' }],
      narratives: [
        {
          id: 'n1',
          slug: 'n1',
          kind: 'biography',
          subject_person_id: 'p_1',
          title: 'Bio',
          summary: 'Sum',
          body_md: '',
          date_edtf: '1800',
          person_ids: ['p_1'],
          place_ids: ['plc_1'],
          event_ids: [],
          source_ids: ['src_1'],
          updated_at: '2026-01-01T00:00:00Z',
          has_primary_source: true,
          extensions: {},
        },
      ],
    });

    const plan = planArchivalBookVolumes({
      bundle,
      siteConfig,
      mediaBytesByFile,
      targetVolumeMediaBytes: 18_000_000,
      maxVolumeMediaBytes: 24_000_000,
      options: { trimPreset: 'small-9x7-landscape' },
    });
    expect(plan.isMultiVolume).toBe(true);
    expect(plan.totalVolumes).toBeGreaterThanOrEqual(2);
    expect(plan.volumes.every((v) => v.title.startsWith('Volume '))).toBe(true);
  });
});

describe('Slicing-by-8 CRC32 and fast-path escapeXml parity', () => {
  it('matches IEEE 802.3 zlib.crc32 across empty, short, unaligned, and multi-kilobyte payloads', () => {
    expect(computeEpubCrc32(new Uint8Array(0))).toBe(0x00000000);
    expect(computeEpubCrc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);

    const backing = new Uint8Array(4096);
    for (let i = 0; i < backing.length; i += 1) {
      backing[i] = (i * 131 + 17) & 0xff;
    }
    for (const offset of [0, 1, 2, 3]) {
      for (const len of [0, 1, 2, 3, 4, 7, 8, 15, 16, 17, 23, 24, 31, 32, 33, 63, 64, 65, 257, 2049]) {
        const slice = backing.subarray(offset, offset + len);
        expect(computeEpubCrc32(slice)).toBe(zlib.crc32(slice) >>> 0);
      }
    }
  });

  it('escapes XML metacharacters identically to chained replaceAll while preserving clean strings', () => {
    const clean = 'Sidney Alder · 1790–1858 (Cedar Valley District 1, Vermont)';
    expect(escapeXml(clean)).toBe(clean);
    expect(escapeXml('')).toBe('');

    const samples = [
      'A & B',
      '<tag attr="val" single=\'x\'>body</tag>',
      '&&<<>>""\'\'',
      'Leading "quote" and trailing &',
      "Unicode — “curly” & <plain> '98",
    ];
    for (const s of samples) {
      const expected = s
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
      expect(escapeXml(s)).toBe(expected);
    }
  });
});
