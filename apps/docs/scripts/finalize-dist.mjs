#!/usr/bin/env node
/**
 * Finalizes the static build output of `apps/docs` into `apps/docs/dist/`,
 * hoisting React Router's basename-nested prerender output (`build/client/kinloom/*`)
 * to the deployable site root (`dist/*`), generating brandkit favicons, the shared
 * 1200x630 User Guide OG card, `sitemap.xml`, and `robots.txt`, and verifying that
 * every required static artifact is present.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createGetUrl, getSlugs } from 'fumadocs-core/source';
import { escapeXml, KINLOOM_OG_DIMENSIONS } from '../../../packages/core/dist/index.js';
import { DOCS_BRAND_ASSET_FILES, generateDocsBrandAssets } from './build-brand-assets.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);
const DOCS_DIR = path.resolve(path.dirname(THIS_FILE), '..');
const BUILD_CLIENT_DIR = path.join(DOCS_DIR, 'build', 'client');
const DIST_DIR = path.join(DOCS_DIR, 'dist');
const PUBLIC_DIR = path.join(DOCS_DIR, 'public');
const CONTENT_DIR = path.join(DOCS_DIR, 'content', 'docs');

export const DEFAULT_DOCS_CANONICAL_ORIGIN = 'https://tiberriver256.github.io';

export const REQUIRED_DOCS_DIST_FILES = Object.freeze([
  'index.html',
  '404.html',
  'api/search.json',
  'kinloom-family-guide.pdf',
  'kinloom-admin-guide.pdf',
  ...DOCS_BRAND_ASSET_FILES,
  'sitemap.xml',
  'robots.txt',
]);

export function normalizeBasePath(raw) {
  const value = (raw ?? '/kinloom/').trim();
  if (!value || value === '/') {
    return '/';
  }
  const withLeading = value.startsWith('/') ? value : `/${value}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

function normalizeBaseSegment(raw) {
  return (raw ?? '/kinloom/').trim().replace(/^\/+|\/+$/g, '');
}

export function resolveDocsSitemapOrigin(rawCanonicalOrigin) {
  const trimmed = rawCanonicalOrigin?.trim();
  if (trimmed) {
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0) {
        return parsed.origin;
      }
    } catch {
      // Fall back to default GitHub Pages origin when invalid.
    }
  }
  return DEFAULT_DOCS_CANONICAL_ORIGIN;
}

export function collectDocsGuideRoutes(contentDir = CONTENT_DIR) {
  const getUrl = createGetUrl('/');
  const articleRoutes = new Set();

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && entry.name.endsWith('.mdx')) {
        const rel = path.relative(contentDir, abs).replaceAll(path.sep, '/');
        const slugs = getSlugs(rel);
        const route = getUrl(slugs);
        if (route !== '/') {
          articleRoutes.add(route);
        }
      }
    }
  }

  if (fs.existsSync(contentDir)) {
    walk(contentDir);
  }

  return ['/', ...[...articleRoutes].toSorted((a, b) => a.localeCompare(b))];
}

function normalizeDocsRoutePath(routePath) {
  const withoutSlashes = routePath.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (!withoutSlashes) {
    return '';
  }
  const lastSlashIndex = withoutSlashes.lastIndexOf('/');
  const lastSegment = lastSlashIndex === -1 ? withoutSlashes : withoutSlashes.slice(lastSlashIndex + 1);
  const dotIndex = lastSegment.lastIndexOf('.');
  const hasExtension = dotIndex > 0 && dotIndex < lastSegment.length - 1;
  return hasExtension ? withoutSlashes : `${withoutSlashes}/`;
}

function joinCanonicalDocsUrl(canonicalOrigin, basePath, routePath) {
  const origin = resolveDocsSitemapOrigin(canonicalOrigin);
  const normalizedBase = normalizeBasePath(basePath);
  const cleanRoute = normalizeDocsRoutePath(routePath);
  return `${origin}${normalizedBase}${cleanRoute}`;
}

export function buildDocsSitemapXml({
  canonicalOrigin = DEFAULT_DOCS_CANONICAL_ORIGIN,
  basePath = '/kinloom/',
  routes,
}) {
  const effectiveRoutes = routes ?? collectDocsGuideRoutes();
  const seen = new Set();
  const urlEntries = [];

  for (const route of effectiveRoutes) {
    const loc = joinCanonicalDocsUrl(canonicalOrigin, basePath, route);
    if (!seen.has(loc)) {
      seen.add(loc);
      urlEntries.push(`  <url><loc>${escapeXml(loc)}</loc></url>`);
    }
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urlEntries,
    '</urlset>',
    '',
  ].join('\n');
}

export function buildDocsRobotsTxt({
  canonicalOrigin = DEFAULT_DOCS_CANONICAL_ORIGIN,
  basePath = '/kinloom/',
} = {}) {
  const sitemapUrl = joinCanonicalDocsUrl(canonicalOrigin, basePath, 'sitemap.xml');
  return `User-agent: *\nAllow: /\nSitemap: ${sitemapUrl}\n`;
}

export async function finalizeDist({
  buildClientDir = BUILD_CLIENT_DIR,
  distDir = DIST_DIR,
  publicDir = PUBLIC_DIR,
  contentDir = CONTENT_DIR,
  rawBasePath = process.env['VITE_DOCS_BASE_PATH'],
  rawCanonicalOrigin = process.env['VITE_CANONICAL_ORIGIN'],
} = {}) {
  if (!fs.existsSync(buildClientDir)) {
    throw new Error(`Expected React Router static build output at ${buildClientDir}`);
  }

  fs.rmSync(distDir, { recursive: true, force: true });
  fs.cpSync(buildClientDir, distDir, { recursive: true });

  const baseSegment = normalizeBaseSegment(rawBasePath);
  if (baseSegment) {
    const nestedDir = path.join(distDir, baseSegment);
    if (fs.existsSync(nestedDir) && fs.statSync(nestedDir).isDirectory()) {
      for (const entry of fs.readdirSync(nestedDir)) {
        fs.cpSync(path.join(nestedDir, entry), path.join(distDir, entry), { recursive: true });
      }
      fs.rmSync(nestedDir, { recursive: true, force: true });
    }
  }

  for (const filename of ['404.html', 'kinloom-family-guide.pdf', 'kinloom-admin-guide.pdf']) {
    const src = path.join(publicDir, filename);
    const dst = path.join(distDir, filename);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.copyFileSync(src, dst);
    }
  }

  await generateDocsBrandAssets({ outDir: distDir });

  const basePath = normalizeBasePath(rawBasePath);
  const canonicalOrigin = resolveDocsSitemapOrigin(rawCanonicalOrigin);
  const routes = collectDocsGuideRoutes(contentDir);

  fs.writeFileSync(
    path.join(distDir, 'sitemap.xml'),
    buildDocsSitemapXml({ canonicalOrigin, basePath, routes }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(distDir, 'robots.txt'),
    buildDocsRobotsTxt({ canonicalOrigin, basePath }),
    'utf8'
  );

  for (const rel of REQUIRED_DOCS_DIST_FILES) {
    if (!fs.existsSync(path.join(distDir, rel))) {
      throw new Error(`Expected finalized static artifact missing: apps/docs/dist/${rel}`);
    }
  }

  const ogStat = fs.statSync(path.join(distDir, 'og-default.png'));
  if (ogStat.size <= 0 || ogStat.size > KINLOOM_OG_DIMENSIONS.recommendedMaxBytes) {
    throw new Error(
      `Invalid og-default.png size (${ogStat.size} bytes; expected 1..${KINLOOM_OG_DIMENSIONS.recommendedMaxBytes} bytes).`
    );
  }

  return {
    distDir,
    routeCount: routes.length,
    ogBytes: ogStat.size,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(THIS_FILE);
if (isMain) {
  const result = await finalizeDist();
  console.log(
    `Finalized static docs output in ${result.distDir} (${result.routeCount} sitemap URLs, og-default.png ${(result.ogBytes / 1024).toFixed(1)} KiB)`
  );
}
