import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDocsMeta, normalizeCanonicalOrigin, resolveDocsUrl } from '../apps/docs/app/lib/seo.js';
import { DOCS_BRAND_ASSET_FILES, generateDocsBrandAssets } from '../apps/docs/scripts/build-brand-assets.mjs';
import {
  buildDocsRobotsTxt,
  buildDocsSitemapXml,
  collectDocsGuideRoutes,
  DEFAULT_DOCS_CANONICAL_ORIGIN,
  REQUIRED_DOCS_DIST_FILES,
  resolveDocsSitemapOrigin,
} from '../apps/docs/scripts/finalize-dist.mjs';
import { resolveDistFile, startStaticServer } from '../apps/docs/scripts/verify-guide-web.mjs';
import { KINLOOM_ICON_SIZES, KINLOOM_OG_DIMENSIONS } from '../packages/core/src/brandkitSvg.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS_CONTENT_DIR = path.join(REPO_ROOT, 'apps', 'docs', 'content', 'docs');

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('apps/docs SEO metadata and URL resolution', () => {
  it('normalizes valid http/https canonical origins and rejects invalid values', () => {
    expect(normalizeCanonicalOrigin('https://tiberriver256.github.io/')).toBe(
      'https://tiberriver256.github.io'
    );
    expect(normalizeCanonicalOrigin('  https://docs.example.org/subpath  ')).toBe('https://docs.example.org');
    expect(normalizeCanonicalOrigin('')).toBeNull();
    expect(normalizeCanonicalOrigin('not-a-url')).toBeNull();
    expect(normalizeCanonicalOrigin('javascript:alert(1)')).toBeNull();
  });

  it('resolves absolute URLs with VITE_CANONICAL_ORIGIN and safe relative fallbacks without it', () => {
    expect(
      resolveDocsUrl('/', {
        canonicalOrigin: 'https://tiberriver256.github.io',
        basePath: '/kinloom/',
      })
    ).toBe('https://tiberriver256.github.io/kinloom/');

    expect(
      resolveDocsUrl('/getting-started/welcome', {
        canonicalOrigin: 'https://tiberriver256.github.io',
        basePath: '/kinloom/',
      })
    ).toBe('https://tiberriver256.github.io/kinloom/getting-started/welcome/');

    expect(
      resolveDocsUrl('/getting-started/welcome/', {
        canonicalOrigin: 'https://tiberriver256.github.io',
        basePath: '/kinloom/',
      })
    ).toBe('https://tiberriver256.github.io/kinloom/getting-started/welcome/');

    expect(
      resolveDocsUrl('/og-default.png', {
        canonicalOrigin: 'https://tiberriver256.github.io',
        basePath: '/kinloom/',
      })
    ).toBe('https://tiberriver256.github.io/kinloom/og-default.png');

    for (const assetPath of ['/sitemap.xml', '/api/search.json', '/kinloom-family-guide.pdf', '/404.html']) {
      expect(
        resolveDocsUrl(assetPath, {
          canonicalOrigin: 'https://tiberriver256.github.io',
          basePath: '/kinloom/',
        })
      ).toBe(`https://tiberriver256.github.io/kinloom${assetPath}`);
    }

    expect(
      resolveDocsUrl('/getting-started/welcome', {
        canonicalOrigin: null,
        basePath: '/',
      })
    ).toBe('/getting-started/welcome/');

    expect(
      resolveDocsUrl('/', {
        canonicalOrigin: null,
        basePath: '/',
      })
    ).toBe('/');

    expect(
      resolveDocsUrl('/', {
        canonicalOrigin: null,
        basePath: '/kinloom/',
      })
    ).toBe('/kinloom/');
  });

  it('emits full Open Graph, Twitter Card, and canonical tags for home and article routes', () => {
    const homeMeta = buildDocsMeta({
      title: 'Kinloom User Guide',
      description: 'Calm, step-by-step instructions.',
      pathname: '/',
      type: 'website',
      canonicalOrigin: 'https://tiberriver256.github.io',
      basePath: '/kinloom/',
    });

    expect(homeMeta).toContainEqual({ title: 'Kinloom User Guide' });
    expect(homeMeta).toContainEqual({ property: 'og:site_name', content: 'Kinloom User Guide' });
    expect(homeMeta).toContainEqual({ property: 'og:type', content: 'website' });
    expect(homeMeta).toContainEqual({
      property: 'og:url',
      content: 'https://tiberriver256.github.io/kinloom/',
    });
    expect(homeMeta).toContainEqual({
      property: 'og:image',
      content: 'https://tiberriver256.github.io/kinloom/og-default.png',
    });
    expect(homeMeta).toContainEqual({ property: 'og:image:width', content: '1200' });
    expect(homeMeta).toContainEqual({ property: 'og:image:height', content: '630' });
    expect(homeMeta).toContainEqual({ name: 'twitter:card', content: 'summary_large_image' });
    expect(homeMeta).toContainEqual({
      name: 'twitter:image',
      content: 'https://tiberriver256.github.io/kinloom/og-default.png',
    });
    expect(homeMeta).toContainEqual({
      tagName: 'link',
      rel: 'canonical',
      href: 'https://tiberriver256.github.io/kinloom/',
    });

    const articleMeta = buildDocsMeta({
      title: 'Explore the Family Tree — Kinloom User Guide',
      description: 'Navigate ancestors and descendants.',
      pathname: '/exploring/family-tree',
      type: 'article',
      canonicalOrigin: 'https://tiberriver256.github.io',
      basePath: '/kinloom/',
    });

    expect(articleMeta).toContainEqual({ property: 'og:type', content: 'article' });
    expect(articleMeta).toContainEqual({
      property: 'og:url',
      content: 'https://tiberriver256.github.io/kinloom/exploring/family-tree/',
    });
    expect(articleMeta).toContainEqual({
      property: 'og:image',
      content: 'https://tiberriver256.github.io/kinloom/og-default.png',
    });
    expect(articleMeta).toContainEqual({
      name: 'twitter:image',
      content: 'https://tiberriver256.github.io/kinloom/og-default.png',
    });
    expect(articleMeta).toContainEqual({
      tagName: 'link',
      rel: 'canonical',
      href: 'https://tiberriver256.github.io/kinloom/exploring/family-tree/',
    });
  });
});

describe('apps/docs brandkit assets, sitemap.xml, and robots.txt', () => {
  it('collects home plus all 55 MDX guide routes (56 total) and builds valid sitemap.xml and robots.txt', () => {
    const routes = collectDocsGuideRoutes(DOCS_CONTENT_DIR);
    expect(routes[0]).toBe('/');
    expect(routes).toHaveLength(56);
    expect(routes).toContain('/getting-started/welcome');
    expect(routes).toContain('/exploring/family-tree');

    const sitemapXml = buildDocsSitemapXml({
      canonicalOrigin: 'https://tiberriver256.github.io',
      basePath: '/kinloom/',
      routes,
    });
    expect(sitemapXml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    expect(sitemapXml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(sitemapXml).toContain('<url><loc>https://tiberriver256.github.io/kinloom/</loc></url>');
    expect(sitemapXml).toContain(
      '<url><loc>https://tiberriver256.github.io/kinloom/getting-started/welcome/</loc></url>'
    );
    const locMatches = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1] ?? '');
    expect(locMatches).toHaveLength(56);
    for (const loc of locMatches) {
      expect(loc.endsWith('/')).toBe(true);
      expect(loc.endsWith('//')).toBe(false);
    }

    const rootBaseSitemap = buildDocsSitemapXml({
      canonicalOrigin: 'https://tiberriver256.github.io',
      basePath: '/',
      routes: ['/', '/getting-started/welcome/'],
    });
    expect(rootBaseSitemap).toContain('<url><loc>https://tiberriver256.github.io/</loc></url>');
    expect(rootBaseSitemap).toContain(
      '<url><loc>https://tiberriver256.github.io/getting-started/welcome/</loc></url>'
    );

    const robotsTxt = buildDocsRobotsTxt({
      canonicalOrigin: 'https://tiberriver256.github.io',
      basePath: '/kinloom/',
    });
    expect(robotsTxt).toBe(
      'User-agent: *\nAllow: /\nSitemap: https://tiberriver256.github.io/kinloom/sitemap.xml\n'
    );
    expect(resolveDocsSitemapOrigin(undefined)).toBe(DEFAULT_DOCS_CANONICAL_ORIGIN);
    for (const file of [...DOCS_BRAND_ASSET_FILES, 'sitemap.xml', 'robots.txt']) {
      expect(REQUIRED_DOCS_DIST_FILES).toContain(file);
    }
  });

  it('models GitHub Pages 301 directory redirects and 200 trailing-slash responses in verify-guide-web static server', async () => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-docs-server-'));
    tempDirs.push(distDir);

    fs.mkdirSync(path.join(distDir, 'getting-started', 'welcome'), { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<html><body>Home</body></html>', 'utf8');
    fs.writeFileSync(
      path.join(distDir, 'getting-started', 'welcome', 'index.html'),
      '<html><body>Welcome</body></html>',
      'utf8'
    );
    fs.writeFileSync(path.join(distDir, 'sitemap.xml'), '<urlset></urlset>', 'utf8');
    fs.writeFileSync(path.join(distDir, 'og-default.png'), 'png-bytes', 'utf8');

    expect(resolveDistFile(distDir, 'getting-started/welcome')).toEqual({
      kind: 'redirect',
      redirectRel: 'getting-started/welcome/',
    });
    expect(resolveDistFile(distDir, 'getting-started/welcome/')?.kind).toBe('file');
    expect(resolveDistFile(distDir, 'og-default.png')?.kind).toBe('file');

    const { server, origin } = await startStaticServer(distDir, '/kinloom/', 0);
    try {
      const slashlessBase = await fetch(`${origin}/kinloom`, { redirect: 'manual' });
      expect(slashlessBase.status).toBe(301);
      expect(slashlessBase.headers.get('location')).toBe('/kinloom/');

      const homeRes = await fetch(`${origin}/kinloom/`, { redirect: 'manual' });
      expect(homeRes.status).toBe(200);

      const slashlessArticle = await fetch(`${origin}/kinloom/getting-started/welcome?tab=1`, {
        redirect: 'manual',
      });
      expect(slashlessArticle.status).toBe(301);
      expect(slashlessArticle.headers.get('location')).toBe('/kinloom/getting-started/welcome/?tab=1');

      const trailingArticle = await fetch(`${origin}/kinloom/getting-started/welcome/`, {
        redirect: 'manual',
      });
      expect(trailingArticle.status).toBe(200);

      const sitemapRes = await fetch(`${origin}/kinloom/sitemap.xml`, { redirect: 'manual' });
      expect(sitemapRes.status).toBe(200);

      const ogRes = await fetch(`${origin}/kinloom/og-default.png`, { redirect: 'manual' });
      expect(ogRes.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });

  it('generates crisp favicons, 180x180 apple-touch-icon, and 1200x630 og-default.png within budget', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-docs-brand-'));
    tempDirs.push(outDir);

    const result = await generateDocsBrandAssets({ outDir });
    expect(result.files.map((f) => f.fileName)).toEqual([
      'favicon.svg',
      'favicon-light.svg',
      'favicon-dark.svg',
      'favicon.ico',
      'apple-touch-icon.png',
      'og-default.png',
    ]);
    expect(result.ogBytes).toBeGreaterThan(1024);
    expect(result.ogBytes).toBeLessThan(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes);

    const icoBuf = fs.readFileSync(path.join(outDir, 'favicon.ico'));
    expect(icoBuf.readUInt16LE(0)).toBe(0);
    expect(icoBuf.readUInt16LE(2)).toBe(1);
    expect(icoBuf.readUInt16LE(4)).toBe(KINLOOM_ICON_SIZES.ico.length);

    const appleMeta = await sharp(path.join(outDir, 'apple-touch-icon.png')).metadata();
    expect(appleMeta.width).toBe(KINLOOM_ICON_SIZES.appleTouch);
    expect(appleMeta.height).toBe(KINLOOM_ICON_SIZES.appleTouch);

    const ogMeta = await sharp(path.join(outDir, 'og-default.png')).metadata();
    expect(ogMeta.width).toBe(KINLOOM_OG_DIMENSIONS.width);
    expect(ogMeta.height).toBe(KINLOOM_OG_DIMENSIONS.height);

    const adaptiveSvg = fs.readFileSync(path.join(outDir, 'favicon.svg'), 'utf8');
    expect(adaptiveSvg).toContain('prefers-color-scheme: dark');
  });
});
