import fs from 'node:fs';
import path from 'node:path';
import {
  buildCanonicalRouteUrl,
  buildWebSiteJsonLd,
  renderJsonLdScriptTag,
  resolveSeoCanonicalOrigin,
} from '@kinloom/core';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vite';

const DEMO_HAS_STATIC_BOOK = fs.existsSync(
  path.resolve(import.meta.dirname, 'public/books/manifest.json')
);

const ROUTE_CHUNK_PATTERNS: ReadonlyArray<readonly [string, string]> = [
  ['/', 'IndexPage'],
  ['/people', 'IndexPage'],
  ['/person/', 'PersonPage'],
  ['/places', 'PlacesIndexPage'],
  ['/place/', 'PlacePage'],
  ['/time', 'TimePage'],
  ['/tree', 'TreePage'],
  ['/map', 'MapPage'],
  ['/kinship', 'KinshipPage'],
  ['/evidence', 'EvidencePage'],
  ['/changes', 'RecentChangesPage'],
  ['/admin', 'AdminPage'],
];

const EAGER_VENDOR_CHUNKS = new Set([
  'vendor-react',
  'vendor-router',
  'vendor-xstate',
  'kinloom-initial',
]);

function hasModuleSideEffects(rawId: string): boolean | undefined {
  const id = rawId.replaceAll('\\', '/');
  if (/\.css(?:$|\?)/.test(id)) {
    return true;
  }
  if (id.includes('/packages/core/dist/') || id.includes('/packages/ui/dist/')) {
    return false;
  }
  return undefined;
}

function resolveDemoOgImageUrl(base: string, rawCanonicalOrigin?: string): string {
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const relativePath = `${normalizedBase}og-default.png`;
  const trimmedOrigin = rawCanonicalOrigin?.trim();
  if (!trimmedOrigin) {
    return relativePath;
  }
  try {
    const parsed = new URL(trimmedOrigin);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0) {
      return `${parsed.origin}${relativePath}`;
    }
  } catch {
    // Fall back to base-relative path when canonical origin is invalid.
  }
  return relativePath;
}

const DEFAULT_DEMO_CANONICAL_ORIGIN = 'https://tiberriver256.github.io/kinloom';

function resolveDemoCanonicalBase(base: string, rawCanonicalOrigin?: string): string {
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const trimmedOrigin = rawCanonicalOrigin?.trim();
  if (trimmedOrigin) {
    const combined = resolveSeoCanonicalOrigin(
      `${trimmedOrigin.replace(/\/+$/, '')}${normalizedBase}`
    );
    if (combined) {
      return combined;
    }
  }
  return DEFAULT_DEMO_CANONICAL_ORIGIN;
}

function kinloomOgMetaPlugin(): Plugin {
  const base = process.env.VITE_BASE_PATH || '/';
  const ogImageUrl = resolveDemoOgImageUrl(base, process.env.VITE_CANONICAL_ORIGIN);
  const canonicalBase = resolveDemoCanonicalBase(base, process.env.VITE_CANONICAL_ORIGIN);
  const canonicalUrl = buildCanonicalRouteUrl(canonicalBase, '/');
  const absoluteOgImageUrl = /^https?:\/\//i.test(ogImageUrl)
    ? ogImageUrl
    : buildCanonicalRouteUrl(canonicalBase, '/og-default.png');
  const jsonLdTag = renderJsonLdScriptTag(
    buildWebSiteJsonLd({
      canonicalUrl,
      name: 'Lincoln & Todd Historical Archive',
      description:
        'Explore ten generations of the Lincoln, Hanks, Todd, and Harlan families (1622–1985) with cited National Archives and Library of Congress records, maps, and trees.',
      imageUrl: absoluteOgImageUrl,
    })
  );

  return {
    name: 'kinloom-og-meta-url',
    transformIndexHtml(html) {
      return html
        .replaceAll('%KINLOOM_OG_IMAGE_URL%', ogImageUrl)
        .replaceAll('%KINLOOM_CANONICAL_URL%', canonicalUrl)
        .replaceAll('%KINLOOM_JSON_LD_TAG%', jsonLdTag);
    },
  };
}

/**
 * 1. Inlines entry-chunk CSS stylesheets into dist/index.html so first paint has zero
 *    render-blocking stylesheet round trips (while lazy route CSS remains code-split).
 *    Keep the emitted CSS asset in the bundle so Vite __vitePreload arrays in lazy chunks
 *    never 404 and trigger clientTelemetry chunk-reload loops.
 * 2. Injects a tiny synchronous route preloader BEFORE the entry module script so direct
 *    navigations to lazy routes fetch their chunk in parallel with index.js and archive.json.
 */
function kinloomPerfPlugin(): Plugin {
  const base = process.env.VITE_BASE_PATH || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;

  return {
    name: 'kinloom-perf-inline-css-and-route-preload',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml(html, ctx) {
      const bundle = ctx.bundle;
      if (!bundle) {
        return html;
      }

      // 1. Inline entry CSS links emitted into index.html (keep emitted CSS files so __vitePreload never 404s)
      let out = html.replace(
        /<link\s+rel="stylesheet"[^>]*href="([^"]+\.css)"[^>]*>/g,
        (tag, href: string) => {
          const clean = href.startsWith(normalizedBase)
            ? href.slice(normalizedBase.length)
            : href.replace(/^\/+/, '');
          const asset = bundle[clean];
          if (asset && asset.type === 'asset' && typeof asset.source === 'string') {
            return `<style>${asset.source}</style>`;
          }
          return tag;
        }
      );

      // 2. Build compact route -> { j: JS chunks, c: CSS files } non-blocking preload map
      const routeMap: Record<string, { j: string[]; c: string[] }> = {};
      for (const [prefix, chunkName] of ROUTE_CHUNK_PATTERNS) {
        const entry = Object.values(bundle).find(
          (item) => item.type === 'chunk' && item.name === chunkName
        );
        if (entry && entry.type === 'chunk') {
          const jsUrls = new Set<string>([`${normalizedBase}${entry.fileName}`]);
          const cssUrls = new Set<string>();
          const addCss = (chunk: unknown) => {
            const meta = (chunk as { viteMetadata?: { importedCss?: Set<string> } }).viteMetadata;
            if (meta?.importedCss) {
              for (const css of meta?.importedCss) {
                cssUrls.add(`${normalizedBase}${css}`);
              }
            }
          };
          addCss(entry);
          for (const imp of entry.imports) {
            const dep = bundle[imp];
            if (
              dep &&
              dep.type === 'chunk' &&
              !dep.isEntry &&
              !EAGER_VENDOR_CHUNKS.has(dep.name)
            ) {
              if (jsUrls.size < 4) {
                jsUrls.add(`${normalizedBase}${dep.fileName}`);
              }
              addCss(dep);
            }
          }
          routeMap[prefix] = { j: [...jsUrls], c: [...cssUrls] };
        }
      }

      const escapeJsonForScript = (value: unknown): string =>
        JSON.stringify(value)
          .replace(/</g, '\\u003c')
          .replace(/>/g, '\\u003e')
          .replace(/&/g, '\\u0026')
          .replace(/\u2028/g, '\\u2028')
          .replace(/\u2029/g, '\\u2029');

      const archiveUrl = `${normalizedBase}data/archive.json`;
      const archivePreloadScript = `<script>window.__KINLOOM_ARCHIVE_PROMISE__=fetch(${escapeJsonForScript(archiveUrl)});</script>`;
      if (Object.keys(routeMap).length > 0) {
        const encodedRouteMap = Buffer.from(JSON.stringify(routeMap), 'utf8').toString('base64');
        const basePrefix = normalizedBase === '/' ? '' : normalizedBase.replace(/\/+$/, '');
        const preloadScript =
          `${archivePreloadScript}\n` +
          `    <meta name="kinloom-route-preload" content="${encodedRouteMap}">\n` +
          `    <script>(function(){var el=document.querySelector('meta[name="kinloom-route-preload"]');if(!el)return;var p=location.pathname,b=${escapeJsonForScript(basePrefix)};if(b&&p.indexOf(b)===0)p=p.slice(b.length)||'/';var m=JSON.parse(atob(el.content));for(var k in m){if(k==='/'?p==='/':k==='/people'?p==='/people'||p==='/people/':p===k||p.indexOf(k)===0){var d=document,h=d.head,e=m[k];e.j.forEach(function(u){var l=d.createElement('link');l.rel='modulepreload';l.href=u;h.appendChild(l);});e.c.forEach(function(u){var l=d.createElement('link');l.rel='preload';l.as='style';l.crossOrigin='';l.href=u;h.appendChild(l);});break;}}})();</script>`;
        out = out.replace('<script type="module"', `${preloadScript}\n    <script type="module"`);
      } else {
        out = out.replace('<script type="module"', `${archivePreloadScript}\n    <script type="module"`);
      }

      return out;
    },
  };
}

export default defineConfig({
  plugins: [react(), kinloomOgMetaPlugin(), kinloomPerfPlugin()],
  resolve: {
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
  define: {
    __APP_BUILD_ID__: JSON.stringify(process.env.GITHUB_SHA?.slice(0, 8) || 'demo-local'),
    __DEMO_HAS_STATIC_BOOK__: JSON.stringify(DEMO_HAS_STATIC_BOOK),
  },
  base: process.env.VITE_BASE_PATH || '/',
  build: {
    chunkSizeWarningLimit: 1150,
    rolldownOptions: {
      treeshake: {
        moduleSideEffects: hasModuleSideEffects,
      },
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-maplibre', test: /node_modules[\\/]maplibre-gl/, priority: 30 },
            {
              name: 'vendor-react',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: 'vendor-router',
              test: /node_modules[\\/](?:react-router|cookie|set-cookie-parser)/,
              priority: 30,
            },
            { name: 'vendor-zod', test: /node_modules[\\/]zod/, priority: 30 },
            { name: 'vendor-xstate', test: /node_modules[\\/]xstate/, priority: 30 },
            {
              name: 'kinloom-initial',
              test: /packages[\\/](?:core|ui)[\\/]dist[\\/]/,
              tags: ['$initial'],
              includeDependenciesRecursively: false,
              priority: 20,
            },
            {
              name: 'kinloom-prints',
              test: /packages[\\/]core[\\/]dist[\\/]prints[\\/]render/,
              includeDependenciesRecursively: false,
              priority: 10,
            },
            {
              name: 'kinloom-tree-layout',
              test: /packages[\\/]ui[\\/]dist[\\/]lib[\\/]tree[\\/](?:brandesKopf|layeredChannels|connectorGeometry)/,
              includeDependenciesRecursively: false,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
});
