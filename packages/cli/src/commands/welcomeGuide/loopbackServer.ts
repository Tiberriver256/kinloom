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
  '.m4a': 'audio/mp4',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const FALLBACK_IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif'] as const;
const FALLBACK_IMAGE_SUBDIRS = ['', 'photos', 'scans', 'records'] as const;
const IMAGE_ASSET_EXTENSIONS = new Set(['.gif', '.jpeg', '.jpg', '.png', '.svg', '.webp']);
const AUDIO_ASSET_EXTENSIONS = new Set(['.m4a', '.mp3', '.ogg', '.wav']);

// 1x1 transparent PNG used only when an allowed deceased-public image is R2-only and absent locally.
const TRANSPARENT_PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

// 44-byte minimal silent PCM WAV used only when an allowed deceased-public audio file is R2-only and absent locally.
const SILENT_WAV_BYTES = Buffer.from(
  'UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=',
  'base64'
);

export interface PreparePublicWelcomeArchiveOptions {
  readonly personSlug?: string | undefined;
}

export interface PreparedWelcomeArchive {
  readonly siteConfig: KinloomSiteConfig;
  readonly publicBundle: ArchiveBundle;
  readonly featuredPerson: Person;
  readonly livingNames: readonly string[];
  readonly allowedMediaPaths: ReadonlySet<string>;
  readonly thumbFallbackPaths: ReadonlyMap<string, string>;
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
    thumbFallbackPaths: new Map<string, string>(),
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

function normalizeMediaRelativeKey(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  const normalized = raw.trim().replace(/^\/+/, '');
  if (normalized.startsWith('media/')) {
    return normalized.slice('media/'.length);
  }
  return normalized;
}

function resolveRequestedDeceasedPerson(
  bundle: ArchiveBundle,
  personSlug: string | undefined,
  effectivePeople: readonly Pick<Person, 'slug' | 'is_living'>[]
): Person {
  const trimmedSlug = personSlug?.trim();
  if (!trimmedSlug) {
    return pickFeaturedDeceasedPerson(bundle);
  }
  const lowered = trimmedSlug.toLowerCase();

  const matchingRaw = effectivePeople.find((person) => person.slug.toLowerCase() === lowered);
  if (matchingRaw?.is_living) {
    throw new Error(
      `Cannot showcase living person "${trimmedSlug}" in the Family Welcome Guide. Choose a deceased ancestor instead.`
    );
  }

  const matchingInBundle = bundle.people.find((person) => person.slug.toLowerCase() === lowered);
  if (!matchingInBundle) {
    throw new Error(`Deceased ancestor "${trimmedSlug}" was not found in the archive.`);
  }
  if (matchingInBundle.is_living || matchingInBundle.full_name === 'Living') {
    throw new Error(
      `Cannot showcase living person "${trimmedSlug}" in the Family Welcome Guide. Choose a deceased ancestor instead.`
    );
  }
  return matchingInBundle;
}

function collectAllowedPublicMedia(bundle: ArchiveBundle): {
  readonly allowedMediaPaths: Set<string>;
  readonly thumbFallbackPaths: Map<string, string>;
} {
  const allowed = new Set<string>();
  const thumbFallbacks = new Map<string, string>();
  const addPath = (raw: string | null | undefined): string => {
    if (!raw) {
      return '';
    }
    const normalized = raw.trim().replace(/^\/+/, '');
    if (normalized.length > 0) {
      allowed.add(normalized);
      if (normalized.startsWith('media/')) {
        const withoutPrefix = normalized.slice('media/'.length);
        allowed.add(withoutPrefix);
        return withoutPrefix;
      }
      allowed.add(`media/${normalized}`);
      return normalized;
    }
    return '';
  };
  const registerThumbFallback = (
    thumbRaw: string | null | undefined,
    fullRaw: string | null | undefined
  ): void => {
    const thumbKey = normalizeMediaRelativeKey(thumbRaw);
    const fullKey = normalizeMediaRelativeKey(fullRaw);
    if (thumbKey && fullKey && thumbKey !== fullKey) {
      thumbFallbacks.set(thumbKey, fullKey);
    }
  };
  for (const media of bundle.media ?? []) {
    addPath(media.file);
    addPath(media.thumb_file);
    registerThumbFallback(media.thumb_file, media.file);
  }
  for (const person of bundle.people) {
    if (!person.is_living && person.full_name !== 'Living') {
      addPath(person.portrait_url);
      addPath(person.thumb_url);
      addPath(person.pronunciation?.audio_url);
      registerThumbFallback(person.thumb_url, person.portrait_url);
    }
  }
  for (const place of bundle.places) {
    addPath(place.photo_url);
  }
  for (const event of bundle.events) {
    addPath(event.photo_url);
  }
  return { allowedMediaPaths: allowed, thumbFallbackPaths: thumbFallbacks };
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
export function preparePublicWelcomeArchive(
  repoDir: string,
  options: PreparePublicWelcomeArchiveOptions = {}
): PreparedWelcomeArchive {
  const dataDir = path.join(repoDir, 'data');
  const hasPeopleYaml = fs.existsSync(path.join(dataDir, 'people.yaml'));
  if (!hasPeopleYaml) {
    const fallback = buildSyntheticFallbackArchive();
    const maybeConfig = readOptionalConfig(repoDir);
    const featuredPerson = resolveRequestedDeceasedPerson(
      fallback.publicBundle,
      options.personSlug,
      fallback.publicBundle.people
    );
    return {
      ...fallback,
      ...(maybeConfig ? { siteConfig: maybeConfig } : {}),
      featuredPerson,
    };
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

  const featuredPerson = resolveRequestedDeceasedPerson(bundle, options.personSlug, livingPeople);
  const { allowedMediaPaths, thumbFallbackPaths } = collectAllowedPublicMedia(bundle);
  const mediaSearchDirs = [
    path.join(repoDir, 'media'),
    path.join(repoDir, 'archive-media', 'media'),
    path.join(repoDir, 'archive-media'),
    path.join(repoDir, 'public', 'media'),
    path.join(repoDir, 'dist', 'media'),
    path.join(repoDir, 'audio'),
  ].filter((dir) => fs.existsSync(dir));

  return {
    siteConfig,
    publicBundle: bundle,
    featuredPerson,
    livingNames,
    allowedMediaPaths,
    thumbFallbackPaths,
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

function findLocalMediaFile(mediaSearchDirs: readonly string[], relativePath: string): string | null {
  for (const mediaDir of mediaSearchDirs) {
    const candidate = resolveSafeFileInsideRoot(mediaDir, relativePath);
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function resolveAllowedLocalMediaFile(
  relPathWithPrefix: string,
  archive: PreparedWelcomeArchive
): { readonly allowed: boolean; readonly filePath: string | null } {
  const relWithoutMedia = relPathWithPrefix.startsWith('media/')
    ? relPathWithPrefix.slice('media/'.length)
    : relPathWithPrefix;
  const isAllowed =
    archive.allowedMediaPaths.has(relPathWithPrefix) ||
    archive.allowedMediaPaths.has(relWithoutMedia) ||
    archive.allowedMediaPaths.has(`media/${relWithoutMedia}`);

  if (!isAllowed) {
    return { allowed: false, filePath: null };
  }

  const direct = findLocalMediaFile(archive.mediaSearchDirs, relWithoutMedia);
  if (direct) {
    return { allowed: true, filePath: direct };
  }

  if (relPathWithPrefix.startsWith('audio/')) {
    const audioBasename = relPathWithPrefix.slice('audio/'.length);
    const directAudio = findLocalMediaFile(archive.mediaSearchDirs, audioBasename);
    if (directAudio) {
      return { allowed: true, filePath: directAudio };
    }
  }

  const mappedOriginal = archive.thumbFallbackPaths.get(relWithoutMedia);
  if (mappedOriginal) {
    const fallbackFile = findLocalMediaFile(archive.mediaSearchDirs, mappedOriginal);
    if (fallbackFile) {
      return { allowed: true, filePath: fallbackFile };
    }
  }

  if (relWithoutMedia.endsWith('.thumb.webp')) {
    const withoutThumbSuffix = relWithoutMedia.slice(0, -'.thumb.webp'.length);
    const originalFile = findLocalMediaFile(archive.mediaSearchDirs, withoutThumbSuffix);
    if (originalFile) {
      return { allowed: true, filePath: originalFile };
    }
  }

  if (relWithoutMedia.startsWith('thumbs/')) {
    const ext = path.posix.extname(relWithoutMedia);
    const stem = path.posix.basename(relWithoutMedia, ext);
    if (stem.length > 0) {
      for (const subdir of FALLBACK_IMAGE_SUBDIRS) {
        for (const imgExt of FALLBACK_IMAGE_EXTENSIONS) {
          const candidateRel = subdir ? `${subdir}/${stem}${imgExt}` : `${stem}${imgExt}`;
          const matched = findLocalMediaFile(archive.mediaSearchDirs, candidateRel);
          if (matched) {
            return { allowed: true, filePath: matched };
          }
        }
      }
    }
  }

  return { allowed: true, filePath: null };
}

function serveR2OnlyPublicAssetPlaceholder(res: http.ServerResponse, relPath: string): boolean {
  const ext = path.posix.extname(relPath).toLowerCase();
  if (IMAGE_ASSET_EXTENSIONS.has(ext)) {
    res.writeHead(200, {
      'content-type': 'image/png',
      'cache-control': 'no-store',
    });
    res.end(TRANSPARENT_PNG_1X1);
    return true;
  }
  if (AUDIO_ASSET_EXTENSIONS.has(ext)) {
    res.writeHead(200, {
      'content-type': 'audio/wav',
      'cache-control': 'no-store',
    });
    res.end(SILENT_WAV_BYTES);
    return true;
  }
  return false;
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

    if (pathname.startsWith('/api/plugins/narrative-audio/')) {
      sendJson(res, 200, { enabled: false, tracks: [] });
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `Unhandled API route ${pathname}` } });
      return;
    }

    // Serve only deceased-public media and audio paths so living-person media can never be exposed.
    if (pathname.startsWith('/media/') || pathname.startsWith('/audio/')) {
      const relMedia = pathname.replace(/^\/+/, '');
      const resolved = resolveAllowedLocalMediaFile(relMedia, options.archive);
      if (resolved.filePath) {
        serveStaticFile(res, resolved.filePath);
        return;
      }
      if (resolved.allowed && serveR2OnlyPublicAssetPlaceholder(res, relMedia)) {
        return;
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
