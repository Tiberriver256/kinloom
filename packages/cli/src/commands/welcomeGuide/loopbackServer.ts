import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  type ArchiveBundle,
  collectLivingNames,
  compileArchive,
  type KinloomSiteConfig,
  type Person,
  parseKinloomConfig,
  parseKinloomConfigYaml,
  resolveEffectiveLiving,
} from '@kinloom/core';
import { loadLocalArchiveRepoSync } from '../dataFiles.js';
import type { WelcomeGuideAuthState } from './types.js';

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
  '.pdf': 'application/pdf',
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
  readonly publicBundle: ArchiveBundle;
  readonly featuredPerson: Person;
  readonly livingNames: readonly string[];
  readonly allowedMediaPaths: ReadonlySet<string>;
  readonly mediaSearchDirs: readonly string[];
}

export interface WelcomeGuideLoopbackServer {
  readonly origin: string;
  readonly port: number;
  readonly archive: PreparedWelcomeArchive;
  setAuthState(state: WelcomeGuideAuthState): void;
  getAuthState(): WelcomeGuideAuthState;
  getMagicLinkRequestCount(): number;
  close(): Promise<void>;
}

function buildSyntheticFallbackArchive(): PreparedWelcomeArchive {
  const siteConfig = parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder Family',
      gedcomSourceName: 'ALDER_SYNTHETIC_DEMO',
      description: 'Synthetic public-domain sample archive for welcome guide verification.',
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

  const { bundle } = compileArchive({
    siteConfig,
    mode: 'public',
    referenceYear: 2026,
    people: [
      {
        id: 'p_arthur_alder',
        slug: 'arthur-alder',
        full_name: 'Arthur Alder',
        given_name: 'Arthur',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        birth_edtf: '1872-04-14',
        death_edtf: '1948-11-02',
        is_living: false,
        branch: 'alder',
        lineage_group: 'ancestor',
        portrait_url: null,
      },
      {
        id: 'p_clara_alder',
        slug: 'clara-alder',
        full_name: 'Clara Alder',
        given_name: 'Clara',
        surname: 'Alder',
        alt_names: [],
        sex: 'F',
        birth_edtf: '1899-06-20',
        death_edtf: '1976-03-11',
        is_living: false,
        branch: 'alder',
        lineage_group: 'pivot_ancestor',
        portrait_url: null,
      },
    ],
    places: [
      {
        id: 'pl_springfield',
        slug: 'springfield-ohio',
        name: 'Springfield',
        full_name: 'Springfield, Ohio',
        place_type: 'town',
        parent_id: null,
        lat: 39.9242,
        lng: -83.8088,
      },
    ],
    events: [
      {
        id: 'ev_clara_birth',
        title: 'Birth of Clara Alder',
        scope: 'personal',
        event_kind: 'residence_anchor',
        category: 'life_milestone',
        edtf_date: '1899-06-20',
        place_id: 'pl_springfield',
        summary: 'Born in Springfield, Ohio.',
        participants: [{ person_id: 'p_clara_alder', role: 'principal' }],
        sources: [],
      },
    ],
    kinship: [
      {
        from: 'p_arthur_alder',
        to: 'p_clara_alder',
        relation: 'parent',
      },
      {
        from: 'p_clara_alder',
        to: 'p_arthur_alder',
        relation: 'child',
      },
    ],
    sources: [],
    media: [],
    narratives: [
      {
        id: 'n_clara_bio',
        slug: 'clara-alder-early-years',
        subject_person_id: 'p_clara_alder',
        title: 'Early Years in Springfield',
        body_md:
          'Clara Alder grew up in Springfield, Ohio, where she kept family letters and photographs across three generations.',
        kind: 'biography',
        person_ids: ['p_clara_alder'],
        place_ids: ['pl_springfield'],
        event_ids: ['ev_clara_birth'],
        source_ids: [],
      },
    ],
  });

  const featuredPerson = pickFeaturedDeceasedPerson(bundle);
  return {
    siteConfig,
    publicBundle: bundle,
    featuredPerson,
    livingNames: [],
    allowedMediaPaths: new Set<string>(),
    mediaSearchDirs: [],
  };
}

/**
 * Picks the strongest deceased example ancestor for Step 4 screenshots:
 * prefers a deceased direct-line ancestor with both a narrative and a portrait,
 * then any deceased ancestor with a narrative, then the first deceased person.
 */
export function pickFeaturedDeceasedPerson(bundle: ArchiveBundle): Person {
  const deceased = bundle.people.filter((person) => !person.is_living && person.full_name !== 'Living');
  if (deceased.length === 0) {
    throw new Error('Archive bundle contains no deceased people to showcase in the Family Welcome Guide.');
  }

  const narrativeIds = new Set<string>();
  for (const narrative of bundle.narratives ?? []) {
    if (narrative.subject_person_id) {
      narrativeIds.add(narrative.subject_person_id);
    }
    for (const pid of narrative.person_ids ?? []) {
      narrativeIds.add(pid);
    }
  }

  const portraitPersonIds = new Set<string>();
  for (const media of bundle.media ?? []) {
    if (media.kind === 'portrait') {
      for (const pid of media.person_ids ?? []) {
        portraitPersonIds.add(pid);
      }
    }
  }

  const scorePerson = (person: Person): number => {
    let score = 0;
    if (person.lineage_group === 'pivot_ancestor') {
      score += 40;
    } else if (person.lineage_group === 'ancestor') {
      score += 20;
    }
    if (narrativeIds.has(person.id)) {
      score += 15;
    }
    if (person.portrait_url || portraitPersonIds.has(person.id)) {
      score += 10;
    }
    return score;
  };

  const [firstDeceased, ...restDeceased] = deceased;
  if (!firstDeceased) {
    throw new Error('Archive bundle contains no deceased people to showcase in the Family Welcome Guide.');
  }
  let best = firstDeceased;
  let bestScore = scorePerson(best);
  for (const candidate of restDeceased) {
    const score = scorePerson(candidate);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

function collectAllowedPublicMediaPaths(bundle: ArchiveBundle): Set<string> {
  const allowed = new Set<string>();
  const addPath = (raw: string | null | undefined): void => {
    if (!raw) {
      return;
    }
    const normalized = raw.trim().replace(/^\/+/, '');
    if (normalized.length > 0) {
      allowed.add(normalized);
      if (normalized.startsWith('media/')) {
        allowed.add(normalized.slice('media/'.length));
      } else {
        allowed.add(`media/${normalized}`);
      }
    }
  };
  for (const media of bundle.media ?? []) {
    addPath(media.file);
    addPath(media.thumb_file);
  }
  for (const person of bundle.people) {
    if (!person.is_living) {
      addPath(person.portrait_url);
    }
  }
  for (const place of bundle.places) {
    addPath(place.photo_url);
  }
  for (const event of bundle.events) {
    addPath(event.photo_url);
  }
  return allowed;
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
 * Loads a local archive repository and compiles it strictly in PUBLIC (deceased-only) mode.
 * Also extracts raw living-person names so the final HTML and PDF can be verified to contain 0 leaks.
 */
export function preparePublicWelcomeArchive(repoDir: string): PreparedWelcomeArchive {
  const dataDir = path.join(repoDir, 'data');
  const hasPeopleYaml = fs.existsSync(path.join(dataDir, 'people.yaml'));
  if (!hasPeopleYaml) {
    const fallback = buildSyntheticFallbackArchive();
    const maybeConfig = readOptionalConfig(repoDir);
    return maybeConfig ? { ...fallback, siteConfig: maybeConfig } : fallback;
  }

  const loaded = loadLocalArchiveRepoSync(repoDir, {
    requireConfig: false,
    requirePeopleFile: true,
    includeEnrichments: false,
  });
  const siteConfig =
    loaded.siteConfig ?? readOptionalConfig(repoDir) ?? buildSyntheticFallbackArchive().siteConfig;
  const referenceYear = siteConfig.privacy?.referenceYear ?? 2026;
  const livingCutoffYears = siteConfig.privacy?.livingCutoffYears ?? 101;

  const livingPeople = loaded.people.map((person) => ({
    ...person,
    is_living: resolveEffectiveLiving(person, { referenceYear, livingCutoffYears }),
  }));
  const livingNames = collectLivingNames(livingPeople, { excludeDeceasedNamesakes: true });

  const { bundle } = compileArchive({
    siteConfig,
    mode: 'public',
    referenceYear,
    people: loaded.people,
    events: loaded.events,
    places: loaded.places,
    kinship: loaded.kinship,
    sources: loaded.sources,
    media: loaded.media,
    narratives: loaded.narratives,
  });

  const featuredPerson = pickFeaturedDeceasedPerson(bundle);
  const allowedMediaPaths = collectAllowedPublicMediaPaths(bundle);
  const mediaSearchDirs = [
    path.join(repoDir, 'media'),
    path.join(repoDir, 'public', 'media'),
    path.join(repoDir, 'dist', 'media'),
  ].filter((dir) => fs.existsSync(dir));

  return {
    siteConfig,
    publicBundle: bundle,
    featuredPerson,
    livingNames,
    allowedMediaPaths,
    mediaSearchDirs,
  };
}

/**
 * Injects HTTP backend and plugin meta flags when serving a static-default SPA shell
 * so live invite-gate, magic-link, and prebuilt-books flows render cleanly against loopback.
 */
export function patchSpaIndexHtmlForLoopback(rawHtml: string): string {
  const withoutExternalFonts = rawHtml.replace(
    /<link\b[^>]*href=["']https?:\/\/fonts\.(?:googleapis|gstatic)\.com[^"']*["'][^>]*>\s*/gi,
    ''
  );
  const metaTags: string[] = [];
  if (!/name\s*=\s*["']kinloom-backend["']/i.test(withoutExternalFonts)) {
    metaTags.push('<meta name="kinloom-backend" content="http" />');
  }
  if (!/name\s*=\s*["']kinloom-all-plugins["']/i.test(withoutExternalFonts)) {
    metaTags.push('<meta name="kinloom-all-plugins" content="true" />');
  }
  if (metaTags.length === 0) {
    return withoutExternalFonts;
  }
  const block = metaTags.join('\n  ');
  if (/<\/head>/i.test(withoutExternalFonts)) {
    return withoutExternalFonts.replace(/<\/head>/i, `  ${block}\n</head>`);
  }
  return `${block}\n${withoutExternalFonts}`;
}

function buildAuthPayload(state: WelcomeGuideAuthState) {
  if (state === 'invite-gate') {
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
  return {
    session: {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'relative@example.com',
      displayName: 'Family Reader',
      role: 'viewer' as const,
    },
    capabilities: {
      canEdit: false,
      canUploadMedia: false,
      hasRevisionHistory: true,
      hasTalk: true,
      canManageSite: false,
      canReadArchive: true,
      hasReadings: false,
      hasMediaChecklist: false,
    },
    authProviders: {
      google: true,
      magicLink: true,
    },
  };
}

function buildCompletedOnboardingPayload() {
  return {
    state: {
      version: 1,
      welcome_modal_seen: true,
      checklist_dismissed: true,
      completed_step_ids: ['open_person', 'open_tree', 'use_search'],
      skipped_step_ids: [],
      completed_chapter_ids: [],
    },
    is_first_login: false,
    should_auto_open_tutorial_modal: false,
  };
}

function buildMockPrebuiltBooksPayload(archive: PreparedWelcomeArchive) {
  const familyTitle = archive.siteConfig.site.title;
  const deceasedCount = archive.publicBundle.people.filter(
    (p) => !p.is_living && p.full_name !== 'Living'
  ).length;
  const publishedAt = '2026-01-15T12:00:00Z';
  const contentHash = 'sha256:welcome-guide-demo-edition';

  return {
    currentContentHash: contentHash,
    publishedContentHash: contentHash,
    isUpToDate: true,
    lastBuildAt: publishedAt,
    lastBuildStatus: 'succeeded',
    manifest: {
      contentHash,
      engineVersion: '1.0.0',
      irSchemaVersion: '1.0.0',
      edition: 'public',
      publishedAt,
      publishedBy: 'Archive Steward',
      backendKind: 'static',
      totalPeople: deceasedCount,
      totalVolumes: 1,
      artifacts: [
        {
          artifactId: 'portrait-v1-interior',
          format: 'portrait-pdf',
          kind: 'interior',
          volumeNumber: 1,
          totalVolumes: 1,
          volumeTitle: `${familyTitle} — Volume I`,
          filename: 'family-book-portrait-interior.pdf',
          contentType: 'application/pdf',
          byteLength: 4_820_000,
          pageCount: 128,
          chapterSummaries: [
            { title: 'Lineage Overview & Family Trees', startPage: 1 },
            { title: 'Biographies & Family Stories', startPage: 19 },
            { title: 'Gazetteer, Sources & Name Index', startPage: 102 },
          ],
          sha256: '0000000000000000000000000000000000000000000000000000000000000001',
          r2Key: 'books/portrait-v1-interior.pdf',
        },
        {
          artifactId: 'portrait-v1-cover',
          format: 'portrait-pdf',
          kind: 'cover',
          volumeNumber: 1,
          totalVolumes: 1,
          volumeTitle: `${familyTitle} — Volume I`,
          filename: 'family-book-portrait-cover.pdf',
          contentType: 'application/pdf',
          byteLength: 1_120_000,
          sha256: '0000000000000000000000000000000000000000000000000000000000000002',
          r2Key: 'books/portrait-v1-cover.pdf',
        },
        {
          artifactId: 'epub-v1',
          format: 'epub',
          kind: 'epub',
          volumeNumber: 1,
          totalVolumes: 1,
          volumeTitle: familyTitle,
          filename: 'family-book.epub',
          contentType: 'application/epub+zip',
          byteLength: 2_340_000,
          sha256: '0000000000000000000000000000000000000000000000000000000000000003',
          r2Key: 'books/family-book.epub',
        },
      ],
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
  readonly initialAuthState?: WelcomeGuideAuthState | undefined;
}

/**
 * Starts a local-only (127.0.0.1) HTTP server serving the built Kinloom SPA and mock API
 * endpoints backed strictly by the PUBLIC (deceased-only) compiled archive bundle.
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
  const prebuiltBooksPayload = buildMockPrebuiltBooksPayload(options.archive);
  const onboardingPayload = buildCompletedOnboardingPayload();

  let authState: WelcomeGuideAuthState = options.initialAuthState ?? 'invite-gate';
  let magicLinkRequestCount = 0;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);
    const method = (req.method ?? 'GET').toUpperCase();

    if (pathname === '/api/bootstrap' || pathname === '/api/site-config') {
      const auth = buildAuthPayload(authState);
      sendJson(res, 200, {
        siteConfig: options.archive.siteConfig,
        authenticated: auth.session.authenticated,
        enabledServerPlugins: ['kinloom-book-publishing'],
        ...auth,
        pronunciations: options.archive.siteConfig.pronunciations ?? {},
        onboarding: onboardingPayload,
      });
      return;
    }

    if (pathname === '/api/auth/me') {
      sendJson(res, 200, buildAuthPayload(authState));
      return;
    }

    if (pathname === '/api/auth/me/onboarding') {
      sendJson(res, 200, onboardingPayload);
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

    if (pathname === '/api/bundle') {
      if (authState === 'invite-gate') {
        sendJson(res, 401, {
          error: {
            code: 'AUTH_REQUIRED',
            message: 'Sign in or open an invitation link to read this archive.',
          },
        });
        return;
      }
      sendJson(res, 200, options.archive.publicBundle);
      return;
    }

    if (pathname === '/api/pronunciations') {
      sendJson(res, 200, { pronunciations: options.archive.siteConfig.pronunciations ?? {} });
      return;
    }

    if (pathname === '/api/plugins/book-publishing/prebuilt') {
      sendJson(res, 200, prebuiltBooksPayload);
      return;
    }

    if (pathname.startsWith('/api/plugins/book-publishing/prebuilt/download/')) {
      res.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'no-store' });
      res.end(Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8'));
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

    if (pathname === '/api/observability/page-visits') {
      sendJson(res, 200, {
        kind: reqUrl.searchParams.get('kind') ?? 'person',
        slug: reqUrl.searchParams.get('slug') ?? '',
        views: 0,
      });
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

    if (pathname.startsWith('/api/plugins/recipes/by-person/')) {
      const personId = decodeURIComponent(pathname.slice('/api/plugins/recipes/by-person/'.length)) || 'p';
      sendJson(res, 200, {
        person_id: personId,
        recipes: [],
        total: 0,
        permissions: { can_star: false },
      });
      return;
    }

    if (pathname === '/api/plugins/recipes') {
      sendJson(res, 200, {
        recipes: [],
        total: 0,
        permissions: { can_create: false, can_star: false },
      });
      return;
    }

    if (pathname.startsWith('/api/plugins/observability-stats/')) {
      if (method === 'POST') {
        req.resume();
        sendJson(res, 200, { recorded: true });
        return;
      }
      sendJson(res, 200, { enabled: false });
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `Unhandled API route ${pathname}` } });
      return;
    }

    // Serve only deceased-public media paths so living-person media can never be exposed.
    if (pathname.startsWith('/media/')) {
      const relMedia = pathname.replace(/^\/+/, '');
      const relWithoutPrefix = relMedia.slice('media/'.length);
      if (
        options.archive.allowedMediaPaths.has(relMedia) ||
        options.archive.allowedMediaPaths.has(relWithoutPrefix)
      ) {
        for (const mediaDir of options.archive.mediaSearchDirs) {
          const candidate = resolveSafeFileInsideRoot(mediaDir, relWithoutPrefix);
          if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            serveStaticFile(res, candidate);
            return;
          }
        }
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    if (pathname === '/data/archive.json') {
      sendJson(res, 200, options.archive.publicBundle);
      return;
    }

    const staticCandidate = pathname !== '/' ? resolveSafeFileInsideRoot(distDir, pathname) : null;
    if (staticCandidate && fs.existsSync(staticCandidate) && fs.statSync(staticCandidate).isFile()) {
      serveStaticFile(res, staticCandidate);
      return;
    }

    // SPA client-side route fallback.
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
    setAuthState(state: WelcomeGuideAuthState): void {
      authState = state;
    },
    getAuthState(): WelcomeGuideAuthState {
      return authState;
    },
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
