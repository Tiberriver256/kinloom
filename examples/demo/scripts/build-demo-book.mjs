import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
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
import {
  BOOK_TRIM_PRESETS,
  compileBookIr,
  computeCoverDimensionsOffline,
  emitEpubFromBookIr,
  emitTypstCoverFromIr,
  emitTypstVolumeFromIr,
  INTERIOR_BLEED_IN,
  inchesToPoints,
  inspectPdfPrepress,
  normalizeBookPageCount,
  parseImageBytesDimensions,
  parseTypstPageMapEntries,
  stampPdfPrepressBoxes,
} from '@kinloom/server';

const demoRoot = path.resolve(import.meta.dirname, '..');
const dataDir = path.join(demoRoot, 'data');
const publicDir = path.join(demoRoot, 'public');
const booksOutDir = path.join(publicDir, 'books');

const GENERATED_AT_ISO = '2026-11-24T00:00:00.000Z';
const LANDSCAPE_TRIM_PRESET = 'us-letter-landscape';
const PORTRAIT_TRIM_PRESET = 'quarto-8.5x11';
const BINDING = 'hardcover-casewrap-glossy';
const PAPER_STOCK = '80lb-coated-white-color';

function readText(name) {
  return fs.readFileSync(path.join(dataDir, name), 'utf8');
}

function resolveTypstBinary() {
  const candidates = [
    process.env.KINLOOM_TYPST_BIN,
    'typst',
    path.join(os.homedir(), '.local', 'bin', 'typst'),
    path.join(os.homedir(), '.typst', 'bin', 'typst'),
    '/usr/local/bin/typst',
  ].filter(Boolean);

  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Try next Typst binary candidate.
    }
  }
  throw new Error(
    'Typst CLI (v0.13+) is required to build the archival demo PDF book. Install Typst or set KINLOOM_TYPST_BIN.'
  );
}

function queryTypstPageMap({ typstBin, typPath, rootDir }) {
  try {
    const raw = execFileSync(
      typstBin,
      ['eval', 'query(<kinloom-page-map>).first().value', '--in', typPath, '--root', rootDir],
      { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
    return parseTypstPageMapEntries(JSON.parse(raw));
  } catch {
    try {
      const raw = execFileSync(
        typstBin,
        ['query', typPath, '<kinloom-page-map>', '--field', 'value', '--one', '--root', rootDir],
        { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
      );
      return parseTypstPageMapEntries(JSON.parse(raw));
    } catch {
      return { chartFolios: {}, personPages: {} };
    }
  }
}

function compileTypstToPdfBytes({ typstBin, source, rootDir, workParentDir, label }) {
  fs.mkdirSync(workParentDir, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(workParentDir, '.typst-tmp-'));
  const typPath = path.join(tmpDir, `${label}.typ`);
  const pdfPath = path.join(tmpDir, `${label}.pdf`);
  try {
    fs.writeFileSync(typPath, source, 'utf8');
    execFileSync(typstBin, ['compile', '--root', rootDir, typPath, pdfPath], {
      stdio: 'pipe',
      maxBuffer: 32 * 1024 * 1024,
    });
    return new Uint8Array(fs.readFileSync(pdfPath));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function compileTwoPassInteriorTypst({
  typstBin,
  ir,
  volume,
  trimPreset,
  binding,
  paperStock,
  resolveMediaPath,
  rootDir,
  workParentDir,
  label,
}) {
  fs.mkdirSync(workParentDir, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(workParentDir, '.typst-2pass-'));
  const pass1TypPath = path.join(tmpDir, `${label}-pass1.typ`);
  const pass1PdfPath = path.join(tmpDir, `${label}-pass1.pdf`);
  const pass2TypPath = path.join(tmpDir, `${label}.typ`);
  const pass2PdfPath = path.join(tmpDir, `${label}.pdf`);
  try {
    const pass1Source = emitTypstVolumeFromIr(ir, volume, {
      trimPreset,
      binding,
      paperStock,
      resolveMediaPath,
    });
    fs.writeFileSync(pass1TypPath, pass1Source, 'utf8');
    execFileSync(typstBin, ['compile', '--root', rootDir, pass1TypPath, pass1PdfPath], {
      stdio: 'pipe',
      maxBuffer: 32 * 1024 * 1024,
    });
    const pass1PdfBytes = new Uint8Array(fs.readFileSync(pass1PdfPath));
    const pass1Check = inspectPdfPrepress(pass1PdfBytes);
    const rawContentPages = pass1Check.pageCount;
    const normalized = normalizeBookPageCount(rawContentPages);
    const { chartFolios, personPages } = queryTypstPageMap({
      typstBin,
      typPath: pass1TypPath,
      rootDir,
    });

    const pass2Source = emitTypstVolumeFromIr(ir, volume, {
      trimPreset,
      binding,
      paperStock,
      actualPageCount: normalized.finalPages,
      resolveMediaPath,
      resolvedChartFolios: chartFolios,
      resolvedPersonPages: personPages,
      padLedgerPages: normalized.ledgerPages,
      padEvenVerso: normalized.versoPad,
    });
    fs.writeFileSync(pass2TypPath, pass2Source, 'utf8');
    execFileSync(typstBin, ['compile', '--root', rootDir, pass2TypPath, pass2PdfPath], {
      stdio: 'pipe',
      maxBuffer: 32 * 1024 * 1024,
    });
    const spec = BOOK_TRIM_PRESETS[trimPreset];
    const bleedPt = inchesToPoints(INTERIOR_BLEED_IN);
    const fullW = inchesToPoints(spec.trimWidthIn + 2 * INTERIOR_BLEED_IN);
    const fullH = inchesToPoints(spec.trimHeightIn + 2 * INTERIOR_BLEED_IN);
    const rawFinalPdfBytes = new Uint8Array(fs.readFileSync(pass2PdfPath));
    const finalPdfBytes = stampPdfPrepressBoxes(
      rawFinalPdfBytes,
      { x0: 0, y0: 0, x1: fullW, y1: fullH },
      { x0: bleedPt, y0: bleedPt, x1: fullW - bleedPt, y1: fullH - bleedPt }
    );
    const finalCheck = inspectPdfPrepress(finalPdfBytes);
    return {
      pdfBytes: finalPdfBytes,
      rawContentPages,
      paddingPages: Math.max(0, finalCheck.pageCount - rawContentPages),
      finalPageCount: finalCheck.pageCount,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function mimeForExtension(ext) {
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    default:
      return 'image/jpeg';
  }
}

async function main() {
  const typstBin = resolveTypstBinary();
  const siteConfig = parseKinloomConfigYaml(readText('kinloom.config.yaml'));
  const people = parsePeopleYaml(readText('people.yaml'));
  const places = parsePlacesYaml(readText('places.yaml'));
  const sources = parseSourcesYaml(readText('sources.yaml'));
  const kinship = parseKinshipYaml(readText('kinship.yaml'));
  const events = parseEventsYaml(readText('events.yaml'));
  const media = parseMediaYaml(readText('media.yaml'));
  const narratives = parseNarrativesYaml(readText('narratives.yaml'));

  const referenceYear = siteConfig.privacy.referenceYear ?? 2026;
  const { bundle } = compileArchive({
    people,
    events,
    places,
    sources,
    kinship,
    media,
    narratives,
    siteConfig,
    mode: 'private',
    version: '0.2.0-demo',
    generatedAt: GENERATED_AT_ISO,
    referenceYear,
  });

  const resolvedRasterFiles = new Set();
  const resolveMediaPath = (url) => {
    if (!url || !url.startsWith('/media/')) {
      return null;
    }
    const relPath = url.slice(1);
    const absPath = path.join(publicDir, relPath);
    if (!fs.existsSync(absPath)) {
      return null;
    }
    const ext = path.extname(absPath).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.gif', '.svg'].includes(ext)) {
      return null;
    }
    resolvedRasterFiles.add(relPath);
    return `/${relPath}`;
  };

  const resolveMediaAsset = (url) => {
    if (!url || !url.startsWith('/media/')) {
      return null;
    }
    const relPath = url.slice(1);
    const absPath = path.join(publicDir, relPath);
    if (!fs.existsSync(absPath)) {
      return null;
    }
    const ext = path.extname(absPath).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg'].includes(ext)) {
      return null;
    }
    return {
      bytes: new Uint8Array(fs.readFileSync(absPath)),
      mediaType: mimeForExtension(ext),
    };
  };

  const imageDimensionsByFile = {};
  for (const m of bundle.media ?? []) {
    if (!m.file?.startsWith('/media/')) continue;
    const absPath = path.join(publicDir, m.file.slice(1));
    if (!fs.existsSync(absPath)) continue;
    const dims = parseImageBytesDimensions(new Uint8Array(fs.readFileSync(absPath)));
    if (dims) {
      imageDimensionsByFile[m.file] = { widthPx: dims.width, heightPx: dims.height };
    }
  }

  // Single canonical Book IR feeds Portrait Typst PDF, Landscape Typst PDF, and EPUB 3.0.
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

  const primaryVolume = ir.volumes[0];
  if (!primaryVolume) {
    throw new Error('Expected at least one compiled Book IR volume for the Abraham Lincoln demo archive.');
  }

  // 1. Portrait Print PDF (8.5 x 11 in) via 2-pass Typst
  const portraitResult = compileTwoPassInteriorTypst({
    typstBin,
    ir,
    volume: primaryVolume,
    trimPreset: PORTRAIT_TRIM_PRESET,
    binding: BINDING,
    paperStock: PAPER_STOCK,
    resolveMediaPath,
    rootDir: publicDir,
    workParentDir: booksOutDir,
    label: 'portrait-interior',
  });
  const portraitInteriorPdf = portraitResult.pdfBytes;
  const portraitCoverDims = computeCoverDimensionsOffline({
    trimPreset: PORTRAIT_TRIM_PRESET,
    binding: BINDING,
    paperStock: PAPER_STOCK,
    interiorPageCount: Math.max(24, Math.min(800, portraitResult.finalPageCount)),
  });
  const portraitCoverTyp = emitTypstCoverFromIr(ir, primaryVolume, {
    trimPreset: PORTRAIT_TRIM_PRESET,
    binding: BINDING,
    paperStock: PAPER_STOCK,
    actualPageCount: portraitResult.finalPageCount,
  });
  const pWrapPt = inchesToPoints(portraitCoverDims.wrapAllowanceIn);
  const portraitCoverPdf = stampPdfPrepressBoxes(
    compileTypstToPdfBytes({
      typstBin,
      source: portraitCoverTyp,
      rootDir: publicDir,
      workParentDir: booksOutDir,
      label: 'portrait-cover',
    }),
    { x0: 0, y0: 0, x1: portraitCoverDims.totalWidthPt, y1: portraitCoverDims.totalHeightPt },
    {
      x0: pWrapPt,
      y0: pWrapPt,
      x1: portraitCoverDims.totalWidthPt - pWrapPt,
      y1: portraitCoverDims.totalHeightPt - pWrapPt,
    }
  );

  // 2. Landscape Monograph PDF (11 x 8.5 in) via 2-pass Typst
  const landscapeResult = compileTwoPassInteriorTypst({
    typstBin,
    ir,
    volume: primaryVolume,
    trimPreset: LANDSCAPE_TRIM_PRESET,
    binding: BINDING,
    paperStock: PAPER_STOCK,
    resolveMediaPath,
    rootDir: publicDir,
    workParentDir: booksOutDir,
    label: 'landscape-interior',
  });
  const interiorPdf = landscapeResult.pdfBytes;
  const landscapeCoverDims = computeCoverDimensionsOffline({
    trimPreset: LANDSCAPE_TRIM_PRESET,
    binding: BINDING,
    paperStock: PAPER_STOCK,
    interiorPageCount: Math.max(24, Math.min(800, landscapeResult.finalPageCount)),
  });
  const landscapeCoverTyp = emitTypstCoverFromIr(ir, primaryVolume, {
    trimPreset: LANDSCAPE_TRIM_PRESET,
    binding: BINDING,
    paperStock: PAPER_STOCK,
    actualPageCount: landscapeResult.finalPageCount,
  });
  const lWrapPt = inchesToPoints(landscapeCoverDims.wrapAllowanceIn);
  const coverPdf = stampPdfPrepressBoxes(
    compileTypstToPdfBytes({
      typstBin,
      source: landscapeCoverTyp,
      rootDir: publicDir,
      workParentDir: booksOutDir,
      label: 'landscape-cover',
    }),
    { x0: 0, y0: 0, x1: landscapeCoverDims.totalWidthPt, y1: landscapeCoverDims.totalHeightPt },
    {
      x0: lWrapPt,
      y0: lWrapPt,
      x1: landscapeCoverDims.totalWidthPt - lWrapPt,
      y1: landscapeCoverDims.totalHeightPt - lWrapPt,
    }
  );
  const coverCheck = inspectPdfPrepress(coverPdf);

  // 3. Kindle / E-Reader EPUB 3.0 from the exact same Book IR (with embedded SVGs + raster photos)
  const compiledEpub = emitEpubFromBookIr(ir, {
    resolveMediaAsset,
    deflateRaw: (buf) => new Uint8Array(zlib.deflateRawSync(buf)),
  });

  fs.mkdirSync(booksOutDir, { recursive: true });
  fs.writeFileSync(path.join(booksOutDir, 'interior.pdf'), interiorPdf);
  fs.writeFileSync(path.join(booksOutDir, 'cover.pdf'), coverPdf);
  fs.writeFileSync(path.join(booksOutDir, 'portrait-interior.pdf'), portraitInteriorPdf);
  fs.writeFileSync(path.join(booksOutDir, 'portrait-cover.pdf'), portraitCoverPdf);
  fs.writeFileSync(path.join(booksOutDir, 'family-book.epub'), compiledEpub.bytes);

  const buildCachedEntry = ({
    format,
    trimPreset,
    renderer,
    rawContentPages,
    paddingPages,
    finalPageCount,
    coverDims,
    artifacts,
  }) => ({
    content_hash: ir.contentHash,
    compiled_at: GENERATED_AT_ISO,
    renderer,
    format,
    up_to_date: true,
    spec: {
      title: ir.title,
      subtitle: ir.subtitle,
      dedication: ir.dedication ?? '',
      trimPreset,
      binding: BINDING,
      paperStock: PAPER_STOCK,
      edition: 'public',
      includeLiving: false,
      allowLivingPortraits: false,
      branchId: '',
      rootPersonId: '',
      proofMarks: false,
    },
    report: {
      title: ir.title,
      subtitle: ir.subtitle,
      edition: ir.edition,
      colophonNotice: ir.privacyNotice,
      counts: {
        includedPeople: ir.stats.includedPeople,
        excludedLivingPeople: ir.stats.excludedLivingPeople,
        includedMedia: ir.stats.includedMedia,
        excludedLivingMedia: ir.stats.excludedLivingMedia,
        rawContentPages,
        paddingPages,
        finalPageCount,
      },
      coverDimensions: {
        totalWidthIn: coverDims.totalWidthIn,
        totalHeightIn: coverDims.totalHeightIn,
        spineWidthIn: coverDims.spineWidthIn,
        allowSpineText: coverDims.allowSpineText,
        providerSku: coverDims.providerSku,
      },
      warnings: [],
    },
    artifacts,
  });

  const portraitCached = buildCachedEntry({
    format: 'portrait-pdf',
    trimPreset: PORTRAIT_TRIM_PRESET,
    renderer: 'typst',
    rawContentPages: portraitResult.rawContentPages,
    paddingPages: portraitResult.paddingPages,
    finalPageCount: portraitResult.finalPageCount,
    coverDims: portraitCoverDims,
    artifacts: {
      interior_pdf_url: 'books/portrait-interior.pdf',
      cover_pdf_url: 'books/portrait-cover.pdf',
      interior_bytes: portraitInteriorPdf.byteLength,
      cover_bytes: portraitCoverPdf.byteLength,
      expires_at: '2099-12-31T23:59:59.000Z',
    },
  });

  const landscapeCached = buildCachedEntry({
    format: 'landscape-pdf',
    trimPreset: LANDSCAPE_TRIM_PRESET,
    renderer: 'typst',
    rawContentPages: landscapeResult.rawContentPages,
    paddingPages: landscapeResult.paddingPages,
    finalPageCount: landscapeResult.finalPageCount,
    coverDims: landscapeCoverDims,
    artifacts: {
      interior_pdf_url: 'books/interior.pdf',
      cover_pdf_url: 'books/cover.pdf',
      interior_bytes: interiorPdf.byteLength,
      cover_bytes: coverPdf.byteLength,
      expires_at: '2099-12-31T23:59:59.000Z',
    },
  });

  const epubCached = buildCachedEntry({
    format: 'epub',
    trimPreset: PORTRAIT_TRIM_PRESET,
    renderer: 'kinloom-epub3',
    rawContentPages: portraitResult.rawContentPages,
    paddingPages: portraitResult.paddingPages,
    finalPageCount: portraitResult.finalPageCount,
    coverDims: portraitCoverDims,
    artifacts: {
      interior_pdf_url: '',
      cover_pdf_url: '',
      interior_bytes: 0,
      cover_bytes: 0,
      epub_url: 'books/family-book.epub',
      epub_bytes: compiledEpub.bytes.byteLength,
      expires_at: '2099-12-31T23:59:59.000Z',
    },
  });

  const manifest = {
    plugin_id: 'kinloom-book-publishing',
    pdf_available: true,
    epub_available: true,
    branches: [],
    readiness: {
      included_people: ir.stats.includedPeople,
      excluded_living_people: ir.stats.excludedLivingPeople,
      included_media: ir.stats.includedMedia,
      excluded_living_media: ir.stats.excludedLivingMedia,
      estimated_pages: portraitResult.finalPageCount,
    },
    content_changed: false,
    cached_render: portraitCached,
    cached_renders_by_format: {
      'portrait-pdf': portraitCached,
      'landscape-pdf': landscapeCached,
      epub: epubCached,
    },
  };

  fs.writeFileSync(path.join(booksOutDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log(
    `Built demo archival Typst PDF & EPUB book: portrait ${portraitResult.finalPageCount} pages (${(portraitInteriorPdf.byteLength / (1024 * 1024)).toFixed(2)} MB), landscape ${landscapeResult.finalPageCount} pages (${(landscapeResult.pdfBytes.byteLength / (1024 * 1024)).toFixed(2)} MB), cover ${(coverPdf.byteLength / 1024).toFixed(1)} KB (${coverCheck.pageCount} page), EPUB ${(compiledEpub.bytes.byteLength / 1024).toFixed(1)} KB (${resolvedRasterFiles.size} raster assets + vector SVGs embedded).`
  );
}

await main();
