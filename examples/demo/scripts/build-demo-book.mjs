import fs from 'node:fs';
import path from 'node:path';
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
import { compileArchivalBook, compileArchivalBookEpub, inspectPdfPrepress } from '@kinloom/server';

const demoRoot = path.resolve(import.meta.dirname, '..');
const dataDir = path.join(demoRoot, 'data');
const publicDir = path.join(demoRoot, 'public');
const booksOutDir = path.join(publicDir, 'books');

const GENERATED_AT_ISO = '2026-11-24T00:00:00.000Z';
const TRIM_PRESET = 'us-letter-landscape';
const BINDING = 'hardcover-casewrap-glossy';
const PAPER_STOCK = '80lb-coated-white-color';

function readText(name) {
  return fs.readFileSync(path.join(dataDir, name), 'utf8');
}

function resolveMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

const dataUriCache = new Map();

function inlineLocalMediaUrl(url) {
  if (!url || !url.startsWith('/media/')) {
    return url;
  }
  if (dataUriCache.has(url)) {
    return dataUriCache.get(url);
  }
  const absPath = path.join(publicDir, url.slice(1));
  if (!fs.existsSync(absPath)) {
    dataUriCache.set(url, url);
    return url;
  }
  const ext = path.extname(absPath).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) {
    dataUriCache.set(url, url);
    return url;
  }
  const b64 = fs.readFileSync(absPath).toString('base64');
  const uri = `data:${resolveMimeType(absPath)};base64,${b64}`;
  dataUriCache.set(url, uri);
  return uri;
}

async function launchChromium() {
  for (const specifier of ['playwright-core', 'playwright']) {
    try {
      const mod = await import(specifier);
      if (mod?.chromium && typeof mod.chromium.launch === 'function') {
        return await mod.chromium.launch({ headless: true });
      }
    } catch {
      // Try next Playwright package.
    }
  }
  throw new Error(
    'Playwright Chromium is required to render the archival demo PDF book. Install via `npx playwright install chromium`.'
  );
}

async function renderHtmlToPdf(browser, html, widthIn, heightIn) {
  const page = await browser.newPage();
  try {
    await page.setContent(html, { waitUntil: 'load' });
    const raw = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      width: `${widthIn}in`,
      height: `${heightIn}in`,
      margin: { top: '0in', right: '0in', bottom: '0in', left: '0in' },
    });
    return new Uint8Array(raw);
  } finally {
    await page.close().catch(() => {});
  }
}

async function main() {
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

  // Inline local raster images as base64 data URIs so compileArchivalBook reads exact pixel dimensions
  // and Playwright Chromium embeds every portrait, place photo, and document scan cleanly.
  const bundleForBook = {
    ...bundle,
    people: bundle.people.map((p) =>
      p.portrait_url ? { ...p, portrait_url: inlineLocalMediaUrl(p.portrait_url) } : p
    ),
    places: bundle.places.map((pl) =>
      pl.photo_url ? { ...pl, photo_url: inlineLocalMediaUrl(pl.photo_url) } : pl
    ),
    events: bundle.events.map((ev) => ({
      ...ev,
      ...(ev.photo_url ? { photo_url: inlineLocalMediaUrl(ev.photo_url) } : {}),
      ...(ev.sources
        ? {
            sources: ev.sources.map((src) =>
              src.scan_url ? { ...src, scan_url: inlineLocalMediaUrl(src.scan_url) } : src
            ),
          }
        : {}),
    })),
    media: media.map((m) => ({
      ...m,
      file: inlineLocalMediaUrl(m.file),
      ...(m.thumb_file ? { thumb_file: inlineLocalMediaUrl(m.thumb_file) } : {}),
    })),
  };

  const compileEdition = (trimPreset) =>
    compileArchivalBook({
      bundle: bundleForBook,
      siteConfig,
      options: {
        trimPreset,
        binding: BINDING,
        paperStock: PAPER_STOCK,
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
        proofMarks: false,
        generatedAtIso: GENERATED_AT_ISO,
        referenceYear,
      },
    });

  const compiled = compileEdition(TRIM_PRESET);
  const compiledPortrait = compileEdition('quarto-8.5x11');
  const [compiledEpubResult, browserResult] = await Promise.allSettled([
    compileArchivalBookEpub({
      bundle: bundleForBook,
      siteConfig,
      options: {
        trimPreset: 'quarto-8.5x11',
        binding: BINDING,
        paperStock: PAPER_STOCK,
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
        proofMarks: false,
        generatedAtIso: GENERATED_AT_ISO,
        referenceYear,
      },
    }),
    launchChromium(),
  ]);
  if (compiledEpubResult.status === 'rejected') {
    if (browserResult.status === 'fulfilled') {
      await browserResult.value.close().catch(() => {});
    }
    throw compiledEpubResult.reason;
  }
  if (browserResult.status === 'rejected') {
    throw browserResult.reason;
  }
  const compiledEpub = compiledEpubResult.value;
  const browser = browserResult.value;
  let interiorPdf;
  let coverPdf;
  let portraitInteriorPdf;
  let portraitCoverPdf;
  try {
    const geom = compiled.report.interiorGeometry;
    const coverDims = compiled.report.coverDimensions;
    interiorPdf = await renderHtmlToPdf(browser, compiled.interiorHtml, geom.bleedWidthIn, geom.bleedHeightIn);
    coverPdf = await renderHtmlToPdf(browser, compiled.coverHtml, coverDims.totalWidthIn, coverDims.totalHeightIn);

    const pGeom = compiledPortrait.report.interiorGeometry;
    const pCoverDims = compiledPortrait.report.coverDimensions;
    portraitInteriorPdf = await renderHtmlToPdf(
      browser,
      compiledPortrait.interiorHtml,
      pGeom.bleedWidthIn,
      pGeom.bleedHeightIn
    );
    portraitCoverPdf = await renderHtmlToPdf(
      browser,
      compiledPortrait.coverHtml,
      pCoverDims.totalWidthIn,
      pCoverDims.totalHeightIn
    );
  } finally {
    await browser.close().catch(() => {});
  }

  const interiorCheck = inspectPdfPrepress(interiorPdf);
  const coverCheck = inspectPdfPrepress(coverPdf);

  fs.mkdirSync(booksOutDir, { recursive: true });
  fs.writeFileSync(path.join(booksOutDir, 'interior.pdf'), interiorPdf);
  fs.writeFileSync(path.join(booksOutDir, 'cover.pdf'), coverPdf);
  fs.writeFileSync(path.join(booksOutDir, 'portrait-interior.pdf'), portraitInteriorPdf);
  fs.writeFileSync(path.join(booksOutDir, 'portrait-cover.pdf'), portraitCoverPdf);
  fs.writeFileSync(path.join(booksOutDir, 'family-book.epub'), compiledEpub.bytes);

  const buildCachedEntry = (doc, format, trimPreset, renderer, artifacts) => ({
    content_hash: `demo-${bundle.meta.version}-${format}`,
    compiled_at: GENERATED_AT_ISO,
    renderer,
    format,
    up_to_date: true,
    spec: {
      title: doc.report.title,
      subtitle: doc.report.subtitle,
      dedication: '',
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
      title: doc.report.title,
      subtitle: doc.report.subtitle,
      edition: doc.report.edition,
      colophonNotice: doc.report.colophonNotice,
      counts: doc.report.counts,
      coverDimensions: doc.report.coverDimensions,
      warnings: doc.report.warnings,
    },
    artifacts,
  });

  const landscapeCached = buildCachedEntry(compiled, 'landscape-pdf', TRIM_PRESET, 'playwright-chromium', {
    interior_pdf_url: 'books/interior.pdf',
    cover_pdf_url: 'books/cover.pdf',
    interior_bytes: interiorPdf.byteLength,
    cover_bytes: coverPdf.byteLength,
    expires_at: '2099-12-31T23:59:59.000Z',
  });
  const portraitCached = buildCachedEntry(
    compiledPortrait,
    'portrait-pdf',
    'quarto-8.5x11',
    'playwright-chromium',
    {
      interior_pdf_url: 'books/portrait-interior.pdf',
      cover_pdf_url: 'books/portrait-cover.pdf',
      interior_bytes: portraitInteriorPdf.byteLength,
      cover_bytes: portraitCoverPdf.byteLength,
      expires_at: '2099-12-31T23:59:59.000Z',
    }
  );
  const epubCached = buildCachedEntry(compiledEpub, 'epub', 'quarto-8.5x11', 'kinloom-epub3', {
    interior_pdf_url: '',
    cover_pdf_url: '',
    interior_bytes: 0,
    cover_bytes: 0,
    epub_url: 'books/family-book.epub',
    epub_bytes: compiledEpub.bytes.byteLength,
    expires_at: '2099-12-31T23:59:59.000Z',
  });

  const manifest = {
    plugin_id: 'kinloom-book-publishing',
    pdf_available: true,
    epub_available: true,
    branches: [],
    readiness: {
      included_people: compiledPortrait.report.counts.includedPeople,
      excluded_living_people: compiledPortrait.report.counts.excludedLivingPeople,
      included_media: compiledPortrait.report.counts.includedMedia,
      excluded_living_media: compiledPortrait.report.counts.excludedLivingMedia,
      estimated_pages: compiledPortrait.report.counts.finalPageCount,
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
    `Built demo archival PDF book: ${compiled.report.counts.finalPageCount} pages (interior ${(interiorPdf.byteLength / (1024 * 1024)).toFixed(2)} MB, ${interiorCheck.pageCount} PDF pages; cover ${(coverPdf.byteLength / 1024).toFixed(1)} KB, ${coverCheck.pageCount} PDF page; ${dataUriCache.size} raster assets inlined).`
  );
}

await main();
