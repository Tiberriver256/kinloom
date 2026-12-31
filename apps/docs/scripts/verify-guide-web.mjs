#!/usr/bin/env node
/**
 * Playwright DOM Geometry & Visual Audit Rig for the Kinloom End-User Guide.
 *
 * Serves a built `apps/docs/dist/` directory under `/kinloom/` and audits home,
 * article, home accordion interactions, mobile drawer, and offline search states
 * across mobile, tablet, and desktop viewports in light and dark themes. Exits
 * non-zero if any invariant fails.
 */
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { findLegacyCapabilityDrift } from '../app/lib/guideChrome.mjs';

function getAuditConcurrency() {
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : 4;
  return Math.max(2, Math.min(4, cpus));
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const runners = Array.from({ length: limit }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DOCS_DIR = path.resolve(SCRIPT_DIR, '..');

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.data': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

function parseArgs(argv) {
  const args = {
    dist: path.join(DEFAULT_DOCS_DIR, 'dist'),
    contentDir: path.join(DEFAULT_DOCS_DIR, 'content', 'docs'),
    outDir: path.join(DEFAULT_DOCS_DIR, '.audit-out', 'web'),
    screenshotsDir: null,
    contactSheetPath: null,
    port: 0,
    basePath: '/kinloom/',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--dist' && next) {
      args.dist = path.resolve(next);
      i += 1;
    } else if (flag === '--content-dir' && next) {
      args.contentDir = path.resolve(next);
      i += 1;
    } else if (flag === '--out-dir' && next) {
      args.outDir = path.resolve(next);
      i += 1;
    } else if (flag === '--screenshots-dir' && next) {
      args.screenshotsDir = path.resolve(next);
      i += 1;
    } else if (flag === '--contact-sheet' && next) {
      args.contactSheetPath = path.resolve(next);
      i += 1;
    } else if (flag === '--port' && next) {
      args.port = Number.parseInt(next, 10);
      i += 1;
    } else if (flag === '--base-path' && next) {
      const normalized = next.trim();
      const withLeading = normalized.startsWith('/') ? normalized : `/${normalized}`;
      args.basePath = withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
      i += 1;
    }
  }

  if (!args.screenshotsDir) {
    args.screenshotsDir = path.join(args.outDir, 'screenshots');
  }
  if (!args.contactSheetPath) {
    args.contactSheetPath = path.join(args.outDir, 'web-contact-sheet.png');
  }

  return args;
}

async function loadPlaywright(distDir) {
  const require = createRequire(import.meta.url);
  const candidatePaths = [
    process.env['PLAYWRIGHT_PATH'],
    SCRIPT_DIR,
    DEFAULT_DOCS_DIR,
    path.dirname(distDir),
    process.cwd(),
  ].filter(Boolean);

  for (const base of candidatePaths) {
    try {
      const resolved = require.resolve('playwright', { paths: [base] });
      const mod = await import(pathToFileURL(resolved).href);
      return mod.chromium ? mod : (mod.default ?? mod);
    } catch {
      // Keep scanning parent lookup paths.
    }
  }

  const mod = await import('playwright');
  return mod.chromium ? mod : (mod.default ?? mod);
}

function readFrontmatterTitle(mdxPath) {
  const raw = fs.readFileSync(mdxPath, 'utf8');
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) {
    return null;
  }
  const titleLine = match[1].split(/\r?\n/).find((line) => /^\s*title\s*:/.test(line));
  if (!titleLine) {
    return null;
  }
  const value = titleLine.replace(/^\s*title\s*:\s*/, '').trim();
  return value.replace(/^['"]|['"]$/g, '');
}

function readCanonicalMetaOrder(contentDir) {
  const rootMetaPath = path.join(contentDir, 'meta.json');
  if (!fs.existsSync(rootMetaPath)) {
    return [];
  }
  const rootMeta = JSON.parse(fs.readFileSync(rootMetaPath, 'utf8'));
  const folders = Array.isArray(rootMeta.pages) ? rootMeta.pages : [];
  const parts = [];

  for (const folderName of folders) {
    const folderDir = path.join(contentDir, folderName);
    const folderMetaPath = path.join(folderDir, 'meta.json');
    if (!fs.existsSync(folderMetaPath)) {
      continue;
    }
    const folderMeta = JSON.parse(fs.readFileSync(folderMetaPath, 'utf8'));
    const pages = Array.isArray(folderMeta.pages) ? folderMeta.pages : [];
    const expectedTitles = [];

    for (const slug of pages) {
      const mdxPath = path.join(folderDir, `${slug}.mdx`);
      if (!fs.existsSync(mdxPath)) {
        continue;
      }
      const title = readFrontmatterTitle(mdxPath);
      if (title) {
        expectedTitles.push({
          slug,
          route: `${folderName}/${slug}`,
          title,
        });
      }
    }

    parts.push({
      folder: folderName,
      title: folderMeta.title ?? folderName,
      pages: expectedTitles,
    });
  }

  return parts;
}

export function resolveDistFile(distDir, relPath) {
  const distRoot = path.resolve(distDir);
  const cleanRel = relPath.replace(/^\/+/, '');
  const isWithinDist = (candidate) =>
    candidate === distRoot || candidate.startsWith(`${distRoot}${path.sep}`);

  if (!cleanRel) {
    const rootIndex = path.join(distRoot, 'index.html');
    if (fs.existsSync(rootIndex) && fs.statSync(rootIndex).isFile()) {
      return { kind: 'file', filePath: rootIndex };
    }
    return null;
  }

  const hasTrailingSlash = relPath.endsWith('/');
  const trimmedRel = cleanRel.replace(/\/+$/, '');
  const exact = path.resolve(distRoot, trimmedRel);
  if (!isWithinDist(exact)) {
    return null;
  }

  if (hasTrailingSlash) {
    const dirIndex = path.join(exact, 'index.html');
    if (isWithinDist(dirIndex) && fs.existsSync(dirIndex) && fs.statSync(dirIndex).isFile()) {
      return { kind: 'file', filePath: dirIndex };
    }
    return null;
  }

  if (fs.existsSync(exact) && fs.statSync(exact).isFile()) {
    return { kind: 'file', filePath: exact };
  }

  const dirIndex = path.join(exact, 'index.html');
  if (isWithinDist(dirIndex) && fs.existsSync(dirIndex) && fs.statSync(dirIndex).isFile()) {
    return { kind: 'redirect', redirectRel: `${trimmedRel}/` };
  }

  if (!path.extname(exact)) {
    const htmlFallback = `${exact}.html`;
    if (isWithinDist(htmlFallback) && fs.existsSync(htmlFallback) && fs.statSync(htmlFallback).isFile()) {
      return { kind: 'file', filePath: htmlFallback };
    }
  }

  return null;
}

export function startStaticServer(distDir, basePath, requestedPort) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(urlObj.pathname);

      if (basePath !== '/' && pathname === basePath.slice(0, -1)) {
        res.writeHead(301, { Location: `${basePath}${urlObj.search}` });
        res.end();
        return;
      }

      if (!pathname.startsWith(basePath)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Not found: ${pathname}`);
        return;
      }

      const relPath = pathname.slice(basePath.length);
      const resolved = resolveDistFile(distDir, relPath);
      if (!resolved) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Missing static artifact: ${pathname}`);
        return;
      }

      if (resolved.kind === 'redirect') {
        res.writeHead(301, {
          Location: `${basePath}${resolved.redirectRel}${urlObj.search}`,
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      const ext = path.extname(resolved.filePath).toLowerCase();
      const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(resolved.filePath).pipe(res);
    });

    server.on('error', reject);
    server.listen(requestedPort, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Could not bind static audit server'));
        return;
      }
      resolve({
        server,
        origin: `http://127.0.0.1:${address.port}`,
        port: address.port,
      });
    });
  });
}

function withTrailingSlash(rel) {
  const trimmed = rel.replace(/^\/+/, '').replace(/\/+$/, '');
  return trimmed ? `${trimmed}/` : '';
}

function resolveArticleRoutes(distDir, canonicalParts) {
  const routes = [
    { key: 'welcome', rel: 'getting-started/welcome/' },
    { key: 'family-tree', rel: 'exploring/family-tree/' },
    { key: 'discussion-mode', rel: 'collaborating/discussion-mode/' },
  ];
  const seenRels = new Set(routes.map((entry) => entry.rel));

  const addIfPresent = (key, rel) => {
    const normalized = withTrailingSlash(rel);
    if (seenRels.has(normalized)) {
      return false;
    }
    if (resolveDistFile(distDir, normalized)?.kind !== 'file') {
      return false;
    }
    seenRels.add(normalized);
    routes.push({ key, rel: normalized });
    return true;
  };

  const partsByFolder = new Map(canonicalParts.map((part) => [part.folder, part]));
  const pagesByFolderAndSlug = new Map(
    canonicalParts.map((part) => [part.folder, new Map(part.pages.map((entry) => [entry.slug, entry]))])
  );

  const adminCandidates = ['admin/members-and-roles/'];
  const adminPart = partsByFolder.get('admin');
  if (adminPart && adminPart.pages.length > 0) {
    adminCandidates.push(withTrailingSlash(adminPart.pages[0].route));
  }
  const matchedAdmin = adminCandidates.find((rel) => resolveDistFile(distDir, rel)?.kind === 'file');
  const adminRel = matchedAdmin ?? 'admin/members-and-roles/';
  seenRels.add(adminRel);
  routes.push({ key: 'admin', rel: adminRel });

  // Part 4 optional-features/* routes (exercises OptionalFeature callout layout)
  const optionalPart = partsByFolder.get('optional-features');
  const optionalPagesBySlug = pagesByFolderAndSlug.get('optional-features');
  const preferredOptionalSlugs = ['family-recipe-box', 'ai-assistants', 'podcast-subscription'];
  let addedOptionalCount = 0;
  if (optionalPart) {
    for (const slug of preferredOptionalSlugs) {
      const page = optionalPagesBySlug?.get(slug);
      if (page && addIfPresent(`optional-${slug}`, page.route)) {
        addedOptionalCount += 1;
      }
    }
    if (addedOptionalCount === 0 && optionalPart.pages.length > 0) {
      const fallback = optionalPart.pages[0];
      addIfPresent(`optional-${fallback.slug}`, fallback.route);
    }
  }

  // Recent guide pages across Parts 2 and 5 from canonicalParts
  const recentGuideTargets = [
    { folder: 'exploring', slug: 'migration-map', key: 'migration-map' },
    { folder: 'exploring', slug: 'share-and-invite', key: 'share-and-invite' },
    { folder: 'exploring', slug: 'living-relatives-privacy', key: 'living-relatives-privacy' },
    { folder: 'admin', slug: 'page-visit-stats', key: 'page-visit-stats' },
  ];
  for (const target of recentGuideTargets) {
    const page = pagesByFolderAndSlug.get(target.folder)?.get(target.slug);
    if (page) {
      addIfPresent(target.key, page.route);
    }
  }

  return routes;
}

async function auditCanonicalAndSitemapUrls(origin, basePath, articleRoutes) {
  const seoErrors = [];

  const sampleArticle = articleRoutes[0];
  if (sampleArticle) {
    const slashlessPath = `${basePath}${sampleArticle.rel.replace(/\/+$/, '')}`;
    const expectedRedirectLocation = `${basePath}${sampleArticle.rel}`;
    const slashlessRes = await fetch(`${origin}${slashlessPath}`, { redirect: 'manual' });
    void slashlessRes.body?.cancel().catch(() => {});
    if (slashlessRes.status !== 301) {
      seoErrors.push(
        `Slashless directory request ${slashlessPath} returned HTTP ${slashlessRes.status} (expected 301)`
      );
    } else if (slashlessRes.headers.get('location') !== expectedRedirectLocation) {
      seoErrors.push(
        `Slashless directory request ${slashlessPath} redirected to "${slashlessRes.headers.get('location')}" (expected "${expectedRedirectLocation}")`
      );
    }
  }

  const sitemapPath = `${basePath}sitemap.xml`;
  const sitemapRes = await fetch(`${origin}${sitemapPath}`, { redirect: 'manual' });
  if (sitemapRes.status !== 200) {
    void sitemapRes.body?.cancel().catch(() => {});
    seoErrors.push(`sitemap.xml request ${sitemapPath} returned HTTP ${sitemapRes.status} (expected 200)`);
    return {
      check: 'static:seo-urls',
      passed: false,
      errors: seoErrors,
      checkedSitemapUrls: 0,
    };
  }

  const sitemapXml = await sitemapRes.text();
  const locs = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1].trim());
  if (locs.length === 0) {
    seoErrors.push('sitemap.xml contains no <loc> entries');
  }

  const statusCache = new Map();
  const fetchCachedStatus = (pathname) => {
    let pending = statusCache.get(pathname);
    if (!pending) {
      pending = fetch(`${origin}${pathname}`, { redirect: 'manual' }).then((res) => {
        void res.body?.cancel().catch(() => {});
        return res.status;
      });
      statusCache.set(pathname, pending);
    }
    return pending;
  };

  const urlChecks = await runWithConcurrency(locs, 8, async (loc) => {
    const errs = [];
    let parsedLoc;
    try {
      parsedLoc = new URL(loc);
    } catch {
      errs.push(`Invalid <loc> URL in sitemap.xml: "${loc}"`);
      return { errs, assetCheck: null };
    }

    if (!parsedLoc.pathname.startsWith(basePath)) {
      errs.push(`Sitemap URL "${loc}" pathname "${parsedLoc.pathname}" does not start with "${basePath}"`);
      return { errs, assetCheck: null };
    }

    if (!parsedLoc.pathname.endsWith('/')) {
      errs.push(`Sitemap URL "${loc}" does not end with a trailing slash`);
    }

    const pageRes = await fetch(`${origin}${parsedLoc.pathname}`, { redirect: 'manual' });
    statusCache.set(parsedLoc.pathname, Promise.resolve(pageRes.status));
    if (pageRes.status !== 200) {
      void pageRes.body?.cancel().catch(() => {});
      errs.push(
        `Sitemap URL "${loc}" (${parsedLoc.pathname}) returned HTTP ${pageRes.status} (expected 200 without redirect)`
      );
      return { errs, assetCheck: null };
    }

    const html = await pageRes.text();
    const dom = new JSDOM(html);
    const { document } = dom.window;
    const canonicalHref = document.querySelector('link[rel="canonical"]')?.getAttribute('href')?.trim() ?? '';
    const ogUrl = document.querySelector('meta[property="og:url"]')?.getAttribute('content')?.trim() ?? '';
    const ogImage =
      document.querySelector('meta[property="og:image"]')?.getAttribute('content')?.trim() ?? '';

    if (!canonicalHref) {
      errs.push(`Page ${parsedLoc.pathname} is missing <link rel="canonical">`);
    } else {
      const canonicalParsed = new URL(canonicalHref, origin);
      if (canonicalParsed.pathname !== parsedLoc.pathname) {
        errs.push(
          `Page ${parsedLoc.pathname} canonical "${canonicalHref}" does not match sitemap pathname "${parsedLoc.pathname}"`
        );
      }
      const canonicalStatus =
        canonicalParsed.pathname === parsedLoc.pathname
          ? pageRes.status
          : await fetchCachedStatus(canonicalParsed.pathname);
      if (canonicalStatus !== 200) {
        errs.push(
          `Canonical URL "${canonicalHref}" returned HTTP ${canonicalStatus} (expected 200 without redirect)`
        );
      }
    }

    if (!ogUrl) {
      errs.push(`Page ${parsedLoc.pathname} is missing <meta property="og:url">`);
    } else {
      if (canonicalHref && ogUrl !== canonicalHref) {
        errs.push(`Page ${parsedLoc.pathname} og:url "${ogUrl}" does not match canonical "${canonicalHref}"`);
      }
      const ogUrlParsed = new URL(ogUrl, origin);
      const ogUrlStatus =
        ogUrlParsed.pathname === parsedLoc.pathname
          ? pageRes.status
          : await fetchCachedStatus(ogUrlParsed.pathname);
      if (ogUrlStatus !== 200) {
        errs.push(`Open Graph URL "${ogUrl}" returned HTTP ${ogUrlStatus} (expected 200 without redirect)`);
      }
    }

    let assetCheck = null;
    if (!ogImage) {
      errs.push(`Page ${parsedLoc.pathname} is missing <meta property="og:image">`);
    } else {
      const ogImageParsed = new URL(ogImage, origin);
      if (ogImageParsed.pathname.endsWith('/')) {
        errs.push(`Page ${parsedLoc.pathname} og:image "${ogImage}" must not end with a trailing slash`);
      } else {
        // Trigger single deduplicated asset fetch in flight; verify deterministically in sitemap order below.
        const statusPromise = fetchCachedStatus(ogImageParsed.pathname);
        assetCheck = { ogImage, pathname: ogImageParsed.pathname, statusPromise };
      }
    }

    return { errs, assetCheck };
  });

  const checkedAssets = new Set();
  const uniqueAssetChecks = [];
  for (const item of urlChecks) {
    seoErrors.push(...item.errs);
    if (item.assetCheck && !checkedAssets.has(item.assetCheck.pathname)) {
      checkedAssets.add(item.assetCheck.pathname);
      uniqueAssetChecks.push(item.assetCheck);
    }
  }

  const assetStatuses = await Promise.all(uniqueAssetChecks.map((check) => check.statusPromise));
  for (let i = 0; i < uniqueAssetChecks.length; i += 1) {
    const status = assetStatuses[i];
    if (status !== 200) {
      seoErrors.push(
        `Open Graph image "${uniqueAssetChecks[i].ogImage}" returned HTTP ${status} (expected 200 without redirect)`
      );
    }
  }

  return {
    check: 'static:seo-urls',
    passed: seoErrors.length === 0,
    errors: seoErrors,
    checkedSitemapUrls: locs.length,
  };
}

async function applyTheme(page, theme) {
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript((selectedTheme) => {
    window.localStorage.setItem('theme', selectedTheme);
    const apply = () => {
      if (!document.documentElement) return;
      document.documentElement.classList.toggle('dark', selectedTheme === 'dark');
      document.documentElement.classList.toggle('light', selectedTheme === 'light');
      document.documentElement.style.colorScheme = selectedTheme;
    };
    if (document.documentElement) {
      apply();
    } else {
      document.addEventListener('DOMContentLoaded', apply, { once: true });
    }
  }, theme);
}

async function waitForPageReady(page, theme) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(async (selectedTheme) => {
    document.documentElement.classList.toggle('dark', selectedTheme === 'dark');
    document.documentElement.classList.toggle('light', selectedTheme === 'light');
    document.documentElement.style.colorScheme = selectedTheme;

    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

    const images = [...document.querySelectorAll('img')];
    for (const img of images) {
      img.loading = 'eager';
    }
    await Promise.all(
      images.map(
        (img) =>
          new Promise((resolve) => {
            if (img.complete) {
              resolve();
              return;
            }
            const controller = new AbortController();
            const settle = () => {
              controller.abort();
              resolve();
            };
            img.addEventListener('load', settle, { once: true, signal: controller.signal });
            img.addEventListener('error', settle, { once: true, signal: controller.signal });
          })
      )
    );
  }, theme);
  await page.waitForTimeout(150);
}

async function collectGeometry(page, isHome) {
  return await page.evaluate((homeFlag) => {
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      const visible =
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        Number.parseFloat(style.opacity) > 0 &&
        r.width > 0 &&
        r.height > 0;
      return {
        x: Math.round(r.x * 10) / 10,
        y: Math.round(r.y * 10) / 10,
        width: Math.round(r.width * 10) / 10,
        height: Math.round(r.height * 10) / 10,
        right: Math.round(r.right * 10) / 10,
        bottom: Math.round(r.bottom * 10) / 10,
        visible,
      };
    };

    const parseRgba = (colorStr) => {
      const match = colorStr?.match(
        /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/
      );
      if (!match) return null;
      return {
        r: Number.parseFloat(match[1]),
        g: Number.parseFloat(match[2]),
        b: Number.parseFloat(match[3]),
        a: match[4] === undefined ? 1 : Number.parseFloat(match[4]),
      };
    };

    const composite = (fg, bg) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
      a: 1,
    });

    const resolvedBackground = (el) => {
      const layers = [];
      let cur = el;
      while (cur) {
        const parsed = parseRgba(window.getComputedStyle(cur).backgroundColor);
        if (parsed && parsed.a > 0) {
          layers.push(parsed);
          if (parsed.a >= 0.999) break;
        }
        cur = cur.parentElement;
      }
      let base = { r: 255, g: 255, b: 255, a: 1 };
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        base = composite(layers[i], base);
      }
      return base;
    };

    const relLuminance = ({ r, g, b }) => {
      const lin = (channel) => {
        const s = channel / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };

    const contrastRatio = (el) => {
      if (!el) return null;
      const fgRaw = parseRgba(window.getComputedStyle(el).color);
      if (!fgRaw) return null;
      const bg = resolvedBackground(el);
      const fg = composite(fgRaw, bg);
      const l1 = relLuminance(fg);
      const l2 = relLuminance(bg);
      const hi = Math.max(l1, l2);
      const lo = Math.min(l1, l2);
      return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
    };

    const subnav = document.querySelector('#nd-subnav');
    const brandName = subnav?.querySelector('.kl-docs-brand-name') ?? subnav?.querySelector('a, span');
    const main = document.querySelector('main[data-layout-main]') ?? document.querySelector('main');
    const pageArticle = document.querySelector('#nd-page');
    const sidebar = document.querySelector('#nd-sidebar');
    const toc = document.querySelector('#nd-toc');
    const h1 = document.querySelector('h1');

    const touchTargetSelectors = homeFlag
      ? [
          '.kl-home-search-trigger',
          '.kl-toc-toggle-all',
          '.kl-toc-part-summary',
          '.kl-home-utility-link',
          '.kl-toc-row',
          '#nd-subnav button',
        ]
      : ['#nd-subnav button'];
    const touchTargets = [];
    for (const selector of touchTargetSelectors) {
      const nodes = [...document.querySelectorAll(selector)].slice(0, 8);
      for (const node of nodes) {
        const box = rectOf(node);
        if (box?.visible) {
          touchTargets.push({
            selector,
            text: (node.textContent ?? '').trim().slice(0, 48),
            width: box.width,
            height: box.height,
          });
        }
      }
    }

    const images = [...document.querySelectorAll('img')].map((img) => ({
      src: img.getAttribute('src') ?? '',
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      renderedWidth: Math.round(img.getBoundingClientRect().width),
    }));

    const homeSections = homeFlag
      ? [...document.querySelectorAll('details.kl-toc-part')].map((details) => {
          const summary = details.querySelector('summary.kl-toc-part-summary');
          const titleEl = details.querySelector('.kl-toc-part-title');
          return {
            id: details.id,
            open: details.open,
            hasNameAttr: details.hasAttribute('name'),
            hasHeadingInsideSummary: Boolean(summary?.querySelector('h1, h2, h3, h4, h5, h6')),
            hasAdminPill: Boolean(summary?.querySelector('.kl-toc-admin-pill')),
            heading: (titleEl?.textContent ?? '').trim(),
            summaryRect: rectOf(summary),
            summaryTitleRect: rectOf(titleEl),
            titles: [...details.querySelectorAll('.kl-toc-row-title')].map((el) =>
              (el.textContent ?? '').trim()
            ),
          };
        })
      : [];

    const searchEl = homeFlag ? document.querySelector('.kl-home-search-trigger') : null;
    const toggleAllEl = homeFlag ? document.querySelector('.kl-toc-toggle-all') : null;
    const homeSearch = homeFlag ? rectOf(searchEl) : null;
    const homeToggleAll = homeFlag
      ? {
          rect: rectOf(toggleAllEl),
          text: (toggleAllEl?.textContent ?? '').trim(),
          ariaExpanded: toggleAllEl?.getAttribute('aria-expanded') ?? null,
        }
      : null;

    const searchActionEl = homeFlag
      ? ([...document.querySelectorAll('.kl-home-search-action, .kl-home-kbd')].find(
          (el) => rectOf(el)?.visible
        ) ?? null)
      : null;

    const homeContrast = homeFlag
      ? {
          searchPlaceholder: contrastRatio(document.querySelector('.kl-home-search-placeholder')),
          searchIcon: contrastRatio(document.querySelector('.kl-home-search-icon')),
          searchAction: contrastRatio(searchActionEl),
          partTitle: contrastRatio(document.querySelector('.kl-toc-part-title')),
          partCount: contrastRatio(document.querySelector('.kl-toc-part-count')),
          adminPill: contrastRatio(document.querySelector('.kl-toc-admin-pill')),
          toggleAll: contrastRatio(toggleAllEl),
          utilityLink: contrastRatio(document.querySelector('.kl-home-utility-link')),
        }
      : null;

    let headerPartOccurrences = null;
    if (!homeFlag && pageArticle) {
      const headerTexts = [];
      for (const child of pageArticle.children) {
        if (child.classList.contains('kl-guide-body') || child.classList.contains('prose')) {
          break;
        }
        const text = (child.textContent ?? '').trim();
        if (text) {
          headerTexts.push(text);
        }
      }
      const partMatches = headerTexts.join('\n').match(/Part\s+\d+\s*[:·]\s*[^\n]+/g) ?? [];
      headerPartOccurrences = {
        headerTexts,
        partLabels: partMatches.map((entry) => entry.trim()),
      };
    }

    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      htmlClass: document.documentElement.className,
      subnav: rectOf(subnav),
      brand: rectOf(brandName),
      main: rectOf(main),
      pageArticle: rectOf(pageArticle),
      sidebar: rectOf(sidebar),
      toc: rectOf(toc),
      h1Text: (h1?.textContent ?? '').trim(),
      h1Rect: rectOf(h1),
      touchTargets,
      images,
      homeSearch,
      homeToggleAll,
      homeSections,
      homeContrast,
      headerPartOccurrences,
    };
  }, isHome);
}

function validateGeometry(checkName, viewport, theme, isHome, geom, canonicalParts, errors) {
  const push = (message) => errors.push(`[${checkName}] ${message}`);

  if (geom.scrollWidth > geom.innerWidth) {
    push(`Horizontal overflow: scrollWidth=${geom.scrollWidth} > innerWidth=${geom.innerWidth}`);
  }

  if (!geom.h1Text) {
    push('Missing visible <h1> title');
  }

  if (viewport.name === 'mobile') {
    if (!geom.subnav || !geom.subnav.visible) {
      push('#nd-subnav mobile header missing or invisible');
    } else {
      if (Math.abs(geom.subnav.x) > 1) {
        push(`#nd-subnav x=${geom.subnav.x} (expected 0)`);
      }
      if (geom.subnav.y < 0 || geom.subnav.y > 4) {
        push(`#nd-subnav y=${geom.subnav.y} (expected 0..4)`);
      }
      if (geom.subnav.width < geom.innerWidth - 2) {
        push(`#nd-subnav width=${geom.subnav.width} < innerWidth-2 (${geom.innerWidth - 2})`);
      }
      if (geom.subnav.height < 44 || geom.subnav.height > 80) {
        push(`#nd-subnav height=${geom.subnav.height} outside 44..80px`);
      }
      if (geom.brand && geom.brand.visible) {
        if (geom.brand.height > 32) {
          push(`Brand title wrapped to multiple lines inside #nd-subnav (height=${geom.brand.height}px)`);
        }
        if (geom.brand.x < geom.subnav.x - 1 || geom.brand.right > geom.subnav.right + 1) {
          push(
            `Brand title clipped outside #nd-subnav (brand=${geom.brand.x}..${geom.brand.right}, subnav=${geom.subnav.x}..${geom.subnav.right})`
          );
        }
      }
    }

    const mainBox = geom.main ?? geom.pageArticle;
    if (!mainBox || !mainBox.visible) {
      push('Main content container missing or invisible on mobile');
    } else {
      if (mainBox.x > 2) {
        push(`Mobile main container x=${mainBox.x} > 2`);
      }
      if (mainBox.width < geom.innerWidth - 4) {
        push(`Mobile main container width=${mainBox.width} < ${geom.innerWidth - 4}`);
      }
      if (geom.subnav && mainBox.y < geom.subnav.bottom - 2) {
        push(
          `Mobile main container y=${mainBox.y} sits above/beside #nd-subnav bottom=${geom.subnav.bottom}`
        );
      }
    }

    for (const target of geom.touchTargets) {
      const minExpected =
        target.selector === '#nd-subnav button'
          ? 40
          : target.selector === '.kl-home-search-trigger'
            ? 48
            : target.selector === '.kl-toc-part-summary'
              ? 54
              : 44;
      if (target.height < minExpected) {
        push(
          `Touch target ${target.selector} ("${target.text}") height=${target.height}px < ${minExpected}px`
        );
      }
    }
  }

  if (viewport.name === 'desktop') {
    if (!geom.sidebar || !geom.sidebar.visible) {
      push('Desktop sidebar #nd-sidebar missing or invisible');
    } else {
      if (geom.sidebar.width < 220) {
        push(`Desktop sidebar width=${geom.sidebar.width} < 220`);
      }
      const mainBox = geom.main ?? geom.pageArticle;
      if (mainBox && mainBox.x < geom.sidebar.right - 2) {
        push(`Desktop main x=${mainBox.x} overlaps sidebar right=${geom.sidebar.right}`);
      }
      if (geom.pageArticle && geom.pageArticle.x < geom.sidebar.right - 2) {
        push(`Desktop #nd-page x=${geom.pageArticle.x} overlaps sidebar right=${geom.sidebar.right}`);
      }
      if (geom.toc && geom.toc.visible && geom.pageArticle) {
        if (geom.pageArticle.right > geom.toc.x + 2) {
          push(`Desktop #nd-page right=${geom.pageArticle.right} overlaps #nd-toc x=${geom.toc.x}`);
        }
      }
    }
  }

  if (isHome) {
    if (!geom.homeSearch || !geom.homeSearch.visible) {
      push('Home search bar (.kl-home-search-trigger) missing or invisible');
    } else if (geom.homeSearch.height < 48) {
      push(`Home search bar height=${geom.homeSearch.height}px < 48px`);
    }

    if (!geom.homeToggleAll || !geom.homeToggleAll.rect?.visible) {
      push('Expand all / Collapse all toggle button missing or invisible');
    } else if (geom.homeToggleAll.ariaExpanded !== 'false' || geom.homeToggleAll.text !== 'Expand all') {
      push(
        `Initial toggle-all state unexpected: aria-expanded=${geom.homeToggleAll.ariaExpanded}, text="${geom.homeToggleAll.text}"`
      );
    }

    if (geom.homeContrast) {
      for (const [token, ratio] of Object.entries(geom.homeContrast)) {
        if (ratio !== null && ratio < 4.5) {
          push(`Low contrast on ${token} (${theme}): ${ratio}:1 < 4.5:1`);
        }
      }
    }

    if (canonicalParts.length > 0) {
      if (geom.homeSections.length !== canonicalParts.length) {
        push(
          `Home rendered ${geom.homeSections.length} collapsible Part sections, expected ${canonicalParts.length} from meta.json`
        );
      } else {
        for (let i = 0; i < canonicalParts.length; i += 1) {
          const section = geom.homeSections[i];
          if (section.open) {
            push(`Part "${section.heading}" is open by default (expected collapsed)`);
          }
          if (section.hasNameAttr) {
            push(`Part "${section.heading}" sets <details name>, making accordion exclusive`);
          }
          if (section.hasHeadingInsideSummary) {
            push(`Part "${section.heading}" places a heading element inside <summary>`);
          }
          if (canonicalParts[i].folder === 'admin' && !section.hasAdminPill) {
            push(`Admin Part "${section.heading}" is missing the compact Admin pill`);
          }
          const expectedTitles = canonicalParts[i].pages.map((p) => p.title);
          const actualTitles = section.titles;
          if (JSON.stringify(actualTitles) !== JSON.stringify(expectedTitles)) {
            push(
              `Ordering mismatch in "${canonicalParts[i].title}": got ${JSON.stringify(actualTitles)}, expected ${JSON.stringify(expectedTitles)}`
            );
          }
        }

        const firstPartFirstTitle = geom.homeSections[0]?.titles[0];
        if (firstPartFirstTitle !== 'Welcome to your family archive') {
          push(
            `First topic under Part 1 is "${firstPartFirstTitle}", expected "Welcome to your family archive"`
          );
        }

        if (viewport.name === 'mobile') {
          const fifthSummary = geom.homeSections[geom.homeSections.length - 1]?.summaryRect;
          if (!fifthSummary || !fifthSummary.visible) {
            push('Last Part <summary> missing or invisible on mobile');
          } else if (fifthSummary.bottom > 700) {
            push(
              `Above-the-fold violation on 390x844 mobile: 5th Part <summary> bottom=${fifthSummary.bottom}px > 700px`
            );
          }
        }
      }
    }
  }

  if (!isHome) {
    for (const img of geom.images) {
      if (!img.complete || img.naturalWidth <= 0) {
        push(`Broken image "${img.src}" (complete=${img.complete}, naturalWidth=${img.naturalWidth})`);
      }
    }
    const partLabels = geom.headerPartOccurrences?.partLabels ?? [];
    if (partLabels.length === 0) {
      push('Article page missing Part breadcrumb above <h1>');
    } else if (partLabels.length > 1) {
      push(`Duplicate Part label in article header area: ${JSON.stringify(partLabels)}`);
    }
  }
}

async function generateContactSheet(browser, cards, outputPath) {
  const page = await browser.newPage({
    viewport: { width: 1640, height: 1000 },
    deviceScaleFactor: 1,
  });

  const renderTile = (card) => {
    const dataUrl = `data:image/png;base64,${fs.readFileSync(card.filePath).toString('base64')}`;
    return `
      <figure class="tile">
        <div class="frame">
          <img src="${dataUrl}" alt="${card.label}" />
        </div>
        <figcaption>
          <strong>${card.label}</strong>
          <span>${card.meta}</span>
        </figcaption>
      </figure>
    `;
  };

  const narrowCards = cards.filter((card) => card.kind === 'narrow');
  const wideCards = cards.filter((card) => card.kind !== 'narrow');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 36px;
    background: #141311;
    color: #eae3d6;
    font-family: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    border-bottom: 1px solid rgba(234, 227, 214, 0.16);
    padding-bottom: 16px;
    margin-bottom: 28px;
  }
  h1 {
    margin: 0;
    font-size: 24px;
    font-weight: 600;
    letter-spacing: -0.015em;
  }
  header span {
    font-size: 13px;
    color: #b7aea0;
  }
  h2 {
    margin: 28px 0 14px;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #c9bfae;
  }
  h2:first-of-type {
    margin-top: 0;
  }
  .grid-narrow {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 22px;
    align-items: start;
  }
  .grid-wide {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 24px;
    align-items: start;
  }
  .tile {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .frame {
    background: #201e1a;
    border: 1px solid rgba(234, 227, 214, 0.18);
    border-radius: 10px;
    padding: 8px;
    overflow: hidden;
  }
  img {
    display: block;
    width: 100%;
    height: auto;
    border-radius: 6px;
  }
  figcaption {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    font-size: 13px;
  }
  figcaption strong {
    font-weight: 600;
    color: #f3ede2;
  }
  figcaption span {
    color: #afa698;
    font-size: 12px;
  }
</style>
</head>
<body>
  <header>
    <h1>Kinloom User Guide — Visual &amp; DOM Geometry Contact Sheet</h1>
    <span>Mobile 390×844 · Tablet 768×1024 · Desktop 1280×800 · Light &amp; Dark</span>
  </header>
  <main>
    <h2>Mobile &amp; Tablet Views</h2>
    <section class="grid-narrow">${narrowCards.map(renderTile).join('\n')}</section>
    <h2>Desktop Views &amp; Offline Search</h2>
    <section class="grid-wide">${wideCards.map(renderTile).join('\n')}</section>
  </main>
</body>
</html>`;

  await page.setContent(html, { waitUntil: 'load' });
  await page.waitForTimeout(100);
  await page.screenshot({ path: outputPath, fullPage: true });
  await page.close();
}

const HTML_BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BR',
  'DD',
  'DETAILS',
  'DIALOG',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HGROUP',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TITLE',
  'TR',
  'UL',
]);

const HTML_IGNORED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

export function stripHtmlToVisibleText(html) {
  const fragment = JSDOM.fragment(String(html ?? ''));
  const chunks = [];

  function visit(node) {
    if (node.nodeType === 3) {
      chunks.push(node.nodeValue ?? '');
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) {
      return;
    }
    const tagName = node.nodeType === 1 ? node.tagName.toUpperCase() : '';
    if (HTML_IGNORED_TAGS.has(tagName)) {
      return;
    }
    const isBlock = HTML_BLOCK_TAGS.has(tagName);
    if (isBlock) {
      chunks.push(' ');
    }
    for (const child of node.childNodes) {
      visit(child);
    }
    if (isBlock) {
      chunks.push(' ');
    }
  }

  visit(fragment);
  return chunks.join('').replace(/\s+/g, ' ').trim();
}

export function extractMediaPrintBlocks(cssSource) {
  const source = String(cssSource ?? '');
  const blocks = [];
  const regex = /@media\s+print\s*\{/g;
  let match = regex.exec(source);

  while (match !== null) {
    let depth = 1;
    let index = match.index + match[0].length;
    const start = index;
    while (index < source.length && depth > 0) {
      const ch = source[index];
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
      }
      index += 1;
    }
    if (depth === 0) {
      blocks.push(source.slice(start, index - 1));
    }
    regex.lastIndex = index;
    match = regex.exec(source);
  }

  return blocks;
}

export function auditPrintStylesheet(cssSource) {
  const findings = [];
  const printBlocks = extractMediaPrintBlocks(cssSource);
  if (printBlocks.length === 0) {
    return ['Missing @media print block in apps/docs/app/app.css'];
  }

  const combined = printBlocks.join('\n');
  const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
  const rules = [];
  let match = ruleRegex.exec(combined);
  while (match !== null) {
    const selectors = match[1]
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const body = match[2].replace(/\/\*[\s\S]*?\*\//g, '');
    rules.push({ selectors, body });
    match = ruleRegex.exec(combined);
  }

  const hasRule = (selector, propRegex) =>
    rules.some((rule) => rule.selectors.includes(selector) && propRegex.test(rule.body));

  const requiredHiddenSelectors = [
    '#nd-sidebar',
    '#nd-subnav',
    '#nd-toc',
    '.kl-home-search-trigger',
    '.kl-toc-toggle-all',
    '.kl-toc-part-chevron',
  ];
  for (const selector of requiredHiddenSelectors) {
    if (!hasRule(selector, /display\s*:\s*none\b/i)) {
      findings.push(`@media print missing display: none rule for ${selector}`);
    }
  }

  if (
    !hasRule('.kl-toc-part:not([open])::details-content', /block-size\s*:\s*auto\b/i) ||
    !hasRule('.kl-toc-part:not([open])::details-content', /content-visibility\s*:\s*visible\b/i)
  ) {
    findings.push(
      '@media print missing .kl-toc-part:not([open])::details-content expansion (block-size: auto and content-visibility: visible)'
    );
  }

  for (const selector of ['.kl-guide-figure', '.kl-guide-callout']) {
    if (!hasRule(selector, /break-inside\s*:\s*avoid\b/i)) {
      findings.push(`@media print missing break-inside: avoid rule for ${selector}`);
    }
  }

  for (const selector of ['.kl-toc-part-summary', '.kl-guide-body h2', '.kl-guide-body h3']) {
    if (!hasRule(selector, /break-after\s*:\s*avoid\b/i)) {
      findings.push(`@media print missing break-after: avoid rule for ${selector}`);
    }
  }

  return findings;
}

export function scanBuiltWebCapabilityDrift(distDir) {
  const findings = [];
  if (!fs.existsSync(distDir)) {
    return findings;
  }

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && entry.name.endsWith('.html')) {
        const html = fs.readFileSync(abs, 'utf8');
        const visibleText = stripHtmlToVisibleText(html);
        const relFile = path.relative(distDir, abs).replaceAll(path.sep, '/');
        for (const drift of findLegacyCapabilityDrift(visibleText)) {
          findings.push({
            file: relFile,
            ruleId: drift.ruleId,
            match: drift.match,
            reason: drift.reason,
          });
        }
      }
    }
  }

  walk(distDir);
  return findings;
}

async function auditHomeAccordionInteraction(browser, origin, args, theme, canonicalParts, contactCards) {
  const checkName = `interactive:home-accordion:${theme}`;
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    colorScheme: theme,
  });
  const page = await context.newPage();
  const interactionErrors = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') interactionErrors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => interactionErrors.push(`pageerror: ${err.message}`));
  page.on('response', (res) => {
    if (res.status() >= 400) interactionErrors.push(`HTTP ${res.status()} ${res.url()}`);
  });

  await applyTheme(page, theme);
  await page.goto(`${origin}${args.basePath}`, { waitUntil: 'networkidle' });
  await waitForPageReady(page, theme);

  const firstSummary = page.locator('details.kl-toc-part > summary.kl-toc-part-summary').first();
  await firstSummary.click();
  await page.waitForTimeout(300);

  const expandedMetrics = await page.evaluate(() => {
    const parts = [...document.querySelectorAll('details.kl-toc-part')];
    const firstPart = parts[0];
    const summaryTitle = firstPart?.querySelector('.kl-toc-part-title');
    const firstRow = firstPart?.querySelector('.kl-toc-row');
    const firstRowTitle = firstPart?.querySelector('.kl-toc-row-title');
    const toggleBtn = document.querySelector('.kl-toc-toggle-all');

    const summaryTitleRect = summaryTitle?.getBoundingClientRect();
    const rowRect = firstRow?.getBoundingClientRect();
    const rowTitleRect = firstRowTitle?.getBoundingClientRect();

    return {
      totalParts: parts.length,
      openCountAfterSingleClick: parts.filter((d) => d.open).length,
      firstPartOpen: Boolean(firstPart?.open),
      firstTopicTitle: (firstRowTitle?.textContent ?? '').trim(),
      firstRowHeight: rowRect ? Math.round(rowRect.height * 10) / 10 : 0,
      summaryTitleX: summaryTitleRect ? Math.round(summaryTitleRect.x * 10) / 10 : null,
      topicRowX: rowRect ? Math.round(rowRect.x * 10) / 10 : null,
      topicTitleX: rowTitleRect ? Math.round(rowTitleRect.x * 10) / 10 : null,
      rowIndentDeltaPx:
        summaryTitleRect && rowRect ? Math.round((rowRect.x - summaryTitleRect.x) * 10) / 10 : null,
      titleIndentDeltaPx:
        summaryTitleRect && rowTitleRect ? Math.round((rowTitleRect.x - summaryTitleRect.x) * 10) / 10 : null,
      mixedToggleAriaExpanded: toggleBtn?.getAttribute('aria-expanded') ?? null,
      mixedToggleText: (toggleBtn?.textContent ?? '').trim(),
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });

  if (!expandedMetrics.firstPartOpen || expandedMetrics.openCountAfterSingleClick !== 1) {
    interactionErrors.push(
      `Clicking Part 1 <summary> did not open only Part 1 (${JSON.stringify(expandedMetrics)})`
    );
  }
  if (expandedMetrics.firstTopicTitle !== 'Welcome to your family archive') {
    interactionErrors.push(
      `First revealed topic under Part 1 is "${expandedMetrics.firstTopicTitle}", expected "Welcome to your family archive"`
    );
  }
  if (expandedMetrics.firstRowHeight < 44) {
    interactionErrors.push(`Expanded topic row height=${expandedMetrics.firstRowHeight}px < 44px`);
  }
  if (expandedMetrics.rowIndentDeltaPx === null || expandedMetrics.rowIndentDeltaPx < 12) {
    interactionErrors.push(
      `Topic row not indented >= 12px from Part summary title (delta=${expandedMetrics.rowIndentDeltaPx}px, rowX=${expandedMetrics.topicRowX}, summaryTitleX=${expandedMetrics.summaryTitleX})`
    );
  }
  if (
    expandedMetrics.mixedToggleAriaExpanded !== 'false' ||
    expandedMetrics.mixedToggleText !== 'Expand all'
  ) {
    interactionErrors.push(
      `Mixed-state toggle button expected aria-expanded="false" and "Expand all", got ${expandedMetrics.mixedToggleAriaExpanded} / "${expandedMetrics.mixedToggleText}"`
    );
  }
  if (expandedMetrics.scrollWidth > expandedMetrics.innerWidth) {
    interactionErrors.push(
      `Horizontal overflow after expanding Part 1: scrollWidth=${expandedMetrics.scrollWidth} > innerWidth=${expandedMetrics.innerWidth}`
    );
  }

  const expandedShot = path.join(args.screenshotsDir, `home-mobile-${theme}-expanded.png`);
  await page.screenshot({ path: expandedShot, fullPage: false });
  contactCards.push({
    filePath: expandedShot,
    label: `Home · Mobile ${theme === 'dark' ? 'Dark' : 'Light'} (Part 1 Open)`,
    meta: `390×844 · ${theme}`,
    kind: 'narrow',
  });

  const toggleAllBtn = page.locator('.kl-toc-toggle-all');
  await toggleAllBtn.click();
  await page.waitForTimeout(260);

  const afterExpandAll = await page.evaluate(() => {
    const parts = [...document.querySelectorAll('details.kl-toc-part')];
    const toggleBtn = document.querySelector('.kl-toc-toggle-all');
    return {
      openCount: parts.filter((d) => d.open).length,
      totalParts: parts.length,
      ariaExpanded: toggleBtn?.getAttribute('aria-expanded') ?? null,
      text: (toggleBtn?.textContent ?? '').trim(),
    };
  });

  const expectedParts = canonicalParts.length || afterExpandAll.totalParts;
  if (
    afterExpandAll.openCount !== expectedParts ||
    afterExpandAll.ariaExpanded !== 'true' ||
    afterExpandAll.text !== 'Collapse all'
  ) {
    interactionErrors.push(`Expand all failed: ${JSON.stringify(afterExpandAll)}`);
  }

  await toggleAllBtn.click();
  await page.waitForTimeout(260);

  const afterCollapseAll = await page.evaluate(() => {
    const parts = [...document.querySelectorAll('details.kl-toc-part')];
    const toggleBtn = document.querySelector('.kl-toc-toggle-all');
    return {
      openCount: parts.filter((d) => d.open).length,
      ariaExpanded: toggleBtn?.getAttribute('aria-expanded') ?? null,
      text: (toggleBtn?.textContent ?? '').trim(),
    };
  });

  if (
    afterCollapseAll.openCount !== 0 ||
    afterCollapseAll.ariaExpanded !== 'false' ||
    afterCollapseAll.text !== 'Expand all'
  ) {
    interactionErrors.push(`Collapse all failed: ${JSON.stringify(afterCollapseAll)}`);
  }

  await context.close();

  return {
    check: checkName,
    passed: interactionErrors.length === 0,
    errors: interactionErrors,
    screenshot: expandedShot,
    metrics: {
      expanded: expandedMetrics,
      afterExpandAll,
      afterCollapseAll,
    },
  };
}

async function auditPrintMedia(browser, origin, args, canonicalParts) {
  const checkName = 'print:media-emulation';
  const printErrors = [];
  const metrics = {
    home: {},
    beforeAfterPrint: null,
    article: null,
  };

  const expectedGuideCount = canonicalParts.reduce((sum, part) => sum + part.pages.length, 0);

  const [lightHomeAudit, darkHomeAudit, articleAudit] = await Promise.all([
    (async () => {
      const theme = 'light';
      const localErrors = [];
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        colorScheme: theme,
      });
      const page = await context.newPage();
      page.on('console', (msg) => {
        if (msg.type() === 'error') localErrors.push(`[home:${theme}] console.error: ${msg.text()}`);
      });
      page.on('pageerror', (err) => localErrors.push(`[home:${theme}] pageerror: ${err.message}`));

      await applyTheme(page, theme);
      await page.goto(`${origin}${args.basePath}`, { waitUntil: 'networkidle' });
      await waitForPageReady(page, theme);
      await page.emulateMedia({ media: 'print', colorScheme: theme });
      await page.waitForTimeout(100);

      const homePrint = await page.evaluate(() => {
        const checkHidden = (selector) => {
          const els = [...document.querySelectorAll(selector)];
          if (els.length === 0) return { present: false, allHidden: true };
          return {
            present: true,
            allHidden: els.every((el) => window.getComputedStyle(el).display === 'none'),
          };
        };

        const rows = [...document.querySelectorAll('.kl-toc-row')];
        const visibleRows = rows.filter((row) => {
          const style = window.getComputedStyle(row);
          const rect = row.getBoundingClientRect();
          return (
            style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
          );
        });

        const bodyStyle = window.getComputedStyle(document.body);
        const h1 = document.querySelector('h1');
        const h1Rect = h1 ? h1.getBoundingClientRect() : null;
        return {
          sidebar: checkHidden('#nd-sidebar'),
          subnav: checkHidden('#nd-subnav'),
          searchTrigger: checkHidden('.kl-home-search-trigger'),
          toggleAll: checkHidden('.kl-toc-toggle-all'),
          partChevron: checkHidden('.kl-toc-part-chevron'),
          totalRows: rows.length,
          visibleRows: visibleRows.length,
          h1Top: h1Rect ? Math.round(h1Rect.y * 10) / 10 : null,
          bodyBg: bodyStyle.backgroundColor,
          bodyColor: bodyStyle.color,
        };
      });

      for (const [label, state] of [
        ['#nd-sidebar', homePrint.sidebar],
        ['#nd-subnav', homePrint.subnav],
        ['.kl-home-search-trigger', homePrint.searchTrigger],
        ['.kl-toc-toggle-all', homePrint.toggleAll],
        ['.kl-toc-part-chevron', homePrint.partChevron],
      ]) {
        if (state.present && !state.allHidden) {
          localErrors.push(`[home:${theme}] ${label} remained visible in print media`);
        }
      }

      if (homePrint.h1Top === null || homePrint.h1Top > 120) {
        localErrors.push(
          `[home:${theme}] <h1> top offset in print is ${homePrint.h1Top}px (expected <= 120px; check hidden layout wrappers)`
        );
      }

      if (homePrint.bodyBg !== 'rgb(255, 255, 255)') {
        localErrors.push(
          `[home:${theme}] body background in print is "${homePrint.bodyBg}", expected rgb(255, 255, 255)`
        );
      }

      if (expectedGuideCount > 0 && homePrint.visibleRows !== expectedGuideCount) {
        localErrors.push(
          `[home:${theme}] expected ${expectedGuideCount} visible .kl-toc-row links in print, got ${homePrint.visibleRows} (total=${homePrint.totalRows})`
        );
      }

      await page.emulateMedia({ media: 'screen', colorScheme: 'light' });
      await page.locator('details.kl-toc-part > summary.kl-toc-part-summary').nth(1).click();
      await page.waitForTimeout(150);

      const lifecycle = await page.evaluate(() => {
        const getStates = () => [...document.querySelectorAll('details.kl-toc-part')].map((el) => el.open);
        const before = getStates();
        window.dispatchEvent(new Event('beforeprint'));
        const during = getStates();
        window.dispatchEvent(new Event('afterprint'));
        const after = getStates();
        return { before, during, after };
      });

      if (!lifecycle.during.every(Boolean)) {
        localErrors.push(
          `[home:lifecycle] beforeprint did not open all details.kl-toc-part sections: ${JSON.stringify(lifecycle.during)}`
        );
      }
      if (JSON.stringify(lifecycle.after) !== JSON.stringify(lifecycle.before)) {
        localErrors.push(
          `[home:lifecycle] afterprint did not restore prior open state: expected ${JSON.stringify(lifecycle.before)}, got ${JSON.stringify(lifecycle.after)}`
        );
      }

      await context.close();
      return { homePrint, lifecycle, localErrors };
    })(),
    (async () => {
      const theme = 'dark';
      const localErrors = [];
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        colorScheme: theme,
      });
      const page = await context.newPage();
      page.on('console', (msg) => {
        if (msg.type() === 'error') localErrors.push(`[home:${theme}] console.error: ${msg.text()}`);
      });
      page.on('pageerror', (err) => localErrors.push(`[home:${theme}] pageerror: ${err.message}`));

      await applyTheme(page, theme);
      await page.goto(`${origin}${args.basePath}`, { waitUntil: 'networkidle' });
      await waitForPageReady(page, theme);
      await page.emulateMedia({ media: 'print', colorScheme: theme });
      await page.waitForTimeout(100);

      const homePrint = await page.evaluate(() => {
        const checkHidden = (selector) => {
          const els = [...document.querySelectorAll(selector)];
          if (els.length === 0) return { present: false, allHidden: true };
          return {
            present: true,
            allHidden: els.every((el) => window.getComputedStyle(el).display === 'none'),
          };
        };

        const rows = [...document.querySelectorAll('.kl-toc-row')];
        const visibleRows = rows.filter((row) => {
          const style = window.getComputedStyle(row);
          const rect = row.getBoundingClientRect();
          return (
            style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
          );
        });

        const bodyStyle = window.getComputedStyle(document.body);
        const h1 = document.querySelector('h1');
        const h1Rect = h1 ? h1.getBoundingClientRect() : null;
        return {
          sidebar: checkHidden('#nd-sidebar'),
          subnav: checkHidden('#nd-subnav'),
          searchTrigger: checkHidden('.kl-home-search-trigger'),
          toggleAll: checkHidden('.kl-toc-toggle-all'),
          partChevron: checkHidden('.kl-toc-part-chevron'),
          totalRows: rows.length,
          visibleRows: visibleRows.length,
          h1Top: h1Rect ? Math.round(h1Rect.y * 10) / 10 : null,
          bodyBg: bodyStyle.backgroundColor,
          bodyColor: bodyStyle.color,
        };
      });

      for (const [label, state] of [
        ['#nd-sidebar', homePrint.sidebar],
        ['#nd-subnav', homePrint.subnav],
        ['.kl-home-search-trigger', homePrint.searchTrigger],
        ['.kl-toc-toggle-all', homePrint.toggleAll],
        ['.kl-toc-part-chevron', homePrint.partChevron],
      ]) {
        if (state.present && !state.allHidden) {
          localErrors.push(`[home:${theme}] ${label} remained visible in print media`);
        }
      }

      if (homePrint.h1Top === null || homePrint.h1Top > 120) {
        localErrors.push(
          `[home:${theme}] <h1> top offset in print is ${homePrint.h1Top}px (expected <= 120px; check hidden layout wrappers)`
        );
      }

      if (homePrint.bodyBg !== 'rgb(255, 255, 255)') {
        localErrors.push(
          `[home:${theme}] body background in print is "${homePrint.bodyBg}", expected rgb(255, 255, 255)`
        );
      }

      if (expectedGuideCount > 0 && homePrint.visibleRows !== expectedGuideCount) {
        localErrors.push(
          `[home:${theme}] expected ${expectedGuideCount} visible .kl-toc-row links in print, got ${homePrint.visibleRows} (total=${homePrint.totalRows})`
        );
      }

      await context.close();
      return { homePrint, localErrors };
    })(),
    (async () => {
      const localErrors = [];
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        colorScheme: 'dark',
      });
      const page = await context.newPage();
      page.on('console', (msg) => {
        if (msg.type() === 'error') localErrors.push(`[article:dark] console.error: ${msg.text()}`);
      });
      page.on('pageerror', (err) => localErrors.push(`[article:dark] pageerror: ${err.message}`));

      await applyTheme(page, 'dark');
      await page.goto(`${origin}${args.basePath}exploring/family-tree/`, { waitUntil: 'networkidle' });
      await waitForPageReady(page, 'dark');
      await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
      await page.waitForTimeout(100);

      const articlePrint = await page.evaluate(() => {
        const checkHidden = (selector) => {
          const els = [...document.querySelectorAll(selector)];
          if (els.length === 0) return { present: false, allHidden: true };
          return {
            present: true,
            allHidden: els.every((el) => window.getComputedStyle(el).display === 'none'),
          };
        };

        const figures = [...document.querySelectorAll('.kl-guide-figure')];
        const callouts = [...document.querySelectorAll('.kl-guide-callout')];
        const bodyStyle = window.getComputedStyle(document.body);
        const guideBody = document.querySelector('.kl-guide-body');
        const guideBodyStyle = guideBody ? window.getComputedStyle(guideBody) : null;

        return {
          sidebar: checkHidden('#nd-sidebar'),
          subnav: checkHidden('#nd-subnav'),
          toc: checkHidden('#nd-toc'),
          bodyBg: bodyStyle.backgroundColor,
          bodyColor: bodyStyle.color,
          guideBodyMaxWidth: guideBodyStyle?.maxWidth ?? null,
          figureCount: figures.length,
          figuresAvoidBreak: figures.every((el) => window.getComputedStyle(el).breakInside === 'avoid'),
          calloutCount: callouts.length,
          calloutsAvoidBreak: callouts.every((el) => window.getComputedStyle(el).breakInside === 'avoid'),
        };
      });

      for (const [label, state] of [
        ['#nd-sidebar', articlePrint.sidebar],
        ['#nd-subnav', articlePrint.subnav],
        ['#nd-toc', articlePrint.toc],
      ]) {
        if (state.present && !state.allHidden) {
          localErrors.push(`[article:dark] ${label} remained visible in print media`);
        }
      }

      if (articlePrint.bodyBg !== 'rgb(255, 255, 255)') {
        localErrors.push(
          `[article:dark] body background in print is "${articlePrint.bodyBg}", expected rgb(255, 255, 255)`
        );
      }
      if (articlePrint.figureCount > 0 && !articlePrint.figuresAvoidBreak) {
        localErrors.push('[article:dark] .kl-guide-figure missing computed break-inside: avoid in print');
      }
      if (articlePrint.calloutCount > 0 && !articlePrint.calloutsAvoidBreak) {
        localErrors.push('[article:dark] .kl-guide-callout missing computed break-inside: avoid in print');
      }

      await context.close();
      return { articlePrint, localErrors };
    })(),
  ]);

  metrics.home.light = lightHomeAudit.homePrint;
  metrics.beforeAfterPrint = lightHomeAudit.lifecycle;
  metrics.home.dark = darkHomeAudit.homePrint;
  metrics.article = articleAudit.articlePrint;
  printErrors.push(...lightHomeAudit.localErrors, ...darkHomeAudit.localErrors, ...articleAudit.localErrors);

  return {
    check: checkName,
    passed: printErrors.length === 0,
    errors: printErrors,
    metrics,
  };
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.dist)) {
    throw new Error(`Dist directory not found: ${args.dist}`);
  }

  fs.mkdirSync(args.outDir, { recursive: true });
  fs.mkdirSync(args.screenshotsDir, { recursive: true });

  const canonicalParts = readCanonicalMetaOrder(args.contentDir);
  const articleRoutes = resolveArticleRoutes(args.dist, canonicalParts);
  const [{ chromium }, { server, origin }] = await Promise.all([
    loadPlaywright(args.dist),
    startStaticServer(args.dist, args.basePath, args.port),
  ]);

  const chromiumExecutablePath = process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH'];
  const browser = await chromium.launch({
    headless: true,
    ...(chromiumExecutablePath ? { executablePath: chromiumExecutablePath } : {}),
  });
  const errors = [];
  const results = [];
  const contactCards = [];

  const driftFindings = scanBuiltWebCapabilityDrift(args.dist);
  for (const finding of driftFindings) {
    errors.push(
      `[capability-drift] ${finding.file} contains banned legacy capability claim '${finding.match}': ${finding.reason}`
    );
  }
  results.push({
    check: 'static:capability-drift',
    passed: driftFindings.length === 0,
    errors: driftFindings.map(
      (f) => `${f.file} contains banned legacy capability claim '${f.match}': ${f.reason}`
    ),
    findings: driftFindings,
  });

  const seoAudit = await auditCanonicalAndSitemapUrls(origin, args.basePath, articleRoutes);
  for (const err of seoAudit.errors) {
    errors.push(`[${seoAudit.check}] ${err}`);
  }
  results.push(seoAudit);

  const appCssPath = path.join(DEFAULT_DOCS_DIR, 'app', 'app.css');
  const printCssFindings = fs.existsSync(appCssPath)
    ? auditPrintStylesheet(fs.readFileSync(appCssPath, 'utf8'))
    : [`Missing stylesheet: ${appCssPath}`];
  for (const finding of printCssFindings) {
    errors.push(`[print-css] ${finding}`);
  }
  results.push({
    check: 'static:print-css',
    passed: printCssFindings.length === 0,
    errors: printCssFindings,
  });

  const viewports = [
    { name: 'mobile', width: 390, height: 844, isMobile: true, hasTouch: true, themes: ['light', 'dark'] },
    { name: 'tablet', width: 768, height: 1024, isMobile: false, hasTouch: true, themes: ['light'] },
    {
      name: 'desktop',
      width: 1280,
      height: 800,
      isMobile: false,
      hasTouch: false,
      themes: ['light', 'dark'],
    },
  ];

  const routeMatrix = [
    { key: 'home', rel: '', isHome: true },
    ...articleRoutes.map((entry) => ({ key: entry.key, rel: entry.rel, isHome: false })),
  ];

  const screenshotPlan = new Map([
    [
      'home:mobile:light',
      { filename: 'home-mobile-light.png', label: 'Home · Mobile Light (Collapsed)', kind: 'narrow' },
    ],
    [
      'home:mobile:dark',
      { filename: 'home-mobile-dark.png', label: 'Home · Mobile Dark (Collapsed)', kind: 'narrow' },
    ],
    [
      'home:tablet:light',
      { filename: 'home-tablet-light.png', label: 'Home · Tablet Light', kind: 'narrow' },
    ],
    [
      'home:desktop:light',
      { filename: 'home-desktop-light.png', label: 'Home · Desktop Light', kind: 'wide' },
    ],
    ['home:desktop:dark', { filename: 'home-desktop-dark.png', label: 'Home · Desktop Dark', kind: 'wide' }],
    [
      'family-tree:mobile:light',
      { filename: 'article-mobile-light.png', label: 'Article · Mobile Light', kind: 'narrow' },
    ],
    [
      'family-tree:mobile:dark',
      { filename: 'article-mobile-dark.png', label: 'Article · Mobile Dark', kind: 'narrow' },
    ],
    [
      'family-tree:desktop:light',
      { filename: 'article-desktop-light.png', label: 'Article · Desktop Light', kind: 'wide' },
    ],
    [
      'family-tree:desktop:dark',
      { filename: 'article-desktop-dark.png', label: 'Article · Desktop Dark', kind: 'wide' },
    ],
    [
      'welcome:mobile:light',
      { filename: 'article-welcome-mobile-light.png', label: 'Welcome · Mobile Light', kind: 'narrow' },
    ],
    [
      'discussion-mode:desktop:light',
      { filename: 'article-discussion-desktop-light.png', label: 'Discussion · Desktop Light', kind: 'wide' },
    ],
    [
      'admin:desktop:light',
      { filename: 'article-admin-desktop-light.png', label: 'Admin · Desktop Light', kind: 'wide' },
    ],
    [
      'optional-ai-assistants:desktop:light',
      {
        filename: 'article-optional-feature-desktop-light.png',
        label: 'Optional Feature · Desktop Light',
        kind: 'wide',
      },
    ],
  ]);

  const pageConcurrency = getAuditConcurrency();

  try {
    const contextSpecs = [];
    for (const viewport of viewports) {
      for (const theme of viewport.themes) {
        contextSpecs.push({ viewport, theme });
      }
    }

    const contexts = await Promise.all(
      contextSpecs.map(({ viewport, theme }) =>
        browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          isMobile: viewport.isMobile,
          hasTouch: viewport.hasTouch,
          deviceScaleFactor: 2,
          colorScheme: theme,
        })
      )
    );

    try {
      const routeTasks = [];
      for (let cIdx = 0; cIdx < contextSpecs.length; cIdx += 1) {
        const { viewport, theme } = contextSpecs[cIdx];
        const context = contexts[cIdx];
        for (const route of routeMatrix) {
          routeTasks.push({ context, viewport, theme, route });
        }
      }

      const routeOutputs = await runWithConcurrency(
        routeTasks,
        pageConcurrency,
        async ({ context, viewport, theme, route }) => {
          const checkName = `${route.key}:${viewport.name}:${theme}`;
          const page = await context.newPage();
          const consoleErrors = [];
          const pageErrors = [];
          const failedRequests = [];
          const routeErrors = [];

          page.on('console', (msg) => {
            if (msg.type() === 'error') {
              consoleErrors.push(msg.text());
            }
          });
          page.on('pageerror', (err) => {
            pageErrors.push(err.message);
          });
          page.on('response', (res) => {
            if (res.status() >= 400) {
              failedRequests.push(`${res.status()} ${res.url()}`);
            }
          });
          page.on('requestfailed', (req) => {
            failedRequests.push(`FAILED ${req.url()} (${req.failure()?.errorText ?? 'unknown'})`);
          });

          try {
            await applyTheme(page, theme);
            const targetUrl = `${origin}${args.basePath}${route.rel}`;
            const response = await page.goto(targetUrl, { waitUntil: 'networkidle' });
            if (!response || response.status() >= 400) {
              routeErrors.push(`[${checkName}] HTTP ${response?.status() ?? 'NO_RESPONSE'} for ${targetUrl}`);
            } else if (response.request().redirectedFrom() !== null) {
              routeErrors.push(
                `[${checkName}] Unexpected HTTP redirect for ${targetUrl} -> ${response.url()}`
              );
            }

            await waitForPageReady(page, theme);
            const geom = await collectGeometry(page, route.isHome);
            const checkErrors = [];

            if (consoleErrors.length > 0) {
              checkErrors.push(`[${checkName}] console.error: ${consoleErrors.join(' | ')}`);
            }
            if (pageErrors.length > 0) {
              checkErrors.push(`[${checkName}] pageerror: ${pageErrors.join(' | ')}`);
            }
            if (failedRequests.length > 0) {
              checkErrors.push(`[${checkName}] failed requests: ${failedRequests.join(' | ')}`);
            }

            validateGeometry(checkName, viewport, theme, route.isHome, geom, canonicalParts, checkErrors);
            routeErrors.push(...checkErrors);

            let screenshotPath = null;
            let contactCard = null;
            const shotSpec = screenshotPlan.get(checkName);
            if (shotSpec) {
              screenshotPath = path.join(args.screenshotsDir, shotSpec.filename);
              await page.screenshot({ path: screenshotPath, fullPage: false });
              contactCard = {
                filePath: screenshotPath,
                label: shotSpec.label,
                meta: `${viewport.width}×${viewport.height} · ${theme}`,
                kind: shotSpec.kind,
              };
            }

            return {
              routeErrors,
              contactCard,
              result: {
                check: checkName,
                url: targetUrl,
                viewport: `${viewport.width}x${viewport.height}`,
                theme,
                passed: checkErrors.length === 0,
                errors: checkErrors,
                screenshot: screenshotPath,
                geometry: {
                  innerWidth: geom.innerWidth,
                  scrollWidth: geom.scrollWidth,
                  subnav: geom.subnav,
                  brand: geom.brand,
                  main: geom.main,
                  pageArticle: geom.pageArticle,
                  sidebar: geom.sidebar,
                  toc: geom.toc,
                  h1Text: geom.h1Text,
                  h1Rect: geom.h1Rect,
                  homeSearch: geom.homeSearch,
                  homeToggleAll: geom.homeToggleAll,
                  homePartsSummaryBottoms: geom.homeSections.map((s) => ({
                    id: s.id,
                    heading: s.heading,
                    open: s.open,
                    summaryBottom: s.summaryRect?.bottom ?? null,
                  })),
                  homeContrast: geom.homeContrast,
                  imageCount: geom.images.length,
                  headerPartLabels: geom.headerPartOccurrences?.partLabels ?? null,
                },
              },
            };
          } finally {
            await page.close();
          }
        }
      );

      for (const out of routeOutputs) {
        errors.push(...out.routeErrors);
        if (out.contactCard) {
          contactCards.push(out.contactCard);
        }
        results.push(out.result);
      }
    } finally {
      await Promise.all(contexts.map((ctx) => ctx.close()));
    }

    // Run independent interactive and print audits concurrently while keeping deterministic result order.
    const interactiveTasks = [
      async () => {
        const localCards = [];
        const accordionResult = await auditHomeAccordionInteraction(
          browser,
          origin,
          args,
          'dark',
          canonicalParts,
          localCards
        );
        return {
          result: accordionResult,
          errors: accordionResult.errors.map((e) => `[${accordionResult.check}] ${e}`),
          contactCards: localCards,
        };
      },
      async () => {
        const localCards = [];
        const accordionResult = await auditHomeAccordionInteraction(
          browser,
          origin,
          args,
          'light',
          canonicalParts,
          localCards
        );
        return {
          result: accordionResult,
          errors: accordionResult.errors.map((e) => `[${accordionResult.check}] ${e}`),
          contactCards: localCards,
        };
      },
      async () => {
        const checkName = 'interactive:mobile-drawer';
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 2,
          colorScheme: 'light',
        });
        const page = await context.newPage();
        const drawerErrors = [];
        page.on('console', (msg) => {
          if (msg.type() === 'error') drawerErrors.push(`console.error: ${msg.text()}`);
        });
        page.on('pageerror', (err) => drawerErrors.push(`pageerror: ${err.message}`));
        page.on('response', (res) => {
          if (res.status() >= 400) drawerErrors.push(`HTTP ${res.status()} ${res.url()}`);
        });

        try {
          await applyTheme(page, 'light');
          await page.goto(`${origin}${args.basePath}`, { waitUntil: 'networkidle' });
          await waitForPageReady(page, 'light');

          const sidebarBtn = page.locator('#nd-subnav button').last();
          await sidebarBtn.click();
          await page.waitForTimeout(300);

          const drawerMetrics = await page.evaluate(() => {
            const candidates = [...document.querySelectorAll('[data-state="open"]')];
            const drawer = candidates.find((el) => {
              const r = el.getBoundingClientRect();
              return r.width >= 200 && r.width < window.innerWidth && r.height >= 400;
            });
            if (!drawer) return null;
            const r = drawer.getBoundingClientRect();
            return {
              x: Math.round(r.x),
              y: Math.round(r.y),
              width: Math.round(r.width),
              height: Math.round(r.height),
              linkCount: drawer.querySelectorAll('a').length,
              hasPart1: (drawer.textContent ?? '').includes('Part 1'),
            };
          });

          if (!drawerMetrics) {
            drawerErrors.push('Mobile sidebar drawer did not open or was not visible');
          } else if (!drawerMetrics.hasPart1 || drawerMetrics.linkCount < 5) {
            drawerErrors.push(`Mobile drawer missing guide links (${JSON.stringify(drawerMetrics)})`);
          }

          const drawerShot = path.join(args.screenshotsDir, 'mobile-drawer-open.png');
          await page.screenshot({ path: drawerShot, fullPage: false });

          return {
            errors: drawerErrors.map((e) => `[${checkName}] ${e}`),
            contactCards: [
              {
                filePath: drawerShot,
                label: 'Mobile Drawer Open',
                meta: '390×844 · light',
                kind: 'narrow',
              },
            ],
            result: {
              check: checkName,
              passed: drawerErrors.length === 0,
              errors: drawerErrors,
              screenshot: drawerShot,
              metrics: drawerMetrics,
            },
          };
        } finally {
          await context.close();
        }
      },
      async () => {
        const checkName = 'interactive:search-dialog';
        const context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          deviceScaleFactor: 2,
          colorScheme: 'light',
        });
        const page = await context.newPage();
        const searchErrors = [];
        page.on('console', (msg) => {
          if (msg.type() === 'error') searchErrors.push(`console.error: ${msg.text()}`);
        });
        page.on('pageerror', (err) => searchErrors.push(`pageerror: ${err.message}`));
        page.on('response', (res) => {
          if (res.status() >= 400) searchErrors.push(`HTTP ${res.status()} ${res.url()}`);
        });

        try {
          await applyTheme(page, 'light');
          await page.goto(`${origin}${args.basePath}`, { waitUntil: 'networkidle' });
          await waitForPageReady(page, 'light');

          await page.locator('.kl-home-search-trigger').click();
          const input = page.locator('input[placeholder*="Search"]');
          await input.waitFor({ state: 'visible', timeout: 5000 });
          await input.fill('Family Tree');
          await page.waitForTimeout(450);

          const searchMetrics = await page.evaluate(() => {
            const dialog = document.querySelector('[role="dialog"]');
            if (!dialog) return null;
            const text = (dialog.textContent ?? '').trim();
            const items = [...dialog.querySelectorAll('a, [role="option"], button')].filter((el) => {
              const t = (el.textContent ?? '').trim();
              return t.includes('Family Tree');
            });
            return {
              dialogVisible: dialog.getBoundingClientRect().width > 200,
              matchingItems: items.length,
              hasExploreFamilyTree: text.includes('Explore the Family Tree'),
            };
          });

          if (!searchMetrics || !searchMetrics.dialogVisible || !searchMetrics.hasExploreFamilyTree) {
            searchErrors.push(
              `Search query "Family Tree" did not return expected result (${JSON.stringify(searchMetrics)})`
            );
          }

          const searchShot = path.join(args.screenshotsDir, 'search-dialog-open.png');
          await page.screenshot({ path: searchShot, fullPage: false });

          return {
            errors: searchErrors.map((e) => `[${checkName}] ${e}`),
            contactCards: [
              {
                filePath: searchShot,
                label: 'Search Dialog · "Family Tree"',
                meta: '1280×800 · light',
                kind: 'wide',
              },
            ],
            result: {
              check: checkName,
              passed: searchErrors.length === 0,
              errors: searchErrors,
              screenshot: searchShot,
              metrics: searchMetrics,
            },
          };
        } finally {
          await context.close();
        }
      },
      async () => {
        const printResult = await auditPrintMedia(browser, origin, args, canonicalParts);
        return {
          errors: printResult.errors.map((e) => `[${printResult.check}] ${e}`),
          contactCards: [],
          result: printResult,
        };
      },
    ];

    const interactiveOutputs = await runWithConcurrency(interactiveTasks, pageConcurrency, (fn) => fn());
    for (const out of interactiveOutputs) {
      errors.push(...out.errors);
      contactCards.push(...out.contactCards);
      results.push(out.result);
    }

    await generateContactSheet(browser, contactCards, args.contactSheetPath);

    const reportPath = path.join(args.outDir, 'web-audit-report.json');
    const summary = {
      generatedAt: new Date().toISOString(),
      distDir: args.dist,
      basePath: args.basePath,
      totalChecks: results.length,
      passedChecks: results.filter((r) => r.passed).length,
      failedChecks: results.filter((r) => !r.passed).length,
      errors,
      contactSheet: args.contactSheetPath,
      results,
    };
    fs.writeFileSync(reportPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

    console.log(`Web guide audit complete: ${summary.passedChecks}/${summary.totalChecks} checks passed.`);
    console.log(`Report: ${reportPath}`);
    console.log(`Contact sheet: ${args.contactSheetPath}`);

    if (errors.length > 0) {
      console.error('\nFAILED INVARIANTS:');
      for (const err of errors) {
        console.error(`  - ${err}`);
      }
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
