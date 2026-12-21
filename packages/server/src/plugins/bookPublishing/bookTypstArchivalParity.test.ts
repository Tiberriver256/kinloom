import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  type BookIntermediateRepresentation,
  compileArchive,
  parseEventsYaml,
  parseKinloomConfigYaml,
  parseKinshipYaml,
  parseMediaYaml,
  parseNarrativesYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { runTypstBoundedSync } from '../../testing/typstTestRunner.js';
import { parseImageBytesDimensions } from './bookDataModel.js';
import { compileBookIr } from './bookIrCompiler.js';
import { emitEpubFromBookIr } from './epubFromIr.js';
import {
  BOOK_TRIM_PRESETS,
  computeCoverDimensionsOffline,
  INTERIOR_BLEED_IN,
  inchesToPoints,
  normalizeBookPageCount,
} from './geometry.js';
import { inspectPdfPrepress, stampPdfPrepressBoxes } from './pdfEngine.js';
import type { BookTrimPresetId } from './types.js';
import {
  emitTypstCoverFromIr,
  emitTypstVolumeFromIr,
  parseTypstPageMapEntries,
  resolvePedigreeSvgTokens,
} from './typstEmitter.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const DEMO_ROOT = path.join(REPO_ROOT, 'examples/demo');
const DEMO_DATA_DIR = path.join(DEMO_ROOT, 'data');
const DEMO_PUBLIC_DIR = path.join(DEMO_ROOT, 'public');
const GENERATED_AT_ISO = '2026-11-24T00:00:00.000Z';

function findOptionalBinary(candidates: readonly string[]): string | null {
  for (const bin of candidates) {
    if (!bin) continue;
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

const TYPST_BIN = findOptionalBinary([
  process.env['KINLOOM_TYPST_BIN'] ?? '',
  'typst',
  path.join(os.homedir(), '.local', 'bin', 'typst'),
  path.join(os.homedir(), '.typst', 'bin', 'typst'),
  '/usr/local/bin/typst',
]);

function hasPopplerTool(tool: string): boolean {
  try {
    execFileSync(tool, ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function loadRealDemoInputs() {
  const readYaml = (file: string) => fs.readFileSync(path.join(DEMO_DATA_DIR, file), 'utf8');
  const siteConfig = parseKinloomConfigYaml(readYaml('kinloom.config.yaml'));
  const rawPeople = parsePeopleYaml(readYaml('people.yaml'));
  const rawPlaces = parsePlacesYaml(readYaml('places.yaml'));
  const rawSources = parseSourcesYaml(readYaml('sources.yaml'));
  const rawKinship = parseKinshipYaml(readYaml('kinship.yaml'));
  const rawEvents = parseEventsYaml(readYaml('events.yaml'));
  const rawMedia = parseMediaYaml(readYaml('media.yaml'));
  const rawNarratives = parseNarrativesYaml(readYaml('narratives.yaml'));
  const referenceYear = siteConfig.privacy.referenceYear ?? 2026;

  const { bundle } = compileArchive({
    people: rawPeople,
    events: rawEvents,
    places: rawPlaces,
    sources: rawSources,
    kinship: rawKinship,
    media: rawMedia,
    narratives: rawNarratives,
    siteConfig,
    mode: 'private',
    version: '0.2.0-test',
    generatedAt: GENERATED_AT_ISO,
    referenceYear,
  });

  const imageDimensionsByFile: Record<string, { readonly widthPx: number; readonly heightPx: number }> = {};
  for (const item of rawMedia) {
    if (!item.file?.startsWith('/media/')) continue;
    const abs = path.join(DEMO_PUBLIC_DIR, item.file.slice(1));
    if (!fs.existsSync(abs)) continue;
    const dims = parseImageBytesDimensions(new Uint8Array(fs.readFileSync(abs)));
    if (dims) {
      imageDimensionsByFile[item.file] = { widthPx: dims.width, heightPx: dims.height };
    }
  }

  return {
    siteConfig,
    rawPeople,
    rawPlaces,
    rawSources,
    rawMedia,
    referenceYear,
    bundle,
    imageDimensionsByFile,
  };
}

describe('Real Abraham Lincoln Archive: Unified Single-IR -> Typst 0.15+ & EPUB 3.0 Parity', () => {
  it('preserves full archival craft across Single Book IR, all 4 trim SVGs, 2-pass Typst PDF, Hardcover Cover, and EPUB 3.0', async () => {
    const { siteConfig, rawPeople, rawMedia, referenceYear, bundle, imageDimensionsByFile } =
      loadRealDemoInputs();

    const expectedDeceasedPeople = rawPeople.filter((p) => !p.is_living);
    const expectedLivingPeople = rawPeople.filter((p) => p.is_living);

    const ir = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
        generatedAtIso: GENERATED_AT_ISO,
        referenceYear,
        imageDimensionsByFile,
      },
    });

    // 1. Conservation & Living-Person Redaction Invariants (derived dynamically from YAML)
    expect(ir.stats.includedPeople).toBe(expectedDeceasedPeople.length);
    expect(ir.stats.excludedLivingPeople).toBe(expectedLivingPeople.length);
    expect(ir.volumes.length).toBe(1);
    const vol = ir.volumes[0];
    expect(vol).toBeDefined();
    if (!vol) return;

    const irJson = JSON.stringify(ir);
    for (const living of expectedLivingPeople) {
      expect(irJson).not.toContain(living.full_name);
    }

    // 2. Front Matter, Lineage Chapters, Inline Exhibits, Crop Insets, Historical Jurisdictions, Endnotes & Index
    expect(ir.frontispiece?.file).toBe('/media/portrait-abraham-lincoln.jpg');
    expect(ir.frontispiece?.cropInsets?.top).toBeGreaterThan(0);
    expect(ir.preface?.inventoryRows.length).toBeGreaterThan(3);
    expect(ir.overview).toBeDefined();
    expect(vol.chapters.length).toBe((siteConfig.lineageSections ?? []).length);

    const allDossiers = vol.chapters.flatMap((ch) => ch.people);
    expect(allDossiers.length).toBe(expectedDeceasedPeople.length);

    const lincolnDossier = allDossiers.find((d) => d.id === 'p_abraham_lincoln_1809');
    expect(lincolnDossier).toBeDefined();
    expect((lincolnDossier?.inlineExhibits ?? []).length).toBeGreaterThanOrEqual(2);
    const galleryFiles = new Set((vol.galleryPlates ?? []).map((p) => p.file));
    for (const ex of lincolnDossier?.inlineExhibits ?? []) {
      expect(galleryFiles.has(ex.file)).toBe(false);
    }
    expect(
      (lincolnDossier?.narrativeBlocks ?? []).some((b) =>
        b.runs.some((r) => r.kind === 'fig-callout' && /Fig\.\s*\d+/.test(r.text))
      )
    ).toBe(true);

    // Historical colonial county/province accuracy via `place.historical_names`
    const samuelDossier = allDossiers.find((d) => d.id === 'p_samuel_lincoln_1622');
    expect(samuelDossier?.vitalBirthLine).toContain('Hingham, Norfolk, England');
    expect(samuelDossier?.vitalDeathLine).toContain('Suffolk County, Massachusetts Bay');
    const captAbrahamDossier = allDossiers.find((d) => d.id === 'p_abraham_lincoln_1744');
    expect(captAbrahamDossier?.vitalBirthLine).toContain('Philadelphia');
    const mordecai1771Dossier = allDossiers.find((d) => d.id === 'p_mordecai_lincoln_1771');
    expect(mordecai1771Dossier?.vitalBirthLine).toContain('Augusta County');

    // Gallery plates, numbered Gazetteer, Evidence-Explained italicized Endnotes & Surname/Place Index
    expect((vol.galleryPlates ?? []).length).toBeGreaterThanOrEqual(6);
    expect(ir.gazetteer.length).toBeGreaterThan(20);
    expect(ir.gazetteer.filter((g) => g.stopNumber !== undefined).length).toBeGreaterThanOrEqual(20);
    expect(ir.endnotes.length).toBeGreaterThanOrEqual(20);
    expect(ir.endnotes.some((n) => n.formattedHtml?.includes('<em>'))).toBe(true);

    const indexEntries = ir.indexEntries ?? [];
    expect(indexEntries.some((e) => e.term.startsWith('Todd, Levi O.'))).toBe(true);
    expect(indexEntries.some((e) => e.term.includes('Lincoln, Mary Ann (Todd)'))).toBe(true);
    const virginiaIndex = indexEntries.find((e) => e.category === 'place' && e.term.startsWith('Virginia'));
    expect(virginiaIndex?.mentioningPersonIds).not.toContain('p_samuel_lincoln_1622');

    // 3. Vector SVG Diagrams, Maps & Typst Source Emission Across All 4 Trim Presets
    const trimPresets: readonly BookTrimPresetId[] = [
      'quarto-8.5x11',
      'us-letter-landscape',
      'trade-6x9',
      'small-9x7-landscape',
    ];
    const resolveDemoMediaPath = (url: string) => {
      if (!url.startsWith('/media/')) return null;
      const rel = url.slice(1);
      return fs.existsSync(path.join(DEMO_PUBLIC_DIR, rel)) ? `/${rel}` : null;
    };
    for (const preset of trimPresets) {
      const tlSvg = vol.timelineSvgByTrim?.[preset] ?? '';
      expect(tlSvg).toContain('<svg');
      expect(tlSvg).toContain('Abraham Lincoln (1809)');
      expect(tlSvg).toMatch(/Robert Todd Lincoln|R\. T\. Lincoln/);
      expect(tlSvg).toMatch(/Robert T\. L\. Beckwith|R\. T\. L\. Beckwith/);

      const pedPlates = vol.pedigreePlatesByTrim?.[preset] ?? [];
      expect(pedPlates.length).toBeGreaterThanOrEqual(1);
      for (const plate of pedPlates) {
        expect(plate.svg).not.toContain('…');
        expect(plate.svg).toContain('<tspan font-style="normal">→</tspan>');
      }

      const atlasPlate = vol.migrationAtlasByTrim?.[preset];
      expect(atlasPlate).toBeDefined();
      expect(atlasPlate?.stopCount).toBeGreaterThanOrEqual(20);
      expect(atlasPlate?.svg).toContain('#7D5D26');
      expect(atlasPlate?.svg).not.toContain('#9A7434');

      // Exercise Typst interior & cover layout emitters across every trim, binding, and stock
      const useMatte = preset === 'trade-6x9' || preset === 'small-9x7-landscape';
      const typSrc = emitTypstVolumeFromIr(ir, vol, {
        trimPreset: preset,
        binding: useMatte ? 'hardcover-casewrap-matte' : 'hardcover-casewrap-glossy',
        paperStock: useMatte ? '60lb-uncoated-white-color' : '80lb-coated-white-color',
        resolveMediaPath: preset === 'small-9x7-landscape' ? undefined : resolveDemoMediaPath,
      });
      expect(typSrc).toContain('Historical Place Gazetteer');
      expect(typSrc).toContain('Surname & Place Index');

      const covSrc = emitTypstCoverFromIr(ir, vol, {
        trimPreset: preset,
        binding: useMatte ? 'hardcover-casewrap-matte' : 'hardcover-casewrap-glossy',
        paperStock: useMatte ? '60lb-uncoated-white-color' : '80lb-coated-white-color',
        actualPageCount: 96,
      });
      expect(covSrc).toContain('KINLOOM ARCHIVAL PRESS');
    }

    // 4. EPUB 3.0 Behavioral, Accessibility & Visual Asset Parity
    const resolveMediaAsset = (url: string) => {
      if (!url.startsWith('/media/')) return null;
      const abs = path.join(DEMO_PUBLIC_DIR, url.slice(1));
      if (!fs.existsSync(abs)) return null;
      return {
        bytes: new Uint8Array(fs.readFileSync(abs)),
        mediaType: url.endsWith('.png') ? 'image/png' : 'image/jpeg',
      };
    };
    const epub = emitEpubFromBookIr(ir, {
      resolveMediaAsset,
      deflateRaw: (buf) => new Uint8Array(zlib.deflateRawSync(buf)),
    });
    expect(epub.bytes.byteLength).toBeGreaterThan(500_000);
    expect(epub.embeddedImageCount).toBeGreaterThan(rawMedia.length - 5);
    // First local file in EPUB ZIP must be uncompressed `mimetype`
    const asciiHead = new TextDecoder().decode(epub.bytes.slice(30, 58));
    expect(asciiHead).toBe('mimetypeapplication/epub+zip');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-book-parity-'));
    try {
      const epubPath = path.join(tmpDir, 'book.epub');
      const unpackDir = path.join(tmpDir, 'epub-unpacked');
      fs.writeFileSync(epubPath, epub.bytes);
      fs.mkdirSync(unpackDir, { recursive: true });
      execFileSync('python3', ['-m', 'zipfile', '-e', epubPath, unpackDir], { stdio: 'pipe' });

      const opfXml = fs.readFileSync(path.join(unpackDir, 'OEBPS/content.opf'), 'utf8');
      expect(opfXml).toContain('<dc:publisher>Kinloom Archival Press</dc:publisher>');
      expect(opfXml).toContain('property="schema:accessibilityFeature">tableOfContents</meta>');
      expect(opfXml).toMatch(/<itemref idref="ch-title"\/>\s*<itemref idref="nav"\/>/);

      const navXml = fs.readFileSync(path.join(unpackDir, 'OEBPS/nav.xhtml'), 'utf8');
      expect(navXml).toContain('epub:type="toc" href="nav.xhtml"');

      const cssText = fs.readFileSync(path.join(unpackDir, 'OEBPS/styles.css'), 'utf8');
      expect(cssText).toContain('[hidden]{display:none!important;}');
      expect(cssText).not.toContain('object-fit:contain');
      expect(cssText).not.toMatch(/\d+vh\b/);
      expect(cssText).toContain('break-before:avoid;');

      const ch1Xml = fs.readFileSync(path.join(unpackDir, 'OEBPS/ch-001.xhtml'), 'utf8');
      expect(ch1Xml).toContain('epub:type="noteref"');
      expect(ch1Xml).not.toMatch(/<span id="noteref-[^"]+"><\/span>/);
      expect(ch1Xml).toContain('<strong>Siblings (');

      const platesDir = path.join(unpackDir, 'OEBPS/plates');
      for (const svgFile of fs.readdirSync(platesDir).filter((f) => f.endsWith('.svg'))) {
        const svgContent = fs.readFileSync(path.join(platesDir, svgFile), 'utf8');
        expect(svgContent).toMatch(/<svg\b[^>]*\bwidth="[^"]+"[^>]*\bheight="[^"]+"/);
        expect(svgContent).not.toContain('{{PG:');
        expect(svgContent).not.toContain('{{CHART_PG:');
        expect(svgContent).not.toContain('#9A7434');
      }

      // 5. Real 2-Pass Typst 0.15+ Interior & Hardcover Wraparound Cover Compilation
      if (TYPST_BIN) {
        fs.symlinkSync(path.join(DEMO_PUBLIC_DIR, 'media'), path.join(tmpDir, 'media'));

        const pass1Typ = path.join(tmpDir, 'pass1.typ');
        fs.writeFileSync(
          pass1Typ,
          emitTypstVolumeFromIr(ir, vol, {
            trimPreset: 'quarto-8.5x11',
            binding: 'hardcover-casewrap-glossy',
            paperStock: '80lb-coated-white-color',
            resolveMediaPath: resolveDemoMediaPath,
            imageDimensionsByFile,
          }),
          'utf8'
        );
        // Single-pass stub-image introspection gets both page map and exact total page count without decoding full media twice.
        let pageMapEntries: unknown = [];
        let rawPages = vol.estimatedPages;
        try {
          const evalJson = runTypstBoundedSync(TYPST_BIN, [
            'eval',
            '(pageMap: query(<kinloom-page-map>).first().value, totalPages: query(<kinloom-layout-report>).first().location().page())',
            '--in',
            pass1Typ,
            '--input',
            'kinloom-stub-images=true',
            '--root',
            tmpDir,
          ]);
          const parsed = JSON.parse(evalJson) as {
            readonly pageMap?: unknown;
            readonly totalPages?: unknown;
          };
          pageMapEntries = parsed.pageMap ?? [];
          if (typeof parsed.totalPages === 'number' && parsed.totalPages > 0) {
            rawPages = parsed.totalPages;
          }
        } catch {
          const fallbackJson = runTypstBoundedSync(TYPST_BIN, [
            'query',
            pass1Typ,
            '<kinloom-page-map>',
            '--field',
            'value',
            '--one',
            '--input',
            'kinloom-stub-images=true',
            '--root',
            tmpDir,
          ]);
          pageMapEntries = JSON.parse(fallbackJson);
        }
        const norm = normalizeBookPageCount(rawPages);
        const { chartFolios, personPages } = parseTypstPageMapEntries(pageMapEntries);
        expect(Object.keys(personPages).length).toBe(expectedDeceasedPeople.length);
        expect(chartFolios['Chart 1']).toBe('viii');

        const pass2Typ = path.join(tmpDir, 'pass2.typ');
        const pass2Pdf = path.join(tmpDir, 'pass2.pdf');
        fs.writeFileSync(
          pass2Typ,
          emitTypstVolumeFromIr(ir, vol, {
            trimPreset: 'quarto-8.5x11',
            binding: 'hardcover-casewrap-glossy',
            paperStock: '80lb-coated-white-color',
            actualPageCount: norm.finalPages,
            resolveMediaPath: resolveDemoMediaPath,
            imageDimensionsByFile,
            resolvedChartFolios: chartFolios,
            resolvedPersonPages: personPages,
            padLedgerPages: norm.ledgerPages,
            padEvenVerso: norm.versoPad,
          }),
          'utf8'
        );
        runTypstBoundedSync(TYPST_BIN, ['compile', '--root', tmpDir, pass2Typ, pass2Pdf]);

        const qSpec = BOOK_TRIM_PRESETS['quarto-8.5x11'];
        const bleedPt = inchesToPoints(INTERIOR_BLEED_IN);
        const fullW = inchesToPoints(qSpec.trimWidthIn + 2 * INTERIOR_BLEED_IN);
        const fullH = inchesToPoints(qSpec.trimHeightIn + 2 * INTERIOR_BLEED_IN);
        const stampedPdf = stampPdfPrepressBoxes(
          new Uint8Array(fs.readFileSync(pass2Pdf)),
          { x0: 0, y0: 0, x1: fullW, y1: fullH },
          { x0: bleedPt, y0: bleedPt, x1: fullW - bleedPt, y1: fullH - bleedPt }
        );
        fs.writeFileSync(pass2Pdf, stampedPdf);

        const check = inspectPdfPrepress(stampedPdf);
        expect(check.pageCount).toBeGreaterThanOrEqual(70);
        expect(check.pageCount % 2).toBe(0);
        expect(check.mediaBoxPt).toEqual({ x0: 0, y0: 0, x1: 630, y1: 810 });
        expect(check.trimBoxPt).toEqual({ x0: 9, y0: 9, x1: 621, y1: 801 });
        expect(/\/MarkInfo\s*<<\s*\/Marked\s+true\s*>>/.test(check.rawText)).toBe(true);
        expect(check.rawText.includes('/Type/StructTreeRoot')).toBe(true);

        if (hasPopplerTool('pdftotext')) {
          const text = execFileSync('pdftotext', [pass2Pdf, '-'], {
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
          });
          expect(text).not.toMatch(/\{\{[^}]+\}\}/);
          expect(text).toContain('Table of Contents');
          expect(text).toContain('Archival Migration Atlas');
          expect(text).toContain('Surname & Place Index');
          for (const living of expectedLivingPeople) {
            expect(text).not.toContain(living.full_name);
          }
        }

        if (hasPopplerTool('pdfimages')) {
          const imgList = execFileSync('pdfimages', ['-list', pass2Pdf], {
            encoding: 'utf8',
            maxBuffer: 16 * 1024 * 1024,
          });
          const rasterCount = Math.max(0, imgList.trim().split('\n').length - 2);
          expect(rasterCount).toBeGreaterThanOrEqual(25);
        }

        if (hasPopplerTool('pdfinfo')) {
          const infoOut = execFileSync('pdfinfo', ['-box', pass2Pdf], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          expect(infoOut).toContain('Tagged:          yes');
          expect(infoOut).toContain('Suspects:        no');
        }

        // Hardcover Wraparound Cover Compilation & Prepress Verification
        const coverDims = computeCoverDimensionsOffline({
          trimPreset: 'quarto-8.5x11',
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          interiorPageCount: check.pageCount,
        });
        const coverTyp = path.join(tmpDir, 'cover.typ');
        const coverPdfPath = path.join(tmpDir, 'cover.pdf');
        fs.writeFileSync(
          coverTyp,
          emitTypstCoverFromIr(ir, vol, {
            trimPreset: 'quarto-8.5x11',
            binding: 'hardcover-casewrap-glossy',
            paperStock: '80lb-coated-white-color',
            actualPageCount: check.pageCount,
          }),
          'utf8'
        );
        runTypstBoundedSync(TYPST_BIN, ['compile', '--root', tmpDir, coverTyp, coverPdfPath]);
        const wrapPt = inchesToPoints(coverDims.wrapAllowanceIn);
        const stampedCover = stampPdfPrepressBoxes(
          new Uint8Array(fs.readFileSync(coverPdfPath)),
          { x0: 0, y0: 0, x1: coverDims.totalWidthPt, y1: coverDims.totalHeightPt },
          {
            x0: wrapPt,
            y0: wrapPt,
            x1: coverDims.totalWidthPt - wrapPt,
            y1: coverDims.totalHeightPt - wrapPt,
          }
        );
        const coverPrepress = inspectPdfPrepress(stampedCover);
        expect(coverPrepress.pageCount).toBe(1);
        expect(coverPrepress.mediaBoxPt).toEqual({
          x0: 0,
          y0: 0,
          x1: coverDims.totalWidthPt,
          y1: coverDims.totalHeightPt,
        });
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('resolves Pass-2 pedigree tokens, POD ledger/verso padding, thin-spine suppression, and inline data-URI EPUB images', async () => {
    expect(parseTypstPageMapEntries(null)).toEqual({ chartFolios: {}, personPages: {} });
    const parsedMap = parseTypstPageMapEntries([
      null,
      { val: { kind: 'chart', code: 'Chart 1' }, bodyPage: 8, numbering: 'i' },
      { val: { kind: 'chart', code: 'Chart 2' }, bodyPage: 9, numbering: '1' },
      { val: { kind: 'person', id: 'p_1' }, bodyPage: 14, numbering: '1' },
      { val: { kind: 'person', id: 'p_1' }, bodyPage: 15, numbering: '1' },
    ]);
    expect(parsedMap).toEqual({
      chartFolios: { 'Chart 1': 'viii', 'Chart 2': '9' },
      personPages: { p_1: 14 },
    });

    const resolvedSame = resolvePedigreeSvgTokens(
      'Charts {{CHART_PG:Chart 1}}–{{CHART_PG:Chart 1}} · {{PG:p_1}} ({{PG:missing}})',
      { 'Chart 1': 'viii' },
      { p_1: 14 }
    );
    expect(resolvedSame).toBe('Charts p.\u00A0viii · p.\u00A014');

    const resolvedRange = resolvePedigreeSvgTokens(
      'Charts {{CHART_PG:Chart 1}}–{{CHART_PG:Chart 2}}',
      { 'Chart 1': 'viii', 'Chart 2': 'ix' },
      parsedMap.personPages
    );
    expect(resolvedRange).toBe('Charts pp.\u00A0viii–ix');

    // Thin 1-person archive exercises padLedgerPages, padEvenVerso, dedication, thin-24p spine suppression, and inline base64 EPUB image
    const tinyPngBase64 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP48/MTAAXcAugik9sRAAAAAElFTkSuQmCC';
    const ir = await compileBookIr({
      bundle: {
        schemaVersion: 1,
        generatedAt: GENERATED_AT_ISO,
        people: [
          {
            id: 'p-root',
            slug: 'p-root',
            full_name: 'Clara Alder',
            given_name: 'Clara',
            surname: 'Alder',
            alt_names: [],
            sex: 'F',
            birth_edtf: '1840~',
            death_edtf: '1912-04-10',
            is_living: false,
            lineage_group: 'ancestor',
            primary_place_id: null,
          },
        ],
        events: [],
        places: [],
        sources: [],
        media: [
          {
            id: 'm-inline',
            kind: 'portrait',
            person_id: 'p-root',
            file: tinyPngBase64,
            caption: 'Clara Alder cameo, c. 1875',
          },
        ],
        narratives: [],
        kinship: [],
        residence_spans: [],
      } as unknown as Parameters<typeof compileBookIr>[0]['bundle'],
      siteConfig: {
        site: {
          title: 'Alder Monograph with an Extraordinarily Long Archival Spine Title for Scaling Verification',
          subtitle: 'Archival Chronicle',
          description: 'Test',
          base_url: 'https://archive.example.com',
          mode: 'public',
        },
        branches: [{ id: 'main', label: 'Main Line' }],
      } as unknown as Parameters<typeof compileBookIr>[0]['siteConfig'],
      options: {
        dedication: 'In memory of the pioneers who preserved our letters.',
        generatedAtIso: GENERATED_AT_ISO,
      },
    });

    const vol = ir.volumes[0];
    expect(vol).toBeDefined();
    if (!vol) return;
    const paddedTypst = emitTypstVolumeFromIr(ir, vol, {
      trimPreset: 'trade-6x9',
      actualPageCount: 24,
      padLedgerPages: 4,
      padEvenVerso: true,
    });
    expect(paddedTypst).toContain('In memory of the pioneers');
    expect(paddedTypst).toContain('Family Notes & Provenance Ledger');

    const thinCover = emitTypstCoverFromIr(ir, vol, {
      trimPreset: 'trade-6x9',
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      actualPageCount: 24,
    });
    expect(thinCover).not.toContain('rotate(90deg, reflow: true)');

    const thickCover = emitTypstCoverFromIr(ir, vol, {
      trimPreset: 'trade-6x9',
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      actualPageCount: 160,
    });
    expect(thickCover).toContain('rotate(90deg, reflow: true)');

    const epub = emitEpubFromBookIr(ir);
    const epubDecoded = new TextDecoder().decode(epub.bytes);
    expect(epubDecoded).toContain('media/003-');
    expect(epubDecoded).toContain('<em>c.</em> 1875');
  });

  it('handles private editions, multi-marriage/adoptive/half-sibling kinship, blockquotes, homonyms, and multi-volume fallbacks across IR, Typst, and EPUB', async () => {
    const { siteConfig, bundle, referenceYear, imageDimensionsByFile } = loadRealDemoInputs();

    // Private edition with living people + living portraits included + root/branch scoping
    const privateIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        allowLivingPortraits: true,
        generatedAtIso: GENERATED_AT_ISO,
        referenceYear,
        imageDimensionsByFile,
      },
    });
    expect(privateIr.edition).toBe('private');
    expect(privateIr.stats.excludedLivingPeople).toBe(0);

    // Rich synthetic multi-edge-case household exercising markdown blockquotes/headings/code/bold/italic,
    // multiple spouses, co-parent labels, prior-marriage child, half-siblings, adoptive parent,
    // posthumous estate event, homonym principal index targets, external source URLs, and multi-volume fallbacks.
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP48/MTAAXcAugik9sRAAAAAElFTkSuQmCC';
    const edgeIr = await compileBookIr({
      bundle: {
        schemaVersion: 1,
        generatedAt: 'invalid-iso-date',
        people: [
          {
            id: 'p-pat',
            slug: 'p-pat',
            full_name: 'Arthur Mercer',
            given_name: 'Arthur',
            surname: 'Mercer',
            alt_names: ['“Old Mercer”', 'Artie Mercer'],
            sex: 'M',
            birth_edtf: '1810-03-14',
            death_edtf: '1880-09-01',
            is_living: false,
            lineage_group: 'ancestor',
            branch: 'mercer',
            primary_place_id: 'pl-town',
          },
          {
            id: 'p-sp1',
            slug: 'p-sp1',
            full_name: 'Beatrice Birch',
            given_name: 'Beatrice',
            surname: 'Birch',
            alt_names: [],
            sex: 'F',
            birth_edtf: '1814',
            death_edtf: '1848',
            is_living: false,
            lineage_group: 'spouse',
            branch: 'mercer',
            primary_place_id: 'pl-town',
          },
          {
            id: 'p-sp2',
            slug: 'p-sp2',
            full_name: 'Cordelia Cedar',
            given_name: 'Cordelia',
            surname: 'Cedar',
            alt_names: ['Delia Cedar'],
            sex: 'F',
            birth_edtf: '1822',
            death_edtf: '1896',
            is_living: false,
            lineage_group: 'adoptive',
            branch: 'cedar',
            primary_place_id: 'pl-port',
          },
          {
            id: 'p-ch1',
            slug: 'p-ch1',
            full_name: 'Arthur Mercer',
            given_name: 'Arthur',
            surname: 'Mercer',
            alt_names: [],
            sex: 'M',
            birth_edtf: '1838',
            death_edtf: '1905',
            is_living: false,
            lineage_group: 'descendant',
            branch: 'mercer',
            primary_place_id: 'pl-town',
          },
          {
            id: 'p-ch2',
            slug: 'p-ch2',
            full_name: 'Eleanor Mercer',
            given_name: 'Eleanor',
            surname: 'Mercer',
            alt_names: [],
            sex: 'F',
            birth_edtf: '1854',
            death_edtf: '1928',
            is_living: false,
            lineage_group: 'descendant',
            branch: 'cedar',
            primary_place_id: 'pl-port',
          },
          {
            id: 'p-ch3-prior',
            slug: 'p-ch3-prior',
            full_name: 'Frederick Mercer',
            given_name: 'Frederick',
            surname: 'Mercer',
            alt_names: [],
            sex: 'M',
            birth_edtf: '1833',
            death_edtf: '1899',
            is_living: false,
            lineage_group: 'descendant',
            branch: 'mercer',
            primary_place_id: null,
          },
        ],
        kinship: [
          { id: 'k1', relation: 'spouse', from: 'p-pat', to: 'p-sp1' },
          { id: 'k2', relation: 'spouse', from: 'p-pat', to: 'p-sp2' },
          { id: 'k3', relation: 'parent', from: 'p-pat', to: 'p-ch1' },
          { id: 'k4', relation: 'parent', from: 'p-sp1', to: 'p-ch1' },
          { id: 'k5', relation: 'parent', from: 'p-pat', to: 'p-ch2' },
          { id: 'k6', relation: 'parent', from: 'p-sp2', to: 'p-ch2' },
          { id: 'k7', relation: 'parent', from: 'p-pat', to: 'p-ch3-prior' },
        ],
        places: [
          {
            id: 'pl-town',
            slug: 'pl-town',
            name: 'Springfield',
            full_name: 'Springfield, Sangamon County, Illinois',
            kind: 'town',
            latitude: 39.7817,
            longitude: -89.6501,
            summary: 'Prairie county seat documented in probate and deed ledgers.',
          },
          {
            id: 'pl-town-vt',
            slug: 'pl-town-vt',
            name: 'Springfield',
            full_name: 'Springfield, Windsor County, Vermont',
            kind: 'town',
            latitude: 43.2984,
            longitude: -72.4823,
            summary: 'Upland mill township.',
          },
          {
            id: 'pl-port',
            slug: 'pl-port',
            name: 'Boston',
            full_name: 'Boston, Suffolk County, Massachusetts',
            kind: 'city',
            latitude: 42.3601,
            longitude: -71.0589,
          },
        ],
        sources: [
          {
            id: 'src_will',
            title: 'Sangamon County Probate Will Book D',
            citation: 'Sangamon County Probate Will Book D, pp. 14-18, Illinois Regional Archives.',
            author: 'County Clerk',
            url: 'https://archives.example.org/probate/14',
          },
          {
            id: 'src_bible',
            title: 'Mercer Family Bible Record',
            citation: 'Mercer Family Bible (Boston, 1835), privately held.',
          },
        ],
        events: [
          {
            id: 'ev-m1',
            category: 'marriage',
            title: 'Married Beatrice Birch',
            edtf_date: '1836-06-12',
            place_id: 'pl-town',
            participants: [
              { person_id: 'p-pat', role: 'principal' },
              { person_id: 'p-sp1', role: 'spouse' },
            ],
            sources: [{ source_id: 'src_bible', confidence: 'high' }],
          },
          {
            id: 'ev-res',
            category: 'residence',
            title: 'Resided in Rural',
            edtf_date: '1850~',
            place_id: 'pl-town-vt',
            participants: [{ person_id: 'p-pat', role: 'principal' }],
            sources: [{ source_id: 'src_bible', confidence: 'medium' }],
          },
          {
            id: 'ev-est',
            category: 'probate',
            title: 'Final inventory appraised',
            edtf_date: '1883-04-02',
            place_id: 'pl-port',
            participants: [{ person_id: 'p-pat', role: 'estate' }],
            sources: [{ source_id: 'src_will', confidence: 'low' }],
          },
        ],
        media: [
          {
            id: 'med_pat_port',
            kind: 'portrait',
            person_id: 'p-pat',
            file: '/media/pat.jpg',
            caption: 'Arthur Mercer studio daguerreotype, c. 1858',
            date_edtf: '1858~',
            source_id: 'src_bible',
          },
          {
            id: 'med_deed',
            kind: 'document',
            person_id: 'p-pat',
            file: '/media/deed.jpg',
            caption: 'Springfield homestead deed survey; recorded in Book 12, folio 44',
            date_edtf: '1852',
            source_id: 'src_will',
          },
          {
            id: 'med_place_thumb',
            kind: 'photo',
            place_id: 'pl-town',
            file: '/media/town.jpg',
            caption: 'Courthouse square, c. 1860',
            date_edtf: '1860~',
          },
        ],
        narratives: [
          {
            id: 'nar_pat',
            slug: 'life-of-arthur-mercer',
            kind: 'biography',
            subject_person_id: 'p-pat',
            person_ids: ['p-pat', 'p-sp1', 'p-sp2', 'p-ch1', 'p-ch2'],
            place_ids: ['pl-town', 'pl-port'],
            event_ids: ['ev-m1', 'ev-res', 'ev-est'],
            title: 'Life of Arthur Mercer',
            source_ids: ['src_will', 'src_bible'],
            body_md: [
              '# Arthur Mercer',
              '',
              'Arthur Mercer settled in **Springfield** with *Beatrice Birch* and later *Cordelia Cedar*, preserving `Lot 14` in family deeds.[^src_will|med_deed]',
              '',
              '### Frontier Settlement ca. 1850',
              '',
              '> We hold these surveyed acres in trust for our children and grandchildren.[^src_bible]',
              '',
              'His son Arthur Mercer and daughter Eleanor Mercer maintained the Boston ledger.',
            ].join('\n'),
          },
        ],
        residence_spans: [],
      } as unknown as Parameters<typeof compileBookIr>[0]['bundle'],
      siteConfig: {
        site: {
          title: 'Mercer & Cedar Family Chronicle',
          subtitle: 'Two-Volume Test Edition',
          familyName: 'Mercer',
          description: 'Archival test',
          base_url: 'https://archive.example.org',
          mode: 'public',
        },
        branches: [
          { id: 'mercer', label: 'Mercer Line' },
          { id: 'cedar', label: 'Cedar Line' },
        ],
      } as unknown as Parameters<typeof compileBookIr>[0]['siteConfig'],
      options: {
        edition: 'public',
        generatedAtIso: 'not-a-valid-date',
      },
    });

    const v0 = edgeIr.volumes[0]!;
    // Simulate Volume 1 of 2 (non-final volume suppresses final-volume-only back matter) and fallback photoPlates/indexEntries
    const simulatedVol1: BookIntermediateRepresentation['volumes'][number] = {
      ...v0,
      volumeNumber: 1,
      totalVolumes: 2,
      volumeTitle: 'Volume I — Colonial & Prairie Generations',
      galleryPlates: [],
      photoPlates: [
        {
          id: 'med_deed',
          personIds: ['p-pat'],
          title: 'Springfield Deed Plate',
          caption: 'Springfield homestead survey plate',
          file: '/media/deed.jpg',
          dateLabel: '1852',
          provenance: 'Sangamon Archives',
        },
      ],
      indexEntries: [],
    };
    const simulatedMultiVolIr: BookIntermediateRepresentation = {
      ...edgeIr,
      gazetteer: edgeIr.gazetteer.map((g, gi) =>
        gi === 0
          ? {
              ...g,
              coordinatesLabel: undefined,
              thumbnailFile: '/media/town.jpg',
              thumbnailCaption: 'Courthouse square engraving',
            }
          : g
      ),
      volumes: [
        simulatedVol1,
        {
          ...v0,
          volumeNumber: 2,
          totalVolumes: 2,
          volumeTitle: 'Volume II — Maritime & Modern Generations',
        },
      ],
    };

    const resolveFakeMedia = (f: string) => (f.startsWith('/media/') ? f : null);
    const v1Typst = emitTypstVolumeFromIr(simulatedMultiVolIr, simulatedMultiVolIr.volumes[0]!, {
      trimPreset: 'quarto-8.5x11',
      resolveMediaPath: resolveFakeMedia,
    });
    expect(v1Typst).toContain('Volume I');
    expect(v1Typst).toContain('Selected Archival Plates & Historic Sites');

    const v2LandscapeTypst = emitTypstVolumeFromIr(simulatedMultiVolIr, simulatedMultiVolIr.volumes[1]!, {
      trimPreset: 'us-letter-landscape',
      resolveMediaPath: resolveFakeMedia,
    });
    expect(v2LandscapeTypst).toContain('Courthouse square engraving');

    const v2TradeTypst = emitTypstVolumeFromIr(simulatedMultiVolIr, simulatedMultiVolIr.volumes[1]!, {
      trimPreset: 'trade-6x9',
      resolveMediaPath: resolveFakeMedia,
    });
    expect(v2TradeTypst).toContain('Historical Place Gazetteer');

    const v1Cover = emitTypstCoverFromIr(simulatedMultiVolIr, simulatedMultiVolIr.volumes[0]!, {
      trimPreset: 'us-letter-landscape',
      actualPageCount: 120,
    });
    expect(v1Cover).toContain('VOLUME I');

    const edgeEpub = emitEpubFromBookIr(simulatedMultiVolIr, {
      resolveMediaAsset: () => ({
        bytes: Buffer.from(tinyPng.split(',')[1]!, 'base64'),
        mediaType: 'image/jpeg',
      }),
    });
    const edgeEpubText = new TextDecoder().decode(edgeEpub.bytes);
    expect(edgeEpubText).toContain('[Archival Record]');
    expect(edgeEpubText).toContain('bio-quote');
    expect(edgeEpubText).toContain('bio-subhead');
    expect(edgeEpubText).toContain('Half-Siblings');
  });
});
