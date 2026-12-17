import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  collectLivingNames,
  type KinloomSiteConfig,
  parseKinloomConfig,
  parseKinloomConfigYaml,
  resolveEffectiveLiving,
} from '@kinloom/core';
import { buildMagicLinkConfirmationHtml } from '@kinloom/server';
import { loadLocalArchiveRepoSync } from '../dataFiles.js';

const STATIC_CONTENT_TYPES: Readonly<Record<string, string>> = {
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

export interface PreparedWelcomeArchive {
  readonly siteConfig: KinloomSiteConfig;
  readonly livingNames: readonly string[];
}

export interface WelcomeGuideLoopbackServer {
  readonly origin: string;
  readonly port: number;
  readonly archive: PreparedWelcomeArchive;
  getMagicLinkRequestCount(): number;
  close(): Promise<void>;
}

function buildSyntheticFallbackSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder Family',
      gedcomSourceName: 'ALDER_SYNTHETIC_DEMO',
      description: 'Synthetic public-domain sample archive for account sign-up guide verification.',
      canonicalUrl: 'https://archive.example.com',
    },
    theme: {
      accent: '#7A4612',
    },
    defaultBranchId: 'alder',
    branches: [
      {
        id: 'alder',
        label: 'Alder Line',
        description: 'Synthetic sample lineage.',
        surnames: ['Alder'],
        lineageGroups: ['ancestor', 'pivot_ancestor', 'descendant'],
        supportsDirectMode: true,
      },
    ],
  });
}

function readOptionalConfig(repoDir: string): KinloomSiteConfig | null {
  const candidates = [
    path.join(repoDir, 'kinloom.config.yaml'),
    path.join(repoDir, 'data', 'kinloom.config.yaml'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return parseKinloomConfigYaml(fs.readFileSync(candidate, 'utf8'));
    }
  }
  return null;
}

/**
 * Loads site configuration for the sign-up guide and extracts raw living-person names
 * (when `data/people.yaml` exists) so the final HTML and PDF are verified to contain 0 leaks.
 */
export function preparePublicWelcomeArchive(repoDir: string): PreparedWelcomeArchive {
  const dataDir = path.join(repoDir, 'data');
  const hasPeopleYaml = fs.existsSync(path.join(dataDir, 'people.yaml'));
  if (!hasPeopleYaml) {
    return {
      siteConfig: readOptionalConfig(repoDir) ?? buildSyntheticFallbackSiteConfig(),
      livingNames: [],
    };
  }

  const loaded = loadLocalArchiveRepoSync(repoDir, {
    requireConfig: false,
    requirePeopleFile: true,
    includeEnrichments: false,
  });
  const siteConfig = loaded.siteConfig ?? readOptionalConfig(repoDir) ?? buildSyntheticFallbackSiteConfig();
  const referenceYear = siteConfig.privacy?.referenceYear ?? 2026;
  const livingCutoffYears = siteConfig.privacy?.livingCutoffYears ?? 101;

  const livingPeople = loaded.people.map((person) => ({
    ...person,
    is_living: resolveEffectiveLiving(person, { referenceYear, livingCutoffYears }),
  }));
  const livingNames = collectLivingNames(livingPeople, { excludeDeceasedNamesakes: true });

  return {
    siteConfig,
    livingNames,
  };
}

/**
 * Injects the HTTP backend meta flag when serving a static-default SPA shell and strips
 * external Google Fonts stylesheets so live invite-gate and magic-link flows render offline.
 */
export function patchSpaIndexHtmlForLoopback(rawHtml: string): string {
  const withoutExternalFonts = rawHtml.replace(
    /<link\b[^>]*href=["']https?:\/\/fonts\.(?:googleapis|gstatic)\.com[^"']*["'][^>]*>\s*/gi,
    ''
  );
  if (/name\s*=\s*["']kinloom-backend["']/i.test(withoutExternalFonts)) {
    return withoutExternalFonts;
  }
  const metaTag = '<meta name="kinloom-backend" content="http" />';
  if (/<\/head>/i.test(withoutExternalFonts)) {
    return withoutExternalFonts.replace(/<\/head>/i, `  ${metaTag}\n</head>`);
  }
  return `${metaTag}\n${withoutExternalFonts}`;
}

function buildInviteGateAuthPayload() {
  return {
    session: {
      authenticated: false,
      principal_kind: 'anonymous' as const,
    },
    capabilities: {
      canEdit: false,
      canUploadMedia: false,
      hasRevisionHistory: false,
      hasTalk: false,
      canManageSite: false,
      canReadArchive: false,
      hasReadings: false,
      hasMediaChecklist: false,
    },
    authProviders: {
      google: true,
      magicLink: true,
    },
  };
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function resolveSafeFileInsideRoot(rootDir: string, relativePath: string): string | null {
  const normalizedRoot = path.resolve(rootDir);
  const candidate = path.resolve(normalizedRoot, relativePath.replace(/^\/+/, ''));
  if (candidate === normalizedRoot || !candidate.startsWith(`${normalizedRoot}${path.sep}`)) {
    return null;
  }
  return candidate;
}

function serveStaticFile(res: http.ServerResponse, filePath: string): void {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = STATIC_CONTENT_TYPES[ext] ?? 'application/octet-stream';
  const buf = fs.readFileSync(filePath);
  res.writeHead(200, {
    'content-type': contentType,
    'cache-control': 'no-store',
  });
  res.end(buf);
}

export interface StartLoopbackServerOptions {
  readonly distDir: string;
  readonly archive: PreparedWelcomeArchive;
}

/**
 * Starts a local-only (127.0.0.1) HTTP server serving the built Kinloom SPA in anonymous
 * invite-gate mode plus the real `@kinloom/server` magic-link confirmation page.
 */
export async function startWelcomeGuideLoopbackServer(
  options: StartLoopbackServerOptions
): Promise<WelcomeGuideLoopbackServer> {
  const distDir = path.resolve(options.distDir);
  const indexHtmlPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(
      `Built SPA index.html not found at ${indexHtmlPath}. Build the site dist/ first or pass --dist <dir>.`
    );
  }
  const patchedIndexHtml = patchSpaIndexHtmlForLoopback(fs.readFileSync(indexHtmlPath, 'utf8'));
  const authPayload = buildInviteGateAuthPayload();
  let magicLinkRequestCount = 0;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);
    const method = (req.method ?? 'GET').toUpperCase();

    if (pathname === '/api/bootstrap' || pathname === '/api/site-config') {
      sendJson(res, 200, {
        siteConfig: options.archive.siteConfig,
        authenticated: false,
        enabledServerPlugins: [],
        ...authPayload,
        pronunciations: options.archive.siteConfig.pronunciations ?? {},
      });
      return;
    }

    if (pathname === '/api/auth/me') {
      sendJson(res, 200, authPayload);
      return;
    }

    if (/^\/api\/auth\/invite\/[^/]+\/preview$/.test(pathname)) {
      sendJson(res, 200, {
        status: 'active',
        label: 'Family Welcome Pass',
        expires_at: null,
        destination: null,
      });
      return;
    }

    if (
      method === 'POST' &&
      (pathname === '/api/auth/magic-link/request' || pathname === '/api/auth/magic-link')
    ) {
      magicLinkRequestCount += 1;
      req.resume();
      sendJson(res, 200, { sent: true });
      return;
    }

    if (method === 'GET' && pathname === '/api/auth/magic-link/verify') {
      const rawToken = reqUrl.searchParams.get('token') ?? 'demo-token';
      const nextPath = reqUrl.searchParams.get('next') ?? '/';
      const html = buildMagicLinkConfirmationHtml({
        siteTitle: options.archive.siteConfig.site.title,
        rawToken,
        nextPath,
        magicLinkTtlMinutes: 15,
      });
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (pathname === '/api/bundle') {
      sendJson(res, 401, {
        error: {
          code: 'AUTH_REQUIRED',
          message: 'Sign in or open an invitation link to read this archive.',
        },
      });
      return;
    }

    if (pathname === '/api/observability/config') {
      sendJson(res, 200, {
        enabled: false,
        public_badges_enabled: false,
        record_spa_beacons: false,
      });
      return;
    }

    if (pathname === '/api/observability/page-visits/beacon' && method === 'POST') {
      req.resume();
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return;
    }

    if (pathname === '/api/open-finance/summary') {
      sendJson(res, 200, {
        page_title: 'Archive Support',
        nav_label: 'Support',
        supporter_message: '',
        currency: 'USD',
        visibility: {
          show_support_page: false,
          show_in_nav: false,
          show_in_footer: false,
        },
        platforms: [],
        cost_items: [],
        totals: {
          recurring_monthly_direct_cents: 0,
          recurring_annual_direct_cents: 0,
          monthly_operating_cents: 0,
          annual_operating_cents: 0,
          one_time_cents: 0,
          first_year_total_cents: 0,
          active_item_count: 0,
        },
        funding_goal: null,
        updated_at: '2026-01-15T12:00:00Z',
      });
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `Unhandled API route ${pathname}` } });
      return;
    }

    const staticCandidate = pathname !== '/' ? resolveSafeFileInsideRoot(distDir, pathname) : null;
    if (staticCandidate && fs.existsSync(staticCandidate) && fs.statSync(staticCandidate).isFile()) {
      serveStaticFile(res, staticCandidate);
      return;
    }

    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(patchedIndexHtml);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const port = addr.port;

  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    archive: options.archive,
    getMagicLinkRequestCount(): number {
      return magicLinkRequestCount;
    },
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    },
  };
}
