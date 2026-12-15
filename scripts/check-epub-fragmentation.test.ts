import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIntermediateRepresentation,
} from '../packages/core/dist/index.js';
import { emitEpubFromBookIr } from '../packages/server/dist/index.js';
import { checkEpubFragmentation, validateEpub3Structure } from './check-epub-fragmentation.mjs';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-epub-frag-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function buildTinyStoredZip(
  entries: ReadonlyArray<{ readonly name: string; readonly data: Buffer; readonly method?: number }>
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const method = entry.method ?? 0;
    const payload = method === 8 ? zlib.deflateRawSync(entry.data) : entry.data;
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    localParts.push(local, payload);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);
    offset += local.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function buildMinimalSyntheticIr(): BookIntermediateRepresentation {
  const sampleSvgDataUri = `data:image/svg+xml;base64,${Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220" viewBox="0 0 320 220"><rect width="320" height="220" fill="#efe5d1"/></svg>'
  ).toString('base64')}`;

  return {
    schemaVersion: BOOK_IR_SCHEMA_VERSION,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    contentHash: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    title: 'Alder Family Archive',
    subtitle: 'A Documented Genealogy of the Alder Line',
    familyName: 'Alder',
    edition: 'private',
    editionLabel: 'Private Family Edition',
    editionYear: '2026',
    compiledDateLabel: '2026-12-15',
    generatedAt: '2026-12-15T00:00:00.000Z',
    privacyNotice: 'Private Family Edition.',
    stats: {
      includedPeople: 2,
      excludedLivingPeople: 0,
      includedEvents: 3,
      includedPlaces: 1,
      includedSources: 1,
      includedMedia: 1,
      excludedLivingMedia: 0,
    },
    quickFinder: {
      heading: 'Modern Family Quick Finder',
      subtitle: 'Register directory',
      focalCoupleLabel: 'Jordan Mercer',
      focalPersonId: 'per_jordan',
      groups: [
        {
          heading: 'Focal Family',
          entries: [
            {
              personId: 'per_william',
              displayName: 'William Mercer',
              relationLabel: 'Parent',
              lifespan: '1828–1906',
              registerNumber: '1',
              volumeNumber: 1,
            },
          ],
        },
      ],
    },
    volumes: [
      {
        volumeNumber: 1,
        totalVolumes: 1,
        volumeTitle: 'Alder Family Archive',
        yearSpan: '1828–1906',
        personRangeLabel: 'William Mercer',
        chapters: [
          {
            id: 'ch-1',
            number: 1,
            romanNumeral: 'I',
            title: 'Generation I · Frontier Founders',
            subtitle: 'Wayne County records',
            people: [
              {
                id: 'per_william',
                displayName: 'William Mercer',
                sortName: 'Mercer, William',
                registerNumber: '1',
                dossierNumber: 1,
                generationRoman: 'I',
                lifespan: '1828–1906',
                birthYear: 1828,
                deathYear: 1906,
                parentNames: [],
                spouseNames: [],
                childNames: [],
                portraitFile: sampleSvgDataUri,
                portraitCaption: 'Studio portrait of William Mercer',
                biographyParagraphs: [
                  'William Mercer settled in Pleasant Township and filed a county land patent in 1854.',
                ],
                narrativeBlocks: [
                  {
                    kind: 'paragraph',
                    plainText:
                      'William Mercer settled in Pleasant Township and filed a county land patent in 1854.',
                    runs: [
                      {
                        kind: 'text',
                        text: 'William Mercer settled in Pleasant Township and filed a county land patent in 1854.',
                      },
                      { kind: 'fig-callout', text: ' (See Fig. 1.)', figNums: [1] },
                    ],
                    dropCap: true,
                  },
                ],
                inlineExhibits: [
                  {
                    figNum: 1,
                    mediaId: 'med_deed',
                    file: sampleSvgDataUri,
                    placement: 'opener-main',
                    afterBlockIndex: 0,
                    layout: 'landscape-card',
                    aspectRatio: 1.45,
                    footnoteNums: [1],
                    provenanceLine: 'Wayne County Deed Book 14',
                    caption: 'Recorded 1854 land patent.',
                  },
                ],
                events: [
                  {
                    id: 'ev1',
                    kind: 'Birth',
                    dateLabel: '14 February 1828',
                    sortYear: 1828,
                    titleLabel: 'Birth in Pleasant Township',
                    placeLabel: 'Pleasant Township, Wayne County, Ohio',
                    confidenceTier: 'confirmed',
                    confidenceLabel: 'Confirmed',
                    citationIndices: [1],
                  },
                  {
                    id: 'ev2',
                    kind: 'Death',
                    dateLabel: '22 November 1906',
                    sortYear: 1906,
                    titleLabel: 'Estate probate and final settlement',
                    placeLabel: 'Pleasant Township, Wayne County, Ohio',
                    confidenceTier: 'inferred',
                    confidenceLabel: 'Inferred',
                    citationIndices: [1],
                  },
                ],
                media: [],
                citationIndices: [1],
                estimatedLines: 30,
                entryKind: 'full_dossier',
              },
              {
                id: 'per_jordan',
                displayName: 'Jordan Mercer',
                sortName: 'Mercer, Jordan',
                registerNumber: '2',
                lifespan: 'b. 1966',
                birthYear: 1966,
                deathYear: null,
                parentNames: ['William Mercer'],
                spouseNames: [],
                childNames: [],
                biographyParagraphs: [],
                events: [],
                media: [],
                citationIndices: [],
                estimatedLines: 6,
                entryKind: 'living_minimal',
              },
            ],
          },
        ],
        photoPlates: [],
        galleryPlates: [],
        indexEntries: [],
        estimatedPages: 24,
        personCount: 2,
      },
    ],
    gazetteer: [
      {
        id: 'pl_wayne',
        name: 'Pleasant Township',
        fullName: 'Pleasant Township, Wayne County, Ohio',
        linkedPeopleCount: 1,
        linkedPersonIds: ['per_william'],
      },
    ],
    endnotes: [
      {
        index: 1,
        sourceId: 'src-1',
        title: 'Wayne County Probate Docket 412',
        url: 'https://archive.example.com/collections/wayne-county-ohio-extremely-long-segment-name-for-narrow-screen-wrap-test/docket-412',
      },
    ],
  };
}

describe('EPUB 3.0 structural validation and Playwright multi-viewport fragmentation checker', () => {
  it('detects structural EPUB 3.0 defects (compressed mimetype, missing OPF, broken references, raw Typst artifacts)', () => {
    const brokenZip = buildTinyStoredZip([
      { name: 'META-INF/container.xml', data: Buffer.from('<container/>', 'utf8') },
      { name: 'mimetype', data: Buffer.from('text/plain', 'utf8'), method: 8 },
    ]);
    const res1 = validateEpub3Structure(brokenZip);
    expect(res1.passed).toBe(false);
    const codes1 = new Set(res1.violations.map((v) => v.code));
    expect(codes1.has('EPUB_MIMETYPE_ORDER')).toBe(true);
    expect(codes1.has('EPUB_OPF_MISSING')).toBe(true);

    const artifactZip = buildTinyStoredZip([
      { name: 'mimetype', data: Buffer.from('application/epub+zip', 'utf8'), method: 0 },
      {
        name: 'META-INF/container.xml',
        data: Buffer.from(
          '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
          'utf8'
        ),
      },
      {
        name: 'OEBPS/content.opf',
        data: Buffer.from(
          '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Test</dc:title></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>',
          'utf8'
        ),
      },
      {
        name: 'OEBPS/ch1.xhtml',
        data: Buffer.from(
          '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><p>#set text(size: 10pt) &amp;amp; <a href="missing.xhtml">broken</a></p></body></html>',
          'utf8'
        ),
      },
    ]);
    const res2 = validateEpub3Structure(artifactZip);
    expect(res2.passed).toBe(false);
    const codes2 = new Set(res2.violations.map((v) => v.code));
    expect(codes2.has('EPUB_OPF_VERSION')).toBe(true);
    expect(codes2.has('EPUB_NAV_MISSING')).toBe(true);
    expect(codes2.has('EPUB_RAW_ARTIFACT')).toBe(true);
    expect(codes2.has('EPUB_BROKEN_REFERENCE')).toBe(true);
  });

  it('passes real compiled EPUB across 360px 100%, 360px 175%, and 768px 100% viewports with contact sheet < 60 KB', async () => {
    const outDir = createTempDir();
    const sheetsDir = path.join(outDir, 'sheets');
    const ir = buildMinimalSyntheticIr();
    const compiled = emitEpubFromBookIr(ir, { deflateRaw: zlib.deflateRawSync });

    const report = await checkEpubFragmentation({
      epubBytes: compiled.bytes,
      outDir: path.join(outDir, 'epub-check'),
      sheetsDir,
      contactSheetName: 'test-epub-sheet.jpg',
    });

    expect(report.violations).toEqual([]);
    expect(report.passed).toBe(true);
    expect(report.chapterChecks.length).toBeGreaterThanOrEqual(12);
    expect(report.contactSheet).not.toBeNull();
    expect(report.contactSheet?.bytes ?? 999_999).toBeLessThanOrEqual(60 * 1024);
  }, 60_000);

  it('catches intentional horizontal overflow in Playwright at 360px 175% accessibility font scale', async () => {
    const outDir = createTempDir();
    const overflowZip = buildTinyStoredZip([
      { name: 'mimetype', data: Buffer.from('application/epub+zip', 'utf8'), method: 0 },
      {
        name: 'META-INF/container.xml',
        data: Buffer.from(
          '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
          'utf8'
        ),
      },
      {
        name: 'OEBPS/content.opf',
        data: Buffer.from(
          '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="b">urn:test:1</dc:identifier><dc:title>Test</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-12-15T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cov" href="cov.svg" media-type="image/svg+xml" properties="cover-image"/><item id="c1" href="ch-001.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>',
          'utf8'
        ),
      },
      {
        name: 'OEBPS/cov.svg',
        data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>', 'utf8'),
      },
      {
        name: 'OEBPS/nav.xhtml',
        data: Buffer.from(
          '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Nav</title></head><body><nav><ol><li><a href="ch-001.xhtml">Ch 1</a></li></ol></nav></body></html>',
          'utf8'
        ),
      },
      {
        name: 'OEBPS/ch-001.xhtml',
        data: Buffer.from(
          '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch 1</title><style>h1{break-after:avoid;}</style></head><body><h1>Overflow Test</h1><div style="width:720px;height:20px;">Wide unbreakable box</div></body></html>',
          'utf8'
        ),
      },
    ]);

    const report = await checkEpubFragmentation({
      epubBytes: overflowZip,
      outDir: path.join(outDir, 'epub-overflow'),
      skipContactSheet: true,
    });

    expect(report.passed).toBe(false);
    expect(report.violations.some((v) => v.code === 'EPUB_HORIZONTAL_OVERFLOW')).toBe(true);
  }, 60_000);
});
