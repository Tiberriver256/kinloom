import zlib from 'node:zlib';
import {
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIntermediateRepresentation,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import {
  buildFallbackEpubCoverPng,
  buildShelfCoverSvg,
  emitEpubFromBookIr,
  emitEpubFromBookIrAsync,
  validateEpubPackage,
  validateEpubPackageAsync,
} from './epubFromIr.js';

interface ParsedZipEntry {
  readonly name: string;
  readonly method: number;
  readonly data: Uint8Array;
}

function readZipEntries(zipBytes: Uint8Array): Map<string, ParsedZipEntry> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, ParsedZipEntry>();
  let offset = 0;

  while (offset + 30 <= zipBytes.byteLength) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = decoder.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const raw = zipBytes.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? new Uint8Array(zlib.inflateRawSync(raw)) : raw;
    entries.set(name, { name, method, data });
    offset = dataStart + compressedSize;
  }

  return entries;
}

function makeFakeWebpBytes(): Uint8Array {
  // Valid RIFF....WEBP header
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 0x0e,
    0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a,
  ]);
}

function makeFakeJpegBytes(seed: number): Uint8Array {
  const bytes = new Uint8Array(64);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < 62; i += 1) {
    bytes[i] = (seed * 19 + i) & 0xff;
  }
  bytes[62] = 0xff;
  bytes[63] = 0xd9;
  return bytes;
}

function makeCraftFixtureIr(): BookIntermediateRepresentation {
  return {
    schemaVersion: BOOK_IR_SCHEMA_VERSION,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    contentHash: 'sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
    title: 'The Alder Craft Chronicle',
    subtitle: 'Synthetic typography, dark-mode, and Kindle KFX test monograph',
    familyName: 'Alder Family',
    edition: 'public',
    generatedAt: '2026-12-20T00:00:00Z',
    privacyNotice: 'Public-domain synthetic test archive.',
    stats: {
      includedPeople: 2,
      excludedLivingPeople: 0,
      includedEvents: 1,
      includedPlaces: 1,
      includedSources: 1,
      includedMedia: 3,
      excludedLivingMedia: 0,
    },
    frontispiece: {
      mediaId: 'med-fp',
      file: '/media/frontispiece.jpg',
      caption: 'Alder Homestead, circa 1890.',
      metaParts: ['Springfield, Illinois.'],
      linkedPersonId: 'p-sidney',
      maxWidthIn: 4.5,
    },
    preface: {
      heading: 'Archival Preface & Methodology',
      subtitle: 'Editorial standards and synthetic archive inventory',
      openingParagraph: 'This volume records the synthetic Alder line.',
      privacyParagraph: 'Living individuals are omitted from public editions.',
      conventionsBody: 'Dates use c. 1890 when approximate.',
      gpsBody: 'Evidence follows the Genealogical Proof Standard.',
      inventoryRows: [
        { category: 'Biographical Dossiers', count: 2 },
        { category: 'Cited Sources', count: 1 },
      ],
      confidenceTiers: [
        { tier: 'confirmed', label: 'Confirmed', description: 'Direct original record.' },
        { tier: 'inferred', label: 'Inferred', description: 'Indirect correlated evidence.' },
      ],
    },
    overview: {
      heading: 'Family Overview & Synoptic Timeline',
      subtitle: '1850–1960',
      timelineSvgByTrim: {
        'trade-6x9':
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 330 220" role="img" aria-label="Compact Trade Timeline"><text font-family="\'Caladea\', serif" x="10" y="20">1850</text></svg>',
        'quarto-8.5x11':
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 308"><text x="10" y="20">Wide Quarto Timeline</text></svg>',
      },
      milestonesByTrim: {
        'trade-6x9': [{ id: 'm1', year: '1890', body: 'Settled in Springfield', placeLabel: 'Springfield' }],
        'quarto-8.5x11': [{ id: 'm1', year: '1890', body: 'Wide milestone' }],
      },
    },
    pedigreePlatesByTrim: {
      'trade-6x9': [
        {
          plateId: 'ped-1',
          heading: 'Alder Pedigree Chart 1',
          subtitle: 'Compact 6x9 trade edition',
          chartCodes: ['C1'],
          svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 336 260" role="img" aria-label="Alder Pedigree Chart 1"><text font-family="\'Caladea\', serif">Ch. 2·{{CHART_PG:C2}}→</text><text font-family="\'DejaVu Sans Mono\', monospace">1850</text></svg>',
        },
      ],
      'us-letter-landscape': [
        {
          plateId: 'ped-1',
          heading: 'Alder Pedigree Chart 1',
          subtitle: 'Wide landscape edition',
          chartCodes: ['C1'],
          svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 668 420"><text>Wide Landscape</text></svg>',
        },
      ],
    },
    migrationAtlasByTrim: {
      'trade-6x9': {
        heading: 'Archival Migration Atlas',
        subtitle: 'Compact atlas',
        stopCount: 1,
        geolocatedPlaceCount: 1,
        segmentCount: 0,
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 336 220"><rect fill="#9A7434" width="10" height="10"/></svg>',
        stopNumberByPlaceId: { 'pl-springfield': 1 },
        stopColorByPlaceId: { 'pl-springfield': '#9A7434' },
      },
    },
    volumes: [
      {
        volumeNumber: 1,
        totalVolumes: 1,
        volumeTitle: 'The Alder Craft Chronicle',
        yearSpan: '1850–1960',
        personRangeLabel: 'Sidney Alder – Clara Alder',
        chapters: [
          {
            id: 'ch-1',
            number: 1,
            romanNumeral: 'I',
            title: 'Founders',
            errataEntries: [
              {
                personId: 'p-sidney',
                displayName: 'Sidney Alder',
                registerNumber: '1',
                priorVolumeNumber: 1,
                priorEditionYear: 2024,
                changes: ['Confirmed exact birth date from parish register'],
              },
            ],
            people: [
              {
                id: 'p-sidney',
                dossierNumber: 1,
                registerNumber: '1',
                displayName: 'Sidney Alder',
                sortName: 'Alder, Sidney',
                lifespan: '1850–1925',
                birthYear: 1850,
                deathYear: 1925,
                portraitFile: '/media/sidney-portrait.jpg',
                portraitCaption: 'Sidney Alder, studio portrait.',
                portraitProvenance: 'Alder Family Collection.',
                parentNames: [],
                spouseNames: [],
                childNames: ['Clara Alder'],
                lineageContext: {
                  kickerLabel: 'Direct Ancestor',
                  summaryText: 'Progenitor of the Alder line.',
                  anchorPersonId: 'p-clara',
                },
                biographyParagraphs: ['Sidney Alder lived in Springfield.'],
                narrativeBlocks: [
                  {
                    kind: 'paragraph',
                    plainText: 'Sidney Alder lived in Springfield.',
                    runs: [
                      { kind: 'text', text: 'Sidney Alder lived in Springfield' },
                      { kind: 'cite', citationIndices: [1] },
                      { kind: 'text', text: ' ' },
                      { kind: 'fig-callout', text: '(See Fig. 1)', figNums: [1] },
                      { kind: 'text', text: ' ' },
                      { kind: 'fig-callout', text: '(See Fig. 2)', figNums: [2] },
                    ],
                    dropCap: true,
                  },
                ],
                inlineExhibits: [
                  {
                    figNum: 1,
                    mediaId: 'med-ex-1',
                    file: '/media/exhibit-present.jpg',
                    placement: 'continuation',
                    afterBlockIndex: 0,
                    layout: 'landscape-card',
                    aspectRatio: 1.5,
                    footnoteNums: [1],
                    provenanceLine: 'National Archives',
                    caption: '1900 census household entry for Sidney Alder in Springfield',
                  },
                  {
                    figNum: 2,
                    mediaId: 'med-ex-missing',
                    file: '/media/exhibit-missing.jpg',
                    placement: 'continuation',
                    afterBlockIndex: 0,
                    layout: 'landscape-card',
                    aspectRatio: 1.5,
                    footnoteNums: [],
                    provenanceLine: 'Missing Scan',
                    caption: 'Missing exhibit that must not leave an empty figure block',
                  },
                ],
                personExhibitionPlates: [
                  {
                    plateNumber: 1,
                    mediaId: 'med-plate-1',
                    file: '/media/plate-1.jpg',
                    title: 'Maple Street Timber Workshop',
                    context: 'Photographed in 1900',
                    metaLine: 'Springfield Historical Society',
                    rightsLine: 'Public domain',
                  },
                ],
                events: [
                  {
                    id: 'ev-1',
                    kind: 'residence',
                    dateLabel: '1900-06-01',
                    sortYear: 1900,
                    titleLabel: 'Alder Homestead on Maple Street',
                    placeLabel: 'Springfield',
                    placeIds: ['pl-springfield'],
                    confidenceTier: 'confirmed',
                    confidenceLabel: 'Confirmed',
                    citationIndices: [1],
                  },
                ],
                media: [],
                citationIndices: [1],
                estimatedLines: 40,
              },
              {
                id: 'p-clara',
                dossierNumber: 2,
                registerNumber: '2',
                displayName: 'Clara Alder',
                sortName: 'Alder, Clara',
                lifespan: '1882–1960',
                birthYear: 1882,
                deathYear: 1960,
                portraitFile: '/media/clara-duplicate.jpg',
                parentNames: ['Sidney Alder'],
                spouseNames: [],
                childNames: [],
                biographyParagraphs: [],
                stubContext: {
                  rows: [{ label: 'Residence', segments: [{ text: 'Springfield' }] }],
                  citedSources: [
                    {
                      citationNum: 1,
                      formattedText: '1900 U.S. Federal Census.',
                      formattedHtml: '1900 U.S. Federal Census.',
                    },
                  ],
                  archivalScans: [],
                },
                events: [],
                media: [],
                citationIndices: [1],
                estimatedLines: 15,
              },
            ],
          },
        ],
        photoPlates: [],
        galleryPlates: [
          {
            plateNumber: 2,
            mediaId: 'med-gal-1',
            file: '/media/gallery-1.jpg',
            title: 'Springfield Town Square',
            context: 'circa 1905',
            metaLine: 'Public archive',
            rightsLine: 'Public domain',
          },
        ],
        estimatedPages: 24,
        personCount: 2,
      },
    ],
    gazetteer: [
      {
        id: 'pl-springfield',
        name: 'Springfield',
        fullName: 'Springfield, Sangamon County, Illinois',
        stopNumber: 1,
        stopColor: '#9A7434',
        linkedPeopleCount: 2,
        linkedPersonIds: ['p-sidney', 'p-clara'],
      },
    ],
    endnotes: [
      {
        index: 1,
        sourceId: 'src-1',
        title: '1900 U.S. Federal Census',
        formattedText: '1900 U.S. Federal Census, Sangamon County, Illinois.',
      },
    ],
    indexEntries: [
      {
        term: 'Alder, Sidney',
        category: 'person',
        letter: 'A',
        sortKey: 'alder, sidney',
        principalPersonId: 'p-sidney',
        mentioningPersonIds: [],
      },
    ],
  };
}

describe('EPUB craft, typography, Kindle KFX guards, WebP rejection, and validation', () => {
  it('enforces all 10 craft and typography guards from the e-reader audit', () => {
    const ir = makeCraftFixtureIr();
    const sharedJpeg = makeFakeJpegBytes(11);
    const epub = emitEpubFromBookIr(ir, {
      resolveMediaAsset: (file) => {
        if (file === '/media/exhibit-missing.jpg') return null;
        if (file === '/media/sidney-portrait.jpg' || file === '/media/clara-duplicate.jpg') {
          return { bytes: sharedJpeg, mediaType: 'image/jpeg' };
        }
        return { bytes: makeFakeJpegBytes(file.length), mediaType: 'image/jpeg' };
      },
    });

    const validation = validateEpubPackage(epub.bytes);
    expect(validation.errors).toEqual([]);
    expect(validation.valid).toBe(true);

    const entries = readZipEntries(epub.bytes);
    const css = new TextDecoder().decode(entries.get('OEBPS/styles.css')?.data);
    const coverXhtml = new TextDecoder().decode(entries.get('OEBPS/cover.xhtml')?.data);
    const frontispieceXhtml = new TextDecoder().decode(entries.get('OEBPS/frontispiece.xhtml')?.data);
    const prefaceXhtml = new TextDecoder().decode(entries.get('OEBPS/preface.xhtml')?.data);
    const overviewXhtml = new TextDecoder().decode(entries.get('OEBPS/overview.xhtml')?.data);
    const ch1Xhtml = new TextDecoder().decode(entries.get('OEBPS/ch-001.xhtml')?.data);
    const endnotesXhtml = new TextDecoder().decode(entries.get('OEBPS/endnotes.xhtml')?.data);
    const navXhtml = new TextDecoder().decode(entries.get('OEBPS/nav.xhtml')?.data);
    const tocNcx = new TextDecoder().decode(entries.get('OEBPS/toc.ncx')?.data);
    const opfXml = new TextDecoder().decode(entries.get('OEBPS/content.opf')?.data);

    // Fix 1: Pop-up footnotes `<aside epub:type="footnote" role="doc-footnote">` & no `<ol class="endnotes-list">`
    expect(endnotesXhtml).toContain('<aside id="endnote-1" epub:type="footnote" role="doc-footnote"');
    expect(endnotesXhtml).toContain('role="doc-endnotes"');
    expect(endnotesXhtml).toContain('role="doc-backlink"');
    expect(endnotesXhtml).not.toContain('<ol class="endnotes-list">');
    expect(ch1Xhtml).toContain('epub:type="noteref" role="doc-noteref"');

    // Fix 2: Dark/Sepia/Gray/E-Ink safe CSS
    expect(css).not.toMatch(/body\{[^}]*font-family:/);
    expect(css).not.toMatch(/body\{[^}]*line-height:/);
    expect(css).not.toMatch(/body\{[^}]*margin:0\.9em/);
    expect(css).not.toContain('background:#f3efe6');
    expect(css).not.toMatch(/h1,h2,h3,h4\{[^}]*color:#1b2a4a/);
    expect(css).toContain('orphans:2;widows:2;');
    expect(css).toMatch(/h1,h2,h3,h4\{[^}]*hyphens:none;/);

    // Fix 3: Zero `vh`, zero `object-fit:contain`, cover-body, figcaption break-before:avoid
    expect(css).not.toMatch(/\d+vh\b/);
    expect(css).not.toContain('object-fit:contain');
    expect(css).toMatch(/figcaption\{[^}]*break-before:avoid;/);
    expect(coverXhtml).toContain('<body class="cover-body">');

    // Fix 4: Zero nested em shrinkage (0.74em / 0.68em), explicit 2-col table classes, semantic errata list
    expect(css).not.toContain('font-size:0.74em');
    expect(css).not.toContain('font-size:0.68em');
    expect(prefaceXhtml).toContain('<table class="inventory-table">');
    expect(overviewXhtml).toContain('<table class="milestones-table">');
    expect(css).toContain('table.inventory-table');
    expect(css).toContain('table.milestones-table');
    expect(css).toContain('table.context-ledger th{width:30%;}');
    const errataSectionMatch = /<section class="errata-section">([\s\S]*?)<\/section>/.exec(ch1Xhtml);
    expect(errataSectionMatch?.[1]).toContain('<ul class="errata-list">');
    expect(errataSectionMatch?.[1]).not.toContain('<table');

    // Fix 5: Prefer compact `trade-6x9` SVGs (330/336pt), inject `<title>`, replace Caladea/DejaVu, strip `·→`
    const pedigreeEntry = [...entries.entries()].find(([k]) => k.endsWith('-pedigree-1.svg'));
    expect(pedigreeEntry).toBeDefined();
    const pedigreeSvg = new TextDecoder().decode(pedigreeEntry![1].data);
    expect(pedigreeSvg).toContain('viewBox="0 0 336 260"');
    expect(pedigreeSvg).toContain('<title>Alder Pedigree Chart 1</title>');
    expect(pedigreeSvg).not.toContain('Caladea');
    expect(pedigreeSvg).not.toContain('DejaVu Sans Mono');
    expect(pedigreeSvg).not.toContain('·→');

    const timelineEntry = [...entries.entries()].find(([k]) => k.endsWith('-synoptic-timeline.svg'));
    expect(timelineEntry).toBeDefined();
    const timelineSvg = new TextDecoder().decode(timelineEntry![1].data);
    expect(timelineSvg).toContain('viewBox="0 0 330 220"');
    expect(timelineSvg).toContain('<title>Compact Trade Timeline</title>');
    expect(timelineSvg).not.toContain('Caladea');

    // Fix 6: 1000x1600 shelf cover SVG with high-contrast VOLUME N OF M badge
    const volCoverSvg = buildShelfCoverSvg(ir, 'Public Archival Edition', {
      volumeNumber: 2,
      totalVolumes: 3,
      yearSpanLabel: '1865–1940',
    });
    expect(volCoverSvg).toContain('viewBox="0 0 1000 1600"');
    expect(volCoverSvg).toContain('width="1000" height="1600"');
    expect(volCoverSvg).toContain('VOLUME 2 OF 3');
    expect(volCoverSvg).toContain('1865–1940');
    expect(volCoverSvg).toContain('fill="#F5F0E6"');
    expect(volCoverSvg).toContain('fill="#1D2D44"');

    // Fix 7: No break-inside:avoid on .chapter-roster or .vital-box
    expect(css).not.toMatch(/\.vital-box[^{]*\{[^}]*break-inside:avoid/);
    expect(css).not.toMatch(/\.chapter-roster[^{]*\{[^}]*break-inside:avoid/);
    expect(css).toContain('.copyright-leaf{page-break-inside:avoid;break-inside:avoid;}');

    // Fix 8: No ::first-letter drop cap, no float:right, inline lineage anchor
    expect(css).not.toContain('::first-letter');
    expect(css).not.toContain('float:right');
    expect(ch1Xhtml).toContain('· <a class="lineage-anchor-link"');

    // Fix 9: 2-level toc.ncx, <spine toc="ncx">, aligned register numbers in nav.xhtml, complete landmarks
    expect(opfXml).toContain('<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>');
    expect(opfXml).toContain('<spine toc="ncx">');
    expect(tocNcx).toContain('<meta name="dtb:depth" content="2"/>');
    expect(tocNcx).toContain('playOrder="1"');
    expect(tocNcx).toContain('1 Sidney Alder');
    expect(navXhtml).toContain('1 Sidney Alder');
    expect(navXhtml).toContain('epub:type="preface"');
    expect(navXhtml).toContain('epub:type="loi"');
    expect(navXhtml).toContain('epub:type="colophon"');

    // Fix 10: No empty proof-exhibit figures, no double periods, descriptive alt, list-style:none, no -0.25em or 22px
    expect(ch1Xhtml).toContain('id="person-p-sidney-fig-1"');
    expect(ch1Xhtml).not.toContain('id="person-p-sidney-fig-2"');
    // Fig. 2 callout degrades to non-broken <span> because Fig. 2 had no image!
    expect(ch1Xhtml).toContain('<span class="fig-callout">(See Fig. 2)</span>');
    expect(ch1Xhtml).toContain('alt="1900 census household entry for Sidney Alder in Springfield"');
    expect(ch1Xhtml).toContain('alt="Maple Street Timber Workshop"');
    expect(ch1Xhtml).not.toContain('Alder Family Collection..');
    expect(frontispieceXhtml).not.toContain('circa 1890..');
    expect(frontispieceXhtml).not.toContain('Illinois..');
    expect(css).not.toContain('margin-top:-0.25em');
    expect(css).not.toContain('22px');
    expect(css).toContain(
      '.gazetteer-list,.tier-list,.errata-list,.index-list{list-style:none;padding-left:0;}'
    );

    // SHA-256 content deduplication: sidney-portrait.jpg and clara-duplicate.jpg share 1 media file!
    const mediaKeys = [...entries.keys()].filter((k) => k.startsWith('OEBPS/media/'));
    expect(
      mediaKeys.filter((k) => k.includes('sidney-portrait') || k.includes('clara-duplicate'))
    ).toHaveLength(1);
  });

  it('supports optional rasterizeSvgPlate hook in both sync and async EPUB emission', async () => {
    const ir = makeCraftFixtureIr();
    const fakePng = buildFallbackEpubCoverPng(64, 64);
    const rasterSpy = vi.fn((_svg: string, widthPx: number, heightPx: number) => {
      expect(widthPx).toBeGreaterThan(0);
      expect(heightPx).toBeGreaterThan(0);
      return fakePng;
    });

    const syncEpub = emitEpubFromBookIr(ir, {
      rasterizeSvgPlate: rasterSpy,
    });
    expect(rasterSpy).toHaveBeenCalled();
    const syncEntries = readZipEntries(syncEpub.bytes);
    expect([...syncEntries.keys()].some((k) => k.endsWith('-pedigree-1.png'))).toBe(true);
    expect([...syncEntries.keys()].some((k) => k.endsWith('-synoptic-timeline.png'))).toBe(true);
    expect([...syncEntries.keys()].some((k) => k.endsWith('-migration-atlas.png'))).toBe(true);
    expect(validateEpubPackage(syncEpub.bytes).valid).toBe(true);

    const asyncSpy = vi.fn(async () => fakePng);
    const asyncEpub = await emitEpubFromBookIrAsync(ir, {
      rasterizeSvgPlate: asyncSpy,
    });
    expect(asyncSpy).toHaveBeenCalled();
    const asyncEntries = readZipEntries(asyncEpub.bytes);
    expect([...asyncEntries.keys()].some((k) => k.endsWith('-pedigree-1.png'))).toBe(true);
  });

  it('guards against image/webp in both skip and throw modes and catches violations in validateEpubPackage', () => {
    const ir = makeCraftFixtureIr();
    const webpBytes = makeFakeWebpBytes();

    // Default 'skip' mode: never emits image/webp (even if mislabeled as image/jpeg!)
    const skippedEpub = emitEpubFromBookIr(ir, {
      resolveMediaAsset: (file) =>
        file === '/media/sidney-portrait.jpg'
          ? { bytes: webpBytes, mediaType: 'image/jpeg' }
          : { bytes: webpBytes, mediaType: 'image/webp' },
    });
    expect(skippedEpub.warnings?.some((w) => w.includes('image/webp'))).toBe(true);
    const skippedValidation = validateEpubPackage(skippedEpub.bytes);
    expect(skippedValidation.valid).toBe(true);
    expect(skippedValidation.webpEntries).toEqual([]);

    // Strict 'throw' mode fails closed on WebP media
    expect(() =>
      emitEpubFromBookIr(ir, {
        onWebpMedia: 'throw',
        resolveMediaAsset: () => ({ bytes: webpBytes, mediaType: 'image/webp' }),
      })
    ).toThrow(/image\/webp/);

    // Poka-yoke maxBytes enforcement in validateEpubPackage
    const validEpub = emitEpubFromBookIr(ir);
    const tooSmallCap = validateEpubPackage(validEpub.bytes, { maxBytes: 1024 });
    expect(tooSmallCap.valid).toBe(false);
    expect(tooSmallCap.errors.some((e) => e.includes('exceeds configured maxBytes'))).toBe(true);

    // Verify validateEpubPackage detects a broken fragment link when an XHTML file is corrupted
    const corruptBytes = new Uint8Array(validEpub.bytes);
    const targetHref = 'href="#person-p-sidney"';
    const brokenHref = 'href="#person-p-xxxxxx"';
    expect(targetHref.length).toBe(brokenHref.length);
    const byteIdx = Buffer.from(corruptBytes).indexOf(Buffer.from(targetHref, 'utf8'));
    expect(byteIdx).toBeGreaterThan(0);
    corruptBytes.set(new TextEncoder().encode(brokenHref), byteIdx);
    const brokenValidation = validateEpubPackage(corruptBytes);
    expect(brokenValidation.valid).toBe(false);
    expect(brokenValidation.brokenLinks.some((l) => l.includes('#person-p-xxxxxx'))).toBe(true);
  });

  it('rejects malformed ZIP headers, bad mimetype/container/OPF/nav/NCX, WebP entries, and deflate failures in sync and async validators', async () => {
    const enc = new TextEncoder();
    const buildRawZip = (
      entries: readonly { readonly name: string; readonly method?: number; readonly data: Uint8Array }[]
    ): Uint8Array => {
      const chunks: Uint8Array[] = [];
      for (const e of entries) {
        const nameBytes = enc.encode(e.name);
        const header = new Uint8Array(30 + nameBytes.byteLength);
        const view = new DataView(header.buffer);
        view.setUint32(0, 0x04034b50, true);
        view.setUint16(8, e.method ?? 0, true);
        view.setUint32(18, e.data.byteLength, true);
        view.setUint32(22, e.data.byteLength, true);
        view.setUint16(26, nameBytes.byteLength, true);
        header.set(nameBytes, 30);
        chunks.push(header, e.data);
      }
      const total = chunks.reduce((s, c) => s + c.byteLength, 0);
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      return out;
    };

    // 1. Corrupt / non-ZIP payload
    const notZip = enc.encode('not-a-zip');
    expect(validateEpubPackage(notZip).valid).toBe(false);
    expect((await validateEpubPackageAsync(notZip)).valid).toBe(false);

    // 2. Deflated mimetype + wrong mimetype text + container without rootfile + missing OPF/nav/NCX
    const badMetaZip = buildRawZip([
      { name: 'mimetype', method: 8, data: zlib.deflateRawSync(enc.encode('text/plain')) },
      { name: 'META-INF/container.xml', data: enc.encode('<container></container>') },
      { name: 'OEBPS/bad.webp', data: makeFakeWebpBytes() },
    ]);
    const syncNoInflate = validateEpubPackage(badMetaZip);
    expect(syncNoInflate.valid).toBe(false);
    expect(syncNoInflate.errors.some((e) => e.includes('options.inflateRaw'))).toBe(true);
    expect(syncNoInflate.errors.some((e) => e.includes('rootfile full-path'))).toBe(true);
    expect(syncNoInflate.errors.some((e) => e.includes('Missing OPF package document'))).toBe(true);
    expect(syncNoInflate.errors.some((e) => e.includes('Forbidden WebP media entry'))).toBe(true);
    expect(syncNoInflate.errors.some((e) => e.includes('Missing required EPUB 3 navigation'))).toBe(true);
    expect(syncNoInflate.errors.some((e) => e.includes('Missing required backwards-compatible NCX'))).toBe(
      true
    );

    const syncBadInflate = validateEpubPackage(badMetaZip, {
      inflateRaw: () => {
        throw new Error('bad inflate');
      },
    });
    expect(syncBadInflate.errors.some((e) => e.includes('Failed to inflate entry'))).toBe(true);

    const asyncBadInflate = await validateEpubPackageAsync(badMetaZip, {
      inflateRaw: () => {
        throw new Error('bad inflate');
      },
    });
    expect(asyncBadInflate.errors.some((e) => e.includes('Failed to inflate entry'))).toBe(true);

    // 3. Wrong first entry + unsupported compression method + OPF manifest WebP & missing file + missing spine toc + bad nav + mismatched NCX uid + broken file link
    const brokenPkgZip = buildRawZip([
      { name: 'not-mimetype.txt', data: enc.encode('oops') },
      { name: 'OEBPS/bad-method.bin', method: 9, data: enc.encode('x') },
      {
        name: 'META-INF/container.xml',
        data: enc.encode(
          '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'
        ),
      },
      {
        name: 'OEBPS/content.opf',
        data: enc.encode(
          `<package><metadata><dc:identifier>uid-a</dc:identifier></metadata><manifest>` +
            `<item id="i1" href="missing.jpg" media-type="image/webp"/>` +
            `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>` +
            `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>` +
            `<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>` +
            `</manifest><spine><itemref idref="ch1"/></spine></package>`
        ),
      },
      { name: 'OEBPS/nav.xhtml', data: enc.encode('<html><body><nav></nav></body></html>') },
      {
        name: 'OEBPS/toc.ncx',
        data: enc.encode('<ncx><head><meta name="dtb:uid" content="uid-b"/></head></ncx>'),
      },
      {
        name: 'OEBPS/ch1.xhtml',
        data: enc.encode(
          '<html><body><a href="../missing-page.xhtml">bad</a><a href="https://example.com">ext</a></body></html>'
        ),
      },
    ]);
    const pkgRes = validateEpubPackage(brokenPkgZip);
    expect(pkgRes.valid).toBe(false);
    expect(pkgRes.errors.some((e) => e.includes('First ZIP entry must be "mimetype"'))).toBe(true);
    expect(pkgRes.errors.some((e) => e.includes('Unsupported ZIP compression method 9'))).toBe(true);
    expect(pkgRes.errors.some((e) => e.includes('Forbidden image/webp manifest item'))).toBe(true);
    expect(pkgRes.errors.some((e) => e.includes('Manifest item "missing.jpg" missing'))).toBe(true);
    expect(pkgRes.errors.some((e) => e.includes('must wire toc.ncx'))).toBe(true);
    expect(pkgRes.errors.some((e) => e.includes('must contain epub:type="toc"'))).toBe(true);
    expect(pkgRes.errors.some((e) => e.includes('must contain a <navMap>'))).toBe(true);
    expect(pkgRes.errors.some((e) => e.includes('does not match OPF dc:identifier'))).toBe(true);
    expect(pkgRes.errors.some((e) => e.includes('Broken internal link in OEBPS/ch1.xhtml'))).toBe(true);

    const asyncPkgRes = await validateEpubPackageAsync(brokenPkgZip);
    expect(asyncPkgRes.errors.some((e) => e.includes('Unsupported ZIP compression method 9'))).toBe(true);
  });
});
