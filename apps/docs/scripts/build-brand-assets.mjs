#!/usr/bin/env node
/**
 * Generates static brandkit favicons (`favicon.ico`, `favicon.svg`, `favicon-light.svg`,
 * `favicon-dark.svg`, `apple-touch-icon.png`) and the shared 1200x630 User Guide social
 * preview card (`og-default.png`) from Kinloom's shared `@kinloom/core` renderers.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { encodeIcoFromPngs } from '../../../packages/cli/dist/index.js';
import {
  KINLOOM_BRAND_PALETTE,
  KINLOOM_ICON_SIZES,
  KINLOOM_OG_DIMENSIONS,
  renderFaviconSvg,
  renderIconSvg,
  renderOgCardSvg,
} from '../../../packages/core/dist/index.js';

const THIS_FILE = fileURLToPath(import.meta.url);
const DOCS_DIR = path.resolve(path.dirname(THIS_FILE), '..');
const DEFAULT_OUT_DIR = path.join(DOCS_DIR, 'dist');

export const DOCS_BRAND_ASSETS = Object.freeze({
  siteTitle: 'Kinloom User Guide',
  kicker: 'DOCUMENTATION',
  subtitle:
    'Step-by-step instructions for browsing family records, exploring the tree, collaborating with relatives, and managing your archive.',
  metadataLine: 'FAMILY & ADMIN GUIDES · 55 ARTICLES',
  footerCredit: 'KINLOOM USER GUIDE',
  surface: 'parchment',
  accent: KINLOOM_BRAND_PALETTE.ochre,
});

export const DOCS_BRAND_ASSET_FILES = Object.freeze([
  'favicon.ico',
  'favicon.svg',
  'favicon-light.svg',
  'favicon-dark.svg',
  'apple-touch-icon.png',
  'og-default.png',
]);

async function rasterizeSvgWithSharp(svgMarkup, width, height, palette = false) {
  return sharp(Buffer.from(svgMarkup, 'utf8'), { density: 144 })
    .resize(width, height, { fit: 'fill' })
    .png({ compressionLevel: 9, palette })
    .toBuffer();
}

async function rasterizeOgCardToPng(svgMarkup) {
  try {
    const workerRasterizerPath = path.resolve(
      DOCS_DIR,
      '..',
      '..',
      'packages',
      'worker',
      'dist',
      'adapters',
      'resvgOgRasterizer.js'
    );
    if (fs.existsSync(workerRasterizerPath)) {
      const { createResvgOgImageRasterizer } = await import(workerRasterizerPath);
      const rasterizer = createResvgOgImageRasterizer();
      const rawPng = await rasterizer.rasterizeSvgToPng(svgMarkup, {
        width: KINLOOM_OG_DIMENSIONS.width,
      });
      return await sharp(Buffer.from(rawPng))
        .resize(KINLOOM_OG_DIMENSIONS.width, KINLOOM_OG_DIMENSIONS.height, { fit: 'fill' })
        .png({ compressionLevel: 9, palette: true })
        .toBuffer();
    }
  } catch {
    // Fall back to sharp if the worker resvg rasterizer is unavailable.
  }
  return rasterizeSvgWithSharp(svgMarkup, KINLOOM_OG_DIMENSIONS.width, KINLOOM_OG_DIMENSIONS.height, true);
}

export async function generateDocsBrandAssets({ outDir = DEFAULT_OUT_DIR } = {}) {
  const accent = DOCS_BRAND_ASSETS.accent;
  const surface = DOCS_BRAND_ASSETS.surface;
  const label = `${DOCS_BRAND_ASSETS.siteTitle} icon`;

  const faviconSvg = renderFaviconSvg({ accent, label, mode: 'adaptive' });
  const faviconLightSvg = renderFaviconSvg({ accent, label, mode: 'light' });
  const faviconDarkSvg = renderFaviconSvg({ accent, label, mode: 'dark' });

  const icoFrames = await Promise.all(
    KINLOOM_ICON_SIZES.ico.map(async (size) => {
      const svg = renderIconSvg({
        size,
        variant: 'any',
        surface,
        accent,
        transparentBackground: false,
      });
      const png = await rasterizeSvgWithSharp(svg, size, size, false);
      return { size, png };
    })
  );
  const faviconIco = encodeIcoFromPngs(icoFrames);

  const appleTouchSvg = renderIconSvg({
    size: KINLOOM_ICON_SIZES.appleTouch,
    variant: 'apple',
    surface,
    accent,
  });
  const ogCardSvg = renderOgCardSvg({
    kicker: DOCS_BRAND_ASSETS.kicker,
    title: DOCS_BRAND_ASSETS.siteTitle,
    subtitle: DOCS_BRAND_ASSETS.subtitle,
    metadataLine: DOCS_BRAND_ASSETS.metadataLine,
    footerCredit: DOCS_BRAND_ASSETS.footerCredit,
    surface,
    accent,
  });

  const [appleTouchPng, ogDefaultPng] = await Promise.all([
    rasterizeSvgWithSharp(appleTouchSvg, KINLOOM_ICON_SIZES.appleTouch, KINLOOM_ICON_SIZES.appleTouch, false),
    rasterizeOgCardToPng(ogCardSvg),
  ]);

  if (ogDefaultPng.length > KINLOOM_OG_DIMENSIONS.recommendedMaxBytes) {
    throw new Error(
      `Generated og-default.png (${ogDefaultPng.length} bytes) exceeds budget (${KINLOOM_OG_DIMENSIONS.recommendedMaxBytes} bytes).`
    );
  }

  fs.mkdirSync(outDir, { recursive: true });

  const artifacts = [
    ['favicon.svg', faviconSvg],
    ['favicon-light.svg', faviconLightSvg],
    ['favicon-dark.svg', faviconDarkSvg],
    ['favicon.ico', faviconIco],
    ['apple-touch-icon.png', appleTouchPng],
    ['og-default.png', ogDefaultPng],
  ];

  const written = [];
  for (const [fileName, content] of artifacts) {
    const filePath = path.join(outDir, fileName);
    if (typeof content === 'string') {
      fs.writeFileSync(filePath, content, 'utf8');
      written.push({ fileName, filePath, bytes: Buffer.byteLength(content, 'utf8') });
    } else {
      fs.writeFileSync(filePath, content);
      written.push({ fileName, filePath, bytes: content.length });
    }
  }

  return {
    outDir,
    files: written,
    ogBytes: ogDefaultPng.length,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(THIS_FILE);
if (isMain) {
  const outIdx = process.argv.indexOf('--out-dir');
  const outDir =
    outIdx !== -1 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]) : DEFAULT_OUT_DIR;
  const result = await generateDocsBrandAssets({ outDir });
  console.log(
    `Generated ${result.files.length} docs brandkit assets in ${result.outDir} (og-default.png: ${(result.ogBytes / 1024).toFixed(1)} KiB)`
  );
}
