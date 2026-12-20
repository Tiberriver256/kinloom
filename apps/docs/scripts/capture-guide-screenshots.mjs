#!/usr/bin/env node
/**
 * Deterministic Playwright screenshot capture harness for the Kinloom End-User Guide.
 * Serves the built public-domain Abraham Lincoln demo (`examples/demo/dist`) locally on 127.0.0.1
 * at 1280x800 @ 2x DPR in light archival theme, supporting both static reader pages and
 * mocked signed-in Editor / Admin sessions with strictly synthetic fixtures.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseKinloomConfigYaml } from '@kinloom/core';
import { chromium } from '@playwright/test';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(THIS_DIR, '..');
const REPO_ROOT = path.resolve(DOCS_DIR, '..', '..');
const DEMO_DIR = path.join(REPO_ROOT, 'examples', 'demo');
const DEMO_DIST_DIR = path.join(DEMO_DIR, 'dist');
const IMAGES_OUT_DIR = path.join(DOCS_DIR, 'public', 'images');

const STATIC_CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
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

/**
 * Strictly synthetic public-domain fixtures for mocked Editor / Admin screenshots.
 */
const SYNTHETIC_ADMIN_USERS = [
  {
    email: 'steward@example.org',
    display_name: 'Sidney Jones',
    role: 'admin',
    added_by: 'system',
    added_at: '2026-01-10T15:00:00Z',
    last_login_at: '2026-03-14T18:20:00Z',
  },
  {
    email: 'alex@example.com',
    display_name: 'Alex Garcia',
    role: 'editor',
    added_by: 'steward@example.org',
    added_at: '2026-01-18T11:30:00Z',
    last_login_at: '2026-03-12T09:45:00Z',
  },
  {
    email: 'wei@example.com',
    display_name: 'Zhang Wei',
    role: 'viewer',
    added_by: 'steward@example.org',
    added_at: '2026-02-04T16:10:00Z',
    last_login_at: '2026-03-11T14:05:00Z',
  },
];

const SYNTHETIC_ADMIN_INVITES = [
  {
    token: 'demo-family-pass-2026',
    label: 'Spring Reunion Guest Pass',
    created_by: 'steward@example.org',
    created_at: '2026-02-20T12:00:00Z',
    expires_at: '2026-04-20T12:00:00Z',
    revoked_at: null,
    uses: 4,
    last_used_at: '2026-03-10T20:15:00Z',
  },
];

const SYNTHETIC_AGENT_TOKENS = [
  {
    token_id: 'tok_demo_backup_01',
    label: 'Monthly Offline Archive Backup',
    scope: 'read_backup',
    created_by: 'steward@example.org',
    created_at: '2026-01-25T08:00:00Z',
    revoked_at: null,
    last_used_at: '2026-03-01T08:05:00Z',
  },
];

export const SCREENSHOT_MANIFEST = [
  {
    id: 'family-tree',
    filename: 'family-tree.png',
    mode: 'static',
    route: '/tree',
    waitForSelector: '[aria-label="Family tree view controls"]',
    prepare: async (page) => {
      const chartBtn = page.getByRole('button', { name: 'Chart', exact: true });
      if (await chartBtn.isVisible()) {
        await chartBtn.click();
      }
      await page.waitForTimeout(350);
    },
  },
  {
    id: 'admin-members-and-roles',
    filename: 'admin-members-and-roles.png',
    mode: 'admin',
    route: '/admin',
    waitForSelector: '#admin-members-heading',
    prepare: async (page) => {
      await page.waitForSelector('table', { state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(250);
    },
  },
];

function stripExternalFonts(html) {
  return html.replace(
    /<link\b[^>]*href=["']https?:\/\/fonts\.(?:googleapis|gstatic)\.com[^"']*["'][^>]*>\s*/gi,
    ''
  );
}

function injectHttpBackendMeta(rawHtml) {
  const clean = stripExternalFonts(rawHtml);
  if (/name\s*=\s*["']kinloom-backend["']/i.test(clean)) {
    return clean;
  }
  const metaTag = '<meta name="kinloom-backend" content="http" />';
  if (/<\/head>/i.test(clean)) {
    return clean.replace(/<\/head>/i, `  ${metaTag}\n</head>`);
  }
  return `${metaTag}\n${clean}`;
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function resolveSafeFile(rootDir, pathname) {
  const normalizedRoot = path.resolve(rootDir);
  const candidate = path.resolve(normalizedRoot, pathname.replace(/^\/+/, ''));
  if (candidate === normalizedRoot || !candidate.startsWith(`${normalizedRoot}${path.sep}`)) {
    return null;
  }
  return candidate;
}

function buildAuthPayload(mode) {
  if (mode === 'admin') {
    return {
      session: {
        authenticated: true,
        principal_kind: 'user',
        email: 'steward@example.org',
        displayName: 'Sidney Jones',
        role: 'admin',
      },
      capabilities: {
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: true,
        canReadArchive: true,
        hasReadings: true,
        hasMediaChecklist: true,
      },
      authProviders: { google: true, magicLink: true },
    };
  }
  if (mode === 'editor') {
    return {
      session: {
        authenticated: true,
        principal_kind: 'user',
        email: 'alex@example.com',
        displayName: 'Alex Garcia',
        role: 'editor',
      },
      capabilities: {
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: false,
        canReadArchive: true,
        hasReadings: true,
        hasMediaChecklist: true,
      },
      authProviders: { google: true, magicLink: true },
    };
  }
  return null;
}

async function startDemoCaptureServer(mode) {
  const indexHtmlPath = path.join(DEMO_DIST_DIR, 'index.html');
  const archiveJsonPath = path.join(DEMO_DIST_DIR, 'data', 'archive.json');
  const configYamlPath = path.join(DEMO_DIR, 'data', 'kinloom.config.yaml');
  const rawIndexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
  const archiveBundle = JSON.parse(fs.readFileSync(archiveJsonPath, 'utf8'));
  const siteConfig = parseKinloomConfigYaml(fs.readFileSync(configYamlPath, 'utf8'));
  const htmlToServe =
    mode === 'static' ? stripExternalFonts(rawIndexHtml) : injectHttpBackendMeta(rawIndexHtml);
  const authPayload = buildAuthPayload(mode);

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (mode !== 'static' && pathname.startsWith('/api/')) {
      if (pathname === '/api/bootstrap' || pathname === '/api/site-config') {
        sendJson(res, 200, {
          siteConfig,
          authenticated: true,
          enabledServerPlugins: [],
          ...authPayload,
          pronunciations: archiveBundle.pronunciations ?? {},
        });
        return;
      }
      if (pathname === '/api/auth/me') {
        sendJson(res, 200, authPayload);
        return;
      }
      if (pathname === '/api/bundle') {
        sendJson(res, 200, archiveBundle);
        return;
      }
      if (pathname === '/api/admin/users') {
        sendJson(res, 200, { users: SYNTHETIC_ADMIN_USERS });
        return;
      }
      if (pathname === '/api/admin/invites') {
        sendJson(res, 200, { invites: SYNTHETIC_ADMIN_INVITES });
        return;
      }
      if (pathname === '/api/admin/agent-tokens') {
        sendJson(res, 200, { tokens: SYNTHETIC_AGENT_TOKENS });
        return;
      }
      if (pathname === '/api/admin/plugin-settings') {
        sendJson(res, 200, { plugins: [] });
        return;
      }
      if (pathname === '/api/admin/updates') {
        sendJson(res, 200, {
          current_version: '0.167.0',
          latest_version: '0.167.0',
          update_available: false,
          last_checked_at: '2026-03-14T18:00:00Z',
          policy: { auto_update: false, auto_backup: true, channel: 'stable' },
          checkpoints: [],
          releases: [],
        });
        return;
      }
      if (pathname === '/api/discussions/research-requests/counts') {
        sendJson(res, 200, { counts: { all: 0, open: 0, in_progress: 0, answered: 0 } });
        return;
      }
      if (pathname === '/api/onboarding/state') {
        sendJson(res, 200, { state: null });
        return;
      }
      if (pathname === '/api/observability/config') {
        sendJson(res, 200, { enabled: false, public_badges_enabled: false, record_spa_beacons: false });
        return;
      }
      sendJson(res, 200, {});
      return;
    }

    const staticCandidate = pathname !== '/' ? resolveSafeFile(DEMO_DIST_DIR, pathname) : null;
    if (staticCandidate && fs.existsSync(staticCandidate) && fs.statSync(staticCandidate).isFile()) {
      const ext = path.extname(staticCandidate).toLowerCase();
      res.writeHead(200, {
        'content-type': STATIC_CONTENT_TYPES[ext] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(fs.readFileSync(staticCandidate));
      return;
    }

    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(htmlToServe);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function ensureDemoBuilt() {
  if (fs.existsSync(path.join(DEMO_DIST_DIR, 'index.html'))) {
    return;
  }
  console.log('Building @kinloom/demo before capturing screenshots...');
  const res = spawnSync('npm', ['run', 'build', '--workspace=@kinloom/demo'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    throw new Error(`@kinloom/demo build failed with status ${res.status}`);
  }
}

async function captureAll({ onlyIds = null } = {}) {
  ensureDemoBuilt();
  fs.mkdirSync(IMAGES_OUT_DIR, { recursive: true });

  const entries = onlyIds ? SCREENSHOT_MANIFEST.filter((item) => onlyIds.has(item.id)) : SCREENSHOT_MANIFEST;

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage'],
  });

  try {
    for (const entry of entries) {
      const server = await startDemoCaptureServer(entry.mode);
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        colorScheme: 'light',
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();

      await page.addInitScript(() => {
        window.localStorage.setItem('kinloom:theme', 'light');
        window.localStorage.setItem('kinloom_theme', 'light');
        document.documentElement.setAttribute('data-theme', 'light');
      });

      await page.route('**/*', async (route) => {
        const url = route.request().url();
        if (url.startsWith(server.origin) || url.startsWith('data:') || url.startsWith('blob:')) {
          await route.continue();
          return;
        }
        await route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
      });

      try {
        await page.goto(`${server.origin}${entry.route}`, {
          waitUntil: 'domcontentloaded',
          timeout: 20_000,
        });
        await page.evaluate(() => {
          document.documentElement.setAttribute('data-theme', 'light');
        });
        await page.waitForSelector(entry.waitForSelector, { state: 'visible', timeout: 15_000 });
        if (entry.prepare) {
          await entry.prepare(page);
        }
        await page.evaluate(async () => {
          if (document.fonts?.ready) {
            await document.fonts.ready;
          }
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        });

        const outPath = path.join(IMAGES_OUT_DIR, entry.filename);
        await page.screenshot({
          path: outPath,
          type: 'png',
          animations: 'disabled',
          fullPage: false,
        });
        const stat = fs.statSync(outPath);
        console.log(`Captured ${entry.filename} (${(stat.size / 1024).toFixed(1)} KiB) from ${entry.route}`);
      } finally {
        await context.close();
        await server.close();
      }
    }
  } finally {
    await browser.close();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const args = process.argv.slice(2);
  const onlyArg = args.find((a) => a.startsWith('--only='));
  const onlyIds = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',').filter(Boolean)) : null;
  captureAll({ onlyIds }).catch((err) => {
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    process.exit(1);
  });
}
