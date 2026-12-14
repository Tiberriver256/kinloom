import fs from 'node:fs';
import path from 'node:path';
import {
  buildSitemapXml,
  buildWebManifest,
  compileArchive,
  parseEventsYaml,
  parseKinloomConfigYaml,
  parseKinshipYaml,
  parseMediaYaml,
  parseNarrativesYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
  renderPrivacySafeServiceWorkerScript,
  resolveSeoCanonicalOrigin,
} from '@kinloom/core';
import sharp from 'sharp';

const demoRoot = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(demoRoot, '../..');
const dataDir = path.join(demoRoot, 'data');
const publicDir = path.join(demoRoot, 'public');
const publicDataDir = path.join(publicDir, 'data');
const publicMediaDir = path.join(publicDir, 'media');
const publicMediaThumbsDir = path.join(publicMediaDir, 'thumbs');
const generatedDir = path.join(demoRoot, 'src', 'generated');

const THUMB_MAX_DIM = 400;
const THUMB_JPEG_QUALITY = 78;

fs.mkdirSync(publicDataDir, { recursive: true });
fs.mkdirSync(publicMediaDir, { recursive: true });
fs.mkdirSync(publicMediaThumbsDir, { recursive: true });
fs.mkdirSync(generatedDir, { recursive: true });

function readText(name) {
  return fs.readFileSync(path.join(dataDir, name), 'utf8');
}

function isValidRasterImage(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, header, 0, 12, 0);
    if (bytesRead < 4) {
      return false;
    }
    const isJpeg = header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
    const isPng =
      header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47;
    const isGif = header.subarray(0, 4).toString('ascii') === 'GIF8';
    const isWebp =
      bytesRead >= 12 &&
      header.subarray(0, 4).toString('ascii') === 'RIFF' &&
      header.subarray(8, 12).toString('ascii') === 'WEBP';
    return isJpeg || isPng || isGif || isWebp;
  } finally {
    fs.closeSync(fd);
  }
}

async function generateMediaThumbnails(mediaItems) {
  const thumbUrlByFile = new Map();
  const seenFiles = new Set();
  const pendingGenerations = [];

  for (const item of mediaItems) {
    const fileUrl = item.file;
    if (!fileUrl || !fileUrl.startsWith('/media/') || seenFiles.has(fileUrl)) {
      continue;
    }
    seenFiles.add(fileUrl);

    const srcAbs = path.join(publicDir, fileUrl.slice(1));
    if (!fs.existsSync(srcAbs) || !isValidRasterImage(srcAbs)) {
      continue;
    }

    const parsed = path.parse(fileUrl.slice('/media/'.length));
    const thumbFileName = `${parsed.name}-thumb.jpg`;
    const thumbAbs = path.join(publicMediaThumbsDir, thumbFileName);
    const thumbUrl = `/media/thumbs/${thumbFileName}`;

    let needsGenerate = true;
    if (fs.existsSync(thumbAbs)) {
      const srcStat = fs.statSync(srcAbs);
      const thumbStat = fs.statSync(thumbAbs);
      if (thumbStat.mtimeMs >= srcStat.mtimeMs && thumbStat.size > 0) {
        needsGenerate = false;
      }
    }

    if (needsGenerate) {
      pendingGenerations.push({ srcAbs, thumbAbs });
    }

    thumbUrlByFile.set(fileUrl, thumbUrl);
  }

  await Promise.all(
    pendingGenerations.map(({ srcAbs, thumbAbs }) =>
      sharp(srcAbs)
        .rotate()
        .resize({
          width: THUMB_MAX_DIM,
          height: THUMB_MAX_DIM,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: THUMB_JPEG_QUALITY, mozjpeg: true })
        .toFile(thumbAbs)
    )
  );

  return thumbUrlByFile;
}

function verifyAllReferencedMedia(bundle, readings) {
  const refs = new Set();
  for (const person of bundle.people) {
    if (person.portrait_url) {
      refs.add(person.portrait_url);
    }
  }
  for (const place of bundle.places) {
    if (place.photo_url) {
      refs.add(place.photo_url);
    }
  }
  for (const ev of bundle.events) {
    if (ev.photo_url) {
      refs.add(ev.photo_url);
    }
    for (const src of ev.sources ?? []) {
      if (src.scan_url) {
        refs.add(src.scan_url);
      }
    }
  }
  for (const item of bundle.media ?? []) {
    if (item.file) {
      refs.add(item.file);
    }
    if (item.thumb_file) {
      refs.add(item.thumb_file);
    }
  }
  for (const doc of Object.values(readings.documents ?? {})) {
    for (const page of doc.pages ?? []) {
      if (page.image_url) {
        refs.add(page.image_url);
      }
    }
  }

  const broken = [];
  for (const url of refs) {
    if (!url.startsWith('/media/')) {
      continue;
    }
    const absPath = path.join(publicDir, url.slice(1));
    if (!fs.existsSync(absPath)) {
      broken.push(`${url} (missing file)`);
      continue;
    }
    if (!isValidRasterImage(absPath)) {
      broken.push(`${url} (invalid image header)`);
    }
  }
  if (broken.length > 0) {
    throw new Error(`Broken or invalid demo media references:\n  - ${broken.join('\n  - ')}`);
  }
  return refs.size;
}

// 1. Copy canonical Kinloom favicons (adaptive + explicit light/dark for Android Chrome) from repo brand/
for (const faviconFile of ['favicon.svg', 'favicon-light.svg', 'favicon-dark.svg']) {
  fs.copyFileSync(path.join(repoRoot, 'brand', faviconFile), path.join(publicDir, faviconFile));
}

// 2. Parse YAML inputs via @kinloom/core and compile archive.json
const siteConfig = parseKinloomConfigYaml(readText('kinloom.config.yaml'));
const demoBaseUrl = process.env.VITE_BASE_PATH || '/';
fs.writeFileSync(
  path.join(publicDir, 'site.webmanifest'),
  `${JSON.stringify(buildWebManifest(siteConfig, { baseUrl: demoBaseUrl }), null, 2)}\n`,
  'utf8',
);
fs.writeFileSync(
  path.join(publicDir, 'sw.js'),
  renderPrivacySafeServiceWorkerScript({ baseUrl: demoBaseUrl, siteTitle: siteConfig.site.title }),
  'utf8',
);
const people = parsePeopleYaml(readText('people.yaml'));
const places = parsePlacesYaml(readText('places.yaml'));
const sources = parseSourcesYaml(readText('sources.yaml'));
const kinship = parseKinshipYaml(readText('kinship.yaml'));
const events = parseEventsYaml(readText('events.yaml'));
const media = parseMediaYaml(readText('media.yaml'));
const narratives = parseNarrativesYaml(readText('narratives.yaml'));
const readingsText = readText('readings.json');
const readings = JSON.parse(readingsText);

const thumbUrlByFile = await generateMediaThumbnails(media);

const { bundle, reviewFlags } = compileArchive({
  people,
  events,
  places,
  sources,
  kinship,
  media,
  narratives,
  siteConfig,
  mode: 'public',
  version: '0.2.0-demo',
  generatedAt: '2026-11-24T00:00:00.000Z',
  mediaExists: (fileUrl) => {
    if (!fileUrl.startsWith('/media/')) {
      return true;
    }
    return fs.existsSync(path.join(publicDir, fileUrl.slice(1)));
  },
  resolveThumbUrl: (fileUrl) => thumbUrlByFile.get(fileUrl),
});

const verifiedMediaCount = verifyAllReferencedMedia(bundle, readings);

const DEFAULT_DEMO_CANONICAL_ORIGIN = 'https://tiberriver256.github.io/kinloom';
const normalizedDemoBasePath = demoBaseUrl.endsWith('/') ? demoBaseUrl : `${demoBaseUrl}/`;
const envCanonicalBase = process.env.VITE_CANONICAL_ORIGIN
  ? resolveSeoCanonicalOrigin(
      `${process.env.VITE_CANONICAL_ORIGIN.replace(/\/+$/, '')}${normalizedDemoBasePath}`
    )
  : null;
const demoCanonicalBase =
  envCanonicalBase ??
  resolveSeoCanonicalOrigin(siteConfig.site.canonicalUrl, DEFAULT_DEMO_CANONICAL_ORIGIN) ??
  DEFAULT_DEMO_CANONICAL_ORIGIN;
const demoHasStaticBook = fs.existsSync(path.join(publicDir, 'books', 'manifest.json'));

const sitemapXml = buildSitemapXml({
  siteConfig,
  canonicalOrigin: demoCanonicalBase,
  includeBooksRoute: demoHasStaticBook,
  people: bundle.people,
  places: bundle.places,
  events: bundle.events,
  narratives: bundle.narratives,
  referenceYear: siteConfig.privacy.referenceYear ?? new Date().getUTCFullYear(),
});
fs.writeFileSync(path.join(publicDir, 'sitemap.xml'), sitemapXml, 'utf8');
fs.writeFileSync(
  path.join(publicDir, 'robots.txt'),
  `User-agent: *\nAllow: /\nSitemap: ${demoCanonicalBase}/sitemap.xml\n`,
  'utf8',
);

fs.writeFileSync(
  path.join(publicDataDir, 'archive.json'),
  `${JSON.stringify(bundle, null, 2)}\n`,
  'utf8',
);

fs.writeFileSync(path.join(publicDataDir, 'readings.json'), readingsText, 'utf8');

fs.writeFileSync(
  path.join(generatedDir, 'siteConfig.ts'),
  `import type { KinloomSiteConfig } from '@kinloom/core';\n\nexport const demoSiteConfig: KinloomSiteConfig = ${JSON.stringify(siteConfig, null, 2)};\n`,
  'utf8',
);

console.log(
  `Built demo archive: ${bundle.meta.counts.people} people (${bundle.meta.counts.living_redacted} living redacted), ${bundle.meta.counts.events} events, ${bundle.meta.counts.residence_spans} residence spans, ${bundle.meta.counts.places} places, ${bundle.meta.counts.sources} sources, ${bundle.meta.counts.media ?? 0} media (${verifiedMediaCount} verified raster assets, ${thumbUrlByFile.size} thumbnails), ${bundle.meta.counts.narratives ?? 0} narratives (${reviewFlags.length} review flags).`,
);
