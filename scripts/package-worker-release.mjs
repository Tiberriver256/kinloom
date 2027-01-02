#!/usr/bin/env node
/**
 * Packages signed pre-built Cloudflare Worker release artifacts alongside npm tarballs:
 * - kinloom-worker-vX.Y.Z.mjs            (standard self-contained esbuild ESM Worker bundle, zero WASM)
 * - kinloom-worker-dynamic-og-vX.Y.Z.mjs (dynamic-OG ESM Worker bundle importing ./resvg.wasm)
 * - kinloom-resvg-vX.Y.Z.wasm            (companion @resvg/resvg-wasm binary for dynamic-OG variant)
 * - kinloom-spa-assets-vX.Y.Z.json       (pre-built live-server SPA static assets with Cloudflare 32-hex hashes)
 * - kinloom-migrations-vX.Y.Z.json       (bundled additive D1 SQL migrations with per-file SHA-256)
 * - kinloom-release-manifest-vX.Y.Z.json (machine-readable release manifest with SHA-256 digests)
 * - SHA256SUMS.txt                       (standard sha256sum file covering all release artifacts)
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeIcoFromPngs, KINLOOM_ICON_SIZES, renderIconSvg } from '@kinloom/core';
import react from '@vitejs/plugin-react';
import { build as esbuildBuild } from 'esbuild';
import sharp from 'sharp';
import { parseSync, build as viteBuild } from 'vite';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

const ASSET_CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const WORKER_SPA_ROUTE_CHUNK_PATTERNS = [
  ['/', 'IndexPage'],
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

const WORKER_SPA_EAGER_CHUNKS = new Set([
  'vendor-react',
  'vendor-router',
  'vendor-zod',
  'vendor-xstate',
  'kinloom-initial',
  'rolldown-runtime',
]);

function sha256Hex(bufOrStr) {
  return createHash('sha256').update(bufOrStr).digest('hex');
}

/**
 * Deterministic, acyclic Rolldown chunk groups for the live-server Worker SPA.
 * Isolates MapLibre GL, wall-print SVG renderers, tree layout algorithms, and stable
 * vendor layers without hoisting lazy route/plugin modules into the initial entry graph.
 */
export const WORKER_SPA_ADVANCED_CHUNK_GROUPS = [
  { name: 'vendor-maplibre', test: /node_modules[\\/]maplibre-gl/, priority: 30 },
  { name: 'vendor-react', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/, priority: 30 },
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
];

export function resolveWorkerSpaChunkGroup(rawId) {
  for (const group of WORKER_SPA_ADVANCED_CHUNK_GROUPS) {
    if (group.tags) {
      continue;
    }
    if (group.test.test(rawId)) {
      return group.name;
    }
  }
  return undefined;
}

function workerSpaPerfPlugin() {
  return {
    name: 'kinloom-worker-spa-route-preload-and-bootstrap',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml(html, ctx) {
      const bundle = ctx.bundle;
      if (!bundle) {
        return html;
      }

      let out = html;
      const routeMap = {};
      for (const [prefix, chunkName] of WORKER_SPA_ROUTE_CHUNK_PATTERNS) {
        const entry = Object.values(bundle).find((item) => item.type === 'chunk' && item.name === chunkName);
        if (entry && entry.type === 'chunk') {
          const jsUrls = new Set([`/${entry.fileName}`]);
          const cssUrls = new Set();
          const addCss = (chunk) => {
            const meta = chunk.viteMetadata;
            if (meta?.importedCss) {
              for (const css of meta.importedCss) {
                cssUrls.add(`/${css}`);
              }
            }
          };
          addCss(entry);
          for (const imp of entry.imports) {
            const dep = bundle[imp];
            if (dep && dep.type === 'chunk' && !dep.isEntry && !WORKER_SPA_EAGER_CHUNKS.has(dep.name)) {
              if (jsUrls.size < 8) {
                jsUrls.add(`/${dep.fileName}`);
              }
              addCss(dep);
            }
          }
          routeMap[prefix] = { j: [...jsUrls], c: [...cssUrls] };
        }
      }

      const bootstrapPreloadScript = `<script>window.__KINLOOM_BOOTSTRAP_PROMISE__=fetch('/api/bootstrap',{credentials:'same-origin',headers:{accept:'application/json'}});</script>`;
      const injectedScripts = [bootstrapPreloadScript];
      if (Object.keys(routeMap).length > 0) {
        const encodedRouteMap = Buffer.from(JSON.stringify(routeMap), 'utf8').toString('base64');
        injectedScripts.unshift(
          `<meta name="kinloom-route-preload" content="${encodedRouteMap}">\n` +
            `    <script>(function(){var el=document.querySelector('meta[name="kinloom-route-preload"]');if(!el)return;var p=location.pathname,m=JSON.parse(atob(el.content));for(var k in m){if(p===k||(k!=='/'&&p.indexOf(k)===0)){var d=document,h=d.head,e=m[k];e.j.forEach(function(u){var l=d.createElement('link');l.rel='modulepreload';l.href=u;h.appendChild(l);});e.c.forEach(function(u){var l=d.createElement('link');l.rel='preload';l.as='style';l.crossOrigin='';l.href=u;h.appendChild(l);});break;}}})();</script>`
        );
      }
      out = out.replace(
        '<script type="module"',
        `${injectedScripts.join('\n    ')}\n    <script type="module"`
      );

      return out;
    },
  };
}

/**
 * Computes Cloudflare Workers Direct Upload's exact 32-hex asset hash:
 * `SHA256(fileBuffer.toString('base64') + extname(relativePath).slice(1)).slice(0, 32)`.
 */
export function computeCloudflareSpaAssetHash(fileBuffer, relativeOrAssetPath) {
  const normalized = relativeOrAssetPath.replaceAll('\\', '/');
  const extension = extname(normalized).slice(1);
  return createHash('sha256')
    .update(fileBuffer.toString('base64') + extension)
    .digest('hex')
    .slice(0, 32);
}

function contentTypeForAsset(assetPath) {
  const ext = extname(assetPath).toLowerCase();
  return ASSET_CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

function collectFilesRecursive(rootDir, currentDir = rootDir, out = []) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) {
      continue;
    }
    const abs = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(rootDir, abs, out);
    } else if (entry.isFile()) {
      const relPosix = relative(rootDir, abs).split('\\').join('/');
      out.push({ absPath: abs, assetPath: posix.join('/', relPosix) });
    }
  }
  return out.sort((a, b) => a.assetPath.localeCompare(b.assetPath));
}

function isForbiddenBundledSpecifier(specifier) {
  return specifier.startsWith('@kinloom/') || specifier.startsWith('./') || specifier.startsWith('../');
}

function parseStringLiteralToken(rawToken) {
  const trimmed = rawToken.trim();
  if (trimmed.length < 2) {
    return undefined;
  }
  const quote = trimmed[0];
  if (quote !== '"' && quote !== "'") {
    return undefined;
  }
  if (trimmed[trimmed.length - 1] !== quote) {
    return undefined;
  }
  if (quote === '"') {
    try {
      const parsed = JSON.parse(trimmed);
      return typeof parsed === 'string' ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  // Single-quoted JS string literal
  const inner = trimmed.slice(1, -1);
  if (!inner.includes('\\')) {
    return inner;
  }
  try {
    const asDouble = `"${inner.replace(/\\'|"/g, (m) => (m === '"' ? '\\"' : "'"))}"`;
    const parsed = JSON.parse(asDouble);
    return typeof parsed === 'string' ? parsed : undefined;
  } catch {
    return inner;
  }
}

/**
 * Verifies that the bundled Worker ESM output contains zero unbundled `@kinloom/*`
 * or relative `./` / `../` module specifiers (other than explicitly allowlisted static
 * module specifiers such as `./resvg.wasm` for the `dynamic-og` variant) and exports
 * a default Worker handler.
 */
export function assertSelfContainedWorkerBundle(bundleSource, options = {}) {
  const allowedRelativeImports = new Set(options.allowedRelativeImports ?? []);
  const parsed = parseSync('worker-bundle.mjs', bundleSource, { sourceType: 'module' });
  if (parsed.errors.length > 0) {
    throw new Error(`Bundled Worker failed JS syntax check: ${parsed.errors[0].message}`);
  }

  const mod = parsed.module;
  let hasDefaultExport = false;

  for (const imp of mod?.staticImports ?? []) {
    const source = imp.moduleRequest?.value;
    if (
      typeof source === 'string' &&
      isForbiddenBundledSpecifier(source) &&
      !allowedRelativeImports.has(source)
    ) {
      throw new Error(`Bundled Worker contains unbundled module specifier "${source}".`);
    }
  }

  for (const exp of mod?.staticExports ?? []) {
    for (const entry of exp.entries ?? []) {
      if (entry.exportName?.kind === 'Default' || entry.exportName?.name === 'default') {
        hasDefaultExport = true;
      }
      const source = entry.moduleRequest?.value;
      if (
        typeof source === 'string' &&
        isForbiddenBundledSpecifier(source) &&
        !allowedRelativeImports.has(source)
      ) {
        throw new Error(`Bundled Worker contains unbundled module specifier "${source}".`);
      }
    }
  }

  const dynImports = mod?.dynamicImports ?? [];
  if (dynImports.length > 0) {
    const sourceBuf = Buffer.from(bundleSource, 'utf8');
    for (const dyn of dynImports) {
      const req = dyn.moduleRequest;
      if (!req || typeof req.start !== 'number' || typeof req.end !== 'number') {
        continue;
      }
      const rawToken = sourceBuf.subarray(req.start, req.end).toString('utf8');
      const source = parseStringLiteralToken(rawToken);
      if (typeof source === 'string' && isForbiddenBundledSpecifier(source)) {
        throw new Error(`Bundled Worker contains unbundled dynamic import "${source}".`);
      }
    }
  }

  if (!hasDefaultExport) {
    throw new Error('Bundled Worker is missing an ES module default export.');
  }
}

async function rasterizeIconSvgToPng(svgMarkup, size) {
  return sharp(Buffer.from(svgMarkup, 'utf8'), { density: 144 })
    .resize(size, size, { fit: 'fill' })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function buildDefaultReleaseRasterIcons() {
  const icoFrames = await Promise.all(
    KINLOOM_ICON_SIZES.ico.map(async (size) => {
      const svg = renderIconSvg({
        size,
        variant: 'any',
        surface: 'parchment',
        transparentBackground: false,
      });
      const png = await rasterizeIconSvgToPng(svg, size);
      return { size, png };
    })
  );
  const icoBytes = encodeIcoFromPngs(icoFrames);
  const faviconIco = Buffer.from(icoBytes.buffer, icoBytes.byteOffset, icoBytes.byteLength);

  const [icon192Png, icon512Png, iconMaskable512Png, appleTouchPng] = await Promise.all([
    rasterizeIconSvgToPng(
      renderIconSvg({
        size: KINLOOM_ICON_SIZES.pwaSmall,
        variant: 'any',
        surface: 'parchment',
      }),
      KINLOOM_ICON_SIZES.pwaSmall
    ),
    rasterizeIconSvgToPng(
      renderIconSvg({
        size: KINLOOM_ICON_SIZES.pwaLarge,
        variant: 'any',
        surface: 'parchment',
      }),
      KINLOOM_ICON_SIZES.pwaLarge
    ),
    rasterizeIconSvgToPng(
      renderIconSvg({
        size: KINLOOM_ICON_SIZES.maskable,
        variant: 'maskable',
        surface: 'parchment',
      }),
      KINLOOM_ICON_SIZES.maskable
    ),
    rasterizeIconSvgToPng(
      renderIconSvg({
        size: KINLOOM_ICON_SIZES.appleTouch,
        variant: 'apple',
        surface: 'parchment',
      }),
      KINLOOM_ICON_SIZES.appleTouch
    ),
  ]);

  return [
    { assetPath: '/icon-192.png', buffer: icon192Png },
    { assetPath: '/icon-512.png', buffer: icon512Png },
    { assetPath: '/icon-maskable-512.png', buffer: iconMaskable512Png },
    { assetPath: '/apple-touch-icon.png', buffer: appleTouchPng },
    { assetPath: '/favicon.ico', buffer: faviconIco },
  ];
}

function buildSpaFileEntry(assetPath, buf) {
  const normalized = assetPath.replaceAll('\\', '/');
  const extension = extname(normalized).slice(1);
  const contentBase64 = buf.toString('base64');
  const hash = createHash('sha256')
    .update(contentBase64 + extension)
    .digest('hex')
    .slice(0, 32);
  return {
    path: assetPath,
    hash,
    size: buf.byteLength,
    content_type: contentTypeForAsset(assetPath),
    sha256: sha256Hex(buf),
    content_base64: contentBase64,
  };
}

function mergeDefaultReleaseRasterIcons(collected, defaultIcons) {
  const merged = [...collected];
  const existingPaths = new Set(merged.map((item) => item.path));
  for (const icon of defaultIcons) {
    if (!existingPaths.has(icon.assetPath)) {
      merged.push(buildSpaFileEntry(icon.assetPath, icon.buffer));
    }
  }
  return merged.sort((a, b) => a.path.localeCompare(b.path));
}

async function buildLiveServerSpaAssets({ repoRoot, version, spaDistDir }) {
  const iconsPromise = buildDefaultReleaseRasterIcons();
  if (spaDistDir) {
    const resolvedDir = resolve(spaDistDir);
    if (!existsSync(join(resolvedDir, 'index.html'))) {
      throw new Error(`Provided spaDistDir is missing index.html at ${resolvedDir}`);
    }
    const defaultIcons = await iconsPromise;
    return mergeDefaultReleaseRasterIcons(collectSpaFiles(resolvedDir), defaultIcons);
  }

  const spaSourceRoot = join(repoRoot, 'scripts', 'worker-spa');
  if (!existsSync(join(spaSourceRoot, 'index.html'))) {
    throw new Error(`Live-server SPA source not found at ${spaSourceRoot}.`);
  }

  const stagingDir = mkdtempSync(join(tmpdir(), 'kinloom-worker-spa-'));
  try {
    const [, defaultIcons] = await Promise.all([
      viteBuild({
        root: spaSourceRoot,
        configFile: false,
        logLevel: 'silent',
        base: '/',
        plugins: [react(), workerSpaPerfPlugin()],
        resolve: {
          dedupe: ['react', 'react-dom', 'react-router-dom'],
        },
        define: {
          __APP_BUILD_ID__: JSON.stringify(`v${version}`),
        },
        build: {
          target: ['es2020', 'safari14'],
          outDir: stagingDir,
          emptyOutDir: true,
          sourcemap: false,
          chunkSizeWarningLimit: 1150,
          rolldownOptions: {
            treeshake: {
              moduleSideEffects(rawId) {
                const id = rawId.replaceAll('\\', '/');
                if (/\.css(?:$|\?)/.test(id) || /\/browserCompat\.(?:js|ts)(?:$|\?)/.test(id)) {
                  return true;
                }
                if (id.includes('/packages/core/dist/') || id.includes('/packages/ui/dist/')) {
                  return false;
                }
                return undefined;
              },
            },
            output: {
              codeSplitting: {
                groups: WORKER_SPA_ADVANCED_CHUNK_GROUPS,
              },
            },
          },
        },
      }),
      iconsPromise,
    ]);
    return mergeDefaultReleaseRasterIcons(collectSpaFiles(stagingDir), defaultIcons);
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

function collectSpaFiles(distDir) {
  const entries = collectFilesRecursive(distDir);
  if (entries.length === 0 || !entries.some((e) => e.assetPath === '/index.html')) {
    throw new Error(`Built SPA directory ${distDir} must contain /index.html.`);
  }
  return entries.map(({ absPath, assetPath }) => buildSpaFileEntry(assetPath, readFileSync(absPath)));
}

function parseArgs(argv) {
  let version = '';
  let outDir = '';
  let spaDistDir = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--version' && argv[i + 1]) {
      version = argv[i + 1].replace(/^v/, '');
      i += 1;
    } else if (arg === '--out-dir' && argv[i + 1]) {
      outDir = argv[i + 1];
      i += 1;
    } else if (arg === '--spa-dist-dir' && argv[i + 1]) {
      spaDistDir = argv[i + 1];
      i += 1;
    }
  }
  if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Expected valid SemVer via --version, received "${version}"`);
  }
  if (!outDir) {
    throw new Error('Expected destination directory via --out-dir');
  }
  return {
    version,
    outDir: resolve(outDir),
    ...(spaDistDir ? { spaDistDir: resolve(spaDistDir) } : {}),
  };
}

function buildSelfHostedReleaseEntrySource(workerEntryImportPath, factoryExportName) {
  return [
    `import { createGitHubActionsBookBackend } from '@kinloom/book-backend-github-actions';`,
    `import { ${factoryExportName} } from ${JSON.stringify(workerEntryImportPath)};`,
    '',
    `export default ${factoryExportName}({`,
    '  bookBackendFactory: ({ github, fetchImpl }) => {',
    '    if (!github.owner || !github.repo) {',
    '      return null;',
    '    }',
    '    return createGitHubActionsBookBackend({',
    '      owner: github.owner,',
    '      repo: github.repo,',
    '      branch: github.branch,',
    '      ...(github.workflowPath ? { workflowPath: github.workflowPath } : {}),',
    '      githubToken: github.githubToken,',
    '      ciPublishTokenConfigured: github.ciPublishTokenConfigured,',
    '      fetchImpl,',
    '    });',
    '  },',
    '});',
    '',
  ].join('\n');
}

export async function packageWorkerRelease({ version, outDir, repoRoot = REPO_ROOT, spaDistDir }) {
  const tag = `v${version}`;
  const workerSelfHostedEntry = join(repoRoot, 'packages', 'worker', 'dist', 'selfHostedEntry.js');
  const workerDynamicOgEntry = join(repoRoot, 'packages', 'worker', 'dist', 'selfHostedDynamicOgEntry.js');
  const githubBookBackendEntry = join(
    repoRoot,
    'packages',
    'book-backend-github-actions',
    'dist',
    'index.js'
  );
  const migrationsDir = join(repoRoot, 'packages', 'worker', 'migrations');

  if (!existsSync(workerSelfHostedEntry)) {
    throw new Error(
      `Built self-hosted worker entrypoint not found at ${workerSelfHostedEntry}. Run "npm run build" before packaging.`
    );
  }
  if (!existsSync(workerDynamicOgEntry)) {
    throw new Error(
      `Built self-hosted dynamic-OG worker entrypoint not found at ${workerDynamicOgEntry}. Run "npm run build" before packaging.`
    );
  }
  if (!existsSync(githubBookBackendEntry)) {
    throw new Error(
      `Built GitHub Actions book backend entrypoint not found at ${githubBookBackendEntry}. Run "npm run build" before packaging.`
    );
  }
  if (!existsSync(migrationsDir)) {
    throw new Error(`Worker migrations directory not found at ${migrationsDir}.`);
  }

  mkdirSync(outDir, { recursive: true });

  const workerBundleFilename = `kinloom-worker-${tag}.mjs`;
  const workerBundlePath = join(outDir, workerBundleFilename);
  const dynamicOgWasmModuleName = 'resvg.wasm';
  const dynamicOgWorkerBundleFilename = `kinloom-worker-dynamic-og-${tag}.mjs`;
  const dynamicOgWorkerBundlePath = join(outDir, dynamicOgWorkerBundleFilename);
  const dynamicOgWasmFilename = `kinloom-resvg-${tag}.wasm`;
  const dynamicOgWasmPath = join(outDir, dynamicOgWasmFilename);

  const workerRequire = createRequire(join(repoRoot, 'packages', 'worker', 'package.json'));
  const resvgWasmSourcePath = workerRequire.resolve('@resvg/resvg-wasm/index_bg.wasm');

  // Execute independent Go (esbuild x2), Rust (Vite/Rolldown + Sharp icons), WASM copy, and migration reads in parallel
  const [, , spaFiles] = await Promise.all([
    esbuildBuild({
      stdin: {
        contents: buildSelfHostedReleaseEntrySource(
          './packages/worker/dist/selfHostedEntry.js',
          'createSelfHostedCloudflareWorker'
        ),
        resolveDir: repoRoot,
        sourcefile: 'kinloom-self-hosted-release-entry.mjs',
        loader: 'js',
      },
      outfile: workerBundlePath,
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      mainFields: ['module', 'main'],
      conditions: ['worker', 'browser', 'import'],
      target: 'es2022',
      treeShaking: true,
      minifySyntax: true,
      minifyWhitespace: true,
      external: ['cloudflare:*', 'node:*'],
      logLevel: 'silent',
    }),
    esbuildBuild({
      stdin: {
        contents: buildSelfHostedReleaseEntrySource(
          './packages/worker/dist/selfHostedDynamicOgEntry.js',
          'createSelfHostedDynamicOgCloudflareWorker'
        ),
        resolveDir: repoRoot,
        sourcefile: 'kinloom-self-hosted-dynamic-og-release-entry.mjs',
        loader: 'js',
      },
      outfile: dynamicOgWorkerBundlePath,
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      mainFields: ['module', 'main'],
      conditions: ['worker', 'browser', 'import'],
      target: 'es2022',
      treeShaking: true,
      minifySyntax: true,
      minifyWhitespace: true,
      external: ['cloudflare:*', 'node:*'],
      plugins: [
        {
          name: 'cloudflare-compiled-wasm',
          setup(build) {
            build.onResolve({ filter: /\.wasm$/ }, () => ({
              path: `./${dynamicOgWasmModuleName}`,
              external: true,
            }));
          },
        },
      ],
      logLevel: 'silent',
    }),
    buildLiveServerSpaAssets({ repoRoot, version, spaDistDir }),
  ]);

  const workerBundleBuf = readFileSync(workerBundlePath);
  const workerBundleSource = workerBundleBuf.toString('utf8');
  assertSelfContainedWorkerBundle(workerBundleSource);
  const workerBundleSha256 = sha256Hex(workerBundleBuf);

  const resvgWasmBuf = readFileSync(resvgWasmSourcePath);
  writeFileSync(dynamicOgWasmPath, resvgWasmBuf);
  const dynamicOgWasmSha256 = sha256Hex(resvgWasmBuf);

  const dynamicOgBundleBuf = readFileSync(dynamicOgWorkerBundlePath);
  const dynamicOgBundleSource = dynamicOgBundleBuf.toString('utf8');
  assertSelfContainedWorkerBundle(dynamicOgBundleSource, {
    allowedRelativeImports: [`./${dynamicOgWasmModuleName}`],
  });
  if (!/['"]\.\/resvg\.wasm['"]/.test(dynamicOgBundleSource)) {
    throw new Error('Dynamic-OG Worker bundle is missing the static "./resvg.wasm" module import.');
  }
  const dynamicOgWorkerBundleSha256 = sha256Hex(dynamicOgBundleBuf);

  const spaAssetsFilename = `kinloom-spa-assets-${tag}.json`;
  const spaAssetsPath = join(outDir, spaAssetsFilename);
  const spaAssetsPayload = `${JSON.stringify(
    {
      schema_version: 1,
      version,
      tag,
      files: spaFiles,
    },
    null,
    2
  )}\n`;
  writeFileSync(spaAssetsPath, spaAssetsPayload, 'utf8');
  const spaAssetsSha256 = sha256Hex(spaAssetsPayload);

  const migrationFiles = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const migrations = migrationFiles.map((name) => {
    const sql = readFileSync(join(migrationsDir, name), 'utf8');
    return {
      name,
      sha256: sha256Hex(sql),
      sql,
    };
  });

  const migrationsFilename = `kinloom-migrations-${tag}.json`;
  const migrationsPath = join(outDir, migrationsFilename);
  const migrationsPayload = `${JSON.stringify({ version, tag, migrations }, null, 2)}\n`;
  writeFileSync(migrationsPath, migrationsPayload, 'utf8');
  const migrationsSha256 = sha256Hex(migrationsPayload);

  const manifestFilename = `kinloom-release-manifest-${tag}.json`;
  const manifestPath = join(outDir, manifestFilename);
  const manifestPayload = `${JSON.stringify(
    {
      schema_version: 1,
      version,
      tag,
      worker_bundle: {
        filename: workerBundleFilename,
        sha256: workerBundleSha256,
      },
      worker_variants: {
        standard: {
          filename: workerBundleFilename,
          sha256: workerBundleSha256,
        },
        'dynamic-og': {
          filename: dynamicOgWorkerBundleFilename,
          sha256: dynamicOgWorkerBundleSha256,
          wasm_module: {
            module_name: dynamicOgWasmModuleName,
            filename: dynamicOgWasmFilename,
            sha256: dynamicOgWasmSha256,
          },
        },
      },
      spa_assets_bundle: {
        filename: spaAssetsFilename,
        sha256: spaAssetsSha256,
        file_count: spaFiles.length,
      },
      migrations_manifest: {
        filename: migrationsFilename,
        sha256: migrationsSha256,
        names: migrationFiles,
      },
    },
    null,
    2
  )}\n`;
  writeFileSync(manifestPath, manifestPayload, 'utf8');
  const manifestSha256 = sha256Hex(manifestPayload);

  const knownDigests = new Map([
    [workerBundleFilename, workerBundleSha256],
    [dynamicOgWorkerBundleFilename, dynamicOgWorkerBundleSha256],
    [dynamicOgWasmFilename, dynamicOgWasmSha256],
    [spaAssetsFilename, spaAssetsSha256],
    [migrationsFilename, migrationsSha256],
    [manifestFilename, manifestSha256],
  ]);

  const checksumTargets = readdirSync(outDir)
    .filter((name) => name !== 'SHA256SUMS.txt' && !name.endsWith('.intoto.jsonl'))
    .sort((a, b) => a.localeCompare(b));

  const checksumLines = checksumTargets.map((name) => {
    const digest = knownDigests.get(name) ?? sha256Hex(readFileSync(join(outDir, name)));
    return `${digest}  ${name}`;
  });
  const checksumsPath = join(outDir, 'SHA256SUMS.txt');
  writeFileSync(checksumsPath, `${checksumLines.join('\n')}\n`, 'utf8');

  return {
    tag,
    version,
    workerBundlePath,
    workerBundleSha256,
    dynamicOgWorkerBundlePath,
    dynamicOgWorkerBundleSha256,
    dynamicOgWasmPath,
    dynamicOgWasmSha256,
    spaAssetsPath,
    spaAssetsSha256,
    spaAssetCount: spaFiles.length,
    migrationsPath,
    migrationsSha256,
    manifestPath,
    checksumsPath,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const result = await packageWorkerRelease(args);
  console.log(
    JSON.stringify(
      {
        tag: result.tag,
        worker_bundle: result.workerBundlePath,
        worker_bundle_sha256: result.workerBundleSha256,
        dynamic_og_worker_bundle: result.dynamicOgWorkerBundlePath,
        dynamic_og_worker_bundle_sha256: result.dynamicOgWorkerBundleSha256,
        dynamic_og_wasm: result.dynamicOgWasmPath,
        dynamic_og_wasm_sha256: result.dynamicOgWasmSha256,
        spa_assets_bundle: result.spaAssetsPath,
        spa_assets_sha256: result.spaAssetsSha256,
        spa_asset_count: result.spaAssetCount,
        migrations_manifest: result.migrationsPath,
        release_manifest: result.manifestPath,
        checksums: result.checksumsPath,
      },
      null,
      2
    )
  );
}
