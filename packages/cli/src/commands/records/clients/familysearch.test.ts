import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../../cli/runCli.js';
import { FAMILYSEARCH_GUIDE } from '../../../guides/records/familysearch.js';
import { getCliPackageVersion } from '../../../version.js';
import { detectAntiBotChallenge } from '../runtime/http.js';
import { detectBotChallengeHtml } from '../runtime/primitives.js';
import { createRecordContext, type RecordCommandContext, RecordRuntimeError } from '../runtime/types.js';
import {
  assembleFilmResult,
  assertAllowedFamilySearchUrl,
  assertDasFilmFramesAvailable,
  assertDasFilmNodeAccessible,
  assertValidBinaryDownloadResponse,
  assertValidRecordsSearchParams,
  buildAuthorizationUrl,
  buildCatalogItemRequestUrl,
  buildCatalogRequestUrl,
  buildCatalogSearchQuery,
  buildCatalogWebUrl,
  buildDasFilmErrorHint,
  buildFilmFrameViewerUrl,
  buildFilmViewerUrl,
  buildGedcomXSearchQuery,
  buildRecordImageDirectDownloadUrl,
  buildRecordRequestUrl,
  buildSearchQueryParams,
  buildSearchWebUrl,
  checkDownloadExtensionMismatch,
  classifyDasErrorPayload,
  computeDossierPrivacyWarning,
  computeDossierSourceMemoryIds,
  computeRateLimitDelayMs,
  computeRecordPrivacyWarning,
  createBrowserTransport,
  createFamilySearchCommand,
  createOAuthTransport,
  DEFAULT_CDP_CONNECT_TIMEOUT_MS,
  defaultHeadedBrowserFactory,
  defaultOpenSystemBrowser,
  deriveCodeChallenge,
  detectFamilySearchChallenge,
  detectFamilySearchLoginRedirect,
  extractAccessControlRestriction,
  extractArtifactUrlFromMemoryPayload,
  extractCatalogOnlineUrls,
  extractCollectionId,
  extractDasFrameIdentityFromName,
  extractDasFrameIdentityFromNode,
  extractDasNodeArk,
  extractForwardedPersonPid,
  extractMarcTitleAuthor,
  extractRecordFilmMetadata,
  extractRecordImageNavigation,
  extractRecordPrimaryEvent,
  extractSearchHitImageArk,
  extractSourceMemoryId,
  FAMILYSEARCH_DOSSIER_PRIVACY_WARNING,
  FAMILYSEARCH_LIVING_WARNING,
  FAMILYSEARCH_MAX_BATCH_SIZE,
  FAMILYSEARCH_RATE_LIMIT_MAX_DELAY_MS,
  FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES,
  FAMILYSEARCH_RECORD_PRIVACY_WARNING,
  FamilySearchError,
  type FamilySearchOverrides,
  getDefaultDevToolsActivePortPaths,
  type HeadedBrowserFactory,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
  isOAuthSessionExpired,
  isPlausiblePersonalNameQuery,
  isReusableFamilySearchPageUrl,
  loadSession,
  normalizeAncestryResponse,
  normalizeCatalogFilmNumber,
  normalizeCatalogItemResponse,
  normalizeCatalogResponse,
  normalizeCurrentUser,
  normalizeDgsNumber,
  normalizeMemoriesResponse,
  normalizeMemoryType,
  normalizePersonResponse,
  normalizePlaceText,
  normalizeRecordResponse,
  normalizeSearchDgs,
  normalizeSearchEventType,
  normalizeSearchResponse,
  normalizeServiceAncestryResponse,
  normalizeServiceMemoriesResponse,
  normalizeServicePersonResponse,
  normalizeServiceSourcesResponse,
  normalizeSourcesResponse,
  type PlaywrightHeadedModule,
  parseArkOrUrl,
  parseCatalogIdTarget,
  parseDasFilmChildrenResponse,
  parseDasFilmNodeResponse,
  parseDasParentsResponse,
  parseFilmTarget,
  parseMemoryDownloadTarget,
  parseRecordTarget,
  parseYearOrRange,
  redactFamilySearchSecrets,
  resolveBrowserProfileDir,
  resolveCatalogFilmNumbers,
  resolveCdpEndpoint,
  resolveConfigDir,
  resolveDasNodeDownload,
  resolveDownloadTargetWithImage,
  resolveFamilySearchEnv,
  resolveFilmNoteOnlineAvailability,
  resolveRecordImageDownload,
  resolveSearchFilmFilters,
  runFamilySearchCommand,
  saveSession,
  scrubSsnText,
  splitCombinedName,
  startLoopbackCallbackServer,
  stripHtmlTags,
  stripLeadingCatalogArticle,
  suggestFamilySearchOption,
  suggestPluralCatalogKeyword,
  validateCdpUrl,
  validateCollectionId,
  validatePid,
  verifyOAuthState,
} from './familysearch.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeIsolatedTestEnv(rawEnv: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const hasConfigDir = Boolean(rawEnv['KINLOOM_FAMILYSEARCH_CONFIG_DIR']?.trim());
  const hasXdg = Boolean(rawEnv['XDG_CONFIG_HOME']?.trim());
  const hasHome = Boolean(rawEnv['HOME']?.trim());
  const hasAppData = Boolean(rawEnv['APPDATA']?.trim());

  if (hasConfigDir && hasXdg && hasHome && hasAppData) {
    return rawEnv;
  }

  const sandboxRoot = makeTempDir('kinloom-fs-sandbox-');
  const isolated: NodeJS.ProcessEnv = { ...rawEnv };
  if (!hasHome) {
    isolated['HOME'] = sandboxRoot;
  }
  if (!hasAppData) {
    isolated['APPDATA'] = path.join(sandboxRoot, 'appdata');
  }
  if (!hasXdg && (hasConfigDir || !hasHome)) {
    isolated['XDG_CONFIG_HOME'] = path.join(sandboxRoot, 'xdg');
  }
  if (!hasConfigDir && !hasXdg && !hasHome) {
    isolated['KINLOOM_FAMILYSEARCH_CONFIG_DIR'] = path.join(sandboxRoot, 'config');
  }
  return isolated;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface CaptureResult {
  readonly ctx: RecordCommandContext;
  readonly stdout: string[];
  readonly stderr: string[];
  readonly calls: Array<{
    readonly url: string;
    readonly method: string;
    readonly headers: Headers;
    readonly body?: string | undefined;
  }>;
}

function makeTestContext(options: {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly nowMs?: () => number;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly fetchHandler?: (url: string, init: RequestInit | undefined) => Promise<Response> | Response;
}): CaptureResult {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const calls: Array<{
    readonly url: string;
    readonly method: string;
    readonly headers: Headers;
    readonly body?: string | undefined;
  }> = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ url, method: init?.method ?? 'GET', headers, body });
    if (options.fetchHandler) {
      return options.fetchHandler(url, init);
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env: makeIsolatedTestEnv(options.env),
    cwd: options.cwd ?? process.cwd(),
    fetchImpl,
    execFileImpl: async () => ({ stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }),
    sleepFn: options.sleepFn ?? (async () => {}),
    nowMs: options.nowMs ?? (() => Date.parse('2026-12-04T18:00:00Z')),
  });

  return { ctx, stdout, stderr, calls };
}

const PERSON_DECEASED_FIXTURE = {
  persons: [
    {
      id: 'KWC1-234',
      living: false,
      display: {
        name: 'Alden Mercer',
        gender: 'Male',
        lifespan: '1882-1954',
        birthDate: '14 March 1882',
        birthPlace: 'Grand Rapids, Kent, Michigan, United States',
        deathDate: '8 November 1954',
        deathPlace: 'Lansing, Ingham, Michigan, United States',
      },
      facts: [
        {
          type: 'http://gedcomx.org/Birth',
          date: { original: '14 March 1882' },
          place: { original: 'Grand Rapids, Kent, Michigan, United States' },
        },
        {
          type: 'http://gedcomx.org/Occupation',
          value: 'Printer',
        },
      ],
    },
    { id: 'L7XY-890', display: { name: 'Clara Vance' } },
    { id: 'M2AB-345', display: { name: 'Sidney Jones' } },
    { id: 'N9CD-678', display: { name: 'Alex Garcia' } },
  ],
  childAndParentsRelationships: [
    {
      parent1: { resourceId: 'M2AB-345' },
      child: { resourceId: 'KWC1-234' },
    },
    {
      parent1: { resourceId: 'KWC1-234' },
      child: { resourceId: 'N9CD-678' },
    },
  ],
  relationships: [
    {
      type: 'http://gedcomx.org/Couple',
      person1: { resourceId: 'KWC1-234' },
      person2: { resourceId: 'L7XY-890' },
    },
  ],
};

const PERSON_LIVING_FIXTURE = {
  persons: [
    {
      id: 'L7XY-890',
      living: true,
      names: [{ nameForms: [{ fullText: 'Clara Vance' }] }],
      gender: { type: 'http://gedcomx.org/Female' },
      facts: [{ type: 'http://gedcomx.org/Birth', date: { formal: '+1995' } }],
    },
  ],
};

const SOURCES_FIXTURE = {
  sourceDescriptions: [
    { id: 'self', about: '#KWC1-234' },
    {
      id: 'SD-100',
      about: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
      titles: [{ value: '1900 United States Federal Census' }],
      citations: [{ value: '1900 U.S. census, Kent County, Michigan, ED 42, sheet 3B.' }],
      notes: [{ text: 'Enumerated with parents in Ward 3.' }],
      attribution: { modified: 1700000000000 },
    },
  ],
};

const ANCESTRY_FIXTURE = {
  persons: [
    {
      id: 'L7XY-890',
      living: true,
      display: { name: 'Clara Vance', ascendancyNumber: '1', lifespan: 'Living' },
    },
    {
      id: 'KWC1-234',
      living: false,
      display: {
        name: 'Alden Mercer',
        ascendancyNumber: 2,
        lifespan: '1882-1954',
        birthDate: '1882',
        birthPlace: 'Michigan',
      },
    },
  ],
};

const MEMORIES_FIXTURE = {
  sourceDescriptions: [
    {
      id: '98765432',
      resourceType: 'http://gedcomx.org/DigitalArtifact',
      mediaType: 'image/jpeg',
      titles: [{ value: 'Alden Mercer Portrait 1910' }],
      descriptions: [{ value: 'Studio cabinet card.' }],
      links: {
        memory: { href: 'https://www.familysearch.org/memories/memory/98765432' },
        artifact: { href: 'https://sg30p0.familysearchcdn.org/service/memories/98765432.jpg' },
      },
    },
    {
      id: '98765433',
      resourceType: 'http://gedcomx.org/Story',
      mediaType: 'text/plain',
      titles: [{ value: 'Print Shop Reminiscence' }],
      about: 'https://www.familysearch.org/memories/memory/98765433',
    },
  ],
};

const SEARCH_FIXTURE = {
  results: 1,
  entries: [
    {
      id: 'ark:/61903/1:1:ABCD-1234',
      score: 92.5,
      title: 'Alden Mercer in 1900 United States Census',
      links: { record: { href: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234' } },
      content: {
        gedcomx: {
          persons: [
            {
              id: 'p1',
              principal: true,
              display: {
                name: 'Alden Mercer',
                birthDate: '1882',
                birthPlace: 'Michigan',
              },
            },
          ],
          sourceDescriptions: [
            { componentOf: { description: 'https://api.familysearch.org/platform/collections/1325221' } },
          ],
        },
      },
    },
  ],
};

const RECORD_FIXTURE = {
  sourceDescriptions: [
    {
      id: 'sd1',
      titles: [{ value: '1900 United States Federal Census' }],
      citations: [{ value: 'United States Census, 1900, FamilySearch ark:/61903/1:1:ABCD-1234' }],
      componentOf: { description: 'https://api.familysearch.org/platform/collections/1325221' },
      links: { image: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-GR2Z-999' } },
    },
  ],
  persons: [
    {
      id: 'p1',
      principal: true,
      display: { name: 'Alden Mercer', gender: 'Male' },
      facts: [
        { type: 'http://gedcomx.org/Birth', date: { original: 'Mar 1882' }, place: { original: 'Michigan' } },
      ],
    },
  ],
};

const CATALOG_FIXTURE = {
  total: 1,
  entries: [
    {
      id: '456789',
      title: 'Kent County, Michigan Probate Packets 1850-1920',
      author: 'Kent County Probate Court',
      place: 'Kent County, Michigan',
      summary: 'Original probate case files on microfilm.',
    },
  ],
};

const WIKI_FIXTURE = {
  query: {
    searchinfo: { totalhits: 1 },
    search: [
      {
        pageid: 1042,
        title: 'Michigan Vital Records',
        snippet: 'Statewide <span class="searchmatch">vital</span> registration began in 1867.',
      },
    ],
  },
};

function createFakeOAuthFetch(): (url: string, init: RequestInit | undefined) => Response {
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  return (url) => {
    if (url.includes('/cis-web/oauth2/v3/token')) {
      return new Response(
        JSON.stringify({
          access_token: 'fs_tok_secret_998877',
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: 'fs_ref_secret_112233',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('/platform/users/current')) {
      return new Response(
        JSON.stringify({ users: [{ id: 'cis.user.1', contactName: 'Alex Garcia', personId: 'KWC1-234' }] }),
        { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
      );
    }
    if (url.includes('/platform/tree/persons/KWC1-234/sources')) {
      return new Response(JSON.stringify(SOURCES_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/x-gedcomx-v1+json' },
      });
    }
    if (url.includes('/platform/tree/persons/KWC1-234/memories')) {
      return new Response(JSON.stringify(MEMORIES_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/x-gedcomx-v1+json' },
      });
    }
    if (url.includes('/platform/tree/persons/KWC1-234')) {
      return new Response(JSON.stringify(PERSON_DECEASED_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/x-gedcomx-v1+json' },
      });
    }
    if (url.includes('/platform/tree/persons/L7XY-890')) {
      return new Response(JSON.stringify(PERSON_LIVING_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/x-gedcomx-v1+json' },
      });
    }
    if (url.includes('/platform/tree/ancestry')) {
      return new Response(JSON.stringify(ANCESTRY_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/x-gedcomx-v1+json' },
      });
    }
    if (url.includes('/platform/memories/memories/98765432')) {
      return new Response(JSON.stringify({ sourceDescriptions: [MEMORIES_FIXTURE.sourceDescriptions[0]] }), {
        status: 200,
        headers: { 'content-type': 'application/x-gedcomx-v1+json' },
      });
    }
    if (url.includes('familysearchcdn.org/service/memories/98765432.jpg')) {
      return new Response(jpegBytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }
    if (url.includes('/service/search/hr/v2/personas') || url.includes('/platform/tree/search')) {
      return new Response(JSON.stringify(SEARCH_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/platform/records/personas/ABCD-1234') || url.includes('/ark:/61903/1:1:ABCD-1234')) {
      return new Response(JSON.stringify(RECORD_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/x-gedcomx-v1+json' },
      });
    }
    if (url.includes('/en/wiki/api.php')) {
      return new Response(JSON.stringify(WIKI_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/service/search/catalog/v2/search')) {
      return new Response(JSON.stringify(CATALOG_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('Not Found', { status: 404 });
  };
}

function createFakeBrowserFactory(
  options: {
    readonly landingUrl?: string;
    readonly landingHtml?: string;
    readonly fetchOverride?: (url: string) => HeadedBrowserFetchResponse;
  } = {}
): HeadedBrowserFactory {
  const oauthFetch = createFakeOAuthFetch();
  return async ({ profileDir, cdpUrl }) => {
    let currentUrl = options.landingUrl ?? 'https://www.familysearch.org/tree/overview';
    const currentHtml =
      options.landingHtml ?? '<html><title>FamilySearch Tree</title><body>Signed in</body></html>';

    const handle: HeadedBrowserHandle = {
      kind: cdpUrl ? 'cdp' : 'persistent',
      profileDir: cdpUrl ? undefined : profileDir,
      cdpUrl,
      async goto(url) {
        currentUrl = options.landingUrl ?? url;
        return { url: currentUrl, html: currentHtml };
      },
      async currentState() {
        return { url: currentUrl, html: currentHtml };
      },
      async fetchInContext(url) {
        if (options.fetchOverride) {
          return options.fetchOverride(url);
        }
        const res = oauthFetch(url, undefined);
        const bytes = Buffer.from(await res.arrayBuffer());
        return {
          status: res.status,
          url,
          contentType: res.headers.get('content-type') ?? 'application/octet-stream',
          bodyBase64: bytes.toString('base64'),
        };
      },
      async close() {},
    };
    return handle;
  };
}

describe('familysearch pure domain helpers & anti-bot detection', () => {
  it('validates PIDs, ARKs, URLs, CDP endpoints, and normalizes memory types', () => {
    expect(validatePid('kwc1-234')).toBe('KWC1-234');
    expect(validatePid('https://www.familysearch.org/tree/person/details/l7xy-890')).toBe('L7XY-890');
    expect(() => validatePid('not-a-pid')).toThrow(/Invalid FamilySearch PID/);
    expect(() => validatePid('https://www.familysearch.org/search')).toThrow(/Could not extract/);
    expect(() => validatePid('https://evil.example.org/tree/person/details/KWC1-234')).toThrow(/allowlist/);

    expect(parseArkOrUrl('ark:/61903/1:1:ABCD-1234')).toEqual({
      ark: 'ark:/61903/1:1:ABCD-1234',
      canonicalUrl: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
    });
    expect(parseArkOrUrl('https://www.familysearch.org/ark:/61903/1:1:ABCD-1234?lang=en')).toEqual({
      ark: 'ark:/61903/1:1:ABCD-1234',
      canonicalUrl: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
    });
    expect(() => parseArkOrUrl('https://evil.example.org/ark:/61903/1:1:ABCD-1234')).toThrow(/allowlist/);
    expect(() => parseArkOrUrl('https://www.familysearch.org/not-an-ark')).toThrow(/valid FamilySearch ARK/);
    expect(() => parseArkOrUrl('bad-ark')).toThrow(/Invalid FamilySearch ARK/);

    expect(assertAllowedFamilySearchUrl('https://sg30p0.familysearchcdn.org/a.jpg').hostname).toBe(
      'sg30p0.familysearchcdn.org'
    );
    expect(() => assertAllowedFamilySearchUrl('http://www.familysearch.org/a.jpg')).toThrow(/scheme/);
    expect(() => assertAllowedFamilySearchUrl('https://evil.example.org/a.jpg')).toThrow(/allowlist/);

    expect(validateCdpUrl('http://127.0.0.1:9222')).toBe('http://127.0.0.1:9222/');
    expect(validateCdpUrl('ws://localhost:9222/devtools/browser/1')).toContain('ws://localhost:9222');
    expect(() => validateCdpUrl('not a url')).toThrow(/Malformed --cdp-url/);
    expect(() => validateCdpUrl('ftp://127.0.0.1:9222')).toThrow(/Unsupported --cdp-url scheme/);
    expect(() => validateCdpUrl('http://192.168.1.25:9222')).toThrow(/Refused remote --cdp-url/);

    expect(normalizeMemoryType('Audio', null)).toBe('audio');
    expect(normalizeMemoryType('Story', 'text/plain')).toBe('story');
    expect(normalizeMemoryType('Document', 'application/pdf')).toBe('document');
    expect(normalizeMemoryType('Photo', 'image/jpeg')).toBe('photo');

    expect(resolveFamilySearchEnv('beta', {})).toBe('beta');
    expect(() => resolveFamilySearchEnv('staging', {})).toThrow(/Invalid FamilySearch environment/);

    expect(
      buildGedcomXSearchQuery({
        scope: 'records',
        given: 'Alden',
        surname: 'Mercer',
        birthPlace: 'Michigan',
        birthYear: '1882',
        deathYear: '1954',
        collection: '1325221',
        query: 'printer',
        limit: 10,
      })
    ).toContain('givenName:"Alden" surname:"Mercer"');
    expect(buildSearchWebUrl('production', { scope: 'tree', surname: 'Mercer', limit: 5 })).toContain(
      '/search/tree/results'
    );
    expect(buildCatalogWebUrl('production', { place: 'Kent County', wiki: false, limit: 5 })).toContain(
      '/search/catalog/results'
    );
    expect(buildCatalogWebUrl('production', { query: 'Michigan', wiki: true, limit: 5 })).toContain(
      '/en/wiki/index.php'
    );
  });

  it('detects Imperva/Incapsula WAF challenges and ident.familysearch.org login redirects', () => {
    const impervaHtml =
      '<html><head><title>Pardon Our Interruption</title></head><body>_Incapsula_Resource visid_incap</body></html>';
    expect(detectBotChallengeHtml(impervaHtml)).toBe(true);
    expect(
      detectAntiBotChallenge({
        status: 200,
        headers: new Headers(),
        bytes: Buffer.from(impervaHtml),
      })
    ).toBe('waf');
    expect(detectFamilySearchChallenge(impervaHtml)).toBe(true);
    expect(detectFamilySearchChallenge('ok', new Headers({ 'cf-mitigated': 'challenge' }))).toBe(true);
    expect(detectFamilySearchChallenge('ok', new Headers({ 'x-amzn-waf-action': 'challenge' }))).toBe(true);
    expect(detectFamilySearchChallenge('<html><body>Normal page</body></html>')).toBe(false);

    expect(
      detectFamilySearchLoginRedirect('https://ident.familysearch.org/cis-web/oauth2/v3/authorization')
    ).toBe(true);
    expect(detectFamilySearchLoginRedirect('https://www.familysearch.org/auth/familysearch/login')).toBe(
      true
    );
    expect(
      detectFamilySearchLoginRedirect(
        'https://www.familysearch.org/tree',
        '<html><title>Sign In - FamilySearch</title></html>'
      )
    ).toBe(true);
    expect(
      detectFamilySearchLoginRedirect('https://www.familysearch.org/tree/overview', '<html>OK</html>')
    ).toBe(false);
  });

  it('derives RFC 7636 S256 PKCE code_challenge and verifies OAuth state securely', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(deriveCodeChallenge(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(
      buildAuthorizationUrl({
        env: 'integration',
        clientId: 'app-key-test',
        redirectUri: 'http://127.0.0.1:8765/callback',
        state: 'state-xyz',
        codeChallenge: 'challenge-abc',
      })
    ).toContain('identint.familysearch.org/cis-web/oauth2/v3/authorization');

    expect(() => verifyOAuthState('state-xyz', 'state-xyz')).not.toThrow();
    expect(() => verifyOAuthState('state-xyz', 'wrong-state')).toThrow(/state parameter did not match/);
  });

  it('redacts Bearer tokens, form/JSON secrets, cookies, and tracked token strings', () => {
    const raw =
      'Authorization: Bearer fs_live_secret_123 access_token=fs_live_secret_123 code_verifier=ver_secret_99 Cookie: fs_sid=abc123 "refresh_token":"ref_secret_88"';
    const clean = redactFamilySearchSecrets(raw, ['fs_live_secret_123', 'ver_secret_99', 'ref_secret_88']);
    expect(clean).not.toContain('fs_live_secret_123');
    expect(clean).not.toContain('ver_secret_99');
    expect(clean).not.toContain('ref_secret_88');
    expect(clean).not.toContain('fs_sid=abc123');
    expect(clean).toContain('[REDACTED]');
  });
});

describe('non-interactive fail-fast enforcement', () => {
  it('fails fast with exit code 2 and INTERACTIVE_HUMAN_AUTH_REQUIRED JSON on login in CI/non-TTY', async () => {
    const cfgDir = makeTempDir('kinloom-fs-ci-');
    const env: NodeJS.ProcessEnv = {
      CI: 'true',
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
    };

    const jsonCap = makeTestContext({ env });
    const jsonRes = await runFamilySearchCommand(['login', '--json'], jsonCap.ctx);
    expect(jsonRes.exitCode).toBe(2);
    expect(jsonCap.calls).toHaveLength(0);
    const parsedJson = JSON.parse(jsonCap.stdout.join('\n')) as {
      ok: boolean;
      error_code: string;
      requires_interactive_human: boolean;
      action_required: string;
    };
    expect(parsedJson.ok).toBe(false);
    expect(parsedJson.error_code).toBe('INTERACTIVE_HUMAN_AUTH_REQUIRED');
    expect(parsedJson.requires_interactive_human).toBe(true);
    expect(parsedJson.action_required).toContain('kinloom familysearch login');

    const textCap = makeTestContext({
      env: { KINLOOM_NON_INTERACTIVE: '1', KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir },
    });
    const textRes = await runFamilySearchCommand(['login'], textCap.ctx);
    expect(textRes.exitCode).toBe(2);
    const parsedStderr = JSON.parse(textCap.stderr.join('\n')) as {
      ok: boolean;
      error_code: string;
      requires_interactive_human: boolean;
    };
    expect(parsedStderr.ok).toBe(false);
    expect(parsedStderr.error_code).toBe('INTERACTIVE_HUMAN_AUTH_REQUIRED');
    expect(parsedStderr.requires_interactive_human).toBe(true);
  });

  it('fails fast with INTERACTIVE_HUMAN_AUTH_REQUIRED on authenticated read commands with no session', async () => {
    const cfgDir = makeTempDir('kinloom-fs-nosession-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
      KINLOOM_NON_INTERACTIVE: '1',
    };
    const cases: string[][] = [
      ['person', 'KWC1-234', '--json'],
      ['sources', 'KWC1-234', '--json'],
      ['ancestry', 'KWC1-234', '--json'],
      ['memories', 'KWC1-234', '--json'],
      ['download', '98765432', '--out', path.join(cfgDir, 'out.jpg'), '--json'],
      ['search', '--surname', 'Mercer', '--json'],
      ['record', 'ark:/61903/1:1:ABCD-1234', '--json'],
    ];

    for (const args of cases) {
      const cap = makeTestContext({ env });
      const res = await runFamilySearchCommand(args, cap.ctx);
      expect(res.exitCode, args.join(' ')).toBe(2);
      expect(cap.calls, args.join(' ')).toHaveLength(0);
      const parsed = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        requires_interactive_human: boolean;
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.error_code).toBe('INTERACTIVE_HUMAN_AUTH_REQUIRED');
      expect(parsed.requires_interactive_human).toBe(true);
    }
  });
});

describe('OAuth 2.0 + PKCE login, loopback server, session permissions, and secret redaction', () => {
  it('completes OAuth PKCE login with real 127.0.0.1 loopback callback, saves 0700/0600 session, and logs out', async () => {
    const cfgDir = path.join(makeTempDir('kinloom-fs-oauth-'), 'nested-fs');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
      KINLOOM_FAMILYSEARCH_CLIENT_ID: 'fs_client_test_01',
    };

    let capturedAuthUrl = '';
    const overrides: FamilySearchOverrides = {
      isInteractive: () => true,
      openBrowser: async (url) => {
        capturedAuthUrl = url;
        const parsed = new URL(url);
        const redirectUri = parsed.searchParams.get('redirect_uri')!;
        const state = parsed.searchParams.get('state')!;
        // Simulate browser completing redirect back to the temporary loopback server.
        const cbRes = await fetch(`${redirectUri}?code=auth_code_777&state=${encodeURIComponent(state)}`);
        expect(cbRes.status).toBe(200);
        expect(await cbRes.text()).toContain('FamilySearch sign-in received');
      },
    };

    const handler = createFamilySearchCommand(overrides);
    const cap = makeTestContext({ env, fetchHandler: createFakeOAuthFetch() });
    const res = await handler(['login', '--mode', 'oauth', '--env', 'integration', '--json'], cap.ctx);

    expect(res.exitCode, cap.stderr.join('\n')).toBe(0);
    expect(capturedAuthUrl).toContain('code_challenge_method=S256');
    expect(capturedAuthUrl).toContain('identint.familysearch.org');

    // Verify token never leaked into stdout or stderr.
    const combined = `${cap.stdout.join('\n')}\n${cap.stderr.join('\n')}`;
    expect(combined).not.toContain('fs_tok_secret_998877');
    expect(combined).not.toContain('fs_ref_secret_112233');

    const loginJson = JSON.parse(cap.stdout.join('\n')) as {
      ok: boolean;
      mode: string;
      env: string;
      user: { contact_name?: string };
      session_path: string;
    };
    expect(loginJson.ok).toBe(true);
    expect(loginJson.mode).toBe('oauth');
    expect(loginJson.env).toBe('integration');
    expect(loginJson.user.contact_name).toBe('Alex Garcia');

    // Verify 0700 directory and 0600 file permissions.
    const dirMode = fs.statSync(cfgDir).mode & 0o777;
    const fileMode = fs.statSync(loginJson.session_path).mode & 0o777;
    expect(dirMode).toBe(0o700);
    expect(fileMode).toBe(0o600);

    // Status without --verify reports active session without printing secrets.
    const statusCap = makeTestContext({ env });
    const statusRes = await handler(['status', '--json'], statusCap.ctx);
    expect(statusRes.exitCode).toBe(0);
    expect(statusCap.stdout.join('\n')).not.toContain('fs_tok_secret_998877');
    expect(JSON.parse(statusCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      mode: 'oauth',
      env: 'integration',
      expired: false,
    });

    // Status with --verify verifies against /platform/users/current.
    const verifyCap = makeTestContext({ env, fetchHandler: createFakeOAuthFetch() });
    const verifyRes = await handler(['status', '--verify', '--json'], verifyCap.ctx);
    expect(verifyRes.exitCode).toBe(0);
    expect(JSON.parse(verifyCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      verified: true,
      mode: 'oauth',
    });

    // Logout removes session.json.
    const logoutCap = makeTestContext({ env });
    const logoutRes = await handler(['logout', '--json'], logoutCap.ctx);
    expect(logoutRes.exitCode).toBe(0);
    expect(JSON.parse(logoutCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      removed_session: true,
      removed_profile: false,
    });
    expect(loadSession(env)).toBeNull();
  });

  it('rejects OAuth callback state mismatch without calling the token endpoint', async () => {
    const cfgDir = makeTempDir('kinloom-fs-state-');
    const handler = createFamilySearchCommand({
      oauthCallbackHook: async () => ({ code: 'code-123', state: 'tampered-state' }),
    });
    const cap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir },
      fetchHandler: createFakeOAuthFetch(),
    });
    const res = await handler(['login', '--mode', 'oauth', '--client-id', 'app-key-1', '--json'], cap.ctx);
    expect(res.exitCode).toBe(1);
    expect(cap.calls).toHaveLength(0);
    expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'OAUTH_STATE_MISMATCH',
      requires_interactive_human: true,
    });
  });

  it('handles loopback server 404, error callback, missing code, and timeout cleanly', async () => {
    const server = await startLoopbackCallbackServer({ callbackPath: '/cb', timeoutMs: 2000 });
    const badPathRes = await fetch(`http://127.0.0.1:${server.port}/other`);
    expect(badPathRes.status).toBe(404);
    await fetch(`${server.redirectUri}?error=access_denied&error_description=User+cancelled`);
    const cbResult = await server.waitForCallback();
    expect(cbResult).toEqual({ error: 'access_denied', errorDescription: 'User cancelled' });

    const timeoutServer = await startLoopbackCallbackServer({ callbackPath: '/cb', timeoutMs: 100 });
    await expect(timeoutServer.waitForCallback()).rejects.toThrow(/Timed out/);
  });

  it('detects expired stored OAuth sessions before hitting the network', async () => {
    const cfgDir = makeTempDir('kinloom-fs-expired-');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };
    saveSession(env, {
      schema: 1,
      mode: 'oauth',
      env: 'production',
      client_id: 'client-1',
      access_token: 'tok-expired-999',
      token_type: 'Bearer',
      obtained_at: '2026-12-01T00:00:00Z',
      expires_at: '2026-12-01T01:00:00Z',
    });

    const cap = makeTestContext({ env, nowMs: () => Date.parse('2026-12-04T18:00:00Z') });
    const res = await runFamilySearchCommand(['person', 'KWC1-234', '--json'], cap.ctx);
    expect(res.exitCode).toBe(1);
    expect(cap.calls).toHaveLength(0);
    expect(cap.stdout.join('\n')).not.toContain('tok-expired-999');
    expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
    });
  });
});

describe('all 11 subcommands via OAuth REST transport', () => {
  it('runs person, sources, ancestry, memories, download, search, record, and catalog cleanly', async () => {
    const tmpDir = makeTempDir('kinloom-fs-oauth-all-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: path.join(tmpDir, 'cfg'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs_env_token_secret_555',
    };
    const fetchHandler = createFakeOAuthFetch();

    // 1. person (deceased + relatives + text & JSON)
    const pJsonCap = makeTestContext({ env, fetchHandler });
    expect((await runFamilySearchCommand(['person', 'KWC1-234', '--json'], pJsonCap.ctx)).exitCode).toBe(0);
    const pJson = JSON.parse(pJsonCap.stdout.join('\n')) as {
      pid: string;
      name: string;
      living: boolean;
      living_warning: string | null;
      parents: Array<{ pid: string }>;
      spouses: Array<{ pid: string }>;
      children: Array<{ pid: string }>;
    };
    expect(pJson.pid).toBe('KWC1-234');
    expect(pJson.name).toBe('Alden Mercer');
    expect(pJson.living).toBe(false);
    expect(pJson.living_warning).toBeNull();
    expect(pJson.parents.map((x) => x.pid)).toEqual(['M2AB-345']);
    expect(pJson.spouses.map((x) => x.pid)).toEqual(['L7XY-890']);
    expect(pJson.children.map((x) => x.pid)).toEqual(['N9CD-678']);

    // 2. person (living guardrail in JSON and text)
    const livJsonCap = makeTestContext({ env, fetchHandler });
    expect((await runFamilySearchCommand(['person', 'L7XY-890', '--json'], livJsonCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(livJsonCap.stdout.join('\n'))).toMatchObject({
      pid: 'L7XY-890',
      living: true,
      living_warning: FAMILYSEARCH_LIVING_WARNING,
    });

    const livTextCap = makeTestContext({ env, fetchHandler });
    expect((await runFamilySearchCommand(['person', 'L7XY-890'], livTextCap.ctx)).exitCode).toBe(0);
    expect(livTextCap.stdout.join('\n')).toContain('Living: yes');
    expect(livTextCap.stdout.join('\n')).toContain('WARNING: Living person record detected');

    // 3. sources
    const srcCap = makeTestContext({ env, fetchHandler });
    expect(
      (await runFamilySearchCommand(['sources', 'KWC1-234', '--limit', '5', '--json'], srcCap.ctx)).exitCode
    ).toBe(0);
    const srcJson = JSON.parse(srcCap.stdout.join('\n')) as { total: number; sources: Array<{ id: string }> };
    expect(srcJson.total).toBe(1);
    expect(srcJson.sources[0]!.id).toBe('SD-100');

    // 4. ancestry (with living flag warning)
    const ancCap = makeTestContext({ env, fetchHandler });
    expect(
      (await runFamilySearchCommand(['ancestry', 'L7XY-890', '--generations', '4', '--json'], ancCap.ctx))
        .exitCode
    ).toBe(0);
    const ancJson = JSON.parse(ancCap.stdout.join('\n')) as {
      contains_living: boolean;
      living_warning: string | null;
      ancestors: Array<{ pid: string; generation: number; living: boolean }>;
    };
    expect(ancJson.contains_living).toBe(true);
    expect(ancJson.living_warning).toBe(FAMILYSEARCH_LIVING_WARNING);
    expect(ancJson.ancestors.map((a) => [a.pid, a.generation, a.living])).toEqual([
      ['L7XY-890', 1, true],
      ['KWC1-234', 2, false],
    ]);

    const ancTextCap = makeTestContext({ env, fetchHandler });
    expect((await runFamilySearchCommand(['ancestry', 'L7XY-890'], ancTextCap.ctx)).exitCode).toBe(0);
    expect(ancTextCap.stdout.join('\n')).toContain('[LIVING]');

    // 5. memories (type filter photo)
    const memCap = makeTestContext({ env, fetchHandler });
    expect(
      (
        await runFamilySearchCommand(
          ['memories', 'KWC1-234', '--type', 'photo', '--limit', '5', '--json'],
          memCap.ctx
        )
      ).exitCode
    ).toBe(0);
    const memJson = JSON.parse(memCap.stdout.join('\n')) as {
      total: number;
      memories: Array<{ id: string; media_type: string }>;
    };
    expect(memJson.total).toBe(1);
    expect(memJson.memories[0]!.media_type).toBe('photo');

    // 6. download (memory ID + SHA-256 verification + SSRF host rejection)
    const outPath = path.join(tmpDir, 'scans', 'mercer.jpg');
    const dlCap = makeTestContext({ env, fetchHandler });
    expect(
      (await runFamilySearchCommand(['download', '98765432', '--out', outPath, '--json'], dlCap.ctx)).exitCode
    ).toBe(0);
    const dlJson = JSON.parse(dlCap.stdout.join('\n')) as {
      bytes: number;
      sha256: string;
      content_type: string;
    };
    expect(dlJson.bytes).toBe(8);
    expect(dlJson.content_type).toBe('image/jpeg');
    expect(dlJson.sha256).toBe(crypto.createHash('sha256').update(fs.readFileSync(outPath)).digest('hex'));

    const ssrfCap = makeTestContext({ env, fetchHandler });
    const ssrfRes = await runFamilySearchCommand(
      ['download', 'https://evil.example.org/stolen.jpg', '--out', outPath, '--json'],
      ssrfCap.ctx
    );
    expect(ssrfRes.exitCode).toBe(2);
    expect(ssrfCap.calls).toHaveLength(0);
    expect(JSON.parse(ssrfCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'UNSUPPORTED_HOST',
    });

    // 7. search (records & tree)
    const searchCap = makeTestContext({ env, fetchHandler });
    expect(
      (
        await runFamilySearchCommand(
          [
            'search',
            '--scope',
            'records',
            '--given',
            'Alden',
            '--surname',
            'Mercer',
            '--birth-year',
            '1882',
            '--json',
          ],
          searchCap.ctx
        )
      ).exitCode
    ).toBe(0);
    const searchJson = JSON.parse(searchCap.stdout.join('\n')) as {
      total: number;
      hits: Array<{ ark: string; collection_id: string }>;
    };
    expect(searchJson.total).toBe(1);
    expect(searchJson.hits[0]!.ark).toBe('ark:/61903/1:1:ABCD-1234');
    expect(searchJson.hits[0]!.collection_id).toBe('1325221');

    // 8. record
    const recCap = makeTestContext({ env, fetchHandler });
    expect(
      (await runFamilySearchCommand(['record', 'ark:/61903/1:1:ABCD-1234', '--json'], recCap.ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(recCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      ark: 'ark:/61903/1:1:ABCD-1234',
      title: '1900 United States Federal Census',
      collection_id: '1325221',
    });

    // 9. catalog & catalog --wiki (and unauthenticated public wiki fallback)
    const catCap = makeTestContext({ env, fetchHandler });
    expect(
      (await runFamilySearchCommand(['catalog', '--place', 'Kent County, Michigan', '--json'], catCap.ctx))
        .exitCode
    ).toBe(0);
    expect(JSON.parse(catCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'catalog',
      total: 1,
      transport: 'oauth',
    });

    const wikiCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: path.join(tmpDir, 'empty-cfg') },
      fetchHandler,
    });
    expect(
      (
        await runFamilySearchCommand(
          ['catalog', '--wiki', '--query', 'Michigan Vital Records', '--json'],
          wikiCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(wikiCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'wiki',
      total: 1,
      transport: 'public',
    });
  });

  it('hard-stops on Imperva/Incapsula WAF challenge and 401/403/login-redirect without leaking tokens', async () => {
    const tmpDir = makeTempDir('kinloom-fs-hardstop-');
    const secretToken = 'fs_super_secret_token_xyz';
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: secretToken,
    };

    // Imperva challenge HTML
    const impervaCap = makeTestContext({
      env,
      fetchHandler: () =>
        new Response('<html><title>Pardon Our Interruption</title><body>visid_incap</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    });
    const impervaRes = await runFamilySearchCommand(['person', 'KWC1-234', '--json'], impervaCap.ctx);
    expect(impervaRes.exitCode).toBe(1);
    expect(JSON.parse(impervaCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'ANTI_BOT_CHALLENGE',
      requires_interactive_human: true,
    });
    expect(`${impervaCap.stdout.join('\n')}${impervaCap.stderr.join('\n')}`).not.toContain(secretToken);

    // HTTP 401 unauthorized
    const unauthCap = makeTestContext({
      env,
      fetchHandler: () => new Response('Unauthorized', { status: 401 }),
    });
    const unauthRes = await runFamilySearchCommand(['person', 'KWC1-234', '--json'], unauthCap.ctx);
    expect(unauthRes.exitCode).toBe(1);
    expect(JSON.parse(unauthCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
    });

    // Redirect to ident.familysearch.org
    const redirectCap = makeTestContext({
      env,
      fetchHandler: (url) => {
        if (url.includes('ident.familysearch.org')) {
          return new Response('<html><title>Sign In - FamilySearch</title></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          });
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://ident.familysearch.org/cis-web/oauth2/v3/authorization' },
        });
      },
    });
    const redirectRes = await runFamilySearchCommand(['person', 'KWC1-234', '--json'], redirectCap.ctx);
    expect(redirectRes.exitCode).toBe(1);
    expect(JSON.parse(redirectCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
    });
  });
});

describe('headed browser and CDP transport', () => {
  it('completes browser login, persists session, runs all read commands via browser transport, and clears profile on logout --all', async () => {
    const tmpDir = makeTempDir('kinloom-fs-browser-');
    const cfgDir = path.join(tmpDir, 'cfg');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };

    const handler = createFamilySearchCommand({
      isInteractive: () => true,
      waitForEnter: async () => {},
      browserFactory: createFakeBrowserFactory(),
    });

    // Interactive browser login
    const loginCap = makeTestContext({ env });
    const loginRes = await handler(['login', '--mode', 'browser', '--json'], loginCap.ctx);
    expect(loginRes.exitCode, loginCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(loginCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'browser',
      env: 'production',
      user: { contact_name: 'Alex Garcia' },
    });

    // Verify status via browser transport
    const verifyCap = makeTestContext({ env });
    expect((await handler(['status', '--verify', '--json'], verifyCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(verifyCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      verified: true,
      mode: 'browser',
    });

    // Person, sources, ancestry, memories, download, search, record, catalog via browser transport
    const fetchHandler = createFakeOAuthFetch();
    for (const [args, expectTransport] of [
      [['person', 'KWC1-234', '--json'], 'browser'],
      [['sources', 'KWC1-234', '--json'], 'browser'],
      [['ancestry', 'L7XY-890', '--generations', '2', '--json'], 'browser'],
      [['memories', 'KWC1-234', '--type', 'all', '--json'], 'browser'],
      [['download', '98765432', '--out', path.join(tmpDir, 'b.jpg'), '--json'], 'browser'],
      [['search', '--scope', 'tree', '--surname', 'Mercer', '--json'], 'browser'],
      [['record', 'ark:/61903/1:1:ABCD-1234', '--json'], 'browser'],
      [['catalog', '--place', 'Kent County', '--json'], 'browser'],
    ] as Array<[string[], string]>) {
      const cap = makeTestContext({ env, fetchHandler });
      const res = await handler(args, cap.ctx);
      expect(res.exitCode, `${args.join(' ')}: ${cap.stderr.join('\n')}`).toBe(0);
      expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
        ok: true,
        transport: expectTransport,
      });
    }

    // Create a dummy profile dir to prove `logout --all` removes it.
    const profileDir = resolveBrowserProfileDir(env);
    fs.mkdirSync(profileDir, { recursive: true });
    expect(fs.existsSync(profileDir)).toBe(true);

    const logoutAllCap = makeTestContext({ env });
    expect((await handler(['logout', '--all', '--json'], logoutAllCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(logoutAllCap.stdout.join('\n'))).toEqual({
      ok: true,
      removed_session: true,
      removed_profile: true,
      disconnected_bridge: false,
    });
    expect(fs.existsSync(profileDir)).toBe(false);
  });

  it('stops immediately in browser mode on login redirect or Imperva challenge', async () => {
    const cfgDir = makeTempDir('kinloom-fs-browser-stop-');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };
    saveSession(env, {
      schema: 1,
      mode: 'browser',
      env: 'production',
      profile_dir: resolveBrowserProfileDir(env),
      authenticated_at: '2026-12-04T18:00:00Z',
    });

    const loginRedirectHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://ident.familysearch.org/cis-web/oauth2/v3/authorization',
        landingHtml: '<html><title>Sign In - FamilySearch</title></html>',
      }),
    });
    const rCap = makeTestContext({ env });
    const rRes = await loginRedirectHandler(['person', 'KWC1-234', '--json'], rCap.ctx);
    expect(rRes.exitCode).toBe(1);
    expect(JSON.parse(rCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
    });

    const impervaHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://www.familysearch.org/tree/overview',
        landingHtml: '<html><title>Pardon Our Interruption</title><body>_Incapsula_Resource</body></html>',
      }),
    });
    const iCap = makeTestContext({ env });
    const iRes = await impervaHandler(['person', 'KWC1-234', '--json'], iCap.ctx);
    expect(iRes.exitCode).toBe(1);
    expect(JSON.parse(iCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'ANTI_BOT_CHALLENGE',
      requires_interactive_human: true,
    });
  });

  it('launches defaultHeadedBrowserFactory strictly with headless: false and zero anti-bot evasion flags, and supports CDP attach', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pw-');
    const profileDir = path.join(tmpDir, 'profile');
    let capturedLaunchOpts: { readonly headless: false; readonly args?: string[] } | undefined;
    let capturedCdpEndpoint: string | undefined;
    let pageClosed = false;
    let contextClosed = false;

    const fakePage = {
      goto: async () => {},
      url: () => 'https://www.familysearch.org/tree/overview',
      content: async () => '<html><body>OK</body></html>',
      evaluate: async <R, A>(_fn: (arg: A) => Promise<R> | R, _arg: A): Promise<R> =>
        ({
          status: 200,
          url: 'https://www.familysearch.org/platform/users/current',
          contentType: 'application/json',
          bodyBase64: Buffer.from('{}').toString('base64'),
        }) as unknown as R,
      close: async () => {
        pageClosed = true;
      },
    };

    const fakePlaywright: PlaywrightHeadedModule = {
      chromium: {
        async launchPersistentContext(_dir, opts) {
          capturedLaunchOpts = opts;
          return {
            pages: () => [fakePage],
            newPage: async () => fakePage,
            close: async () => {
              contextClosed = true;
            },
          };
        },
        async connectOverCDP(endpoint) {
          capturedCdpEndpoint = endpoint;
          return {
            contexts: () => [
              {
                pages: () => [],
                newPage: async () => fakePage,
                close: async () => {},
              },
            ],
            newContext: async () => ({
              pages: () => [],
              newPage: async () => fakePage,
              close: async () => {},
            }),
            close: async () => {},
          };
        },
      },
    };

    const persistentHandle = await defaultHeadedBrowserFactory({
      env: makeIsolatedTestEnv(),
      profileDir,
      timeoutMs: 5000,
      loadPlaywright: async () => fakePlaywright,
    });
    expect(capturedLaunchOpts?.headless).toBe(false);
    expect(capturedLaunchOpts?.args ?? []).not.toContain('--disable-blink-features=AutomationControlled');
    expect((await persistentHandle.goto('https://www.familysearch.org/tree/overview', 5000)).url).toBe(
      'https://www.familysearch.org/tree/overview'
    );
    expect((await persistentHandle.currentState()).html).toContain('OK');
    expect(
      (
        await persistentHandle.fetchInContext(
          'https://www.familysearch.org/platform/users/current',
          'application/json',
          5000
        )
      ).status
    ).toBe(200);
    await persistentHandle.close();
    expect(contextClosed).toBe(true);

    const cdpHandle = await defaultHeadedBrowserFactory({
      env: makeIsolatedTestEnv(),
      profileDir,
      cdpUrl: 'http://127.0.0.1:9222',
      timeoutMs: 5000,
      loadPlaywright: async () => fakePlaywright,
    });
    expect(capturedCdpEndpoint).toBe('http://127.0.0.1:9222/');
    await cdpHandle.close();
    expect(pageClosed).toBe(true);

    await expect(
      defaultHeadedBrowserFactory({
        env: makeIsolatedTestEnv(),
        profileDir,
        timeoutMs: 5000,
        loadPlaywright: async () => {
          throw new Error('Cannot find package playwright-core');
        },
      })
    ).rejects.toThrow(/playwright-core/);
  });

  it('renders root and subcommand help and validates config dir and CLI errors', async () => {
    const tmpDir = makeTempDir('kinloom-fs-help-');
    expect(resolveConfigDir({ XDG_CONFIG_HOME: tmpDir })).toBe(path.join(tmpDir, 'kinloom', 'familysearch'));

    for (const args of [
      ['--help'],
      ['login', '--help'],
      ['status', '--help'],
      ['logout', '--help'],
      ['person', '--help'],
      ['sources', '--help'],
      ['ancestry', '--help'],
      ['memories', '--help'],
      ['download', '--help'],
      ['search', '--help'],
      ['record', '--help'],
      ['catalog', '--help'],
    ]) {
      const cap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
      const res = await runFamilySearchCommand(args, cap.ctx);
      expect(res.exitCode, args.join(' ')).toBe(0);
      expect(cap.stdout.join('\n')).toContain('Usage: kinloom familysearch');
    }

    const unknownCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    expect((await runFamilySearchCommand(['no-such-cmd', '--json'], unknownCap.ctx)).exitCode).toBe(2);
    expect(JSON.parse(unknownCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const emptySearchCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    expect((await runFamilySearchCommand(['search'], emptySearchCap.ctx)).exitCode).toBe(2);

    const badYearCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    expect((await runFamilySearchCommand(['search', '--birth-year', '99'], badYearCap.ctx)).exitCode).toBe(2);

    const emptyCatalogCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    expect((await runFamilySearchCommand(['catalog'], emptyCatalogCap.ctx)).exitCode).toBe(2);
  });
});

describe('text output formatting, edge cases, and error branches across OAuth, browser, and session modules', () => {
  it('formats plain-text output for login, status, logout, person, sources, memories, download, search, record, and catalog', async () => {
    const tmpDir = makeTempDir('kinloom-fs-text-');
    const cfgDir = path.join(tmpDir, 'cfg');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
      KINLOOM_FAMILYSEARCH_CLIENT_ID: 'fs_text_client',
    };
    const fetchHandler = createFakeOAuthFetch();

    // Status when not signed in (text & JSON)
    const noStatusCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['status'], noStatusCap.ctx)).exitCode).toBe(0);
    expect(noStatusCap.stdout.join('\n')).toContain('not signed in');

    const noStatusJsonCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['status', '--json'], noStatusJsonCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(noStatusJsonCap.stdout.join('\n'))).toMatchObject({
      authenticated: false,
      source: 'none',
    });

    // Logout when no session exists (text)
    const emptyLogoutCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['logout'], emptyLogoutCap.ctx)).exitCode).toBe(0);
    expect(emptyLogoutCap.stdout.join('\n')).toContain('No local FamilySearch session');

    // Status with env token (text & JSON)
    const envTokenEnv: NodeJS.ProcessEnv = {
      ...env,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs_env_tok_text',
    };
    const envStatusTextCap = makeTestContext({ env: envTokenEnv });
    expect((await runFamilySearchCommand(['status'], envStatusTextCap.ctx)).exitCode).toBe(0);
    expect(envStatusTextCap.stdout.join('\n')).toContain('environment token');
    expect(envStatusTextCap.stdout.join('\n')).not.toContain('fs_env_tok_text');

    const envStatusJsonCap = makeTestContext({ env: envTokenEnv });
    expect((await runFamilySearchCommand(['status', '--json'], envStatusJsonCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(envStatusJsonCap.stdout.join('\n'))).toMatchObject({
      source: 'env',
      authenticated: true,
    });

    // OAuth login text output via callback hook
    const oauthHandler = createFamilySearchCommand({
      oauthCallbackHook: async ({ state }) => ({ code: 'code_ok', state }),
    });
    const loginTextCap = makeTestContext({ env, fetchHandler });
    expect((await oauthHandler(['login', '--mode', 'oauth'], loginTextCap.ctx)).exitCode).toBe(0);
    expect(loginTextCap.stdout.join('\n')).toContain('FamilySearch OAuth login succeeded');

    // Status text & verify text
    const activeStatusCap = makeTestContext({ env });
    expect((await oauthHandler(['status'], activeStatusCap.ctx)).exitCode).toBe(0);
    expect(activeStatusCap.stdout.join('\n')).toContain('active (oauth');

    const verifyTextCap = makeTestContext({ env, fetchHandler });
    expect((await oauthHandler(['status', '--verify'], verifyTextCap.ctx)).exitCode).toBe(0);
    expect(verifyTextCap.stdout.join('\n')).toContain('Alex Garcia');

    // Mode mismatch: stored oauth vs --mode browser
    const mismatchCap = makeTestContext({ env, fetchHandler });
    const mismatchRes = await oauthHandler(
      ['person', 'KWC1-234', '--mode', 'browser', '--json'],
      mismatchCap.ctx
    );
    expect(mismatchRes.exitCode).toBe(2);
    expect(JSON.parse(mismatchCap.stdout.join('\n'))).toMatchObject({
      error_code: 'INTERACTIVE_HUMAN_AUTH_REQUIRED',
    });

    // Person, sources, memories, download, search, record, catalog plain text outputs
    const personCap = makeTestContext({ env, fetchHandler });
    expect((await oauthHandler(['person', 'KWC1-234'], personCap.ctx)).exitCode).toBe(0);
    expect(personCap.stdout.join('\n')).toContain('Alden Mercer [KWC1-234]');
    expect(personCap.stdout.join('\n')).toContain('Parents: Sidney Jones [M2AB-345]');
    expect(personCap.stdout.join('\n')).toContain('Spouses: Clara Vance [L7XY-890]');
    expect(personCap.stdout.join('\n')).toContain('Children: Alex Garcia [N9CD-678]');

    const sourcesCap = makeTestContext({ env, fetchHandler });
    expect((await oauthHandler(['sources', 'KWC1-234'], sourcesCap.ctx)).exitCode).toBe(0);
    expect(sourcesCap.stdout.join('\n')).toContain('1900 United States Federal Census');

    const memoriesCap = makeTestContext({ env, fetchHandler });
    expect((await oauthHandler(['memories', 'KWC1-234'], memoriesCap.ctx)).exitCode).toBe(0);
    expect(memoriesCap.stdout.join('\n')).toContain('Alden Mercer Portrait 1910');

    const outPath = path.join(tmpDir, 'direct.jpg');
    const dlCap = makeTestContext({ env, fetchHandler });
    expect(
      (
        await oauthHandler(
          ['download', 'https://sg30p0.familysearchcdn.org/service/memories/98765432.jpg', '--out', outPath],
          dlCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(dlCap.stdout.join('\n')).toContain('SHA-256:');

    const searchCap = makeTestContext({ env, fetchHandler });
    expect(
      (await oauthHandler(['search', 'Alden Mercer', '--death-year', '1954'], searchCap.ctx)).exitCode
    ).toBe(0);
    expect(searchCap.stdout.join('\n')).toContain('Alden Mercer');

    const recCap = makeTestContext({ env, fetchHandler });
    expect((await oauthHandler(['record', 'ark:/61903/1:1:ABCD-1234'], recCap.ctx)).exitCode).toBe(0);
    expect(recCap.stdout.join('\n')).toContain('Collection: 1325221');

    const catCap = makeTestContext({ env, fetchHandler });
    expect(
      (await oauthHandler(['catalog', '--query', 'Probate', '--author', 'Kent'], catCap.ctx)).exitCode
    ).toBe(0);
    expect(catCap.stdout.join('\n')).toContain('Kent County, Michigan Probate Packets');

    // Logout text when session exists
    const logoutTextCap = makeTestContext({ env });
    expect((await oauthHandler(['logout'], logoutTextCap.ctx)).exitCode).toBe(0);
    expect(logoutTextCap.stdout.join('\n')).toContain('FamilySearch local session cleared');

    // Browser login text + mode mismatch (--mode oauth when only browser session exists)
    const browserHandler = createFamilySearchCommand({
      isInteractive: () => true,
      waitForEnter: async () => {},
      browserFactory: createFakeBrowserFactory(),
    });
    const bLoginText = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir } });
    expect((await browserHandler(['login', '--mode', 'browser'], bLoginText.ctx)).exitCode).toBe(0);
    expect(bLoginText.stdout.join('\n')).toContain('FamilySearch browser login succeeded');

    const bMismatchCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir } });
    expect(
      (await browserHandler(['person', 'KWC1-234', '--mode', 'oauth', '--json'], bMismatchCap.ctx)).exitCode
    ).toBe(2);
  });

  it('handles OAuth token errors, HTTP 404/204/500/HTML/invalid-JSON, and download validation errors', async () => {
    const cfgDir = makeTempDir('kinloom-fs-oauth-err-');
    const baseEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs_tok_err_test',
    };

    // Missing client id on OAuth login
    const noClientHandler = createFamilySearchCommand({
      oauthCallbackHook: async ({ state }) => ({ code: 'c', state }),
    });
    const noClientCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir } });
    expect((await noClientHandler(['login', '--mode', 'oauth'], noClientCap.ctx)).exitCode).toBe(2);

    // Invalid redirect-uri
    const badRedirCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir, KINLOOM_FAMILYSEARCH_CLIENT_ID: 'cid' },
    });
    expect(
      (
        await noClientHandler(
          ['login', '--mode', 'oauth', '--redirect-uri', 'https://evil.example.org/cb'],
          badRedirCap.ctx
        )
      ).exitCode
    ).toBe(2);
    const malformedRedirCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir, KINLOOM_FAMILYSEARCH_CLIENT_ID: 'cid' },
    });
    expect(
      (
        await noClientHandler(
          ['login', '--mode', 'oauth', '--redirect-uri', 'not-a-url'],
          malformedRedirCap.ctx
        )
      ).exitCode
    ).toBe(2);

    // OAuth callback error result
    const errCbHandler = createFamilySearchCommand({
      oauthCallbackHook: async () => ({ error: 'access_denied', errorDescription: 'Denied by user' }),
    });
    const errCbCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir, KINLOOM_FAMILYSEARCH_CLIENT_ID: 'cid' },
    });
    expect((await errCbHandler(['login', '--mode', 'oauth', '--json'], errCbCap.ctx)).exitCode).toBe(1);
    expect(JSON.parse(errCbCap.stdout.join('\n'))).toMatchObject({ error_code: 'OAUTH_ERROR' });

    // Token endpoint failures: HTTP 400, Imperva challenge, invalid JSON, missing access_token
    const tokenFailCases: Array<{ res: () => Response; code: string }> = [
      { res: () => new Response('Bad Request', { status: 400 }), code: 'OAUTH_ERROR' },
      {
        res: () =>
          new Response('<html><title>Pardon Our Interruption</title><body>visid_incap</body></html>', {
            status: 200,
          }),
        code: 'ANTI_BOT_CHALLENGE',
      },
      { res: () => new Response('not json', { status: 200 }), code: 'OAUTH_ERROR' },
      {
        res: () => new Response(JSON.stringify({ token_type: 'Bearer' }), { status: 200 }),
        code: 'OAUTH_ERROR',
      },
    ];
    for (const tc of tokenFailCases) {
      const cap = makeTestContext({
        env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir, KINLOOM_FAMILYSEARCH_CLIENT_ID: 'cid' },
        fetchHandler: () => tc.res(),
      });
      const r = await noClientHandler(['login', '--mode', 'oauth', '--json'], cap.ctx);
      expect(r.exitCode).toBe(1);
      expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({ error_code: tc.code });
    }

    // 404, 500, HTML page, invalid JSON, and 204 No Content on OAuth read commands
    const notFoundCap = makeTestContext({
      env: baseEnv,
      fetchHandler: () => new Response('Not Found', { status: 404 }),
    });
    expect((await runFamilySearchCommand(['person', 'KWC1-234'], notFoundCap.ctx)).exitCode).toBe(1);
    expect(notFoundCap.stderr.join('\n')).toContain('[NOT_FOUND]');

    const serverErrCap = makeTestContext({
      env: baseEnv,
      fetchHandler: () => new Response('Server error', { status: 500 }),
    });
    expect((await runFamilySearchCommand(['person', 'KWC1-234', '--json'], serverErrCap.ctx)).exitCode).toBe(
      1
    );
    expect(JSON.parse(serverErrCap.stdout.join('\n'))).toMatchObject({ error_code: 'TRANSPORT_ERROR' });

    const htmlErrCap = makeTestContext({
      env: baseEnv,
      fetchHandler: () =>
        new Response('<!doctype html><html><body>Unexpected HTML</body></html>', { status: 200 }),
    });
    expect((await runFamilySearchCommand(['person', 'KWC1-234', '--json'], htmlErrCap.ctx)).exitCode).toBe(1);

    const badJsonCap = makeTestContext({
      env: baseEnv,
      fetchHandler: () => new Response('{broken', { status: 200 }),
    });
    expect((await runFamilySearchCommand(['person', 'KWC1-234', '--json'], badJsonCap.ctx)).exitCode).toBe(1);

    const noContentCap = makeTestContext({
      env: baseEnv,
      fetchHandler: () => new Response(null, { status: 204 }),
    });
    expect((await runFamilySearchCommand(['sources', 'KWC1-234', '--json'], noContentCap.ctx)).exitCode).toBe(
      0
    );
    expect(JSON.parse(noContentCap.stdout.join('\n'))).toMatchObject({ total: 0, sources: [] });

    // Download errors: invalid memory ID, missing artifact URL, HTML binary response
    const badMemCap = makeTestContext({ env: baseEnv });
    expect(
      (
        await runFamilySearchCommand(
          ['download', '../bad', '--out', path.join(cfgDir, 'a.jpg'), '--json'],
          badMemCap.ctx
        )
      ).exitCode
    ).toBe(2);

    const noArtCap = makeTestContext({
      env: baseEnv,
      fetchHandler: () => new Response(JSON.stringify({ sourceDescriptions: [{}] }), { status: 200 }),
    });
    expect(
      (
        await runFamilySearchCommand(
          ['download', '99999', '--out', path.join(cfgDir, 'a.jpg'), '--json'],
          noArtCap.ctx
        )
      ).exitCode
    ).toBe(1);
    expect(JSON.parse(noArtCap.stdout.join('\n'))).toMatchObject({ error_code: 'NOT_FOUND' });

    const htmlBinCap = makeTestContext({
      env: baseEnv,
      fetchHandler: () => new Response('<!doctype html><html><body>Error</body></html>', { status: 200 }),
    });
    expect(
      (
        await runFamilySearchCommand(
          [
            'download',
            'https://sg30p0.familysearchcdn.org/a.jpg',
            '--out',
            path.join(cfgDir, 'a.jpg'),
            '--json',
          ],
          htmlBinCap.ctx
        )
      ).exitCode
    ).toBe(1);
  });

  it('handles browser transport HTTP 404/204/500/HTML/invalid-JSON, download errors, and session file corruption', async () => {
    const cfgDir = makeTempDir('kinloom-fs-browser-err-');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };

    // Corrupt and schema-mismatched session files load cleanly as null
    const sessionFile = path.join(cfgDir, 'session.json');
    fs.writeFileSync(sessionFile, '{not-json', 'utf8');
    expect(loadSession(env)).toBeNull();
    fs.writeFileSync(sessionFile, JSON.stringify({ schema: 2, mode: 'oauth', env: 'production' }), 'utf8');
    expect(loadSession(env)).toBeNull();
    fs.writeFileSync(sessionFile, JSON.stringify({ schema: 1, mode: 'oauth', env: 'bad' }), 'utf8');
    expect(loadSession(env)).toBeNull();
    fs.writeFileSync(sessionFile, JSON.stringify({ schema: 1, mode: 'oauth', env: 'production' }), 'utf8');
    expect(loadSession(env)).toBeNull();
    fs.writeFileSync(sessionFile, JSON.stringify({ schema: 1, mode: 'browser', env: 'production' }), 'utf8');
    expect(loadSession(env)).toBeNull();
    fs.writeFileSync(sessionFile, JSON.stringify({ schema: 1, mode: 'unknown', env: 'production' }), 'utf8');
    expect(loadSession(env)).toBeNull();

    // Save valid browser session for browser transport error tests
    saveSession(env, {
      schema: 1,
      mode: 'browser',
      env: 'production',
      cdp_url: 'http://127.0.0.1:9222',
      authenticated_at: '2026-12-04T18:00:00Z',
    });

    const mkBrowserResp = (
      status: number,
      body: string,
      url = 'https://www.familysearch.org/platform/test'
    ): HeadedBrowserFetchResponse => ({
      status,
      url,
      contentType: 'application/json',
      bodyBase64: Buffer.from(body).toString('base64'),
    });

    const b404 = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({ fetchOverride: () => mkBrowserResp(404, 'Not Found') }),
    });
    expect((await b404(['person', 'KWC1-234', '--json'], makeTestContext({ env }).ctx)).exitCode).toBe(1);

    const b204 = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({ fetchOverride: () => mkBrowserResp(204, '') }),
    });
    const b204Cap = makeTestContext({ env });
    expect((await b204(['sources', 'KWC1-234', '--json'], b204Cap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(b204Cap.stdout.join('\n'))).toMatchObject({ total: 0 });

    const b500 = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({ fetchOverride: () => mkBrowserResp(500, 'Boom') }),
    });
    expect((await b500(['person', 'KWC1-234', '--json'], makeTestContext({ env }).ctx)).exitCode).toBe(1);

    const bHtml = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        fetchOverride: () => mkBrowserResp(200, '<!doctype html><html><body>Oops</body></html>'),
      }),
    });
    expect((await bHtml(['person', 'KWC1-234', '--json'], makeTestContext({ env }).ctx)).exitCode).toBe(1);
    expect(
      (
        await bHtml(
          [
            'download',
            'https://sg30p0.familysearchcdn.org/a.jpg',
            '--out',
            path.join(cfgDir, 'x.jpg'),
            '--json',
          ],
          makeTestContext({ env }).ctx
        )
      ).exitCode
    ).toBe(1);

    const bBadJson = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({ fetchOverride: () => mkBrowserResp(200, '{bad') }),
    });
    expect((await bBadJson(['person', 'KWC1-234', '--json'], makeTestContext({ env }).ctx)).exitCode).toBe(1);

    const bDlBadId = createFamilySearchCommand({ browserFactory: createFakeBrowserFactory() });
    expect(
      (
        await bDlBadId(
          ['download', '../escape', '--out', path.join(cfgDir, 'x.jpg'), '--json'],
          makeTestContext({ env }).ctx
        )
      ).exitCode
    ).toBe(2);

    const bDlNoArt = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        fetchOverride: () => mkBrowserResp(200, JSON.stringify({ sourceDescriptions: [{}] })),
      }),
    });
    expect(
      (
        await bDlNoArt(
          ['download', '12345', '--out', path.join(cfgDir, 'x.jpg'), '--json'],
          makeTestContext({ env }).ctx
        )
      ).exitCode
    ).toBe(1);

    // Broken pipe and generic runtime error handling in entrypoint
    const brokenPipeCap = makeTestContext({ env });
    brokenPipeCap.ctx.io.stdout = () => {
      const err = new Error('write EPIPE') as Error & { code?: string };
      err.code = 'EPIPE';
      throw err;
    };
    expect((await runFamilySearchCommand(['--help'], brokenPipeCap.ctx)).exitCode).toBe(0);

    const genericErrHandler = createFamilySearchCommand({
      browserFactory: async () => {
        throw new Error('Unexpected socket collapse');
      },
    });
    const genericCap = makeTestContext({ env });
    expect((await genericErrHandler(['person', 'KWC1-234'], genericCap.ctx)).exitCode).toBe(1);
    expect(genericCap.stderr.join('\n')).toContain('Unexpected socket collapse');
  });

  it('covers sparse GEDCOM X payloads, parentChild relationships, encoded secrets, browser defaults, and loopback missing-code', async () => {
    const tmpDir = makeTempDir('kinloom-fs-edge-');

    // Session helper edge cases
    expect(resolveConfigDir({ HOME: tmpDir })).toBe(path.join(tmpDir, '.config', 'kinloom', 'familysearch'));
    expect(redactFamilySearchSecrets('token=abc%20def%2F1', ['', 'abc def/1'])).toBe('token=[REDACTED]');

    // Loopback server with missing code parameter
    const missingCodeServer = await startLoopbackCallbackServer({ callbackPath: '/cb', timeoutMs: 2000 });
    await fetch(`${missingCodeServer.redirectUri}?state=abc`);
    expect(await missingCodeServer.waitForCallback()).toEqual({
      error: 'missing_code',
      errorDescription: 'Callback did not include an authorization code.',
    });

    // OAuth login with explicit valid redirect-uri, browser open failure fallback, minimal token response (no refresh_token/expires_in)
    const cfgDir = path.join(tmpDir, 'oauth-min');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
      KINLOOM_FAMILYSEARCH_CLIENT_ID: 'min-client',
    };
    const minHandler = createFamilySearchCommand({
      isInteractive: () => true,
      openBrowser: async (url) => {
        const parsed = new URL(url);
        const redir = parsed.searchParams.get('redirect_uri')!;
        const state = parsed.searchParams.get('state')!;
        void fetch(`${redir}?code=ok_min&state=${encodeURIComponent(state)}`);
        throw new Error('xdg-open missing');
      },
    });
    const minCap = makeTestContext({
      env,
      fetchHandler: (url) => {
        if (url.includes('/token')) {
          return new Response(JSON.stringify({ access_token: 'min_tok_123' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('server err', { status: 500 });
      },
    });
    const minRes = await minHandler(
      ['login', '--mode', 'oauth', '--redirect-uri', 'http://127.0.0.1:0/cb', '--json'],
      minCap.ctx
    );
    expect(minRes.exitCode, minCap.stderr.join('\n')).toBe(0);
    expect(minCap.stderr.join('\n')).toContain('Could not open the system browser automatically');

    // Status of expired session in plain text
    saveSession(env, {
      schema: 1,
      mode: 'oauth',
      env: 'production',
      client_id: 'c',
      access_token: 'expired_tok_text',
      token_type: 'Bearer',
      obtained_at: '2026-12-01T00:00:00Z',
      expires_at: '2026-12-01T00:01:00Z',
    });
    const expTextCap = makeTestContext({ env, nowMs: () => Date.parse('2026-12-04T18:00:00Z') });
    expect((await runFamilySearchCommand(['status'], expTextCap.ctx)).exitCode).toBe(0);
    expect(expTextCap.stdout.join('\n')).toContain('expired');

    // Sparse GEDCOM X normalizer cases via OAuth transport
    const sparseEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: path.join(tmpDir, 'sparse'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'sparse_tok_1',
    };
    const sparseFetch = (url: string): Response => {
      if (url.includes('/platform/tree/persons/KWC1-234/sources')) {
        return new Response(JSON.stringify({ sourceDescriptions: [{ titles: 'Direct String Title' }] }), {
          status: 200,
        });
      }
      if (url.includes('/platform/tree/persons/KWC1-234/memories')) {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              {},
              { id: 'm1', mediaType: 'audio/mpeg', titles: [{ value: 'Oral History' }] },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/platform/tree/persons/KWC1-234')) {
        return new Response(
          JSON.stringify({
            persons: [
              { id: 'KWC1-234' },
              { id: 'M2AB-345', names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] },
            ],
            relationships: [
              {
                type: 'http://gedcomx.org/ParentChild',
                person1: { resource: 'https://api.familysearch.org/platform/tree/persons/M2AB-345' },
                person2: { resourceId: 'KWC1-234' },
              },
              {
                type: 'http://gedcomx.org/ParentChild',
                person1: { resourceId: 'KWC1-234' },
                person2: { resource: 'https://api.familysearch.org/platform/tree/persons/N9CD-678' },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/platform/tree/persons/P9ZZ-999')) {
        return new Response(JSON.stringify({ persons: [] }), { status: 200 });
      }
      if (url.includes('/platform/tree/ancestry')) {
        return new Response(JSON.stringify({ persons: [{}, { id: 'KWC1-234' }] }), { status: 200 });
      }
      if (url.includes('/platform/tree/search')) {
        return new Response(
          JSON.stringify({
            entries: [{ id: 'KWC1-234', title: 'Alden Mercer' }],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/platform/records/personas/ABCD-1234') || url.includes('/ark:/61903/1:1:ABCD-1234')) {
        return new Response(JSON.stringify({ persons: [{}] }), { status: 200 });
      }
      if (url.includes('/en/wiki/api.php')) {
        return new Response(
          JSON.stringify({ query: { search: [{ pageid: '77', title: 'Ohio Probate' }] } }),
          { status: 200 }
        );
      }
      if (url.includes('/service/search/catalog/v2/search')) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                titleno: '999',
                locality: 'Kent County',
                url: 'https://www.familysearch.org/search/catalog/999',
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const spPerson = makeTestContext({ env: sparseEnv, fetchHandler: sparseFetch });
    expect((await runFamilySearchCommand(['person', 'KWC1-234', '--json'], spPerson.ctx)).exitCode).toBe(0);
    expect(JSON.parse(spPerson.stdout.join('\n'))).toMatchObject({
      name: '(unknown name)',
      parents: [{ pid: 'M2AB-345', name: 'Sidney Jones' }],
      children: [{ pid: 'N9CD-678', name: null }],
    });

    const missingPerson = makeTestContext({ env: sparseEnv, fetchHandler: sparseFetch });
    expect((await runFamilySearchCommand(['person', 'P9ZZ-999', '--json'], missingPerson.ctx)).exitCode).toBe(
      1
    );

    const spSources = makeTestContext({ env: sparseEnv, fetchHandler: sparseFetch });
    expect((await runFamilySearchCommand(['sources', 'KWC1-234'], spSources.ctx)).exitCode).toBe(0);
    expect(spSources.stdout.join('\n')).toContain('Direct String Title');

    const spAnc = makeTestContext({ env: sparseEnv, fetchHandler: sparseFetch });
    expect((await runFamilySearchCommand(['ancestry', 'KWC1-234'], spAnc.ctx)).exitCode).toBe(0);
    expect(spAnc.stdout.join('\n')).toContain('0 person(s)');

    const spMem = makeTestContext({ env: sparseEnv, fetchHandler: sparseFetch });
    expect(
      (await runFamilySearchCommand(['memories', 'KWC1-234', '--type', 'audio'], spMem.ctx)).exitCode
    ).toBe(0);
    expect(spMem.stdout.join('\n')).toContain('(audio) Oral History');

    const spSearch = makeTestContext({ env: sparseEnv, fetchHandler: sparseFetch });
    expect(
      (
        await runFamilySearchCommand(
          ['search', '--scope', 'tree', '--query', 'Alden', '--json'],
          spSearch.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(spSearch.stdout.join('\n')).hits[0].url).toContain('/tree/person/details/KWC1-234');

    const spRec = makeTestContext({ env: sparseEnv, fetchHandler: sparseFetch });
    expect((await runFamilySearchCommand(['record', 'ark:/61903/1:1:ABCD-1234'], spRec.ctx)).exitCode).toBe(
      0
    );

    const spWiki = makeTestContext({ env: sparseEnv, fetchHandler: sparseFetch });
    expect(
      (await runFamilySearchCommand(['catalog', '--wiki', '--query', 'Ohio', '--json'], spWiki.ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(spWiki.stdout.join('\n')).items[0].id).toBe('77');

    const spCat = makeTestContext({ env: sparseEnv, fetchHandler: sparseFetch });
    expect(
      (await runFamilySearchCommand(['catalog', '--surname', 'Mercer', '--json'], spCat.ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(spCat.stdout.join('\n')).items[0].id).toBe('999');

    // Browser factory with empty contexts() and empty pages()
    const fakePage2 = {
      goto: async () => {},
      url: () => 'https://www.familysearch.org/tree/overview',
      content: async () => '<html></html>',
      evaluate: async <R, A>(fn: (arg: A) => Promise<R> | R, arg: A): Promise<R> => fn(arg),
      close: async () => {},
    };
    const emptyCtxPlaywright: PlaywrightHeadedModule = {
      chromium: {
        launchPersistentContext: async () => ({
          pages: () => [],
          newPage: async () => fakePage2,
          close: async () => {},
        }),
        connectOverCDP: async () => ({
          contexts: () => [],
          newContext: async () => ({
            pages: () => [],
            newPage: async () => fakePage2,
            close: async () => {},
          }),
          close: async () => {},
        }),
      },
    };
    const h1 = await defaultHeadedBrowserFactory({
      env: makeIsolatedTestEnv(),
      profileDir: path.join(tmpDir, 'p1'),
      timeoutMs: 1000,
      loadPlaywright: async () => emptyCtxPlaywright,
    });
    await h1.close();
    const h2 = await defaultHeadedBrowserFactory({
      env: makeIsolatedTestEnv(),
      profileDir: path.join(tmpDir, 'p2'),
      cdpUrl: 'http://127.0.0.1:9222',
      timeoutMs: 1000,
      loadPlaywright: async () => emptyCtxPlaywright,
    });
    await h2.close();
  });

  it('covers remaining normalizer fallbacks, auto-mode login selection, browser download failures, and session expiry helpers', async () => {
    const tmpDir = makeTempDir('kinloom-fs-cov-');
    const cfgDir = path.join(tmpDir, 'cfg');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };

    // Normalizer boundary fallbacks
    expect(normalizeCurrentUser(null)).toEqual({});
    expect(normalizeCurrentUser({ id: 'u1', displayName: 'Sidney Jones' })).toEqual({
      id: 'u1',
      contact_name: 'Sidney Jones',
      person_id: undefined,
    });
    expect(() =>
      normalizeRecordResponse(
        null,
        'ark:/61903/1:1:ABCD-1234',
        'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
        'oauth'
      )
    ).toThrow(/empty JSON/);
    expect(
      normalizePersonResponse(
        {
          persons: [{ id: 'KWC1-234' }, { id: 'L7XY-890', display: { name: 'Clara Vance' } }],
          relationships: [
            {
              type: 'http://gedcomx.org/Couple',
              person1: { resourceId: 'L7XY-890' },
              person2: { resourceId: 'KWC1-234' },
            },
          ],
        },
        'KWC1-234',
        'production',
        'oauth'
      ).spouses
    ).toEqual([
      {
        pid: 'L7XY-890',
        name: 'Clara Vance',
        relationship: 'spouse',
        living: null,
        lifespan: null,
        marriage_date: null,
        marriage_place: null,
      },
    ]);
    expect(
      normalizeSourcesResponse(
        {
          sourceDescriptions: [
            { id: 's1', titles: [{ value: 'Deed' }], attribution: { modified: '2026-01-01' } },
          ],
        },
        'KWC1-234',
        5,
        'production',
        'oauth'
      ).sources[0]?.modified
    ).toBe('2026-01-01');
    expect(
      normalizeMemoriesResponse(
        {
          sourceDescriptions: [
            { id: 'm9', about: 'https://sg30p0.familysearchcdn.org/m9.pdf', mediaType: 'application/pdf' },
          ],
        },
        'KWC1-234',
        'all',
        5,
        'production',
        'oauth'
      ).memories[0]?.artifact_url
    ).toBe('https://sg30p0.familysearchcdn.org/m9.pdf');
    expect(
      normalizeSearchResponse(
        { entries: [{ content: { gedcomx: { persons: [{ id: 'p9' }] } } }] },
        { scope: 'records', query: 'Mercer', limit: 5 },
        'production',
        'oauth'
      ).hits[0]?.name
    ).toBe('(unknown name)');
    expect(
      normalizeCatalogResponse(null, { query: 'Mercer', wiki: false, limit: 5 }, 'production', 'public').items
    ).toEqual([]);
    expect(
      normalizeCatalogResponse(null, { query: 'Mercer', wiki: true, limit: 5 }, 'production', 'public').items
    ).toEqual([]);
    expect(
      normalizePersonResponse(
        {
          persons: [{ id: 'KWC1-234', facts: [{ type: '' }] }],
          childAndParentsRelationships: [
            {
              father: { resource: 'https://api.familysearch.org/platform/tree/persons/M2AB-345' },
              mother: { resourceId: 'L7XY-890' },
              child: { resourceId: 'KWC1-234' },
            },
          ],
        },
        'KWC1-234',
        'production',
        'oauth'
      ).parents.map((p) => p.pid)
    ).toEqual(['M2AB-345', 'L7XY-890']);
    expect(
      normalizeRecordResponse(
        {
          sourceDescriptions: [
            {
              links: { 'digital-artifact': { href: 'https://www.familysearch.org/ark:/61903/3:1:IMG-1' } },
            },
          ],
          persons: [{ id: 'p2', principal: false }],
        },
        'ark:/61903/1:1:ABCD-1234',
        'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
        'oauth'
      )
    ).toMatchObject({
      title: 'ark:/61903/1:1:ABCD-1234',
      image_url: 'https://www.familysearch.org/ark:/61903/3:1:IMG-1',
    });
    expect(
      normalizeSearchResponse({ entries: [{}] }, { scope: 'records', limit: 5 }, 'production', 'oauth')
        .hits[0]
    ).toMatchObject({ name: '(untitled hit)', score: null, url: null });
    expect(
      buildSearchWebUrl('production', {
        scope: 'records',
        given: 'Alden',
        surname: 'Mercer',
        birthPlace: 'Michigan',
        birthYear: '1882',
        deathYear: '1954',
        collection: '1325221',
        query: 'printer',
        limit: 10,
      })
    ).toContain('f.collectionId=1325221');
    expect(buildSearchWebUrl('production', { scope: 'records', limit: 10 })).toBe(
      'https://www.familysearch.org/search/record/results'
    );
    expect(
      buildCatalogWebUrl('production', {
        query: 'Probate',
        place: 'Kent',
        surname: 'Mercer',
        author: 'Court',
        wiki: false,
        limit: 5,
      })
    ).toContain('author=Court');

    // Expiry helper edge cases + empty user object in session.json
    expect(
      isOAuthSessionExpired(
        {
          schema: 1,
          mode: 'oauth',
          env: 'production',
          client_id: 'c',
          access_token: 't',
          token_type: 'Bearer',
          obtained_at: '2026-12-01T00:00:00Z',
        },
        Date.now()
      )
    ).toBe(false);
    expect(
      isOAuthSessionExpired(
        {
          schema: 1,
          mode: 'oauth',
          env: 'production',
          client_id: 'c',
          access_token: 't',
          token_type: 'Bearer',
          obtained_at: '2026-12-01T00:00:00Z',
          expires_at: 'not-a-date',
        },
        Date.now()
      )
    ).toBe(false);
    saveSession(env, {
      schema: 1,
      mode: 'browser',
      env: 'production',
      authenticated_at: '2026-12-04T18:00:00Z',
      user: {},
    });
    expect(loadSession(env)?.user).toBeUndefined();

    // Auto-mode login picks browser when --cdp-url is passed
    const cdpLoginHandler = createFamilySearchCommand({
      isInteractive: () => true,
      waitForEnter: async () => {},
      browserFactory: createFakeBrowserFactory({
        fetchOverride: () => ({
          status: 500,
          url: 'https://www.familysearch.org/platform/users/current',
          contentType: 'text/plain',
          bodyBase64: Buffer.from('err').toString('base64'),
        }),
      }),
    });
    const cdpLoginCap = makeTestContext({ env });
    expect(
      (await cdpLoginHandler(['login', '--cdp-url', 'http://127.0.0.1:9222', '--json'], cdpLoginCap.ctx))
        .exitCode
    ).toBe(0);
    expect(JSON.parse(cdpLoginCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'browser',
      cdp_url: 'http://127.0.0.1:9222/',
    });

    // Browser download non-2xx error
    const bDl500Cap = makeTestContext({ env });
    expect(
      (
        await cdpLoginHandler(
          [
            'download',
            'https://sg30p0.familysearchcdn.org/a.jpg',
            '--out',
            path.join(tmpDir, 'fail.jpg'),
            '--json',
          ],
          bDl500Cap.ctx
        )
      ).exitCode
    ).toBe(1);

    // RecordRuntimeError catch branch in entrypoint
    const runtimeErrHandler = createFamilySearchCommand({
      browserFactory: async () => {
        throw new RecordRuntimeError('Simulated runtime failure', 3);
      },
    });
    const rtCap = makeTestContext({ env });
    expect((await runtimeErrHandler(['person', 'KWC1-234'], rtCap.ctx)).exitCode).toBe(3);
    expect(rtCap.stderr.join('\n')).toContain('Simulated runtime failure');

    // Non-JSON CliValidationError catch branch
    const badCmdCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['no-such-subcmd'], badCmdCap.ctx)).exitCode).toBe(2);
    expect(badCmdCap.stderr.join('\n')).toContain("No such command 'no-such-subcmd'");

    // defaultOpenSystemBrowser invokes OS opener via ctx.execFileImpl
    let openedArgs: { file: string; args: readonly string[] } | undefined;
    const openerCtx = createRecordContext({
      io: { stdout: () => {}, stderr: () => {} },
      env: makeIsolatedTestEnv(),
      execFileImpl: async (file, args) => {
        openedArgs = { file, args };
        return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
      },
    });
    await defaultOpenSystemBrowser('https://ident.familysearch.org/test', openerCtx);
    expect(openedArgs?.args).toContain('https://ident.familysearch.org/test');

    // Cloudflare cf-mitigated challenge on OAuth token endpoint and API read
    const cfHandler = createFamilySearchCommand({
      oauthCallbackHook: async ({ state }) => ({ code: 'code_cf', state }),
    });
    const cfTokenCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir, KINLOOM_FAMILYSEARCH_CLIENT_ID: 'cid' },
      fetchHandler: () =>
        new Response('Blocked', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        }),
    });
    expect(
      (
        await cfHandler(
          ['login', '--mode', 'oauth', '--redirect-uri', 'http://127.0.0.1:43210/cb', '--json'],
          cfTokenCap.ctx
        )
      ).exitCode
    ).toBe(1);
    expect(JSON.parse(cfTokenCap.stdout.join('\n'))).toMatchObject({ error_code: 'ANTI_BOT_CHALLENGE' });

    const cfReadCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir, KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok_cf' },
      fetchHandler: () =>
        new Response('Blocked', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        }),
    });
    expect((await runFamilySearchCommand(['person', 'KWC1-234', '--json'], cfReadCap.ctx)).exitCode).toBe(1);
    expect(JSON.parse(cfReadCap.stdout.join('\n'))).toMatchObject({ error_code: 'ANTI_BOT_CHALLENGE' });

    // Browser login propagates 401 from /platform/users/current as SESSION_EXPIRED
    const unauthBrowserLogin = createFamilySearchCommand({
      isInteractive: () => true,
      waitForEnter: async () => {},
      browserFactory: createFakeBrowserFactory({
        fetchOverride: () => ({
          status: 401,
          url: 'https://www.familysearch.org/platform/users/current',
          contentType: 'text/plain',
          bodyBase64: Buffer.from('Unauthorized').toString('base64'),
        }),
      }),
    });
    const unauthLoginCap = makeTestContext({ env });
    expect(
      (await unauthBrowserLogin(['login', '--mode', 'browser', '--json'], unauthLoginCap.ctx)).exitCode
    ).toBe(1);
    expect(JSON.parse(unauthLoginCap.stdout.join('\n'))).toMatchObject({ error_code: 'SESSION_EXPIRED' });

    // Exercise actual fetchInContext base64 encoding inside wrapPlaywrightPage
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(Buffer.from('{"ok":true}'), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    try {
      const liveEvalPage = {
        goto: async () => {},
        url: () => 'https://www.familysearch.org/tree/overview',
        content: async () => '<html></html>',
        evaluate: async <R, A>(fn: (arg: A) => Promise<R> | R, arg: A): Promise<R> => fn(arg),
        close: async () => {},
      };
      const evalHandle = await defaultHeadedBrowserFactory({
        env: makeIsolatedTestEnv(),
        profileDir: path.join(tmpDir, 'eval-prof'),
        timeoutMs: 2000,
        loadPlaywright: async () => ({
          chromium: {
            launchPersistentContext: async () => ({
              pages: () => [liveEvalPage],
              newPage: async () => liveEvalPage,
              close: async () => {},
            }),
            connectOverCDP: async () => ({
              contexts: () => [],
              newContext: async () => ({
                pages: () => [],
                newPage: async () => liveEvalPage,
                close: async () => {},
              }),
              close: async () => {},
            }),
          },
        }),
      });
      const fetched = await evalHandle.fetchInContext(
        'https://www.familysearch.org/platform/users/current',
        'application/json',
        2000
      );
      expect(fetched.status).toBe(200);
      expect(Buffer.from(fetched.bodyBase64, 'base64').toString('utf8')).toBe('{"ok":true}');
      await evalHandle.close();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('Chrome DevToolsActivePort auto-attach, direct CDP commands, and tab reuse', () => {
  it('resolves DevToolsActivePort across Linux/macOS paths, handles missing/malformed files, and enforces localhost', () => {
    const tmpDir = makeTempDir('kinloom-fs-cdp-auto-');
    const xdgDir = path.join(tmpDir, 'xdg');
    const homeDir = path.join(tmpDir, 'home');

    const linuxPaths = getDefaultDevToolsActivePortPaths({ XDG_CONFIG_HOME: xdgDir, HOME: homeDir }, 'linux');
    expect(linuxPaths).toEqual([
      path.join(xdgDir, 'google-chrome', 'DevToolsActivePort'),
      path.join(xdgDir, 'chromium', 'DevToolsActivePort'),
      path.join(xdgDir, 'BraveSoftware', 'Brave-Browser', 'DevToolsActivePort'),
      path.join(homeDir, '.config', 'google-chrome', 'DevToolsActivePort'),
      path.join(homeDir, '.config', 'chromium', 'DevToolsActivePort'),
      path.join(homeDir, '.config', 'BraveSoftware', 'Brave-Browser', 'DevToolsActivePort'),
    ]);

    const dedupLinuxPaths = getDefaultDevToolsActivePortPaths(
      { XDG_CONFIG_HOME: path.join(homeDir, '.config'), HOME: homeDir },
      'linux'
    );
    expect(dedupLinuxPaths).toHaveLength(3);

    const macPaths = getDefaultDevToolsActivePortPaths({ HOME: homeDir }, 'darwin');
    expect(macPaths).toEqual([
      path.join(homeDir, 'Library', 'Application Support', 'Google', 'Chrome', 'DevToolsActivePort'),
      path.join(homeDir, 'Library', 'Application Support', 'Chromium', 'DevToolsActivePort'),
    ]);

    // Missing DevToolsActivePort throws BROWSER_UNAVAILABLE with actionable instructions.
    expect(() =>
      resolveCdpEndpoint('auto', { env: { XDG_CONFIG_HOME: xdgDir, HOME: homeDir }, platform: 'linux' })
    ).toThrow(/chrome:\/\/inspect\/#remote-debugging/);

    // Valid DevToolsActivePort under XDG_CONFIG_HOME resolves to ws://127.0.0.1:<port><wsPath>.
    const chromePortFile = path.join(xdgDir, 'google-chrome', 'DevToolsActivePort');
    fs.mkdirSync(path.dirname(chromePortFile), { recursive: true });
    fs.writeFileSync(chromePortFile, '41234\r\n/devtools/browser/1111-2222-3333\r\n', 'utf8');
    expect(
      resolveCdpEndpoint('AUTO', { env: { XDG_CONFIG_HOME: xdgDir, HOME: homeDir }, platform: 'linux' })
    ).toBe('ws://127.0.0.1:41234/devtools/browser/1111-2222-3333');

    // Falls back to next valid browser file when first candidate is malformed.
    expect(
      resolveCdpEndpoint('auto', {
        candidatePaths: ['/fake/bad', '/fake/good'],
        readFileSync: (p) =>
          p === '/fake/bad' ? 'not-a-port\n/devtools/browser/a\n' : '9222\n/devtools/browser/ok-guid\n',
      })
    ).toBe('ws://127.0.0.1:9222/devtools/browser/ok-guid');

    // Malformed port/path errors report BROWSER_UNAVAILABLE.
    for (const badContent of [
      'abc\n/devtools/browser/guid\n',
      '0\n/devtools/browser/guid\n',
      '70000\n/devtools/browser/guid\n',
      '9222\n/wrong/path\n',
      '9222\n/devtools/browser/\n',
      '9222\n/devtools/browser/has space\n',
    ]) {
      expect(() =>
        resolveCdpEndpoint('auto', {
          candidatePaths: ['/fake/DevToolsActivePort'],
          readFileSync: () => badContent,
        })
      ).toThrow(/Malformed DevToolsActivePort/);
    }

    // Explicit URLs still enforce localhost only.
    expect(resolveCdpEndpoint('http://127.0.0.1:9222')).toBe('http://127.0.0.1:9222/');
    expect(() => resolveCdpEndpoint('http://192.168.1.99:9222')).toThrow(/Refused remote --cdp-url/);
  });

  it('persists cdp_url: "auto" on login and resolves fresh DevToolsActivePort dynamically across Chrome restarts', async () => {
    const tmpDir = makeTempDir('kinloom-fs-cdp-persist-');
    const cfgDir = path.join(tmpDir, 'cfg');
    const xdgDir = path.join(tmpDir, 'xdg');
    const portFile = path.join(xdgDir, 'google-chrome', 'DevToolsActivePort');
    fs.mkdirSync(path.dirname(portFile), { recursive: true });
    fs.writeFileSync(portFile, '43001\n/devtools/browser/session-a\n', 'utf8');

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
      XDG_CONFIG_HOME: xdgDir,
      HOME: tmpDir,
    };

    const seenEndpoints: string[] = [];
    const seenTimeouts: number[] = [];
    const baseFactory = createFakeBrowserFactory();
    const handler = createFamilySearchCommand({
      isInteractive: () => true,
      waitForEnter: async () => {},
      browserFactory: async (opts) => {
        if (opts.cdpUrl) seenEndpoints.push(opts.cdpUrl);
        seenTimeouts.push(opts.timeoutMs);
        return baseFactory(opts);
      },
    });

    const loginCap = makeTestContext({ env });
    const loginRes = await handler(
      ['login', '--mode', 'browser', '--cdp-url', 'auto', '--json'],
      loginCap.ctx
    );
    expect(loginRes.exitCode, loginCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(loginCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'browser',
      cdp_url: 'auto',
    });
    expect(loadSession(env)).toMatchObject({
      mode: 'browser',
      cdp_url: 'auto',
    });
    expect(seenEndpoints).toEqual(['ws://127.0.0.1:43001/devtools/browser/session-a']);

    // Simulate Chrome restart with a new ephemeral port and browser GUID.
    fs.writeFileSync(portFile, '45999\n/devtools/browser/session-b\n', 'utf8');
    const personCap = makeTestContext({ env });
    const personRes = await handler(['person', 'KWC1-234', '--json'], personCap.ctx);
    expect(personRes.exitCode, personCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(personCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      transport: 'browser',
    });
    expect(seenEndpoints).toEqual([
      'ws://127.0.0.1:43001/devtools/browser/session-a',
      'ws://127.0.0.1:45999/devtools/browser/session-b',
    ]);
    expect(seenTimeouts[1]).toBe(DEFAULT_CDP_CONNECT_TIMEOUT_MS);

    // Case-insensitive "AUTO" stored in session.json normalizes to "auto".
    saveSession(env, {
      schema: 1,
      mode: 'browser',
      env: 'production',
      cdp_url: 'AUTO',
      authenticated_at: '2026-12-04T18:00:00Z',
    });
    expect(loadSession(env)).toMatchObject({ mode: 'browser', cdp_url: 'auto' });
  });

  it('supports direct --cdp-url and KINLOOM_FAMILYSEARCH_CDP_URL on status and all read commands without session.json', async () => {
    const tmpDir = makeTempDir('kinloom-fs-direct-cdp-');
    const cfgDir = path.join(tmpDir, 'cfg');
    const xdgDir = path.join(tmpDir, 'xdg');
    const portFile = path.join(xdgDir, 'google-chrome', 'DevToolsActivePort');
    fs.mkdirSync(path.dirname(portFile), { recursive: true });
    fs.writeFileSync(portFile, '44111\n/devtools/browser/direct-guid\n', 'utf8');

    const baseEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
      XDG_CONFIG_HOME: xdgDir,
      HOME: tmpDir,
      KINLOOM_NON_INTERACTIVE: '1',
    };

    const capturedConnects: Array<{ cdpUrl?: string | undefined; timeoutMs: number }> = [];
    const baseFactory = createFakeBrowserFactory();
    const handler = createFamilySearchCommand({
      browserFactory: async (opts) => {
        capturedConnects.push({ cdpUrl: opts.cdpUrl, timeoutMs: opts.timeoutMs });
        return baseFactory(opts);
      },
    });

    // Without session.json and without CDP URL, fail-fast INTERACTIVE_HUMAN_AUTH_REQUIRED is preserved.
    const noCdpCap = makeTestContext({ env: baseEnv });
    const noCdpRes = await handler(['status', '--verify', '--json'], noCdpCap.ctx);
    expect(noCdpRes.exitCode).toBe(2);
    expect(JSON.parse(noCdpCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INTERACTIVE_HUMAN_AUTH_REQUIRED',
      requires_interactive_human: true,
    });

    // With --mode oauth and --cdp-url auto (and no OAuth session), fail-fast is preserved.
    const oauthModeCap = makeTestContext({ env: baseEnv });
    expect(
      (
        await handler(
          ['person', 'KWC1-234', '--mode', 'oauth', '--cdp-url', 'auto', '--json'],
          oauthModeCap.ctx
        )
      ).exitCode
    ).toBe(2);

    // status (without --verify) reports unverified CDP source for both CLI flag and env var.
    const statusCliCap = makeTestContext({ env: baseEnv });
    expect((await handler(['status', '--cdp-url', 'auto', '--json'], statusCliCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(statusCliCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      verified: false,
      source: 'cdp',
      mode: 'browser',
      cdp_url: 'auto',
    });

    const statusEnvTextCap = makeTestContext({
      env: { ...baseEnv, KINLOOM_FAMILYSEARCH_CDP_URL: 'auto' },
    });
    expect((await handler(['status'], statusEnvTextCap.ctx)).exitCode).toBe(0);
    expect(statusEnvTextCap.stdout.join('\n')).toContain('active via Chrome CDP');

    // status --verify works directly with --cdp-url auto and 60s timeout without session.json.
    const verifyCap = makeTestContext({ env: baseEnv });
    expect(
      (await handler(['status', '--verify', '--cdp-url', 'auto', '--json'], verifyCap.ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(verifyCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      verified: true,
      mode: 'browser',
      user: { contact_name: 'Alex Garcia' },
    });
    expect(capturedConnects[0]).toEqual({
      cdpUrl: 'ws://127.0.0.1:44111/devtools/browser/direct-guid',
      timeoutMs: DEFAULT_CDP_CONNECT_TIMEOUT_MS,
    });

    // All 8 read subcommands accept --cdp-url auto directly without session.json.
    const readCases: string[][] = [
      ['person', 'KWC1-234', '--cdp-url', 'auto', '--json'],
      ['sources', 'KWC1-234', '--cdp-url', 'auto', '--json'],
      ['ancestry', 'L7XY-890', '--generations', '2', '--cdp-url', 'auto', '--json'],
      ['memories', 'KWC1-234', '--cdp-url', 'auto', '--json'],
      ['download', '98765432', '--out', path.join(tmpDir, 'direct.jpg'), '--cdp-url', 'auto', '--json'],
      ['search', '--surname', 'Mercer', '--cdp-url', 'auto', '--json'],
      ['record', 'ark:/61903/1:1:ABCD-1234', '--cdp-url', 'auto', '--json'],
      ['catalog', '--place', 'Kent County', '--cdp-url', 'auto', '--json'],
    ];
    const directFetchHandler = createFakeOAuthFetch();
    for (const args of readCases) {
      const cap = makeTestContext({ env: baseEnv, fetchHandler: directFetchHandler });
      const res = await handler(args, cap.ctx);
      expect(res.exitCode, `${args.join(' ')}: ${cap.stderr.join('\n')}`).toBe(0);
      expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({ ok: true, transport: 'browser' });
    }

    // KINLOOM_FAMILYSEARCH_CDP_URL works without CLI flag or session.json, and with --mode browser over stored OAuth.
    const envCdpCap = makeTestContext({ env: { ...baseEnv, KINLOOM_FAMILYSEARCH_CDP_URL: 'auto' } });
    expect((await handler(['person', 'KWC1-234', '--json'], envCdpCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(envCdpCap.stdout.join('\n'))).toMatchObject({ ok: true, transport: 'browser' });

    saveSession(baseEnv, {
      schema: 1,
      mode: 'oauth',
      env: 'production',
      client_id: 'cid',
      access_token: 'tok',
      token_type: 'Bearer',
      obtained_at: '2026-12-04T18:00:00Z',
    });
    const envOverOAuthCap = makeTestContext({ env: { ...baseEnv, KINLOOM_FAMILYSEARCH_CDP_URL: 'auto' } });
    expect(
      (await handler(['person', 'KWC1-234', '--mode', 'browser', '--json'], envOverOAuthCap.ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(envOverOAuthCap.stdout.join('\n'))).toMatchObject({ ok: true, transport: 'browser' });
  });

  it('reuses an open familysearch.org tab without goto or closing it, and disconnects CDP cleanly', async () => {
    const tmpDir = makeTempDir('kinloom-fs-tab-reuse-');
    const xdgDir = path.join(tmpDir, 'xdg');
    const portFile = path.join(xdgDir, 'google-chrome', 'DevToolsActivePort');
    fs.mkdirSync(path.dirname(portFile), { recursive: true });
    fs.writeFileSync(portFile, '44222\n/devtools/browser/reuse-guid\n', 'utf8');

    expect(
      isReusableFamilySearchPageUrl(
        'https://www.familysearch.org/tree/person/details/KWC1-234',
        'https://www.familysearch.org'
      )
    ).toBe(true);
    expect(
      isReusableFamilySearchPageUrl(
        'https://ident.familysearch.org/cis-web/oauth2/v3/authorization',
        'https://www.familysearch.org'
      )
    ).toBe(false);
    expect(
      isReusableFamilySearchPageUrl(
        'https://www.familysearch.org/auth/familysearch/login',
        'https://www.familysearch.org'
      )
    ).toBe(false);
    expect(isReusableFamilySearchPageUrl('about:blank', 'https://www.familysearch.org')).toBe(false);
    expect(isReusableFamilySearchPageUrl('not-a-url', 'https://www.familysearch.org')).toBe(false);

    const oauthFetch = createFakeOAuthFetch();
    let gotoCalls = 0;
    let reusedTabClosed = false;
    let newPageCalls = 0;
    let browserClosed = false;
    let capturedTimeout: number | undefined;

    const otherTab = {
      goto: async () => {},
      url: () => 'https://example.com/notes',
      content: async () => '<html><body>Notes</body></html>',
      evaluate: async <R, A>(_fn: (arg: A) => Promise<R> | R, _arg: A): Promise<R> => ({}) as R,
      close: async () => {},
    };
    const identTab = {
      goto: async () => {},
      url: () => 'https://ident.familysearch.org/cis-web/oauth2/v3/authorization',
      content: async () => '<html><title>Sign In</title></html>',
      evaluate: async <R, A>(_fn: (arg: A) => Promise<R> | R, _arg: A): Promise<R> => ({}) as R,
      close: async () => {},
    };
    const existingFsTab = {
      goto: async () => {
        gotoCalls += 1;
      },
      url: () => 'https://www.familysearch.org/tree/person/details/KWC1-234',
      content: async () => '<html><title>Alden Mercer — FamilySearch</title><body>Signed in</body></html>',
      evaluate: async <R, A>(_fn: (arg: A) => Promise<R> | R, arg: A): Promise<R> => {
        const req = arg as { readonly url: string };
        const res = oauthFetch(req.url, undefined);
        const bytes = Buffer.from(await res.arrayBuffer());
        return {
          status: res.status,
          url: req.url,
          contentType: res.headers.get('content-type') ?? 'application/octet-stream',
          bodyBase64: bytes.toString('base64'),
        } as unknown as R;
      },
      close: async () => {
        reusedTabClosed = true;
      },
    };

    const fakePlaywright: PlaywrightHeadedModule = {
      chromium: {
        launchPersistentContext: async () => {
          throw new Error('should not launch persistent browser');
        },
        connectOverCDP: async (_endpoint, opts) => {
          capturedTimeout = opts?.timeout;
          return {
            contexts: () => [
              {
                pages: () => [otherTab, identTab, existingFsTab],
                newPage: async () => {
                  newPageCalls += 1;
                  return existingFsTab;
                },
                close: async () => {},
              },
            ],
            newContext: async () => {
              throw new Error('should not create context');
            },
            close: async () => {
              browserClosed = true;
            },
          };
        },
      },
    };

    const handler = createFamilySearchCommand({
      browserFactory: (opts) =>
        defaultHeadedBrowserFactory({
          ...opts,
          loadPlaywright: async () => fakePlaywright,
        }),
    });

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: path.join(tmpDir, 'cfg'),
      XDG_CONFIG_HOME: xdgDir,
      HOME: tmpDir,
    };
    const cap = makeTestContext({ env });
    const res = await handler(['person', 'KWC1-234', '--cdp-url', 'auto', '--json'], cap.ctx);
    expect(res.exitCode, cap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      name: 'Alden Mercer',
      transport: 'browser',
    });
    expect(capturedTimeout).toBe(DEFAULT_CDP_CONNECT_TIMEOUT_MS);
    expect(newPageCalls).toBe(0);
    expect(gotoCalls).toBe(0);
    expect(reusedTabClosed).toBe(false);
    expect(browserClosed).toBe(true);
  });

  it('opens and closes a temporary tab and still disconnects CDP when no familysearch.org tab is open', async () => {
    const tmpDir = makeTempDir('kinloom-fs-temp-tab-');
    const oauthFetch = createFakeOAuthFetch();
    let tempUrl = 'about:blank';
    let gotoCalls = 0;
    let tempClosed = false;
    let browserClosed = false;

    const tempTab = {
      goto: async (url: string) => {
        gotoCalls += 1;
        tempUrl = url;
      },
      url: () => tempUrl,
      content: async () => '<html><title>FamilySearch Tree</title><body>Signed in</body></html>',
      evaluate: async <R, A>(_fn: (arg: A) => Promise<R> | R, arg: A): Promise<R> => {
        const req = arg as { readonly url: string };
        const res = oauthFetch(req.url, undefined);
        const bytes = Buffer.from(await res.arrayBuffer());
        return {
          status: res.status,
          url: req.url,
          contentType: res.headers.get('content-type') ?? 'application/octet-stream',
          bodyBase64: bytes.toString('base64'),
        } as unknown as R;
      },
      close: async () => {
        tempClosed = true;
      },
    };

    const fakePlaywright: PlaywrightHeadedModule = {
      chromium: {
        launchPersistentContext: async () => {
          throw new Error('should not launch persistent browser');
        },
        connectOverCDP: async () => ({
          contexts: () => [
            {
              pages: () => [
                {
                  goto: async () => {},
                  url: () => 'https://ident.familysearch.org/cis-web/oauth2/v3/authorization',
                  content: async () => '<html><title>Sign In</title></html>',
                  evaluate: async <R, A>(_fn: (arg: A) => Promise<R> | R, _arg: A): Promise<R> => ({}) as R,
                  close: async () => {},
                },
              ],
              newPage: async () => tempTab,
              close: async () => {},
            },
          ],
          newContext: async () => {
            throw new Error('should not create context');
          },
          close: async () => {
            browserClosed = true;
          },
        }),
      },
    };

    const handler = createFamilySearchCommand({
      browserFactory: (opts) =>
        defaultHeadedBrowserFactory({
          ...opts,
          loadPlaywright: async () => fakePlaywright,
        }),
    });

    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: path.join(tmpDir, 'cfg') };
    const cap = makeTestContext({ env });
    const res = await handler(
      ['person', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      cap.ctx
    );
    expect(res.exitCode, cap.stderr.join('\n')).toBe(0);
    expect(gotoCalls).toBe(1);
    expect(tempClosed).toBe(true);
    expect(browserClosed).toBe(true);
  });
});

describe('in-page fssessionid Bearer attachment and /service/* cookie fallback', () => {
  it('attaches fssessionid as Authorization Bearer only on *.familysearch.org /platform/ and /service/ requests without leaking it', async () => {
    const tmpDir = makeTempDir('kinloom-fs-bearer-');
    const secretSessionId = 'fs_cookie_secret_884422';
    const capturedRequests: Array<{
      readonly url: string;
      readonly credentials: RequestInit['credentials'];
      readonly authorization: string | null;
      readonly accept: string | null;
    }> = [];

    const origFetch = globalThis.fetch;
    const globalWithDoc = globalThis as { document?: { cookie: string } | undefined };
    const hadDocument = 'document' in globalWithDoc;
    const origDocument = globalWithDoc.document;

    globalWithDoc.document = {
      cookie: `other=value; malformed_entry; fssessionid=${encodeURIComponent(secretSessionId)}; theme=dark`,
    };
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      capturedRequests.push({
        url,
        credentials: init?.credentials,
        authorization: headers.get('authorization'),
        accept: headers.get('accept'),
      });
      if (url.includes('/platform/tree/persons/KWC1-234')) {
        return new Response(JSON.stringify(PERSON_DECEASED_FIXTURE), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const livePage = {
        goto: async () => {},
        url: () => 'https://www.familysearch.org/en/home/portal/',
        content: async () => '<html><title>FamilySearch Portal</title><body>Signed in</body></html>',
        evaluate: async <R, A>(fn: (arg: A) => Promise<R> | R, arg: A): Promise<R> => fn(arg),
        close: async () => {},
      };
      const fakePlaywright: PlaywrightHeadedModule = {
        chromium: {
          launchPersistentContext: async () => ({
            pages: () => [livePage],
            newPage: async () => livePage,
            close: async () => {},
          }),
          connectOverCDP: async () => ({
            contexts: () => [
              {
                pages: () => [livePage],
                newPage: async () => livePage,
                close: async () => {},
              },
            ],
            newContext: async () => {
              throw new Error('should not create context');
            },
            close: async () => {},
          }),
        },
      };

      const handle = await defaultHeadedBrowserFactory({
        env: makeIsolatedTestEnv(),
        profileDir: path.join(tmpDir, 'prof'),
        cdpUrl: 'http://127.0.0.1:9222',
        timeoutMs: 2000,
        loadPlaywright: async () => fakePlaywright,
      });

      const platformRes = await handle.fetchInContext(
        'https://www.familysearch.org/platform/users/current',
        'application/x-gedcomx-v1+json',
        2000
      );
      const serviceRes = await handle.fetchInContext(
        'https://www.familysearch.org/service/tree/tree-data/current-user',
        'application/json',
        2000
      );
      const cdnRes = await handle.fetchInContext(
        'https://sg30p0.familysearchcdn.org/service/memories/98765432.jpg',
        '*/*',
        2000
      );
      const arkRes = await handle.fetchInContext(
        'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
        'application/x-gedcomx-v1+json',
        2000
      );
      const storageRes = await handle.fetchInContext(
        'https://sg30p0.familysearch.org/service/records/storage/dascloud/patron/v2/tok-1/dist.jpg?ctx=ArtCtxPublic',
        '*/*',
        2000
      );

      // Token must never be returned out of page.evaluate().
      expect(JSON.stringify([platformRes, serviceRes, cdnRes, arkRes, storageRes])).not.toContain(
        secretSessionId
      );

      expect(capturedRequests).toEqual([
        {
          url: 'https://www.familysearch.org/platform/users/current',
          credentials: 'include',
          authorization: `Bearer ${secretSessionId}`,
          accept: 'application/x-gedcomx-v1+json',
        },
        {
          url: 'https://www.familysearch.org/service/tree/tree-data/current-user',
          credentials: 'include',
          authorization: `Bearer ${secretSessionId}`,
          accept: 'application/json',
        },
        {
          url: 'https://sg30p0.familysearchcdn.org/service/memories/98765432.jpg',
          credentials: 'include',
          authorization: null,
          accept: '*/*',
        },
        {
          url: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
          credentials: 'include',
          authorization: `Bearer ${secretSessionId}`,
          accept: 'application/x-gedcomx-v1+json',
        },
        {
          url: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/patron/v2/tok-1/dist.jpg?ctx=ArtCtxPublic',
          credentials: 'include',
          authorization: null,
          accept: '*/*',
        },
      ]);

      // Malformed percent-encoding in fssessionid falls back to raw cookie value.
      globalWithDoc.document = { cookie: 'fssessionid=raw%ZZtoken' };
      await handle.fetchInContext(
        'https://www.familysearch.org/platform/users/current',
        'application/json',
        2000
      );
      expect(capturedRequests.at(-1)?.authorization).toBe('Bearer raw%ZZtoken');

      // Empty fssessionid omits Authorization header.
      globalWithDoc.document = { cookie: 'fssessionid= ; other=1' };
      await handle.fetchInContext(
        'https://www.familysearch.org/platform/users/current',
        'application/json',
        2000
      );
      expect(capturedRequests.at(-1)?.authorization).toBeNull();
      await handle.close();

      // End-to-end CLI command with live fssessionid never leaks secret to stdout, stderr, or JSON.
      globalWithDoc.document = { cookie: `fssessionid=${secretSessionId}` };
      const handler = createFamilySearchCommand({
        browserFactory: (opts) =>
          defaultHeadedBrowserFactory({
            ...opts,
            loadPlaywright: async () => fakePlaywright,
          }),
      });
      const cap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: path.join(tmpDir, 'cfg') } });
      const res = await handler(
        ['person', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
        cap.ctx
      );
      expect(res.exitCode, cap.stderr.join('\n')).toBe(0);
      const output = `${cap.stdout.join('\n')}\n${cap.stderr.join('\n')}`;
      expect(output).not.toContain(secretSessionId);
      expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
        ok: true,
        pid: 'KWC1-234',
        name: 'Alden Mercer',
        transport: 'browser',
      });
    } finally {
      globalThis.fetch = origFetch;
      if (hadDocument) {
        globalWithDoc.document = origDocument;
      } else {
        delete globalWithDoc.document;
      }
    }

    expect(redactFamilySearchSecrets('fssessionid=tok_12345')).toBe('fssessionid=[REDACTED]');
  });

  it('falls back to cookie-authenticated /service/* endpoints when /platform/* returns HTTP 401 or 403', async () => {
    const tmpDir = makeTempDir('kinloom-fs-service-fallback-');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };
    const seenUrls: string[] = [];
    let useSourceReferencesEndpoint = false;

    const handler = createFamilySearchCommand({
      isInteractive: () => true,
      waitForEnter: async () => {},
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://www.familysearch.org/en/home/portal/',
        landingHtml: '<html><title>FamilySearch Portal</title><body>Signed in</body></html>',
        fetchOverride: (url) => {
          seenUrls.push(url);
          if (url.includes('/platform/')) {
            return {
              status: useSourceReferencesEndpoint ? 403 : 401,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{"error":"unauthorized"}').toString('base64'),
            };
          }
          if (url.endsWith('/service/tree/tree-data/current-user')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  status: 'OK',
                  data: {
                    user: {
                      cisId: 'cis.user.42',
                      displayName: 'Zhang Wei',
                      personId: 'kwc1-234',
                    },
                  },
                })
              ).toString('base64'),
            };
          }
          if (url.endsWith('/service/tree/tree-data/v8/person/KWC1-234/all')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  status: 'OK',
                  data: {
                    id: 'KWC1-234',
                    nameConclusion: {
                      details: { nameForms: [{ fullText: 'Alden Mercer' }] },
                    },
                    gender: 'MALE',
                    living: false,
                    lifeSpan: '1882-1954',
                    birth: {
                      date: { originalText: '14 March 1882' },
                      place: { originalText: 'Grand Rapids, Kent, Michigan, United States' },
                    },
                    death: {
                      date: { localizedText: '8 November 1954' },
                      place: { localizedText: 'Lansing, Ingham, Michigan, United States' },
                    },
                    burial: {
                      dateText: '11 November 1954',
                      placeText: 'Lansing, Ingham, Michigan, United States',
                    },
                    otherFacts: [
                      {
                        conclusionType: 'http://gedcomx.org/Occupation',
                        details: { description: 'Printer' },
                      },
                    ],
                    familiesAsChild: [
                      {
                        father: { id: 'M2AB-345', name: 'Sidney Jones' },
                        mother: { personId: 'P4EF-111', fullName: 'Clara Vance' },
                      },
                    ],
                    familiesAsParent: [
                      {
                        parent1: { id: 'KWC1-234', name: 'Alden Mercer' },
                        parent2: { id: 'L7XY-890', displayName: 'Zhang Wei' },
                        children: [{ id: 'N9CD-678', name: 'Alex Garcia' }],
                      },
                    ],
                  },
                })
              ).toString('base64'),
            };
          }
          if (url.endsWith('/service/tree/tree-data/v8/person/KWC1-234/sources')) {
            if (useSourceReferencesEndpoint) {
              return {
                status: 404,
                url,
                contentType: 'application/json',
                bodyBase64: Buffer.from('{"error":"not_found"}').toString('base64'),
              };
            }
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  data: {
                    sources: [
                      {
                        sourceId: 'SRC-1',
                        title: '1900 United States Federal Census',
                        citation: '1900 U.S. census, Kent County, Michigan, ED 42, sheet 3B.',
                        uri: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
                        notes: ['Enumerated in Ward 3.', { text: 'Original microfilm verified.' }],
                        modifiedDate: 1700000000000,
                      },
                    ],
                  },
                })
              ).toString('base64'),
            };
          }
          if (url.endsWith('/service/tree/tree-data/v8/person/KWC1-234/source-references')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  sourceReferences: [
                    {
                      descriptionId: 'SRCREF-2',
                      sourceTitle: '1910 United States Federal Census',
                      sourceCitation: '1910 U.S. census, Ingham County, Michigan.',
                      webUrl: 'https://www.familysearch.org/ark:/61903/1:1:EFGH-5678',
                      note: 'Resided on Maple Street.',
                      modified: '2026-01-15',
                    },
                  ],
                })
              ).toString('base64'),
            };
          }
          if (url.includes('/service/tree/tree-data/v8/person/L7XY-890/ancestry?generations=2')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  data: {
                    persons: {
                      '2': {
                        id: 'KWC1-234',
                        name: 'Alden Mercer',
                        living: false,
                        lifeSpan: '1882-1954',
                        birthDate: '1882',
                        birthPlace: 'Michigan',
                      },
                      '1': {
                        personId: 'L7XY-890',
                        fullName: 'Clara Vance',
                        isLiving: true,
                        lifespan: 'Living',
                      },
                    },
                  },
                })
              ).toString('base64'),
            };
          }
          if (url.endsWith('/service/memories/manager/persons/personsByTreePersonId/KWC1-234/memories')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  memories: [
                    {
                      id: 98765432,
                      category: 'IMAGE',
                      contentType: 'image/jpeg',
                      title: 'Alden Mercer Portrait 1910',
                      description: 'Studio cabinet card.',
                      artifactUrl: 'https://sg30p0.familysearchcdn.org/service/memories/98765432.jpg',
                    },
                    {
                      memoryId: '98765433',
                      artifactType: 'STORY',
                      mimeType: 'text/plain',
                      title: 'Print Shop Reminiscence',
                    },
                  ],
                })
              ).toString('base64'),
            };
          }
          return {
            status: 404,
            url,
            contentType: 'text/plain',
            bodyBase64: Buffer.from('Not Found').toString('base64'),
          };
        },
      }),
    });

    // Browser login uses /service/tree/tree-data/current-user when /platform/users/current returns 401.
    const loginCap = makeTestContext({ env });
    const loginRes = await handler(
      ['login', '--mode', 'browser', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      loginCap.ctx
    );
    expect(loginRes.exitCode, loginCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(loginCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'browser',
      user: { id: 'cis.user.42', contact_name: 'Zhang Wei', person_id: 'KWC1-234' },
    });

    // status --verify falls back to /service/tree/tree-data/current-user.
    const verifyCap = makeTestContext({ env });
    const verifyRes = await handler(['status', '--verify', '--json'], verifyCap.ctx);
    expect(verifyRes.exitCode, verifyCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(verifyCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      verified: true,
      authenticated: true,
      user: { id: 'cis.user.42', contact_name: 'Zhang Wei', person_id: 'KWC1-234' },
    });

    // person falls back to /service/tree/tree-data/v8/person/KWC1-234/all.
    const personCap = makeTestContext({ env });
    const personRes = await handler(['person', 'KWC1-234', '--json'], personCap.ctx);
    expect(personRes.exitCode, personCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(personCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      name: 'Alden Mercer',
      gender: 'Male',
      living: false,
      living_warning: null,
      lifespan: '1882-1954',
      birth: { date: '14 March 1882', place: 'Grand Rapids, Kent, Michigan, United States' },
      death: { date: '8 November 1954', place: 'Lansing, Ingham, Michigan, United States' },
      facts: [
        { type: 'Occupation', date: null, place: null, value: 'Printer' },
        {
          type: 'Birth',
          date: '14 March 1882',
          place: 'Grand Rapids, Kent, Michigan, United States',
          value: null,
        },
        {
          type: 'Death',
          date: '8 November 1954',
          place: 'Lansing, Ingham, Michigan, United States',
          value: null,
        },
        {
          type: 'Burial',
          date: '11 November 1954',
          place: 'Lansing, Ingham, Michigan, United States',
          value: null,
        },
      ],
      parents: [
        { pid: 'M2AB-345', name: 'Sidney Jones', relationship: 'parent' },
        { pid: 'P4EF-111', name: 'Clara Vance', relationship: 'parent' },
      ],
      spouses: [{ pid: 'L7XY-890', name: 'Zhang Wei', relationship: 'spouse' }],
      children: [{ pid: 'N9CD-678', name: 'Alex Garcia', relationship: 'child' }],
      transport: 'browser',
    });

    // sources falls back to /service/tree/tree-data/v8/person/KWC1-234/sources.
    const sourcesCap = makeTestContext({ env });
    const sourcesRes = await handler(['sources', 'KWC1-234', '--json'], sourcesCap.ctx);
    expect(sourcesRes.exitCode, sourcesCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(sourcesCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      total: 1,
      sources: [
        {
          id: 'SRC-1',
          title: '1900 United States Federal Census',
          citation: '1900 U.S. census, Kent County, Michigan, ED 42, sheet 3B.',
          url: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
          notes: ['Enumerated in Ward 3.', 'Original microfilm verified.'],
          modified: new Date(1700000000000).toISOString(),
        },
      ],
      transport: 'browser',
    });

    // sources falls back further to source-references when /sources returns 404.
    useSourceReferencesEndpoint = true;
    const sourceRefsCap = makeTestContext({ env });
    const sourceRefsRes = await handler(['sources', 'KWC1-234', '--json'], sourceRefsCap.ctx);
    expect(sourceRefsRes.exitCode, sourceRefsCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(sourceRefsCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      total: 1,
      sources: [
        {
          id: 'SRCREF-2',
          title: '1910 United States Federal Census',
          citation: '1910 U.S. census, Ingham County, Michigan.',
          url: 'https://www.familysearch.org/ark:/61903/1:1:EFGH-5678',
          notes: ['Resided on Maple Street.'],
          modified: '2026-01-15',
        },
      ],
      transport: 'browser',
    });
    useSourceReferencesEndpoint = false;

    // ancestry falls back to /service/tree/tree-data/v8/person/L7XY-890/ancestry?generations=2.
    const ancestryCap = makeTestContext({ env });
    const ancestryRes = await handler(
      ['ancestry', 'L7XY-890', '--generations', '2', '--json'],
      ancestryCap.ctx
    );
    expect(ancestryRes.exitCode, ancestryCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(ancestryCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'L7XY-890',
      generations: 2,
      contains_living: true,
      living_warning: FAMILYSEARCH_LIVING_WARNING,
      ancestors: [
        {
          ascendancy_number: 1,
          generation: 1,
          pid: 'L7XY-890',
          name: 'Clara Vance',
          living: true,
          lifespan: 'Living',
        },
        {
          ascendancy_number: 2,
          generation: 2,
          pid: 'KWC1-234',
          name: 'Alden Mercer',
          living: false,
          lifespan: '1882-1954',
          birth_date: '1882',
          birth_place: 'Michigan',
        },
      ],
      transport: 'browser',
    });

    // memories falls back to /service/memories/manager/persons/personsByTreePersonId/KWC1-234/memories.
    const memoriesCap = makeTestContext({ env });
    const memoriesRes = await handler(['memories', 'KWC1-234', '--type', 'photo', '--json'], memoriesCap.ctx);
    expect(memoriesRes.exitCode, memoriesCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(memoriesCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      filter_type: 'photo',
      total: 1,
      memories: [
        {
          id: '98765432',
          title: 'Alden Mercer Portrait 1910',
          media_type: 'photo',
          content_type: 'image/jpeg',
          artifact_url: 'https://sg30p0.familysearchcdn.org/service/memories/98765432.jpg',
          description: 'Studio cabinet card.',
        },
      ],
      transport: 'browser',
    });

    expect(seenUrls.some((u) => u.includes('/service/tree/tree-data/current-user'))).toBe(true);
    expect(seenUrls.some((u) => u.includes('/service/tree/tree-data/v8/person/KWC1-234/all'))).toBe(true);
    expect(seenUrls.some((u) => u.includes('/service/tree/tree-data/v8/person/KWC1-234/sources'))).toBe(true);
    expect(
      seenUrls.some((u) => u.includes('/service/tree/tree-data/v8/person/KWC1-234/source-references'))
    ).toBe(true);
    expect(seenUrls.some((u) => u.includes('/service/tree/tree-data/v8/person/L7XY-890/ancestry'))).toBe(
      true
    );
    expect(
      seenUrls.some((u) =>
        u.includes('/service/memories/manager/persons/personsByTreePersonId/KWC1-234/memories')
      )
    ).toBe(true);
  });

  it('throws SESSION_EXPIRED when both /platform/* and /service/* fail with 401/403 and never bypasses challenges or login walls', async () => {
    const tmpDir = makeTempDir('kinloom-fs-both-401-');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };

    // Both /platform/* and /service/* return 401 across all fallback-enabled commands.
    const both401Handler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://www.familysearch.org/en/home/portal/',
        fetchOverride: (url) => ({
          status: 401,
          url,
          contentType: 'application/json',
          bodyBase64: Buffer.from('{"error":"unauthorized"}').toString('base64'),
        }),
      }),
    });

    const commands: string[][] = [
      ['status', '--verify', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      ['person', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      ['sources', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      ['ancestry', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      ['memories', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
    ];
    for (const args of commands) {
      const cap = makeTestContext({ env });
      const res = await both401Handler(args, cap.ctx);
      expect(res.exitCode, args.join(' ')).toBe(1);
      expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
        ok: false,
        error_code: 'SESSION_EXPIRED',
        requires_interactive_human: true,
      });
    }

    // Imperva challenge on /platform/* throws ANTI_BOT_CHALLENGE immediately without calling /service/*.
    const calledOnChallenge: string[] = [];
    const primaryChallengeHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://www.familysearch.org/en/home/portal/',
        fetchOverride: (url) => {
          calledOnChallenge.push(url);
          return {
            status: 403,
            url,
            contentType: 'text/html',
            bodyBase64: Buffer.from(
              '<html><title>Pardon Our Interruption</title><body>_Incapsula_Resource</body></html>'
            ).toString('base64'),
          };
        },
      }),
    });
    const chalCap = makeTestContext({ env });
    expect(
      (
        await primaryChallengeHandler(
          ['person', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
          chalCap.ctx
        )
      ).exitCode
    ).toBe(1);
    expect(JSON.parse(chalCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'ANTI_BOT_CHALLENGE',
      requires_interactive_human: true,
    });
    expect(calledOnChallenge).toHaveLength(1);
    expect(calledOnChallenge[0]).toContain('/platform/tree/persons/KWC1-234');

    // Login redirect on /platform/* throws SESSION_EXPIRED immediately without calling /service/*.
    const calledOnRedirect: string[] = [];
    const primaryRedirectHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://www.familysearch.org/en/home/portal/',
        fetchOverride: (url) => {
          calledOnRedirect.push(url);
          return {
            status: 401,
            url: 'https://ident.familysearch.org/cis-web/oauth2/v3/authorization',
            contentType: 'text/html',
            bodyBase64: Buffer.from('<html><title>Sign In - FamilySearch</title></html>').toString('base64'),
          };
        },
      }),
    });
    const redirCap = makeTestContext({ env });
    expect(
      (
        await primaryRedirectHandler(
          ['person', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
          redirCap.ctx
        )
      ).exitCode
    ).toBe(1);
    expect(JSON.parse(redirCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
    });
    expect(calledOnRedirect).toHaveLength(1);

    // Imperva challenge on /service/* fallback throws ANTI_BOT_CHALLENGE.
    const fbChallengeHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://www.familysearch.org/en/home/portal/',
        fetchOverride: (url) => {
          if (url.includes('/platform/')) {
            return {
              status: 401,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{"error":"unauthorized"}').toString('base64'),
            };
          }
          return {
            status: 200,
            url,
            contentType: 'text/html',
            bodyBase64: Buffer.from(
              '<html><title>Pardon Our Interruption</title><body>visid_incap</body></html>'
            ).toString('base64'),
          };
        },
      }),
    });
    const fbChalCap = makeTestContext({ env });
    expect(
      (
        await fbChallengeHandler(
          ['person', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
          fbChalCap.ctx
        )
      ).exitCode
    ).toBe(1);
    expect(JSON.parse(fbChalCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'ANTI_BOT_CHALLENGE',
      requires_interactive_human: true,
    });

    // If the browser page itself redirected to ident.familysearch.org before fallback, stop without calling /service/*.
    const calledWhenPageSignedOut: string[] = [];
    let stateCalls = 0;
    const pageNavigatedOutHandler = createFamilySearchCommand({
      browserFactory: async ({ cdpUrl }) => ({
        kind: 'cdp',
        cdpUrl,
        async goto(url) {
          return { url, html: '<html>OK</html>' };
        },
        async currentState() {
          stateCalls += 1;
          if (stateCalls === 1) {
            return {
              url: 'https://www.familysearch.org/en/home/portal/',
              html: '<html><title>FamilySearch</title></html>',
            };
          }
          return {
            url: 'https://ident.familysearch.org/cis-web/oauth2/v3/authorization',
            html: '<html><title>Sign In - FamilySearch</title></html>',
          };
        },
        async fetchInContext(url) {
          calledWhenPageSignedOut.push(url);
          return {
            status: 401,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from('{"error":"unauthorized"}').toString('base64'),
          };
        },
        async close() {},
      }),
    });
    const navOutCap = makeTestContext({ env });
    expect(
      (
        await pageNavigatedOutHandler(
          ['person', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
          navOutCap.ctx
        )
      ).exitCode
    ).toBe(1);
    expect(JSON.parse(navOutCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
    });
    expect(calledWhenPageSignedOut).toHaveLength(1);
  });

  it('covers pure /service/* web JSON normalizer edge shapes cleanly', () => {
    // normalizeCurrentUser handles user, data, cisId, displayName, and contactName variants.
    expect(
      normalizeCurrentUser({ user: { cisId: 'cis.9', contactName: 'Sidney Jones', personId: 'kwc1-234' } })
    ).toEqual({
      id: 'cis.9',
      contact_name: 'Sidney Jones',
      person_id: 'KWC1-234',
    });
    expect(normalizeCurrentUser({ data: { id: 'u-1', displayName: 'Alex Garcia' } })).toEqual({
      id: 'u-1',
      contact_name: 'Alex Garcia',
      person_id: undefined,
    });

    // normalizeServicePersonResponse handles GEDCOM X passthrough, missing payloads, nested details/person, living flag, and direct relatives.
    expect(
      normalizeServicePersonResponse(PERSON_DECEASED_FIXTURE, 'KWC1-234', 'production', 'browser').name
    ).toBe('Alden Mercer');
    expect(() => normalizeServicePersonResponse({}, 'KWC1-234', 'production', 'browser')).toThrow(
      /was not found/
    );
    expect(() => normalizeServicePersonResponse(null, 'KWC1-234', 'production', 'browser')).toThrow(
      /was not found/
    );

    const nestedPerson = normalizeServicePersonResponse(
      {
        data: {
          person: {
            personId: 'L7XY-890',
            isLiving: true,
            gender: { type: 'http://gedcomx.org/Female' },
            details: {
              fullName: 'Clara Vance',
              lifespan: 'Living',
              facts: [{ type: 'Birth', date: '1995', place: 'Ohio' }],
            },
          },
          parents: [{ parents: [{ id: 'M2AB-345', name: 'Sidney Jones' }] }, { id: 'P4EF-111' }],
          spouses: [{ id: 'KWC1-234', name: 'Alden Mercer' }],
          children: [{ id: 'N9CD-678', name: 'Alex Garcia' }],
        },
      },
      'L7XY-890',
      'production',
      'browser'
    );
    expect(nestedPerson).toMatchObject({
      pid: 'L7XY-890',
      name: 'Clara Vance',
      gender: 'Female',
      living: true,
      living_warning: FAMILYSEARCH_LIVING_WARNING,
      birth: { date: '1995', place: 'Ohio' },
      parents: [
        { pid: 'M2AB-345', name: 'Sidney Jones', relationship: 'parent' },
        { pid: 'P4EF-111', name: null, relationship: 'parent' },
      ],
      spouses: [{ pid: 'KWC1-234', name: 'Alden Mercer', relationship: 'spouse' }],
      children: [{ pid: 'N9CD-678', name: 'Alex Garcia', relationship: 'child' }],
    });

    const unknownGenderPerson = normalizeServicePersonResponse(
      { id: 'KWC1-234', gender: 'UNKNOWN', details: { name: 'Zhang Wei' } },
      'KWC1-234',
      'production',
      'browser'
    );
    expect(unknownGenderPerson.gender).toBe('Unknown');
    expect(
      normalizeServicePersonResponse(
        { id: 'KWC1-234', gender: 'Custom' },
        'KWC1-234',
        'production',
        'browser'
      ).gender
    ).toBe('Custom');

    // normalizeServiceSourcesResponse handles GEDCOM X passthrough, top-level arrays, and sparse objects.
    expect(
      normalizeServiceSourcesResponse(SOURCES_FIXTURE, 'KWC1-234', 10, 'production', 'browser').total
    ).toBe(1);
    expect(
      normalizeServiceSourcesResponse({ data: SOURCES_FIXTURE }, 'KWC1-234', 10, 'production', 'browser')
        .total
    ).toBe(1);
    expect(
      normalizeServiceSourcesResponse(
        [{ title: 'City Directory', url: 'not-a-url' }],
        'KWC1-234',
        10,
        'production',
        'browser'
      ).sources
    ).toEqual([
      {
        id: 'src-1',
        title: 'City Directory',
        citation: null,
        url: null,
        ark: null,
        memory_id: null,
        notes: [],
        modified: null,
      },
    ]);

    // normalizeServiceAncestryResponse handles array collections, explicit generation, and missing PIDs.
    const arrayAncestry = normalizeServiceAncestryResponse(
      {
        ancestors: [
          { name: 'Skipped No Pid' },
          {
            id: 'KWC1-234',
            name: 'Alden Mercer',
            ahnentafel: '2',
            generation: 2,
            death: { date: '1954', place: 'Michigan' },
          },
        ],
      },
      'L7XY-890',
      2,
      'production',
      'browser'
    );
    expect(arrayAncestry.ancestors).toHaveLength(1);
    expect(arrayAncestry.ancestors[0]).toMatchObject({
      pid: 'KWC1-234',
      ascendancy_number: 2,
      generation: 2,
      death_date: '1954',
      death_place: 'Michigan',
    });

    // normalizeServiceMemoriesResponse handles GEDCOM X passthrough, top-level arrays, links, and skipped items without id.
    expect(
      normalizeServiceMemoriesResponse(MEMORIES_FIXTURE, 'KWC1-234', 'all', 10, 'production', 'browser').total
    ).toBe(2);
    expect(
      normalizeServiceMemoriesResponse(
        [
          { title: 'Missing id' },
          {
            artifactId: 'm-55',
            type: 'DOCUMENT',
            links: {
              artifact: { href: 'https://sg30p0.familysearchcdn.org/m55.pdf' },
              memory: { href: 'https://www.familysearch.org/memories/memory/m-55' },
            },
          },
        ],
        'KWC1-234',
        'all',
        10,
        'production',
        'browser'
      ).memories
    ).toEqual([
      {
        id: 'm-55',
        title: '(untitled memory)',
        media_type: 'document',
        content_type: null,
        url: 'https://www.familysearch.org/memories/memory/m-55',
        artifact_url: 'https://sg30p0.familysearchcdn.org/m55.pdf',
        thumbnail_url: null,
        width: null,
        height: null,
        size: null,
        filename: null,
        description: null,
      },
    ]);
  });
});

describe('Dogfood #1 production endpoint fixes & data-hygiene regressions', () => {
  it('resolves memory download URLs preferring about/links.image over 405 links.artifact and downloads cross-origin binaries without Bearer', async () => {
    const tmpDir = makeTempDir('kinloom-fs-dl-fix-');
    const cfgDir = path.join(tmpDir, 'cfg');
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const storageUrl =
      'https://sg30p0.familysearch.org/service/records/storage/dascloud/patron/v2/tok-1/dist.jpg?ctx=ArtCtxPublic';
    const thumbUrl =
      'https://sg30p0.familysearch.org/service/records/storage/dascloud/patron/v2/tok-1/thumb200.jpg?ctx=ArtCtxPublic';
    const brokenArtifactUrl =
      'https://www.familysearch.org/platform/memories/memories/123456789/artifacts/0?flag=fsh';

    // 1. Unit priority order for extractArtifactUrlFromMemoryPayload
    expect(
      extractArtifactUrlFromMemoryPayload({
        sourceDescriptions: [
          {
            id: '123456789',
            about: storageUrl,
            links: {
              artifact: { href: brokenArtifactUrl },
              image: { href: 'https://sg30p0.familysearch.org/fallback-image.jpg' },
              'image-thumbnail': { href: thumbUrl },
            },
          },
        ],
      })
    ).toBe(storageUrl);

    expect(
      extractArtifactUrlFromMemoryPayload({
        sourceDescriptions: [
          {
            id: '123456789',
            about: 'https://www.familysearch.org/platform/memories/memories/123456789',
            links: {
              artifact: { href: brokenArtifactUrl },
              image: { href: storageUrl },
              'image-thumbnail': { href: thumbUrl },
            },
          },
        ],
      })
    ).toBe(storageUrl);

    expect(
      extractArtifactUrlFromMemoryPayload({
        sourceDescriptions: [
          {
            id: '123456789',
            about: 'https://www.familysearch.org/platform/memories/memories/123456789',
            links: {
              artifact: { href: brokenArtifactUrl },
              'image-thumbnail': { href: thumbUrl },
            },
          },
        ],
      })
    ).toBe(thumbUrl);

    expect(
      extractArtifactUrlFromMemoryPayload({
        sourceDescriptions: [
          {
            id: '123456789',
            about: 'https://www.familysearch.org/platform/memories/memories/123456789',
            links: { artifact: { href: brokenArtifactUrl } },
          },
        ],
      })
    ).toBeNull();

    // 2. Target parser handles numeric IDs, memory ARKs (non-3:1), /platform/memories/memories/<id>, /memories/memory/<id>, and storage URLs
    expect(parseMemoryDownloadTarget('123456789')).toEqual({ kind: 'memory_id', memoryId: '123456789' });
    expect(parseMemoryDownloadTarget('ark:/61903/3:2:MEM-1234')).toEqual({
      kind: 'memory_ark',
      ark: 'ark:/61903/3:2:MEM-1234',
    });
    expect(
      parseMemoryDownloadTarget('https://www.familysearch.org/platform/memories/memories/123456789')
    ).toEqual({ kind: 'memory_id', memoryId: '123456789' });
    expect(parseMemoryDownloadTarget(brokenArtifactUrl)).toEqual({
      kind: 'memory_id',
      memoryId: '123456789',
    });
    expect(parseMemoryDownloadTarget('https://www.familysearch.org/memories/memory/123456789')).toEqual({
      kind: 'memory_id',
      memoryId: '123456789',
    });
    expect(parseMemoryDownloadTarget('https://www.familysearch.org/ark:/61903/3:2:MEM-1234')).toEqual({
      kind: 'memory_ark',
      ark: 'ark:/61903/3:2:MEM-1234',
    });
    expect(parseMemoryDownloadTarget(storageUrl)).toEqual({ kind: 'artifact_url', url: storageUrl });
    expect(() => parseMemoryDownloadTarget('')).toThrow(/Invalid FamilySearch memory id/);
    expect(() =>
      parseMemoryDownloadTarget('https://www.familysearch.org/platform/memories/memories/..%2Fsecret')
    ).toThrow(/Invalid FamilySearch memory id/);

    // 3. Browser mode resolves metadata in-page, downloads cross-origin storage URL via Node httpRequest WITHOUT Authorization
    const browserFetchedUrls: string[] = [];
    const memoryMetaJson = JSON.stringify({
      sourceDescriptions: [
        {
          id: '123456789',
          about: storageUrl,
          mediaType: 'image/jpeg',
          titles: [{ value: 'John Smith Portrait' }],
          links: {
            artifact: { href: brokenArtifactUrl },
            image: { href: storageUrl },
            'image-thumbnail': { href: thumbUrl },
          },
          artifactMetadata: [{ width: 1200, height: 1600, size: 245760, filename: 'john-smith.jpg' }],
        },
      ],
    });
    const browserHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        fetchOverride: (url) => {
          browserFetchedUrls.push(url);
          if (
            url.endsWith('/platform/memories/memories/123456789') ||
            url.endsWith('/ark:/61903/3:2:MEM-1234')
          ) {
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(memoryMetaJson).toString('base64'),
            };
          }
          if (url.endsWith('/platform/tree/persons/TEST-123/portrait')) {
            return {
              status: 200,
              url,
              contentType: 'image/jpeg',
              bodyBase64: jpegBytes.toString('base64'),
            };
          }
          return {
            status: 405,
            url,
            contentType: 'text/plain',
            bodyBase64: Buffer.from('Method Not Allowed').toString('base64'),
          };
        },
      }),
    });

    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    for (const [label, targetArg] of [
      ['memory-id', '123456789'],
      ['platform-url', 'https://www.familysearch.org/platform/memories/memories/123456789'],
      ['memory-ark', 'ark:/61903/3:2:MEM-1234'],
      ['direct-storage-url', storageUrl],
    ] as const) {
      const outPath = path.join(tmpDir, `${label}.jpg`);
      const cap = makeTestContext({
        env: browserEnv,
        fetchHandler: (url) => {
          if (url === storageUrl) {
            return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
          }
          return new Response('Not Found', { status: 404 });
        },
      });
      const res = await browserHandler(['download', targetArg, '--out', outPath, '--json'], cap.ctx);
      expect(res.exitCode, `${label}: ${cap.stderr.join('\n')}`).toBe(0);
      expect(cap.calls).toHaveLength(1);
      expect(cap.calls[0]?.url).toBe(storageUrl);
      expect(cap.calls[0]?.headers.get('authorization')).toBeNull();
      expect(fs.readFileSync(outPath)).toEqual(jpegBytes);
    }

    // Same-origin binary download stays in-page via browser fetchInContext
    const sameOriginOut = path.join(tmpDir, 'portrait.jpg');
    const sameOriginCap = makeTestContext({ env: browserEnv });
    const sameOriginRes = await browserHandler(
      [
        'download',
        'https://www.familysearch.org/platform/tree/persons/TEST-123/portrait',
        '--out',
        sameOriginOut,
        '--json',
      ],
      sameOriginCap.ctx
    );
    expect(sameOriginRes.exitCode, sameOriginCap.stderr.join('\n')).toBe(0);
    expect(sameOriginCap.calls).toHaveLength(0);
    expect(fs.readFileSync(sameOriginOut)).toEqual(jpegBytes);
    expect(browserFetchedUrls).not.toContain(storageUrl);
    expect(browserFetchedUrls).not.toContain(brokenArtifactUrl);

    // 4. OAuth mode never leaks Authorization Bearer cross-origin to storage hosts
    const oauthOut = path.join(tmpDir, 'oauth.jpg');
    const oauthCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs_oauth_secret_no_leak',
      },
      fetchHandler: (url) => {
        if (url.includes('/platform/memories/memories/123456789')) {
          return new Response(memoryMetaJson, {
            status: 200,
            headers: { 'content-type': 'application/x-gedcomx-v1+json' },
          });
        }
        if (url === storageUrl) {
          return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    const oauthRes = await runFamilySearchCommand(
      ['download', '123456789', '--out', oauthOut, '--json'],
      oauthCap.ctx
    );
    expect(oauthRes.exitCode, oauthCap.stderr.join('\n')).toBe(0);
    expect(oauthCap.calls).toHaveLength(2);
    expect(oauthCap.calls[0]?.headers.get('authorization')).toBe('Bearer fs_oauth_secret_no_leak');
    expect(oauthCap.calls[1]?.url).toBe(storageUrl);
    expect(oauthCap.calls[1]?.headers.get('authorization')).toBeNull();

    // 5. Reject HTTP 204, 0-byte 200, JSON metadata, and HTML error pages without creating target file
    const badBinaryCases: Array<{
      readonly name: string;
      readonly response: () => Response;
      readonly expectedCode: string;
    }> = [
      { name: 'http-204', response: () => new Response(null, { status: 204 }), expectedCode: 'NOT_FOUND' },
      {
        name: 'empty-200',
        response: () =>
          new Response(Buffer.alloc(0), { status: 200, headers: { 'content-type': 'image/jpeg' } }),
        expectedCode: 'TRANSPORT_ERROR',
      },
      {
        name: 'json-blob',
        response: () =>
          new Response(JSON.stringify({ sourceDescriptions: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        expectedCode: 'TRANSPORT_ERROR',
      },
      {
        name: 'gedcomx-json',
        response: () =>
          new Response(JSON.stringify({ persons: [] }), {
            status: 200,
            headers: { 'content-type': 'application/x-gedcomx-v1+json' },
          }),
        expectedCode: 'TRANSPORT_ERROR',
      },
      {
        name: 'html-page',
        response: () =>
          new Response('<html><body>Error</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          }),
        expectedCode: 'TRANSPORT_ERROR',
      },
      {
        name: 'http-404',
        response: () => new Response('Not Found', { status: 404 }),
        expectedCode: 'NOT_FOUND',
      },
      {
        name: 'http-401',
        response: () => new Response('Unauthorized', { status: 401 }),
        expectedCode: 'SESSION_EXPIRED',
      },
      {
        name: 'waf-challenge',
        response: () => new Response('Blocked', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
        expectedCode: 'ANTI_BOT_CHALLENGE',
      },
    ];

    for (const tc of badBinaryCases) {
      const targetFile = path.join(tmpDir, `reject-${tc.name}.jpg`);
      const cap = makeTestContext({
        env: browserEnv,
        fetchHandler: () => tc.response(),
      });
      const res = await browserHandler(['download', storageUrl, '--out', targetFile, '--json'], cap.ctx);
      expect(res.exitCode, tc.name).toBe(1);
      expect(JSON.parse(cap.stdout.join('\n')), tc.name).toMatchObject({
        ok: false,
        error_code: tc.expectedCode,
      });
      expect(fs.existsSync(targetFile), `${tc.name} must not create output file`).toBe(false);
    }

    // Same-origin HTTP 204 portrait returns NOT_FOUND and never creates target file
    const emptyPortraitHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        fetchOverride: (url) => ({
          status: 204,
          url,
          contentType: 'application/octet-stream',
          bodyBase64: '',
        }),
      }),
    });
    const portraitFile = path.join(tmpDir, 'empty-portrait.jpg');
    const portraitCap = makeTestContext({ env: browserEnv });
    const portraitRes = await emptyPortraitHandler(
      [
        'download',
        'https://www.familysearch.org/platform/tree/persons/TEST-123/portrait',
        '--out',
        portraitFile,
        '--json',
      ],
      portraitCap.ctx
    );
    expect(portraitRes.exitCode).toBe(1);
    expect(JSON.parse(portraitCap.stdout.join('\n'))).toMatchObject({ ok: false, error_code: 'NOT_FOUND' });
    expect(fs.existsSync(portraitFile)).toBe(false);

    // Direct unit check for assertValidBinaryDownloadResponse
    expect(() =>
      assertValidBinaryDownloadResponse({
        status: 200,
        url: storageUrl,
        contentType: 'image/jpeg',
        bytes: jpegBytes,
      })
    ).not.toThrow();
  });

  it('maps 1:1 record ARKs to /platform/records/personas/<ID>, preserves non-1:1 ARKs, and normalizes principal, household, relationships, and clean citations', async () => {
    const tmpDir = makeTempDir('kinloom-fs-record-fix-');
    expect(buildRecordRequestUrl('ark:/61903/1:1:ABCD-1234', 'https://www.familysearch.org')).toBe(
      'https://www.familysearch.org/platform/records/personas/ABCD-1234'
    );
    expect(buildRecordRequestUrl('ark:/61903/1:2:WXYZ-5678', 'https://www.familysearch.org')).toBe(
      'https://www.familysearch.org/ark:/61903/1:2:WXYZ-5678'
    );
    expect(buildRecordRequestUrl('ark:/61903/3:1:IMG-9999', 'https://www.familysearch.org')).toBe(
      'https://www.familysearch.org/ark:/61903/3:1:IMG-9999'
    );

    const personaPayload = {
      description: '#sd_p_1',
      persons: [
        {
          id: 'p_spouse',
          principal: false,
          names: [{ nameForms: [{ fullText: 'Jane Doe' }] }],
          gender: { type: 'http://gedcomx.org/Female' },
          facts: [
            { type: 'http://gedcomx.org/Birth', date: { original: '1885' }, place: { original: 'Illinois' } },
          ],
        },
        {
          id: 'p_main',
          principal: true,
          names: [{ nameForms: [{ fullText: 'John Smith' }] }],
          gender: { type: 'http://gedcomx.org/Male' },
          facts: [
            {
              type: 'http://gedcomx.org/Birth',
              date: { original: '1882' },
              place: { original: 'Springfield, Illinois' },
            },
            {
              type: 'data:,Draft%20Registration',
              date: { original: '1918' },
              place: { original: 'Springfield, Illinois' },
            },
          ],
        },
      ],
      relationships: [
        {
          type: 'http://gedcomx.org/Couple',
          person1: { resource: '#p_main' },
          person2: { resource: '#p_spouse' },
        },
      ],
      sourceDescriptions: [
        {
          id: 'sd_c_1',
          resourceType: 'http://gedcomx.org/Collection',
          about: 'https://www.familysearch.org/platform/collections/1968530',
          titles: [{ value: 'United States World War I Draft Registration Cards, 1917-1918' }],
        },
        {
          id: 'sd_r_1',
          resourceType: 'http://gedcomx.org/Record',
          componentOf: { description: '#sd_c_1' },
          identifiers: {
            'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:2:WXYZ-5678'],
          },
          links: { image: { href: 'https://www.familysearch.org/ark:/61903/3:1:IMG-9999' } },
        },
        {
          id: 'sd_p_1',
          componentOf: { description: '#sd_r_1' },
          titles: [
            {
              value: 'Entry for John Smith, "United States World War I Draft Registration Cards, 1917-1918"',
            },
          ],
          citations: [
            {
              value:
                '"United States World War I Draft Registration Cards, 1917-1918", <i>FamilySearch</i> (https://www.familysearch.org/ark:/61903/1:1:ABCD-1234 : accessed 4 Dec 2026) &amp; NARA.',
            },
          ],
        },
      ],
    };

    const seenRequests: Array<{ readonly url: string; readonly accept: string }> = [];
    const browserHandler = createFamilySearchCommand({
      browserFactory: async ({ cdpUrl }) => ({
        kind: 'cdp',
        cdpUrl,
        async goto(url) {
          return { url, html: '<html>OK</html>' };
        },
        async currentState() {
          return { url: 'https://www.familysearch.org/tree/overview', html: '<html>OK</html>' };
        },
        async fetchInContext(url, acceptHeader) {
          seenRequests.push({ url, accept: acceptHeader });
          return {
            status: 200,
            url,
            contentType: 'application/x-gedcomx-v1+json',
            bodyBase64: Buffer.from(JSON.stringify(personaPayload)).toString('base64'),
          };
        },
        async close() {},
      }),
    });

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    const recCap = makeTestContext({ env });
    const recRes = await browserHandler(
      ['record', 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234', '--json'],
      recCap.ctx
    );
    expect(recRes.exitCode, recCap.stderr.join('\n')).toBe(0);
    expect(seenRequests[0]).toEqual({
      url: 'https://www.familysearch.org/platform/records/personas/ABCD-1234',
      accept: 'application/x-gedcomx-v1+json',
    });
    const parsedRec = JSON.parse(recCap.stdout.join('\n'));
    expect(parsedRec).toMatchObject({
      ok: true,
      ark: 'ark:/61903/1:1:ABCD-1234',
      record_ark: 'ark:/61903/1:2:WXYZ-5678',
      collection_id: '1968530',
      collection_title: 'United States World War I Draft Registration Cards, 1917-1918',
      citation:
        '"United States World War I Draft Registration Cards, 1917-1918", FamilySearch (https://www.familysearch.org/ark:/61903/1:1:ABCD-1234 : accessed 4 Dec 2026) & NARA.',
      principal: {
        id: 'p_main',
        name: 'John Smith',
        role: 'principal',
        gender: 'Male',
        facts: [
          { type: 'Birth', date: '1882', place: 'Springfield, Illinois', value: null },
          { type: 'Draft Registration', date: '1918', place: 'Springfield, Illinois', value: null },
        ],
      },
      relationships: [
        {
          type: 'Couple',
          person1_id: 'p_main',
          person1_name: 'John Smith',
          person2_id: 'p_spouse',
          person2_name: 'Jane Doe',
        },
      ],
      image_url: 'https://www.familysearch.org/ark:/61903/3:1:IMG-9999',
    });
    expect(parsedRec.persons).toHaveLength(2);

    // Non-1:1 ARK hits original /ark:/ path
    const rec2Cap = makeTestContext({ env });
    expect(
      (await browserHandler(['record', 'ark:/61903/1:2:WXYZ-5678', '--json'], rec2Cap.ctx)).exitCode
    ).toBe(0);
    expect(seenRequests[1]).toEqual({
      url: 'https://www.familysearch.org/ark:/61903/1:2:WXYZ-5678',
      accept: 'application/x-gedcomx-v1+json',
    });
  });

  it('uses /service/search/hr/v2/personas (records) and /platform/tree/search (tree) with structured q.* params, never q=, and parses live responses', async () => {
    const tmpDir = makeTempDir('kinloom-fs-search-fix-');
    const seenRequests: Array<{ readonly url: string; readonly accept: string }> = [];

    const recordsSearchPayload = {
      results: 64333855,
      index: 0,
      links: {},
      entries: [
        {
          id: 'ABCD-1234',
          score: 5.13,
          confidence: 5,
          content: {
            gedcomx: {
              persons: [
                {
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'John Smith' }] }],
                  gender: { type: 'http://gedcomx.org/Male' },
                  facts: [
                    {
                      type: 'http://gedcomx.org/Birth',
                      date: { original: '1890' },
                      place: { original: 'Springfield, Illinois' },
                    },
                    {
                      type: 'http://gedcomx.org/Death',
                      date: { original: '1965' },
                      place: { original: 'Springfield, Illinois' },
                    },
                  ],
                },
              ],
              sourceDescriptions: [
                {
                  titles: [{ lang: 'en', value: 'Entry for John Smith, "United States Census, 1900"' }],
                  citations: [
                    {
                      value:
                        '"United States Census, 1900", <i>FamilySearch</i> (https://www.familysearch.org/ark:/61903/1:1:ABCD-1234 : accessed 4 Dec 2026).',
                    },
                  ],
                  identifiers: {
                    'http://gedcomx.org/Persistent': [
                      'https://www.familysearch.org/ark:/61903/1:2:WXYZ-5678',
                    ],
                  },
                },
              ],
            },
          },
        },
      ],
    };

    const treeSearchPayload = {
      results: 42,
      index: 0,
      links: {},
      entries: [
        {
          id: 'TEST-123',
          score: 4.75,
          confidence: 4,
          content: {
            gedcomx: {
              id: 'ark:/61903/4:1:TEST-123',
              persons: [
                {
                  display: {
                    name: 'John Smith',
                    gender: 'Male',
                    birthDate: '1888',
                    birthPlace: 'Springfield, Illinois',
                    deathDate: '1962',
                    deathPlace: 'Springfield, Illinois',
                  },
                },
              ],
            },
          },
        },
      ],
    };

    const handler = createFamilySearchCommand({
      browserFactory: async ({ cdpUrl }) => ({
        kind: 'cdp',
        cdpUrl,
        async goto(url) {
          return { url, html: '<html>OK</html>' };
        },
        async currentState() {
          return { url: 'https://www.familysearch.org/tree/overview', html: '<html>OK</html>' };
        },
        async fetchInContext(url, acceptHeader) {
          seenRequests.push({ url, accept: acceptHeader });
          const payload = url.includes('/platform/tree/search') ? treeSearchPayload : recordsSearchPayload;
          return {
            status: 200,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from(JSON.stringify(payload)).toString('base64'),
          };
        },
        async close() {},
      }),
    });

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    // 1. Records search with --name splitting, year range, death place, collection, offset
    const recSearchCap = makeTestContext({ env });
    const recSearchRes = await handler(
      [
        'search',
        '--scope',
        'records',
        '--name',
        'John Smith',
        '--birth-year',
        '1880-1900',
        '--birth-place',
        'Springfield, Illinois',
        '--death-year',
        '1965',
        '--death-place',
        'Illinois',
        '--collection',
        '1325221',
        '--limit',
        '5',
        '--offset',
        '10',
        '--json',
      ],
      recSearchCap.ctx
    );
    expect(recSearchRes.exitCode, recSearchCap.stderr.join('\n')).toBe(0);
    const recUrl = new URL(seenRequests[0]!.url);
    expect(recUrl.pathname).toBe('/service/search/hr/v2/personas');
    expect(seenRequests[0]!.accept).toBe('application/json');
    expect(recUrl.searchParams.has('q')).toBe(false);
    expect(recUrl.searchParams.get('q.givenName')).toBe('John');
    expect(recUrl.searchParams.get('q.surname')).toBe('Smith');
    expect(recUrl.searchParams.get('q.birthLikeDate.from')).toBe('1880');
    expect(recUrl.searchParams.get('q.birthLikeDate.to')).toBe('1900');
    expect(recUrl.searchParams.get('q.birthLikePlace')).toBe('Springfield, Illinois');
    expect(recUrl.searchParams.get('q.deathLikeDate.from')).toBe('1965');
    expect(recUrl.searchParams.get('q.deathLikeDate.to')).toBe('1965');
    expect(recUrl.searchParams.get('q.deathLikePlace')).toBe('Illinois');
    expect(recUrl.searchParams.get('q.collectionId')).toBe('1325221');
    expect(recUrl.searchParams.get('count')).toBe('5');
    expect(recUrl.searchParams.get('offset')).toBe('10');

    expect(JSON.parse(recSearchCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      scope: 'records',
      total: 64333855,
      hits: [
        {
          id: 'ABCD-1234',
          ark: 'ark:/61903/1:1:ABCD-1234',
          url: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
          title: 'Entry for John Smith, "United States Census, 1900"',
          citation:
            '"United States Census, 1900", FamilySearch (https://www.familysearch.org/ark:/61903/1:1:ABCD-1234 : accessed 4 Dec 2026).',
          score: 5.13,
          confidence: 5,
          name: 'John Smith',
          birth: { date: '1890', place: 'Springfield, Illinois' },
          death: { date: '1965', place: 'Springfield, Illinois' },
          collection_title: 'United States Census, 1900',
        },
      ],
    });

    // 2. Tree search uses /platform/tree/search with application/x-gedcomx-atom+json and q.* (never q=)
    const treeSearchCap = makeTestContext({ env });
    const treeSearchRes = await handler(
      [
        'search',
        '--scope',
        'tree',
        '--given',
        'John',
        '--surname',
        'Smith',
        '--birth-year',
        '1880-1900',
        '--birth-place',
        'Illinois',
        '--limit',
        '2',
        '--json',
      ],
      treeSearchCap.ctx
    );
    expect(treeSearchRes.exitCode, treeSearchCap.stderr.join('\n')).toBe(0);
    const treeUrl = new URL(seenRequests[1]!.url);
    expect(treeUrl.pathname).toBe('/platform/tree/search');
    expect(seenRequests[1]!.accept).toBe('application/x-gedcomx-atom+json');
    expect(treeUrl.searchParams.has('q')).toBe(false);
    expect(treeUrl.searchParams.get('q.givenName')).toBe('John');
    expect(treeUrl.searchParams.get('q.surname')).toBe('Smith');
    expect(treeUrl.searchParams.get('q.birthLikeDate.from')).toBe('1880');
    expect(treeUrl.searchParams.get('q.birthLikeDate.to')).toBe('1900');
    expect(treeUrl.searchParams.get('q.birthLikePlace')).toBe('Illinois');
    expect(treeUrl.searchParams.get('count')).toBe('2');

    expect(JSON.parse(treeSearchCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      scope: 'tree',
      total: 42,
      hits: [
        {
          id: 'TEST-123',
          score: 4.75,
          confidence: 4,
          name: 'John Smith',
          birth: { date: '1888', place: 'Springfield, Illinois' },
          death: { date: '1962', place: 'Springfield, Illinois' },
          ark: 'ark:/61903/4:1:TEST-123',
          url: 'https://www.familysearch.org/tree/person/details/TEST-123',
        },
      ],
    });

    // Inverted year range fails validation with exit code 2
    const badRangeCap = makeTestContext({ env });
    expect(
      (
        await handler(
          ['search', '--surname', 'Smith', '--birth-year', '1900-1880', '--json'],
          badRangeCap.ctx
        )
      ).exitCode
    ).toBe(2);

    // OAuth tree search also sends application/x-gedcomx-atom+json and never emits q=
    const oauthCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs_oauth_search_tok',
      },
      fetchHandler: () =>
        new Response(JSON.stringify(treeSearchPayload), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-atom+json' },
        }),
    });
    expect(
      (
        await runFamilySearchCommand(
          ['search', '--scope', 'tree', '--name', 'John Smith', '--json'],
          oauthCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(oauthCap.calls[0]?.headers.get('accept')).toBe('application/x-gedcomx-atom+json');
    expect(new URL(oauthCap.calls[0]!.url).searchParams.has('q')).toBe(false);
  });

  it('parses live FamilySearch catalog v2 searchHits[].metadataHit.metadata and totalHits cleanly', () => {
    const liveCatalogPayload = {
      searchHits: [
        {
          metadataHit: {
            score: 8121,
            metadata: {
              title: [{ value: 'Sangamon County Deeds, 1850-1916', lang: 'en-US' }],
              identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:810076' },
              repositoryCalls: [{ title: 'FamilySearch Library' }, { title: 'Springfield Archives' }],
              coverage: [{ spatial: { original: 'Springfield, Illinois' }, temporal: {} }],
            },
          },
        },
      ],
      facets: [],
      offset: 0,
      totalHits: 12,
    };

    const result = normalizeCatalogResponse(
      liveCatalogPayload,
      { place: 'Springfield', wiki: false, limit: 10 },
      'production',
      'browser'
    );
    expect(result).toMatchObject({
      ok: true,
      mode: 'catalog',
      total: 12,
      items: [
        {
          id: '810076',
          kind: 'catalog',
          title: 'Sangamon County Deeds, 1850-1916',
          place: 'Springfield, Illinois',
          url: 'https://www.familysearch.org/search/catalog/810076',
          repositories: ['FamilySearch Library', 'Springfield Archives'],
          score: 8121,
        },
      ],
    });
  });

  it('passes personDetails=true on ancestry, filters spouse ascendancyNumbers, treats memories HTTP 204 as authoritative empty without 404 fallback, decodes data:, facts, strips HTML citations, and exposes memory metadata in memories and dossier', async () => {
    const tmpDir = makeTempDir('kinloom-fs-hygiene-');
    const seenUrls: string[] = [];

    const personWithCustomFact = {
      persons: [
        {
          id: 'TEST-123',
          living: false,
          display: { name: 'John Smith', lifespan: '1882-1954' },
          facts: [
            {
              type: 'data:,Draft%20Registration',
              date: { original: '1918' },
              place: { original: 'Illinois' },
            },
            { type: 'data:,Birth%2FChristening', date: { original: '1882' } },
            { type: 'data:,Bad%ZZPercent', value: 'Malformed' },
          ],
        },
      ],
    };

    const sourcesWithHtml = {
      sourceDescriptions: [
        {
          id: 'S-1',
          titles: [{ value: '1920 Census' }],
          citations: [
            {
              value:
                '"United States Census, 1920", <i>FamilySearch</i> &amp; &quot;NARA&quot; &#39;T625&#39;&nbsp;&lt;reel 1&gt;.',
            },
          ],
        },
      ],
    };

    const ancestryWithSpouse = {
      persons: [
        {
          id: 'TEST-123',
          living: false,
          display: {
            name: 'John Smith',
            ascendancyNumber: '1',
            birthDate: '1882',
            birthPlace: 'Springfield, Illinois',
            deathDate: '1954',
            deathPlace: 'Springfield, Illinois',
          },
        },
        {
          id: 'TEST-124',
          living: false,
          display: {
            name: 'Jane Doe',
            ascendancyNumber: '1-S',
            birthDate: '1885',
            birthPlace: 'Illinois',
          },
        },
        {
          id: 'TEST-200',
          living: false,
          display: {
            name: 'Robert Smith',
            ascendancyNumber: '2',
            birthDate: '1855',
            birthPlace: 'Ohio',
          },
        },
        {
          id: 'TEST-201',
          living: false,
          display: {
            name: 'Spouse Two',
            ascendancyNumber: '2-S',
          },
        },
      ],
    };

    const memoriesWithMeta = {
      sourceDescriptions: [
        {
          id: '123456789',
          resourceType: 'http://gedcomx.org/DigitalArtifact',
          mediaType: 'image/jpeg',
          about:
            'https://sg30p0.familysearch.org/service/records/storage/dascloud/patron/v2/tok-9/dist.jpg?ctx=ArtCtxPublic',
          titles: [{ value: 'John Smith Studio Portrait' }],
          links: {
            memory: { href: 'https://www.familysearch.org/memories/memory/123456789' },
            artifact: {
              href: 'https://www.familysearch.org/platform/memories/memories/123456789/artifacts/0?flag=fsh',
            },
            image: {
              href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/patron/v2/tok-9/dist.jpg?ctx=ArtCtxPublic',
            },
            'image-thumbnail': {
              href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/patron/v2/tok-9/thumb200.jpg?ctx=ArtCtxPublic',
            },
          },
          artifactMetadata: [{ width: 800, height: 1000, size: 98304, filename: 'portrait-1910.jpg' }],
        },
      ],
    };

    let returnEmptyMemories = false;
    const handler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        fetchOverride: (url) => {
          seenUrls.push(url);
          if (url.includes('/platform/tree/persons/TEST-123/sources')) {
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(JSON.stringify(sourcesWithHtml)).toString('base64'),
            };
          }
          if (url.includes('/platform/tree/persons/TEST-123/memories')) {
            if (returnEmptyMemories) {
              return { status: 204, url, contentType: 'application/x-gedcomx-v1+json', bodyBase64: '' };
            }
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(JSON.stringify(memoriesWithMeta)).toString('base64'),
            };
          }
          if (url.includes('/platform/tree/persons/TEST-123')) {
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(JSON.stringify(personWithCustomFact)).toString('base64'),
            };
          }
          if (url.includes('/platform/tree/ancestry')) {
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(JSON.stringify(ancestryWithSpouse)).toString('base64'),
            };
          }
          return {
            status: 404,
            url,
            contentType: 'text/plain',
            bodyBase64: Buffer.from('Not Found').toString('base64'),
          };
        },
      }),
    });

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    // 1. Dossier checks person facts, HTML-stripped sources, ancestry vitals + spouse filter, and full memory metadata
    const dossierCap = makeTestContext({ env });
    const dossierRes = await handler(['dossier', 'TEST-123', '--generations', '2', '--json'], dossierCap.ctx);
    expect(dossierRes.exitCode, dossierCap.stderr.join('\n')).toBe(0);
    const dossier = JSON.parse(dossierCap.stdout.join('\n'));
    expect(dossier.person.facts).toEqual([
      { type: 'Draft Registration', date: '1918', place: 'Illinois', value: null },
      { type: 'Birth/Christening', date: '1882', place: null, value: null },
      { type: 'Bad%ZZPercent', date: null, place: null, value: 'Malformed' },
    ]);
    expect(dossier.sources.sources[0].citation).toBe(
      '"United States Census, 1920", FamilySearch & "NARA" \'T625\' <reel 1>.'
    );
    expect(
      dossier.ancestry.ancestors.map((a: { pid: string; ascendancy_number: number }) => [
        a.pid,
        a.ascendancy_number,
      ])
    ).toEqual([
      ['TEST-123', 1],
      ['TEST-200', 2],
    ]);
    expect(dossier.ancestry.ancestors[0]).toMatchObject({
      birth_date: '1882',
      birth_place: 'Springfield, Illinois',
      death_date: '1954',
      death_place: 'Springfield, Illinois',
    });
    expect(dossier.memories.memories[0]).toMatchObject({
      id: '123456789',
      artifact_url:
        'https://sg30p0.familysearch.org/service/records/storage/dascloud/patron/v2/tok-9/dist.jpg?ctx=ArtCtxPublic',
      thumbnail_url:
        'https://sg30p0.familysearch.org/service/records/storage/dascloud/patron/v2/tok-9/thumb200.jpg?ctx=ArtCtxPublic',
      width: 800,
      height: 1000,
      size: 98304,
      filename: 'portrait-1910.jpg',
    });
    const ancestryReq = seenUrls.find((u) => u.includes('/platform/tree/ancestry'));
    expect(ancestryReq).toContain('personDetails=true');

    // 2. Memories HTTP 204 returns authoritative empty list without calling /service/memories/manager/...
    seenUrls.length = 0;
    returnEmptyMemories = true;
    const emptyMemCap = makeTestContext({ env });
    const emptyMemRes = await handler(['memories', 'TEST-123', '--json'], emptyMemCap.ctx);
    expect(emptyMemRes.exitCode, emptyMemCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(emptyMemCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'TEST-123',
      total: 0,
      memories: [],
    });
    expect(seenUrls).toEqual(['https://www.familysearch.org/platform/tree/persons/TEST-123/memories']);
    expect(seenUrls.some((u) => u.includes('/service/memories/manager/'))).toBe(false);

    // 3. OAuth ancestry also passes personDetails=true
    const oauthAncCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs_anc_tok',
      },
      fetchHandler: () =>
        new Response(JSON.stringify(ancestryWithSpouse), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        }),
    });
    expect(
      (
        await runFamilySearchCommand(
          ['ancestry', 'TEST-123', '--generations', '2', '--json'],
          oauthAncCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(oauthAncCap.calls[0]?.url).toContain('personDetails=true');
  });

  it('satisfies property-based invariants for HTML stripping, year ranges, name splitting, search params, and spouse filtering', () => {
    // 1. stripHtmlTags never leaves angle-bracketed tags and never double-unescapes &amp;lt;
    expect(stripHtmlTags('<i>FamilySearch</i> &amp;lt;b&amp;gt;')).toBe('FamilySearch &lt;b&gt;');
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[A-Za-z0-9 ,.:;()'"/-]{1,12}$/), { minLength: 1, maxLength: 6 }),
        (segments) => {
          const wrapped = segments.map((s) => `<i>${s}</i>`).join(' ');
          const cleaned = stripHtmlTags(wrapped);
          expect(cleaned).not.toMatch(/<\/?[a-z]+[^>]*>/i);
        }
      )
    );

    // 2. parseYearOrRange accepts valid YYYY and ordered YYYY-YYYY, rejects inverted ranges
    fc.assert(
      fc.property(fc.integer({ min: 1000, max: 2099 }), fc.integer({ min: 1000, max: 2099 }), (a, b) => {
        const single = parseYearOrRange(String(a));
        expect(single).toEqual({ from: String(a), to: String(a) });

        const range = parseYearOrRange(`${a}-${b}`);
        if (a <= b) {
          expect(range).toEqual({ from: String(a), to: String(b) });
        } else {
          expect(range).toBeNull();
        }
      })
    );

    // 3. splitCombinedName + buildSearchQueryParams never emit deprecated q=
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[A-Za-z]{2,10}$/), { minLength: 1, maxLength: 4 }),
        fc.constantFrom<'records' | 'tree'>('records', 'tree'),
        (tokens, scope) => {
          const fullName = tokens.join(' ');
          const split = splitCombinedName(fullName);
          expect(split.surname).toBe(tokens.at(-1));
          if (tokens.length === 1) {
            expect(split.given).toBeUndefined();
          } else {
            expect(split.given).toBe(tokens.slice(0, -1).join(' '));
          }
          const qs = buildSearchQueryParams({ scope, name: fullName, limit: 10 });
          expect(qs.has('q')).toBe(false);
          expect(qs.get('q.surname')).toBe(tokens.at(-1));
        }
      )
    );

    // 4. normalizeAncestryResponse excludes every non-numeric ascendancyNumber (e.g., "<N>-S")
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 128 }), (n) => {
        const res = normalizeAncestryResponse(
          {
            persons: [
              { id: 'TEST-123', display: { name: 'John Smith', ascendancyNumber: String(n) } },
              { id: 'TEST-124', display: { name: 'Jane Doe', ascendancyNumber: `${n}-S` } },
            ],
          },
          'TEST-123',
          4,
          'production',
          'browser'
        );
        expect(res.ancestors).toHaveLength(1);
        expect(res.ancestors[0]?.ascendancy_number).toBe(n);
      })
    );
  });

  it('covers edge branches across catalog identifiers, record relationships, memory ARK downloads, and search query fallbacks', async () => {
    const tmpDir = makeTempDir('kinloom-fs-edge2-');

    // Empty name splitting, invalid year range in buildGedcomXSearchQuery, and residual query in records scope
    expect(splitCombinedName('   ')).toEqual({});
    expect(buildGedcomXSearchQuery({ scope: 'records', birthYear: 'bad', limit: 5 })).toBe(
      'birthLikeDate.from:+bad birthLikeDate.to:+bad'
    );
    expect(() =>
      buildSearchQueryParams({
        scope: 'records',
        given: 'John',
        surname: 'Smith',
        query: 'carpenter',
        limit: 5,
      })
    ).toThrow(/does not support free-text --query alongside structured name fields/);
    expect(extractArtifactUrlFromMemoryPayload(null)).toBeNull();
    expect(
      extractArtifactUrlFromMemoryPayload({
        about: 'https://sg30p0.familysearch.org/direct-root.jpg',
      })
    ).toBe('https://sg30p0.familysearch.org/direct-root.jpg');
    expect(
      extractArtifactUrlFromMemoryPayload({
        links: { 'digital-artifact': { href: 'https://sg30p0.familysearch.org/digital-1.jpg' } },
      })
    ).toBe('https://sg30p0.familysearch.org/digital-1.jpg');

    // Catalog searchHits identifier variants (bare koha:, direct https URL, plain string, missing identifier, direct place/author)
    const catVariants = normalizeCatalogResponse(
      {
        totalHits: 4,
        searchHits: [
          {
            metadataHit: {
              score: 2.5,
              metadata: {
                title: 'Koha Direct',
                identifier: 'koha:112233',
                place: 'Springfield, Illinois',
                creator: [{ name: 'County Clerk' }],
                repositoryCalls: [{ title: 'State Archive' }, { title: 'State Archive' }],
              },
            },
          },
          {
            metadataHit: {
              metadata: {
                title: 'External URL Item',
                identifier: { value: 'https://www.familysearch.org/search/catalog/445566' },
                coverage: [{ spatial: { name: [{ value: 'Sangamon County' }] } }],
              },
            },
          },
          {
            metadataHit: {
              metadata: {
                title: 'Bare ID Item',
                identifier: 'plain-77',
                coverage: [{ spatial: 'Illinois' }],
              },
            },
          },
          {
            metadataHit: {
              metadata: {
                coverage: [{ spatial: {} }],
              },
            },
          },
        ],
      },
      { place: 'Illinois', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(catVariants.items.map((i) => [i.id, i.url, i.place, i.author, i.repositories])).toEqual([
      [
        '112233',
        'https://www.familysearch.org/search/catalog/112233',
        'Springfield, Illinois',
        'County Clerk',
        ['State Archive'],
      ],
      [
        'https://www.familysearch.org/search/catalog/445566',
        'https://www.familysearch.org/search/catalog/445566',
        'Sangamon County',
        null,
        [],
      ],
      ['plain-77', 'https://www.familysearch.org/search/catalog/plain-77', 'Illinois', null, []],
      ['cat-4', 'https://www.familysearch.org/search/catalog/cat-4', null, null, []],
    ]);

    // Record relationships with resourceId, slash URL, missing ref, and string persistent identifier
    const recEdge = normalizeRecordResponse(
      {
        sourceDescriptions: [
          {
            id: 'sd-1',
            identifiers: {
              'http://gedcomx.org/Persistent': 'https://www.familysearch.org/ark:/61903/1:2:REC-99',
            },
            citations: [{ value: '"Census 1910", <i>FamilySearch</i>' }],
          },
          {
            id: 'sd-2',
            identifiers: { 'http://gedcomx.org/Persistent': 42 },
          },
        ],
        persons: [
          { id: 'p1', display: { name: 'John Smith' } },
          { id: 'p2', display: { name: 'Jane Doe' } },
        ],
        relationships: [
          {
            person1: { resourceId: 'p1' },
            person2: { resource: 'https://www.familysearch.org/persons/p2' },
          },
          {
            type: 'http://gedcomx.org/ParentChild',
            person1: null,
            person2: { resource: '' },
          },
        ],
      },
      'ark:/61903/1:1:ABCD-1234',
      'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
      'browser'
    );
    expect(recEdge.record_ark).toBe('ark:/61903/1:2:REC-99');
    expect(recEdge.collection_title).toBe('Census 1910');
    expect(recEdge.principal?.id).toBe('p1');
    expect(recEdge.relationships).toEqual([
      {
        type: 'Relationship',
        person1_id: 'p1',
        person1_name: 'John Smith',
        person2_id: 'p2',
        person2_name: 'Jane Doe',
        facts: [],
      },
      {
        type: 'ParentChild',
        person1_id: null,
        person1_name: null,
        person2_id: null,
        person2_name: null,
        facts: [],
      },
    ]);

    // Search hit with non-1:1 ARK fallback & tree scope without ARK
    const searchEdge = normalizeSearchResponse(
      {
        entries: [
          {
            id: 'has space id',
            content: {
              gedcomx: {
                sourceDescriptions: [
                  {
                    resourceType: 'http://gedcomx.org/Collection',
                    titles: [{ value: 'Vital Records Index' }],
                    identifiers: {
                      'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:2:REC-77'],
                    },
                  },
                ],
              },
            },
          },
        ],
      },
      { scope: 'records', limit: 5 },
      'production',
      'browser'
    );
    expect(searchEdge.hits[0]).toMatchObject({
      ark: 'ark:/61903/1:2:REC-77',
      url: 'https://www.familysearch.org/ark:/61903/1:2:REC-77',
      collection_title: 'Vital Records Index',
    });

    // OAuth download via memory ARK (both success with same-origin api.familysearch.org and missing artifact URL)
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs_oauth_ark_tok',
    };
    const sameOriginOauthCap = makeTestContext({
      env: oauthEnv,
      fetchHandler: (url) => {
        if (url.endsWith('/ark:/61903/3:2:MEM-1')) {
          return new Response(
            JSON.stringify({
              sourceDescriptions: [
                { about: 'https://api.familysearch.org/platform/tree/persons/TEST-123/portrait' },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
          );
        }
        return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
      },
    });
    const sameOriginOauthOut = path.join(tmpDir, 'oauth-ark.png');
    expect(
      (
        await runFamilySearchCommand(
          ['download', 'ark:/61903/3:2:MEM-1', '--out', sameOriginOauthOut, '--json'],
          sameOriginOauthCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(sameOriginOauthCap.calls[1]?.headers.get('authorization')).toBe('Bearer fs_oauth_ark_tok');

    const missingArkOauthCap = makeTestContext({
      env: oauthEnv,
      fetchHandler: () => new Response(JSON.stringify({ sourceDescriptions: [{}] }), { status: 200 }),
    });
    expect(
      (
        await runFamilySearchCommand(
          ['download', 'ark:/61903/3:2:MEM-EMPTY', '--out', path.join(tmpDir, 'none.png'), '--json'],
          missingArkOauthCap.ctx
        )
      ).exitCode
    ).toBe(1);

    // Browser download via memory ARK missing artifact URL + catalog plain text with repositories + empty 200 body
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };
    const browserEdgeHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        fetchOverride: (url) => {
          if (url.includes('/ark:/61903/3:2:MEM-EMPTY')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(JSON.stringify({ sourceDescriptions: [{}] })).toString('base64'),
            };
          }
          if (url.includes('/service/search/catalog/v2/search')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  totalHits: 1,
                  searchHits: [
                    {
                      metadataHit: {
                        score: 1,
                        metadata: {
                          title: [{ value: 'County Deeds' }],
                          identifier: {
                            value: 'https://www.familysearch.org/service/search/catalog/item/koha:99',
                          },
                          repositoryCalls: [{ title: 'FamilySearch Library' }],
                        },
                      },
                    },
                  ],
                })
              ).toString('base64'),
            };
          }
          return { status: 200, url, contentType: 'application/json', bodyBase64: '' };
        },
      }),
    });
    expect(
      (
        await browserEdgeHandler(
          ['download', 'ark:/61903/3:2:MEM-EMPTY', '--out', path.join(tmpDir, 'b-none.png'), '--json'],
          makeTestContext({ env: browserEnv }).ctx
        )
      ).exitCode
    ).toBe(1);

    const catTextCap = makeTestContext({ env: browserEnv });
    expect((await browserEdgeHandler(['catalog', '--place', 'Springfield'], catTextCap.ctx)).exitCode).toBe(
      0
    );
    expect(catTextCap.stdout.join('\n')).toContain('FamilySearch Library');

    const empty200Cap = makeTestContext({ env: browserEnv });
    expect((await browserEdgeHandler(['sources', 'TEST-123', '--json'], empty200Cap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(empty200Cap.stdout.join('\n'))).toMatchObject({ total: 0, sources: [] });
  });
});

describe('Dogfood #2 live defect fixes & invariants', () => {
  it('routes catalog --place, --surname, --query, and --author to structured query=+field clauses and filters score === 0 noise', async () => {
    const tmpDir = makeTempDir('kinloom-fs-df2-cat-');
    const placeUrl = new URL(
      buildCatalogRequestUrl({ place: 'Springfield County Illinois', wiki: false, limit: 5 }, 'production')
    );
    expect(placeUrl.pathname).toBe('/service/search/catalog/v2/search');
    expect(placeUrl.searchParams.get('query')).toBe('+place:"Springfield County Illinois"');
    expect(placeUrl.searchParams.has('q.place')).toBe(false);
    expect(placeUrl.searchParams.has('q.any')).toBe(false);
    expect(placeUrl.searchParams.has('q.surname')).toBe(false);
    expect(placeUrl.searchParams.has('q.keywords')).toBe(false);

    const combinedUrl = new URL(
      buildCatalogRequestUrl(
        {
          query: 'deeds',
          place: 'Springfield, Illinois',
          surname: 'Smith',
          author: 'County Clerk',
          wiki: false,
          limit: 10,
        },
        'production'
      )
    );
    expect(combinedUrl.searchParams.get('query')).toBe(
      '+place:"Springfield, Illinois" +keywords:"deeds" +surname:"Smith" +author:"County Clerk"'
    );
    expect(combinedUrl.searchParams.has('q.author')).toBe(false);
    expect(combinedUrl.searchParams.has('q.any')).toBe(false);
    expect(combinedUrl.searchParams.has('q.place')).toBe(false);
    expect(combinedUrl.searchParams.has('q.surname')).toBe(false);
    expect(combinedUrl.searchParams.has('q.keywords')).toBe(false);

    // Unfiltered score: 0 dump returns empty items and total: 0 when query was supplied
    const zeroDump = normalizeCatalogResponse(
      {
        totalHits: 2049912,
        searchHits: [
          {
            metadataHit: {
              score: 0,
              metadata: {
                title: [{ value: 'v. 7 (1916)' }],
                identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:1001' },
              },
            },
          },
          {
            metadataHit: {
              score: 0,
              metadata: {
                title: [{ value: 'v. 8 (1917)' }],
                identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:1002' },
              },
            },
          },
        ],
      },
      { place: 'Springfield, Illinois', wiki: false, limit: 5 },
      'production',
      'browser'
    );
    expect(zeroDump.items).toEqual([]);
    expect(zeroDump.total).toBe(0);

    // Mixed positive-score and zero-score hits keep only scored matches and report true count
    const mixedResult = normalizeCatalogResponse(
      {
        totalHits: 2049912,
        searchHits: [
          {
            metadataHit: {
              score: 8121,
              metadata: {
                title: [{ value: 'Springfield County Deed Index' }],
                identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:2001' },
              },
            },
          },
          {
            metadataHit: {
              score: 101,
              metadata: {
                title: [{ value: 'Smith Family Genealogy' }],
                identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:2002' },
              },
            },
          },
          {
            metadataHit: {
              score: 0,
              metadata: {
                title: [{ value: 'v. 7 (1916)' }],
                identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:1001' },
              },
            },
          },
        ],
      },
      { place: 'Springfield County Illinois', surname: 'Smith', wiki: false, limit: 5 },
      'production',
      'browser'
    );
    expect(mixedResult.total).toBe(2);
    expect(mixedResult.items.map((item) => [item.id, item.score])).toEqual([
      ['2001', 8121],
      ['2002', 101],
    ]);

    // Fallback entries branch also filters score === 0 noise
    const fallbackNoise = normalizeCatalogResponse(
      {
        total: 999,
        entries: [
          { id: 'f-1', title: 'Matched Index', score: 42 },
          { id: 'f-2', title: 'Noise Entry', score: 0 },
        ],
      },
      { query: 'deeds', wiki: false, limit: 5 },
      'production',
      'public'
    );
    expect(fallbackNoise.total).toBe(1);
    expect(fallbackNoise.items.map((item) => item.id)).toEqual(['f-1']);

    // End-to-end CLI catalog --query sends structured query=+... (never q.any/q.keywords)
    const seenUrls: string[] = [];
    const cap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
      fetchHandler: (url) => {
        seenUrls.push(url);
        return new Response(
          JSON.stringify({
            totalHits: 2049912,
            searchHits: [
              {
                metadataHit: {
                  score: 512,
                  metadata: {
                    title: [{ value: 'Springfield Cemetery Records' }],
                    identifier: {
                      value: 'https://www.familysearch.org/service/search/catalog/item/koha:3001',
                    },
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    const res = await runFamilySearchCommand(
      ['catalog', '--query', 'cemetery', '--place', 'Springfield', '--surname', 'Smith', '--json'],
      cap.ctx
    );
    expect(res.exitCode, cap.stderr.join('\n')).toBe(0);
    const reqUrl = new URL(seenUrls[0]!);
    expect(reqUrl.searchParams.get('query')).toBe(
      '+place:"Springfield" +keywords:"cemetery" +surname:"Smith"'
    );
    expect(reqUrl.searchParams.has('q.keywords')).toBe(false);
    expect(reqUrl.searchParams.has('q.any')).toBe(false);
    expect(reqUrl.searchParams.has('q.place')).toBe(false);
    expect(reqUrl.searchParams.has('q.surname')).toBe(false);
  });

  it('extracts record relationships[].facts, top-level relationship_facts, date/place fields fallback, DigitalArtifact image_ark/image_url, indexed/record fields without SSNs, and queried_person vs principal', async () => {
    const tmpDir = makeTempDir('kinloom-fs-df2-record-');
    const liveLikeRecordPayload = {
      description: '#sd_p_child',
      fields: [
        {
          type: 'http://familysearch.org/types/fields/ExtPubNbr',
          values: [{ type: 'http://gedcomx.org/Original', labelId: 'EXT_PUB_NBR_ORIG', text: 'M1509' }],
        },
        {
          type: 'http://familysearch.org/types/fields/HouseholdId',
          values: [{ type: 'http://gedcomx.org/Original', labelId: 'HOUSEHOLD_ID', text: '142' }],
        },
        {
          type: 'http://familysearch.org/types/fields/SourceSsn',
          values: [{ type: 'http://gedcomx.org/Original', labelId: 'SOURCE_SSN_ORIG', text: '000-00-0000' }],
        },
        {
          type: 'http://gedcomx.org/Field',
          values: [{ labelId: 'SOCIAL_SECURITY_NUMBER', text: '000-00-1111' }],
        },
        {
          type: 'http://familysearch.org/types/fields/SortKey',
          values: [{ labelId: 'SORT_KEY', text: '999999' }],
        },
        {
          type: 'http://familysearch.org/types/fields/RecordVersion',
          values: [{ labelId: 'RECORD_VERSION', text: '4' }],
        },
        {
          type: 'http://familysearch.org/types/fields/PublicationStatus',
          values: [{ labelId: 'PUBLICATION_STATUS', text: 'PUBLISHED' }],
        },
        {
          type: 'http://familysearch.org/types/fields/UserModified',
          values: [{ labelId: 'USER_MODIFIED', text: 'false' }],
        },
        {
          type: 'http://familysearch.org/types/fields/BatchId',
          values: [{ labelId: 'BATCH_ID', text: 'B-123' }],
        },
        {
          type: 'http://familysearch.org/types/fields/CdsBatchId',
          values: [{ labelId: 'CDS_BATCH_ID', text: 'CDS-123' }],
        },
        {
          type: 'http://familysearch.org/types/fields/ImsCtlFileId',
          values: [{ labelId: 'IMS_CTL_FILE_ID', text: 'IMS-123' }],
        },
      ],
      persons: [
        {
          id: 'p_head',
          principal: true,
          identifiers: {
            'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:HEAD-0001'],
          },
          names: [{ nameForms: [{ fullText: 'John Smith' }] }],
          gender: { type: 'http://gedcomx.org/Male' },
          fields: [
            {
              type: 'http://gedcomx.org/Age',
              values: [
                { type: 'http://gedcomx.org/Original', labelId: 'PR_AGE', text: '40' },
                { type: 'http://gedcomx.org/Interpreted', labelId: 'PR_AGE', text: '40' },
              ],
            },
            {
              type: 'http://familysearch.org/types/fields/Occupation',
              values: [
                { type: 'http://gedcomx.org/Original', text: 'Farmer' },
                { type: 'http://gedcomx.org/Original', text: 'Carpenter' },
              ],
            },
            {
              type: 'http://familysearch.org/types/fields/SourceSsn',
              values: [{ labelId: 'SOURCE_SSN_ORIG', text: '000-00-2222' }],
            },
          ],
        },
        {
          id: 'p_spouse',
          principal: false,
          identifiers: {
            'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:SPSE-1111'],
          },
          names: [{ nameForms: [{ fullText: 'Jane Doe' }] }],
          gender: { type: 'http://gedcomx.org/Female' },
          fields: [
            {
              type: "data:,Mother's%20Maiden%20Name",
              values: [{ type: 'http://gedcomx.org/Interpreted', text: 'Brown' }],
            },
          ],
        },
        {
          id: 'p_child',
          principal: false,
          identifiers: {
            'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:CHLD-2222'],
          },
          names: [{ nameForms: [{ fullText: 'Tom Smith' }] }],
          gender: { type: 'http://gedcomx.org/Male' },
          fields: [
            {
              type: 'http://gedcomx.org/Age',
              values: [{ type: 'http://gedcomx.org/Original', labelId: 'PR_AGE', text: '12' }],
            },
            {
              type: 'http://familysearch.org/types/fields/RelationshipToHead',
              values: [
                { type: 'http://gedcomx.org/Original', labelId: 'PR_RELATIONSHIP_TO_HEAD', text: 'Son' },
              ],
            },
            {
              values: [{ labelId: 'PR_SORT_KEY', text: '000012' }],
            },
            {
              values: [{ labelId: 'PR_RESIDENCE_STATE', text: 'Illinois' }],
            },
          ],
        },
      ],
      relationships: [
        {
          type: 'http://gedcomx.org/Couple',
          person1: { resource: '#p_head' },
          person2: { resource: '#p_spouse' },
          facts: [
            {
              type: 'http://gedcomx.org/Marriage',
              date: {
                original: '16Sep1914',
                fields: [
                  {
                    type: 'http://gedcomx.org/Date',
                    values: [{ type: 'http://gedcomx.org/Original', text: '16Sep1914' }],
                  },
                ],
              },
              place: { original: 'Springfield, Illinois' },
            },
            {
              type: 'http://gedcomx.org/MarriageLicense',
              date: {
                fields: [
                  {
                    type: 'http://gedcomx.org/Date',
                    values: [{ type: 'http://gedcomx.org/Original', text: '14Sep1914' }],
                  },
                ],
              },
              place: {
                fields: [
                  {
                    type: 'http://gedcomx.org/Place',
                    values: [{ type: 'http://gedcomx.org/Interpreted', text: 'Sangamon County, Illinois' }],
                  },
                ],
              },
            },
          ],
        },
      ],
      sourceDescriptions: [
        {
          id: 'sd_img',
          resourceType: 'http://gedcomx.org/DigitalArtifact',
          about: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-G123-456?cc=1968530',
          identifiers: {
            'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/3:1:33SQ-G123-456'],
          },
        },
        {
          id: 'sd_r_1',
          resourceType: 'http://gedcomx.org/Record',
          componentOf: { descriptionId: 'sd_c_1438024' },
          identifiers: {
            'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:2:REC-5555'],
          },
          fields: [
            {
              type: 'http://familysearch.org/types/fields/SheetNumber',
              values: [{ text: '4B' }],
            },
          ],
        },
        {
          id: 'sd_p_child',
          about: '#p_child',
          titles: [{ value: 'Entry for Tom Smith, "United States Census, 1930"' }],
          citations: [{ value: '"United States Census, 1930", <i>FamilySearch</i>.' }],
        },
      ],
    };

    const parsed = normalizeRecordResponse(
      liveLikeRecordPayload,
      'ark:/61903/1:1:CHLD-2222',
      'https://www.familysearch.org/ark:/61903/1:1:CHLD-2222',
      'browser'
    );

    expect(parsed.collection_id).toBe('1438024');
    expect(parsed.image_ark).toBe('ark:/61903/3:1:33SQ-G123-456');
    expect(parsed.image_url).toBe('https://www.familysearch.org/ark:/61903/3:1:33SQ-G123-456');
    expect(parsed.principal?.id).toBe('p_head');
    expect(parsed.principal?.ark).toBe('ark:/61903/1:1:HEAD-0001');
    expect(parsed.queried_person?.id).toBe('p_child');
    expect(parsed.queried_person?.ark).toBe('ark:/61903/1:1:CHLD-2222');
    expect(parsed.queried_person?.name).toBe('Tom Smith');
    expect(parsed.persons.map((p) => [p.id, p.ark])).toEqual([
      ['p_head', 'ark:/61903/1:1:HEAD-0001'],
      ['p_spouse', 'ark:/61903/1:1:SPSE-1111'],
      ['p_child', 'ark:/61903/1:1:CHLD-2222'],
    ]);
    expect(parsed.principal?.indexed_fields).toEqual({
      Age: '40',
      Occupation: 'Farmer; Carpenter',
    });
    expect(parsed.queried_person?.indexed_fields).toEqual({
      Age: '12',
      RelationshipToHead: 'Son',
      PR_RESIDENCE_STATE: 'Illinois',
    });
    expect(parsed.persons[1]?.indexed_fields).toEqual({
      "Mother's Maiden Name": 'Brown',
    });
    expect(parsed.record_fields).toEqual({
      ExtPubNbr: 'M1509',
      HouseholdId: '142',
      SheetNumber: '4B',
    });
    expect(JSON.stringify(parsed)).not.toContain('000-00-0000');
    expect(JSON.stringify(parsed)).not.toContain('000-00-1111');
    expect(JSON.stringify(parsed)).not.toContain('000-00-2222');

    expect(parsed.relationships).toEqual([
      {
        type: 'Couple',
        person1_id: 'p_head',
        person1_name: 'John Smith',
        person2_id: 'p_spouse',
        person2_name: 'Jane Doe',
        facts: [
          { type: 'Marriage', date: '16Sep1914', place: 'Springfield, Illinois', value: null },
          { type: 'MarriageLicense', date: '14Sep1914', place: 'Sangamon County, Illinois', value: null },
        ],
      },
    ]);
    expect(parsed.relationship_facts).toEqual([
      {
        type: 'Marriage',
        date: '16Sep1914',
        place: 'Springfield, Illinois',
        value: null,
        relationship_type: 'Couple',
        person1_id: 'p_head',
        person1_name: 'John Smith',
        person2_id: 'p_spouse',
        person2_name: 'Jane Doe',
      },
      {
        type: 'MarriageLicense',
        date: '14Sep1914',
        place: 'Sangamon County, Illinois',
        value: null,
        relationship_type: 'Couple',
        person1_id: 'p_head',
        person1_name: 'John Smith',
        person2_id: 'p_spouse',
        person2_name: 'Jane Doe',
      },
    ]);

    // Fallback matching queried_person via #sd_p_<id> when person.identifiers is absent, plus DigitalArtifact non-ARK URL
    const descMatched = normalizeRecordResponse(
      {
        description: '#sd_p_target',
        persons: [
          { id: 'p_head', principal: true, names: [{ nameForms: [{ fullText: 'John Smith' }] }] },
          { id: 'p_target', principal: false, names: [{ nameForms: [{ fullText: 'Mary Smith' }] }] },
        ],
        sourceDescriptions: [
          {
            id: 'sd_p_target',
            about: '#p_target',
            identifiers: {
              'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:MARY-3333'],
            },
          },
          {
            id: 'sd_img_fallback',
            resourceType: 'http://gedcomx.org/DigitalArtifact',
            about: 'https://www.familysearch.org/records/images/sample-image',
          },
        ],
      },
      'ark:/61903/1:1:UNMATCHED-1',
      'https://www.familysearch.org/ark:/61903/1:1:UNMATCHED-1',
      'browser'
    );
    expect(descMatched.queried_person?.id).toBe('p_target');
    expect(descMatched.queried_person?.ark).toBe('ark:/61903/1:1:MARY-3333');
    expect(descMatched.image_ark).toBeNull();
    expect(descMatched.image_url).toBe('https://www.familysearch.org/records/images/sample-image');

    // Plain-text CLI output includes relationship_facts
    const textCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs_df2_rec_tok',
      },
      fetchHandler: () =>
        new Response(JSON.stringify(liveLikeRecordPayload), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        }),
    });
    const textRes = await runFamilySearchCommand(['record', 'ark:/61903/1:1:CHLD-2222'], textCap.ctx);
    expect(textRes.exitCode, textCap.stderr.join('\n')).toBe(0);
    expect(textCap.stdout.join('\n')).toContain(
      'Relationship facts: Marriage (16Sep1914 | Springfield, Illinois)'
    );
  });

  it('derives records search hit ark/url from matched entry.id (not household head) and extracts collection_id from sd_c_<ID>', () => {
    const payload = {
      results: 2,
      entries: [
        {
          id: 'CHLD-2222',
          score: 7.4,
          confidence: 5,
          links: {
            record: { href: 'https://www.familysearch.org/ark:/61903/1:1:HEAD-0001' },
          },
          content: {
            gedcomx: {
              persons: [
                {
                  id: 'p_head',
                  principal: true,
                  identifiers: {
                    'http://gedcomx.org/Persistent': [
                      'https://www.familysearch.org/ark:/61903/1:1:HEAD-0001',
                    ],
                  },
                  names: [{ nameForms: [{ fullText: 'John Smith' }] }],
                },
                {
                  id: 'p_child',
                  principal: false,
                  identifiers: {
                    'http://gedcomx.org/Persistent': [
                      'https://www.familysearch.org/ark:/61903/1:1:CHLD-2222',
                    ],
                  },
                  names: [{ nameForms: [{ fullText: 'Tom Smith' }] }],
                  facts: [
                    {
                      type: 'http://gedcomx.org/Birth',
                      date: { original: '1918' },
                      place: { original: 'Springfield, Illinois' },
                    },
                  ],
                },
              ],
              sourceDescriptions: [
                {
                  id: 'sd_r_1',
                  componentOf: { descriptionId: 'sd_c_1438024' },
                  titles: [{ value: 'Entry for John Smith, "United States Census, 1930"' }],
                  citations: [
                    {
                      value:
                        '"United States Census, 1930", <i>FamilySearch</i> (https://www.familysearch.org/ark:/61903/1:1:HEAD-0001 : accessed 4 Dec 2026).',
                    },
                  ],
                },
              ],
            },
          },
        },
        {
          id: 'SPSE-1111',
          score: 6.1,
          confidence: 4,
          content: {
            gedcomx: {
              persons: [{ principal: true, names: [{ nameForms: [{ fullText: 'Jane Doe' }] }] }],
              sourceDescriptions: [
                {
                  id: 'sd_r_2',
                  componentOf: { description: '#sd_c_2061540' },
                  titles: [{ value: 'Entry for Jane Doe, "Illinois Marriages"' }],
                },
              ],
            },
          },
        },
      ],
    };

    const result = normalizeSearchResponse(
      payload,
      { scope: 'records', surname: 'Smith', limit: 10 },
      'production',
      'browser'
    );

    expect(result.hits[0]).toMatchObject({
      id: 'CHLD-2222',
      name: 'Tom Smith',
      birth: { date: '1918', place: 'Springfield, Illinois' },
      ark: 'ark:/61903/1:1:CHLD-2222',
      url: 'https://www.familysearch.org/ark:/61903/1:1:CHLD-2222',
      collection_id: '1438024',
      collection_title: 'United States Census, 1930',
    });
    expect(result.hits[1]).toMatchObject({
      id: 'SPSE-1111',
      ark: 'ark:/61903/1:1:SPSE-1111',
      url: 'https://www.familysearch.org/ark:/61903/1:1:SPSE-1111',
      collection_id: '2061540',
    });
  });

  it('supports --place, --residence-place, and --exact (.exact=on) on records and tree search', async () => {
    const tmpDir = makeTempDir('kinloom-fs-df2-search-flags-');
    const seenUrls: string[] = [];
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs_df2_search_tok',
    };

    const runSearch = async (args: readonly string[]) => {
      const cap = makeTestContext({
        env,
        fetchHandler: (url) => {
          seenUrls.push(url);
          return new Response(JSON.stringify({ results: 0, entries: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });
      const res = await runFamilySearchCommand(['search', ...args, '--json'], cap.ctx);
      return { res, cap };
    };

    const { res: exactRecRes, cap: exactRecCap } = await runSearch([
      '--scope',
      'records',
      '--given',
      'John',
      '--surname',
      'Smith',
      '--place',
      'Illinois',
      '--residence-place',
      'Springfield, Illinois',
      '--birth-place',
      'Ohio',
      '--birth-year',
      '1880-1890',
      '--death-place',
      'Illinois',
      '--death-year',
      '1954',
      '--collection',
      '1438024',
      '--exact',
    ]);
    expect(exactRecRes.exitCode, exactRecCap.stderr.join('\n')).toBe(0);

    const recUrl = new URL(seenUrls[0]!);
    expect(recUrl.pathname).toBe('/service/search/hr/v2/personas');
    expect(recUrl.searchParams.get('q.givenName')).toBe('John');
    expect(recUrl.searchParams.get('q.givenName.exact')).toBe('on');
    expect(recUrl.searchParams.get('q.surname')).toBe('Smith');
    expect(recUrl.searchParams.get('q.surname.exact')).toBe('on');
    expect(recUrl.searchParams.get('q.anyPlace')).toBe('Illinois');
    expect(recUrl.searchParams.get('q.anyPlace.exact')).toBe('on');
    expect(recUrl.searchParams.get('q.residenceLikePlace')).toBe('Springfield, Illinois');
    expect(recUrl.searchParams.get('q.residenceLikePlace.exact')).toBe('on');
    expect(recUrl.searchParams.get('q.birthLikePlace')).toBe('Ohio');
    expect(recUrl.searchParams.get('q.birthLikePlace.exact')).toBe('on');
    expect(recUrl.searchParams.get('q.birthLikeDate.from')).toBe('1880');
    expect(recUrl.searchParams.get('q.birthLikeDate.to')).toBe('1890');
    expect(recUrl.searchParams.get('q.birthLikeDate.exact')).toBe('on');
    expect(recUrl.searchParams.get('q.deathLikePlace')).toBe('Illinois');
    expect(recUrl.searchParams.get('q.deathLikePlace.exact')).toBe('on');
    expect(recUrl.searchParams.get('q.deathLikeDate.from')).toBe('1954');
    expect(recUrl.searchParams.get('q.deathLikeDate.to')).toBe('1954');
    expect(recUrl.searchParams.get('q.deathLikeDate.exact')).toBe('on');
    expect(recUrl.searchParams.get('q.collectionId')).toBe('1438024');
    expect(recUrl.searchParams.has('q.collectionId.exact')).toBe(false);
    expect([...recUrl.searchParams.values()]).not.toContain('true');

    const exactJson = JSON.parse(exactRecCap.stdout.join('\n')) as {
      query_summary: string;
      web_url: string;
    };
    expect(exactJson.query_summary).toContain('anyPlace:"Illinois"');
    expect(exactJson.query_summary).toContain('residenceLikePlace:"Springfield, Illinois"');
    expect(exactJson.query_summary).toContain('exact:on');
    expect(exactJson.web_url).toContain('q.anyPlace.exact=on');
    expect(exactJson.web_url).toContain('q.residenceLikePlace.exact=on');

    // --place alone and --residence-place alone are valid search criteria; --exact alone fails with exit 2
    expect((await runSearch(['--place', 'Springfield, Illinois'])).res.exitCode).toBe(0);
    expect((await runSearch(['--residence-place', 'Springfield, Illinois'])).res.exitCode).toBe(0);
    expect(
      (await runSearch(['--scope', 'tree', '--surname', 'Smith', '--place', 'Illinois', '--exact'])).res
        .exitCode
    ).toBe(0);
    const treeUrl = new URL(seenUrls[3]!);
    expect(treeUrl.pathname).toBe('/platform/tree/search');
    expect(treeUrl.searchParams.get('q.surname.exact')).toBe('on');
    expect(treeUrl.searchParams.get('q.anyPlace')).toBe('Illinois');
    expect(treeUrl.searchParams.get('q.anyPlace.exact')).toBe('on');

    const exactOnly = await runSearch(['--exact']);
    expect(exactOnly.res.exitCode).toBe(2);
  });

  it('adds normalized ark to sources and dossier.sources, emits human Tree URLs and distinct snippets on tree search, and clarifies --generations help', async () => {
    const tmpDir = makeTempDir('kinloom-fs-df2-polish-');

    // 1. sources and service sources expose normalized ark alongside url
    const gedcomSources = normalizeSourcesResponse(
      {
        sourceDescriptions: [
          {
            id: 'S-1',
            about: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234?lang=en',
            titles: [{ value: '1900 Census' }],
          },
          {
            id: 'S-2',
            about: 'https://example.org/deed-book-1',
            titles: [{ value: 'External Deed Index' }],
          },
          {
            id: 'S-3',
            about: 'ark:/61903/1:2:WXYZ-5678',
            titles: [{ value: 'Bare ARK Source' }],
          },
        ],
      },
      'TEST-123',
      10,
      'production',
      'browser'
    );
    expect(gedcomSources.sources.map((s) => [s.id, s.url, s.ark])).toEqual([
      ['S-1', 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234?lang=en', 'ark:/61903/1:1:ABCD-1234'],
      ['S-2', 'https://example.org/deed-book-1', null],
      ['S-3', null, 'ark:/61903/1:2:WXYZ-5678'],
    ]);

    const serviceSources = normalizeServiceSourcesResponse(
      {
        sources: [
          {
            id: 'SVC-1',
            title: 'Marriage Register',
            uri: 'https://www.familysearch.org/ark:/61903/1:1:MARR-9999',
          },
          {
            id: 'SVC-2',
            title: 'Town History',
            url: 'https://example.org/history',
          },
        ],
      },
      'TEST-123',
      10,
      'production',
      'browser'
    );
    expect(serviceSources.sources.map((s) => [s.id, s.ark])).toEqual([
      ['SVC-1', 'ark:/61903/1:1:MARR-9999'],
      ['SVC-2', null],
    ]);

    // 2. search --scope tree emits human /tree/person/details/<PID> URL (never raw /platform/tree/persons/<PID>?flag=fsh) and distinct snippet
    const treeSearch = normalizeSearchResponse(
      {
        results: 3,
        entries: [
          {
            id: 'TEST-123',
            title: 'John Smith',
            score: 9.2,
            links: {
              person: { href: 'https://www.familysearch.org/platform/tree/persons/TEST-123?flag=fsh' },
            },
            content: {
              gedcomx: {
                id: 'ark:/61903/4:1:TEST-123',
                persons: [
                  {
                    id: 'TEST-123',
                    display: {
                      name: 'John Smith',
                      lifespan: '1882-1954',
                      birthDate: '1882',
                      birthPlace: 'Springfield, Illinois',
                      deathDate: '1954',
                      deathPlace: 'Springfield, Illinois',
                    },
                  },
                ],
              },
            },
          },
          {
            id: 'entry-no-pid',
            title: 'Jane Doe',
            links: {
              person: { href: 'https://www.familysearch.org/platform/tree/persons/TEST-456?flag=fsh' },
            },
            content: {
              gedcomx: {
                persons: [{ display: { name: 'Jane Doe' } }],
              },
            },
          },
          {
            id: 'entry-ark-only',
            title: 'Tom Smith',
            content: {
              gedcomx: {
                id: 'ark:/61903/4:1:TEST-789',
                persons: [{ display: { name: 'Tom Smith', lifespan: '1918-1990' } }],
              },
            },
          },
        ],
      },
      { scope: 'tree', surname: 'Smith', limit: 10 },
      'production',
      'browser'
    );
    expect(treeSearch.hits[0]).toMatchObject({
      id: 'TEST-123',
      title: 'John Smith',
      url: 'https://www.familysearch.org/tree/person/details/TEST-123',
      ark: 'ark:/61903/4:1:TEST-123',
      snippet: '1882-1954 | b. 1882, Springfield, Illinois | d. 1954, Springfield, Illinois',
    });
    expect(treeSearch.hits[0]!.snippet).not.toBe(treeSearch.hits[0]!.title);
    expect(treeSearch.hits[1]).toMatchObject({
      url: 'https://www.familysearch.org/tree/person/details/TEST-456',
      snippet: null,
    });
    expect(treeSearch.hits[2]).toMatchObject({
      url: 'https://www.familysearch.org/tree/person/details/TEST-789',
      snippet: '1918-1990',
    });

    // 3. dossier --help and ancestry --help clarify --generations semantics
    const dossierHelpCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    expect((await runFamilySearchCommand(['dossier', '--help'], dossierHelpCap.ctx)).exitCode).toBe(0);
    expect(dossierHelpCap.stdout.join('\n')).toContain('Ahnentafel 1..15');

    const ancestryHelpCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    expect((await runFamilySearchCommand(['ancestry', '--help'], ancestryHelpCap.ctx)).exitCode).toBe(0);
    expect(ancestryHelpCap.stdout.join('\n')).toContain('Ahnentafel 1..15');
  });

  it('satisfies Dogfood #2 property-based invariants for catalog query clauses, SSN stripping, matched persona ARKs, and .exact=on', () => {
    // 1. Catalog URL builder never emits q.any, q.place, q.surname, or q.keywords and encodes structured +place/+keywords/+surname clauses in query=
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Za-z]{2,10}$/),
        fc.stringMatching(/^[A-Za-z]{2,10}$/),
        fc.stringMatching(/^[A-Za-z]{2,10}$/),
        (place, surname, query) => {
          const url = new URL(
            buildCatalogRequestUrl({ place, surname, query, wiki: false, limit: 5 }, 'production')
          );
          expect(url.searchParams.has('q.any')).toBe(false);
          expect(url.searchParams.has('q.place')).toBe(false);
          expect(url.searchParams.has('q.surname')).toBe(false);
          expect(url.searchParams.has('q.keywords')).toBe(false);
          const q = url.searchParams.get('query') ?? '';
          expect(q).toContain(`+place:"${place}"`);
          expect(q).toContain(`+keywords:"${query}"`);
          expect(q).toContain(`+surname:"${surname}"`);
        }
      )
    );

    // 2. SSN fields are NEVER exposed in record_fields or indexed_fields under any key/labelId casing
    fc.assert(
      fc.property(
        fc.constantFrom(
          'SourceSsn',
          'SOURCE_SSN_ORIG',
          'PR_SSN',
          'ssn',
          'SocialSecurityNumber',
          'social_security_nbr'
        ),
        fc.stringMatching(/^[0-9]{3}-[0-9]{2}-[0-9]{4}$/),
        (ssnKey, fakeSsn) => {
          const rec = normalizeRecordResponse(
            {
              fields: [
                { type: `http://familysearch.org/types/fields/${ssnKey}`, values: [{ text: fakeSsn }] },
                { type: 'http://familysearch.org/types/fields/HouseholdId', values: [{ text: '12' }] },
              ],
              persons: [
                {
                  id: 'p1',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'John Smith' }] }],
                  fields: [{ values: [{ labelId: ssnKey, text: fakeSsn }] }],
                },
              ],
            },
            'ark:/61903/1:1:ABCD-1234',
            'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
            'browser'
          );
          expect(Object.values(rec.record_fields)).not.toContain(fakeSsn);
          expect(Object.values(rec.persons[0]!.indexed_fields)).not.toContain(fakeSsn);
          expect(rec.record_fields['HouseholdId']).toBe('12');
        }
      )
    );

    // 3. Records search always derives canonical ark/url from valid entry.id even when citation contains household head ARK
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
        fc.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
        (matchedId, headId) => {
          const res = normalizeSearchResponse(
            {
              entries: [
                {
                  id: matchedId,
                  content: {
                    gedcomx: {
                      persons: [
                        {
                          principal: true,
                          identifiers: {
                            'http://gedcomx.org/Persistent': [
                              `https://www.familysearch.org/ark:/61903/1:1:${headId}`,
                            ],
                          },
                          names: [{ nameForms: [{ fullText: 'John Smith' }] }],
                        },
                      ],
                      sourceDescriptions: [
                        {
                          citations: [
                            {
                              value: `"Census", FamilySearch (https://www.familysearch.org/ark:/61903/1:1:${headId}).`,
                            },
                          ],
                        },
                      ],
                    },
                  },
                },
              ],
            },
            { scope: 'records', surname: 'Smith', limit: 5 },
            'production',
            'browser'
          );
          expect(res.hits[0]!.ark).toBe(`ark:/61903/1:1:${matchedId}`);
          expect(res.hits[0]!.url).toBe(`https://www.familysearch.org/ark:/61903/1:1:${matchedId}`);
        }
      )
    );

    // 4. --exact always sets .exact=on (never true) only on supplied name/date/place filters
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom<'records' | 'tree'>('records', 'tree'),
        (usePlace, useResidence, useExact, scope) => {
          const qs = buildSearchQueryParams({
            scope,
            surname: 'Smith',
            place: usePlace ? 'Illinois' : undefined,
            residencePlace: useResidence ? 'Springfield, Illinois' : undefined,
            exact: useExact,
            limit: 5,
          });
          for (const [k, v] of qs.entries()) {
            if (k.endsWith('.exact')) {
              expect(v).toBe('on');
              expect(useExact).toBe(true);
            }
          }
          expect(qs.get('q.surname.exact')).toBe(useExact ? 'on' : null);
          expect(qs.get('q.anyPlace.exact')).toBe(useExact && usePlace ? 'on' : null);
          expect(qs.get('q.residenceLikePlace.exact')).toBe(useExact && useResidence ? 'on' : null);
        }
      )
    );
  });
});

describe('Dogfood #3 live defect fixes & invariants', () => {
  const jsonResponse = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  it('surfaces living and lifespan on parents, spouses, and children in person and dossier with zero extra HTTP calls', async () => {
    const personPayload = {
      persons: [
        {
          id: 'TEST-123',
          living: false,
          display: { name: 'John Smith', gender: 'Male', lifespan: '1858-1937' },
        },
        {
          id: 'PRNT-111',
          living: false,
          display: { name: 'Sidney Jones', lifespan: '1824-Deceased' },
        },
        {
          id: 'SPSP-222',
          living: false,
          display: { name: 'Jane Doe', lifespan: '1861-1940' },
        },
        {
          id: 'CHLD-333',
          living: true,
          display: { name: 'Alex Garcia', lifespan: 'Living' },
        },
        {
          id: 'CHLD-444',
          display: { name: 'Clara Vance' },
        },
      ],
      childAndParentsRelationships: [
        {
          child: { resourceId: 'TEST-123' },
          parent1: { resourceId: 'PRNT-111' },
          parent2: { resourceId: 'MISS-999' },
        },
        {
          parent1: { resourceId: 'TEST-123' },
          child: { resourceId: 'CHLD-333' },
        },
        {
          parent1: { resourceId: 'TEST-123' },
          child: { resourceId: 'CHLD-444' },
        },
      ],
      relationships: [
        {
          type: 'http://gedcomx.org/Couple',
          person1: { resourceId: 'TEST-123' },
          person2: { resourceId: 'SPSP-222' },
        },
      ],
    };

    const normalized = normalizePersonResponse(personPayload, 'TEST-123', 'production', 'oauth');
    expect(normalized.parents).toEqual([
      {
        pid: 'PRNT-111',
        name: 'Sidney Jones',
        relationship: 'parent',
        living: false,
        lifespan: '1824-Deceased',
      },
      {
        pid: 'MISS-999',
        name: null,
        relationship: 'parent',
        living: null,
        lifespan: null,
      },
    ]);
    expect(normalized.spouses).toEqual([
      {
        pid: 'SPSP-222',
        name: 'Jane Doe',
        relationship: 'spouse',
        living: false,
        lifespan: '1861-1940',
        marriage_date: null,
        marriage_place: null,
      },
    ]);
    expect(normalized.children).toEqual([
      {
        pid: 'CHLD-333',
        name: 'Alex Garcia',
        relationship: 'child',
        living: true,
        lifespan: 'Living',
      },
      {
        pid: 'CHLD-444',
        name: 'Clara Vance',
        relationship: 'child',
        living: null,
        lifespan: null,
      },
    ]);

    // Service fallback normalizer also preserves relative living and lifespan.
    const servicePerson = normalizeServicePersonResponse(
      {
        data: {
          person: { id: 'TEST-123', name: 'John Smith', living: false, lifeSpan: '1858-1937' },
          parents: [{ id: 'PRNT-111', name: 'Sidney Jones', isLiving: false, lifeSpan: '1824-Deceased' }],
          spouses: [{ id: 'SPSP-222', name: 'Jane Doe', details: { living: false, lifespan: '1861-1940' } }],
          children: [
            { id: 'CHLD-333', name: 'Alex Garcia', details: { isLiving: true, lifeSpan: 'Living' } },
          ],
        },
      },
      'TEST-123',
      'production',
      'browser'
    );
    expect(servicePerson.parents[0]).toMatchObject({ living: false, lifespan: '1824-Deceased' });
    expect(servicePerson.spouses[0]).toMatchObject({ living: false, lifespan: '1861-1940' });
    expect(servicePerson.children[0]).toMatchObject({ living: true, lifespan: 'Living' });

    // End-to-end CLI person and dossier emit relative living & lifespan with ZERO extra HTTP calls.
    const tmpDir = makeTempDir('kinloom-fs-dogfood3-relatives-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok_relatives',
    };
    const requestedUrls: string[] = [];
    const fetchHandler = async (url: string): Promise<Response> => {
      requestedUrls.push(url);
      if (url.includes('/platform/tree/persons/TEST-123?relatives=true')) {
        return jsonResponse(personPayload);
      }
      if (url.includes('/sources')) {
        return jsonResponse({ sourceDescriptions: [] });
      }
      if (url.includes('/ancestry')) {
        return jsonResponse({
          persons: [
            { id: 'TEST-123', living: false, display: { name: 'John Smith', ascendancyNumber: '1' } },
          ],
        });
      }
      if (url.includes('/memories')) {
        return new Response(null, { status: 204 });
      }
      return jsonResponse({}, 404);
    };

    const handler = createFamilySearchCommand();
    const personCap = makeTestContext({ env, fetchHandler });
    const personRes = await handler(['person', 'TEST-123', '--json'], personCap.ctx);
    expect(personRes.exitCode, personCap.stderr.join('\n')).toBe(0);
    expect(requestedUrls).toHaveLength(1);
    const personJson = JSON.parse(personCap.stdout.join('\n')) as {
      parents: Array<{ pid: string; living: boolean | null; lifespan: string | null }>;
      spouses: Array<{ pid: string; living: boolean | null; lifespan: string | null }>;
      children: Array<{ pid: string; living: boolean | null; lifespan: string | null }>;
    };
    expect(personJson.parents[0]).toMatchObject({
      pid: 'PRNT-111',
      living: false,
      lifespan: '1824-Deceased',
    });
    expect(personJson.children[0]).toMatchObject({
      pid: 'CHLD-333',
      living: true,
      lifespan: 'Living',
    });

    // Plain text person output renders lifespan and [LIVING] tag.
    const personTextCap = makeTestContext({ env, fetchHandler });
    expect((await handler(['person', 'TEST-123'], personTextCap.ctx)).exitCode).toBe(0);
    const personText = personTextCap.stdout.join('\n');
    expect(personText).toContain('Sidney Jones [PRNT-111] (1824-Deceased)');
    expect(personText).toContain('Alex Garcia [CHLD-333] (Living) [LIVING]');

    // Dossier makes exactly 4 calls (person, sources, ancestry, memories) and surfaces relative living/lifespan.
    requestedUrls.length = 0;
    const dossierCap = makeTestContext({ env, fetchHandler });
    const dossierRes = await handler(['dossier', 'TEST-123', '--json'], dossierCap.ctx);
    expect(dossierRes.exitCode, dossierCap.stderr.join('\n')).toBe(0);
    expect(requestedUrls).toHaveLength(4);
    const dossierJson = JSON.parse(dossierCap.stdout.join('\n')) as {
      person: {
        parents: Array<{ pid: string; living: boolean | null; lifespan: string | null }>;
        spouses: Array<{ pid: string; living: boolean | null; lifespan: string | null }>;
        children: Array<{ pid: string; living: boolean | null; lifespan: string | null }>;
      };
    };
    expect(dossierJson.person.parents[0]).toMatchObject({
      pid: 'PRNT-111',
      living: false,
      lifespan: '1824-Deceased',
    });
    expect(dossierJson.person.spouses[0]).toMatchObject({
      pid: 'SPSP-222',
      living: false,
      lifespan: '1861-1940',
    });
    expect(dossierJson.person.children[0]).toMatchObject({
      pid: 'CHLD-333',
      living: true,
      lifespan: 'Living',
    });
  });

  it('prevents q.any HTTP 400 on records search, parses plausible name queries, and supports --film-number and --country', async () => {
    // Plausible name query without structured name fields splits cleanly into q.givenName + q.surname.
    expect(isPlausiblePersonalNameQuery('John Smith')).toBe(true);
    expect(isPlausiblePersonalNameQuery('Mary Ann Van Der Berg')).toBe(true);
    expect(isPlausiblePersonalNameQuery('1880 census Springfield')).toBe(false);
    expect(isPlausiblePersonalNameQuery('film:004123456')).toBe(false);
    expect(isPlausiblePersonalNameQuery('   ')).toBe(false);
    expect(isPlausiblePersonalNameQuery('one two three four five six')).toBe(false);
    expect(isPlausiblePersonalNameQuery('---')).toBe(false);

    const parsedNameQs = buildSearchQueryParams({
      scope: 'records',
      query: 'John Smith',
      filmNumber: '1412345',
      country: 'United States',
      limit: 10,
    });
    expect(parsedNameQs.get('q.givenName')).toBe('John');
    expect(parsedNameQs.get('q.surname')).toBe('Smith');
    expect(parsedNameQs.get('q.filmNumber')).toBe('1412345');
    expect(parsedNameQs.get('f.recordCountry')).toBe('United States');
    expect(parsedNameQs.has('q.any')).toBe(false);

    // Structured name + --query on records throws INVALID_ARGUMENT (exit 2) with actionable alternatives.
    expect(() =>
      assertValidRecordsSearchParams({
        scope: 'records',
        given: 'John',
        surname: 'Smith',
        query: 'Springfield',
        limit: 10,
      })
    ).toThrow(
      /--collection, --country, --film-number, --place, --residence-place, --birth-place, or --death-place/
    );

    // Non-plausible free-text --query alone on records throws INVALID_ARGUMENT (exit 2).
    expect(() =>
      buildSearchQueryParams({
        scope: 'records',
        query: '1880 census Springfield',
        limit: 10,
      })
    ).toThrow(/hr\/v2\/personas rejects q\.any with HTTP 400/);

    // Tree scope still permits --query alongside structured name without throwing.
    const treeQs = buildSearchQueryParams({
      scope: 'tree',
      given: 'Jane',
      surname: 'Doe',
      query: 'Springfield',
      limit: 5,
    });
    expect(treeQs.get('q.givenName')).toBe('Jane');
    expect(treeQs.get('q.surname')).toBe('Doe');
    expect(treeQs.has('q.any')).toBe(false);

    // Web URL and GedcomX summary reflect --film-number and --country and omit q.any on records.
    const recWebUrl = buildSearchWebUrl('production', {
      scope: 'records',
      given: 'John',
      surname: 'Smith',
      filmNumber: '1412345',
      country: 'United States',
      limit: 5,
    });
    expect(recWebUrl).toContain('q.filmNumber=1412345');
    expect(recWebUrl).toContain('f.recordCountry=United+States');
    expect(recWebUrl).not.toContain('q.any=');

    const gedcomxSummary = buildGedcomXSearchQuery({
      scope: 'records',
      given: 'John',
      surname: 'Smith',
      filmNumber: '1412345',
      country: 'United States',
      limit: 5,
    });
    expect(gedcomxSummary).toContain('filmNumber:"1412345"');
    expect(gedcomxSummary).toContain('recordCountry:"United States"');

    // CLI fails fast with exit 2 INVALID_ARGUMENT before auth/network when --query is combined with --given on records.
    const tmpDir = makeTempDir('kinloom-fs-dogfood3-search-');
    const noAuthEnv: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };
    const handler = createFamilySearchCommand();
    const badCap = makeTestContext({ env: noAuthEnv });
    const badRes = await handler(
      ['search', '--scope', 'records', '--given', 'John', '--query', 'Springfield', '--json'],
      badCap.ctx
    );
    expect(badRes.exitCode).toBe(2);
    expect(JSON.parse(badCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });
    expect(badCap.stdout.join('\n')).toContain('--film-number');
    expect(badCap.stdout.join('\n')).toContain('--country');

    // End-to-end CLI records search sends q.filmNumber and f.recordCountry (and works with --film-number / --country alone).
    const authEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok_search',
    };
    const seenUrls: string[] = [];
    const fetchHandler = async (url: string): Promise<Response> => {
      seenUrls.push(url);
      return jsonResponse({ results: 1, entries: [] });
    };
    const filmCap = makeTestContext({ env: authEnv, fetchHandler });
    const filmRes = await handler(
      [
        'search',
        '--scope',
        'records',
        '--film-number',
        '1412345',
        '--country',
        'United States',
        '--exact',
        '--json',
      ],
      filmCap.ctx
    );
    expect(filmRes.exitCode, filmCap.stderr.join('\n')).toBe(0);
    const reqUrl = new URL(seenUrls[0]!);
    expect(reqUrl.searchParams.get('q.filmNumber')).toBe('1412345');
    expect(reqUrl.searchParams.get('f.recordCountry')).toBe('United States');
    expect(reqUrl.searchParams.has('q.filmNumber.exact')).toBe(false);
    expect(reqUrl.searchParams.has('f.recordCountry.exact')).toBe(false);
    expect(reqUrl.searchParams.has('q.any')).toBe(false);

    // Search help and guide document --film-number, --country, --given-name, and exact/ranking semantics.
    const helpCap = makeTestContext({ env: noAuthEnv });
    expect((await handler(['search', '--help'], helpCap.ctx)).exitCode).toBe(0);
    const helpText = helpCap.stdout.join('\n');
    expect(helpText).toContain('--film-number');
    expect(helpText).toContain('--country');
    expect(helpText).toContain('--given-name');
    expect(helpText).toContain('q.surname.exact=on');
    expect(helpText).toContain('f.collectionId');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--film-number');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--country');
    expect(FAMILYSEARCH_GUIDE.body).toContain('f.recordCountry');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--given-name');
  });

  it('normalizes catalog olib:/koha: IDs, extracts MARC title authors safely, and surfaces returned + total_is_corpus_estimate', async () => {
    expect(extractMarcTitleAuthor('Cemetery records for Springfield County / compiled by Jane Doe')).toBe(
      'Jane Doe'
    );
    expect(extractMarcTitleAuthor('Family history / by John Smith')).toBe('John Smith');
    expect(extractMarcTitleAuthor('Town records, 1850-1900 / edited by Alex Garcia.')).toBe('Alex Garcia');
    expect(extractMarcTitleAuthor('History of Springfield / [by] Jane Doe')).toBe('Jane Doe');
    expect(extractMarcTitleAuthor('Marriage index / John Smith Jr.')).toBe('John Smith Jr.');
    expect(extractMarcTitleAuthor('County marriage index / John Smith')).toBe('John Smith');
    expect(extractMarcTitleAuthor('Tax records, 1880/1890')).toBeNull();
    expect(extractMarcTitleAuthor('Census records / 1880-1890')).toBeNull();
    expect(extractMarcTitleAuthor('Deeds / Vol. 2')).toBeNull();
    expect(extractMarcTitleAuthor('Deeds / v. 1-2')).toBeNull();
    expect(extractMarcTitleAuthor('Births/deaths/marriages')).toBeNull();
    expect(extractMarcTitleAuthor('Records /   ')).toBeNull();
    expect(extractMarcTitleAuthor('Records / by 1890')).toBeNull();

    const catalogRes = normalizeCatalogResponse(
      {
        totalHits: 2049912,
        searchHits: [
          {
            metadataHit: {
              score: 14.2,
              metadata: {
                title: 'Cemetery records for Springfield County / compiled by Jane Doe',
                identifier: {
                  value: 'https://www.familysearch.org/service/search/catalog/item/olib:3581367',
                },
                coverage: [{ spatial: { original: 'Springfield, Illinois' } }],
              },
            },
          },
          {
            metadataHit: {
              score: 9.8,
              metadata: {
                title: 'Family history / by John Smith',
                identifier: 'olib:7654321',
                creator: { name: 'Explicit Creator Name' },
              },
            },
          },
          {
            metadataHit: {
              score: 7.1,
              metadata: {
                title: 'Tax records, 1880/1890',
                identifier: 'https://www.familysearch.org/service/search/catalog/item/koha:998877',
              },
            },
          },
          {
            metadataHit: {
              score: 5.5,
              metadata: {
                title: 'Church minutes / edited by Clara Vance.',
                identifier: 'marc:445566',
              },
            },
          },
        ],
      },
      { query: 'Springfield', wiki: false, limit: 3 },
      'production',
      'public'
    );

    expect(catalogRes.total).toBe(2049912);
    expect(catalogRes.returned).toBe(3);
    expect(catalogRes.total_is_corpus_estimate).toBe(true);
    expect(catalogRes.items).toHaveLength(3);
    expect(catalogRes.items[0]).toMatchObject({
      id: '3581367',
      url: 'https://www.familysearch.org/search/catalog/3581367',
      author: 'Jane Doe',
    });
    expect(catalogRes.items[1]).toMatchObject({
      id: '7654321',
      url: 'https://www.familysearch.org/search/catalog/7654321',
      author: 'Explicit Creator Name',
    });
    expect(catalogRes.items[2]).toMatchObject({
      id: '998877',
      url: 'https://www.familysearch.org/search/catalog/998877',
      author: null,
    });

    // Author-only query (no q.keywords) or wiki mode or zero-score-filtered results set total_is_corpus_estimate = false.
    const authorOnlyRes = normalizeCatalogResponse(
      {
        totalHits: 12,
        searchHits: [
          {
            metadataHit: {
              score: 8.0,
              metadata: {
                title: 'Church minutes / edited by Clara Vance.',
                identifier: 'marc:445566',
              },
            },
          },
        ],
      },
      { author: 'Clara Vance', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(authorOnlyRes.returned).toBe(1);
    expect(authorOnlyRes.total_is_corpus_estimate).toBe(false);
    expect(authorOnlyRes.items[0]).toMatchObject({
      id: '445566',
      url: 'https://www.familysearch.org/search/catalog/445566',
      author: 'Clara Vance',
    });

    const wikiRes = normalizeCatalogResponse(
      { query: { searchinfo: { totalhits: 3 }, search: [{ pageid: 1, title: 'Illinois Vital Records' }] } },
      { query: 'Illinois', wiki: true, limit: 5 },
      'production',
      'public'
    );
    expect(wikiRes.returned).toBe(1);
    expect(wikiRes.total_is_corpus_estimate).toBe(false);

    // Plain-text catalog output surfaces corpus total clarity when total_is_corpus_estimate is true.
    const tmpDir = makeTempDir('kinloom-fs-dogfood3-catalog-');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };
    const handler = createFamilySearchCommand();
    const catCap = makeTestContext({
      env,
      fetchHandler: async () =>
        jsonResponse({
          totalHits: 2049912,
          searchHits: [
            {
              metadataHit: {
                score: 12.0,
                metadata: {
                  title: 'Cemetery records / compiled by Jane Doe',
                  identifier: 'https://www.familysearch.org/service/search/catalog/item/olib:3581367',
                },
              },
            },
          ],
        }),
    });
    const catRes = await handler(['catalog', '--query', 'Springfield'], catCap.ctx);
    expect(catRes.exitCode, catCap.stderr.join('\n')).toBe(0);
    const catStdout = catCap.stdout.join('\n');
    expect(catStdout).toContain('showing 1 relevance-ranked result(s) (corpus total: 2049912)');
    expect(catStdout).toContain('[3581367]');
    expect(catStdout).toContain('Jane Doe');
    expect(catStdout).toContain('https://www.familysearch.org/search/catalog/3581367');
  });

  it('safely parses stringified ExtData JSON in record, scrubs SSNs and prototype keys, and promotes exact *_ALT_ORIG dates', () => {
    const extPayload = JSON.stringify({
      PR_DEA_DATE_ALT_ORIG: '25 Feb 1977',
      PR_BIR_DATE_ALT_ORIG: '12 Mar 1892',
      PR_BUR_DATE_ALT_ORIG: '28 Feb 1977',
      PR_CERT_NUMBER: '77-04123',
      PR_SSN: '123-45-6789',
      SOCIAL_SECURITY_NUMBER: '987654321',
      UNLABELED_NINE_DIGIT_SSN: '123456789',
      HYPHENATED_SECRET: '555-66-7777',
      SortKey: 'INTERNAL-SORT',
      BatchId: 'B12345',
      __proto__: { polluted: 'yes' },
      constructor: 'bad',
      prototype: 'bad',
      NUMERIC_PAGE: 42,
      EMPTY_STR: '   ',
    });

    const record = normalizeRecordResponse(
      {
        description: '#sd_p_1',
        sourceDescriptions: [
          {
            id: 'sd_p_1',
            about: '#p_1',
            titles: [{ value: 'Death Index Entry for John Smith' }],
          },
        ],
        fields: [
          {
            type: 'http://familysearch.org/v1/ExtData',
            values: [{ type: 'http://gedcomx.org/Original', text: extPayload }],
          },
          {
            type: 'http://familysearch.org/v1/ExtData',
            values: [{ type: 'http://gedcomx.org/Original', text: '{malformed json here' }],
          },
          {
            type: 'http://familysearch.org/v1/ExtData',
            values: [{ type: 'http://gedcomx.org/Original', text: '[1, 2, 3]' }],
          },
        ],
        persons: [
          {
            id: 'p_1',
            principal: true,
            identifiers: {
              'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:ABCD-1234'],
            },
            names: [{ nameForms: [{ fullText: 'John Smith' }] }],
            facts: [
              {
                type: 'http://gedcomx.org/Death',
                date: { original: '1977' },
                place: { original: 'Springfield, Illinois' },
              },
              {
                type: 'http://gedcomx.org/Burial',
                date: null,
                place: { original: 'Oak Ridge Cemetery' },
              },
            ],
          },
          {
            id: 'p_2',
            principal: false,
            names: [{ nameForms: [{ fullText: 'Jane Doe' }] }],
            facts: [{ type: 'http://gedcomx.org/Death', date: { original: '1985' } }],
            fields: [
              {
                type: 'http://familysearch.org/v1/ExtData',
                values: [
                  {
                    type: 'http://gedcomx.org/Original',
                    text: JSON.stringify({
                      PR_DEA_DATE_ALT_ORIG: '14 Jun 1985',
                      PR_BIR_DATE_ALT_ORIG: '1895',
                      SSN_RAW: '123-45-6789',
                    }),
                  },
                ],
              },
            ],
          },
        ],
      },
      'ark:/61903/1:1:ABCD-1234',
      'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
      'oauth'
    );

    // No raw ExtData JSON blob, no SSN keys, no 9-digit SSN values, no internal noisy keys, no prototype pollution.
    expect('ExtData' in record.record_fields).toBe(false);
    expect(record.record_fields['PR_DEA_DATE_ALT_ORIG']).toBe('25 Feb 1977');
    expect(record.record_fields['PR_BIR_DATE_ALT_ORIG']).toBe('12 Mar 1892');
    expect(record.record_fields['PR_CERT_NUMBER']).toBe('77-04123');
    expect(record.record_fields['NUMERIC_PAGE']).toBe('42');
    expect('PR_SSN' in record.record_fields).toBe(false);
    expect('SOCIAL_SECURITY_NUMBER' in record.record_fields).toBe(false);
    expect('UNLABELED_NINE_DIGIT_SSN' in record.record_fields).toBe(false);
    expect('HYPHENATED_SECRET' in record.record_fields).toBe(false);
    expect('SortKey' in record.record_fields).toBe(false);
    expect('BatchId' in record.record_fields).toBe(false);
    expect(Object.hasOwn(record.record_fields, '__proto__')).toBe(false);
    expect(Object.hasOwn(record.record_fields, 'constructor')).toBe(false);
    expect(Object.hasOwn(record.record_fields, 'prototype')).toBe(false);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();

    // Principal gets promoted exact dates on Death (year-only -> exact), Burial (null -> exact), and added Birth fact.
    expect(record.principal?.facts).toEqual([
      { type: 'Death', date: '25 Feb 1977', place: 'Springfield, Illinois', value: null },
      { type: 'Burial', date: '28 Feb 1977', place: 'Oak Ridge Cemetery', value: null },
      { type: 'Birth', date: '12 Mar 1892', place: null, value: null },
    ]);
    expect(record.queried_person?.facts).toEqual(record.principal?.facts);

    // Non-principal person uses ONLY its own ExtData (not principal's record_fields) and strips SSNs.
    const spouse = record.persons[1]!;
    expect('SSN_RAW' in spouse.indexed_fields).toBe(false);
    expect(spouse.facts).toEqual([
      { type: 'Death', date: '14 Jun 1985', place: null, value: null },
      { type: 'Birth', date: '1895', place: null, value: null },
    ]);

    // Existing full date is never overwritten by ExtData.
    const alreadyFull = normalizeRecordResponse(
      {
        fields: [
          {
            type: 'http://familysearch.org/v1/ExtData',
            values: [{ text: JSON.stringify({ PR_DEA_DATE_ALT_ORIG: '25 Feb 1977' }) }],
          },
        ],
        persons: [
          {
            id: 'p_1',
            principal: true,
            names: [{ nameForms: [{ fullText: 'John Smith' }] }],
            facts: [{ type: 'http://gedcomx.org/Death', date: { original: '25 February 1977' } }],
          },
        ],
      },
      'ark:/61903/1:1:ABCD-9999',
      'https://www.familysearch.org/ark:/61903/1:1:ABCD-9999',
      'oauth'
    );
    expect(alreadyFull.principal?.facts[0]?.date).toBe('25 February 1977');
  });

  it('supports --given-name alias on search and emits helpful Did you mean suggestions for unknown options', async () => {
    const tmpDir = makeTempDir('kinloom-fs-dogfood3-ergonomics-');
    const authEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok_ergo',
    };
    const seenUrls: string[] = [];
    const fetchHandler = async (url: string): Promise<Response> => {
      seenUrls.push(url);
      return new Response(JSON.stringify({ results: 0, entries: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const handler = createFamilySearchCommand();

    // --given-name works identically to --given.
    const aliasCap = makeTestContext({ env: authEnv, fetchHandler });
    const aliasRes = await handler(
      ['search', '--scope', 'records', '--given-name', 'John', '--surname', 'Smith', '--exact', '--json'],
      aliasCap.ctx
    );
    expect(aliasRes.exitCode, aliasCap.stderr.join('\n')).toBe(0);
    const aliasUrl = new URL(seenUrls[0]!);
    expect(aliasUrl.searchParams.get('q.givenName')).toBe('John');
    expect(aliasUrl.searchParams.get('q.givenName.exact')).toBe('on');
    expect(aliasUrl.searchParams.get('q.surname')).toBe('Smith');

    // Unknown options return exit 2 INVALID_ARGUMENT with close suggestions and valid options list.
    const cases: readonly { readonly argv: readonly string[]; readonly expectedSuggestion: string }[] = [
      { argv: ['search', '--firstname', 'John', '--json'], expectedSuggestion: 'Did you mean --given?' },
      { argv: ['search', '--lastname', 'Smith', '--json'], expectedSuggestion: 'Did you mean --surname?' },
      {
        argv: ['search', '--film', '004123456', '--json'],
        expectedSuggestion: 'Did you mean --film-number?',
      },
      { argv: ['search', '--surnmae', 'Smith', '--json'], expectedSuggestion: 'Did you mean --surname?' },
      {
        argv: ['ancestry', 'TEST-123', '--genertions', '3', '--json'],
        expectedSuggestion: 'Did you mean --generations?',
      },
    ];
    for (const c of cases) {
      const cap = makeTestContext({ env: authEnv });
      const res = await handler([...c.argv], cap.ctx);
      expect(res.exitCode).toBe(2);
      const parsed = JSON.parse(cap.stdout.join('\n')) as { error_code: string; message: string };
      expect(parsed.error_code).toBe('INVALID_ARGUMENT');
      expect(parsed.message).toContain(c.expectedSuggestion);
      expect(parsed.message).toContain('Valid options:');
    }

    // Distant unknown option still lists valid options without a bogus Did you mean suggestion.
    const unrelatedCap = makeTestContext({ env: authEnv });
    const unrelatedRes = await handler(['person', 'TEST-123', '--zzzz-nonsense', '--json'], unrelatedCap.ctx);
    expect(unrelatedRes.exitCode).toBe(2);
    const unrelatedJson = JSON.parse(unrelatedCap.stdout.join('\n')) as {
      error_code: string;
      message: string;
    };
    expect(unrelatedJson.error_code).toBe('INVALID_ARGUMENT');
    expect(unrelatedJson.message).not.toContain('Did you mean');
    expect(unrelatedJson.message).toContain('Valid options:');

    // Direct unit check on suggestFamilySearchOption edge case (empty body).
    expect(suggestFamilySearchOption('--', [{ key: 'json', kind: 'boolean', flags: ['--json'] }])).toBeNull();
  });

  it('satisfies Dogfood #3 property-based invariants for records search, catalog olib:/koha: IDs, and ExtData safety', () => {
    // 1. Records search NEVER emits q.any and always maps filmNumber/country faithfully.
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Za-z]{2,12}$/),
        fc.stringMatching(/^[A-Za-z]{2,12}$/),
        fc.stringMatching(/^[1-9]\d{5,7}$/),
        fc.constantFrom('United States', 'Canada', 'England', 'Germany'),
        (given, surname, filmNumber, country) => {
          const qs = buildSearchQueryParams({
            scope: 'records',
            given,
            surname,
            filmNumber,
            country,
            limit: 10,
          });
          expect(qs.has('q.any')).toBe(false);
          expect(qs.get('q.filmNumber')).toBe(filmNumber);
          expect(qs.get('f.recordCountry')).toBe(country);
        }
      )
    );

    // 2. Catalog item URLs with koha:/olib:/marc: always normalize to bare numeric id and canonical human URL.
    fc.assert(
      fc.property(
        fc.constantFrom('koha', 'olib', 'marc'),
        fc.stringMatching(/^\d{4,9}$/),
        (scheme, numericId) => {
          const res = normalizeCatalogResponse(
            {
              totalHits: 1000,
              searchHits: [
                {
                  metadataHit: {
                    score: 5.0,
                    metadata: {
                      title: 'Town records',
                      identifier: {
                        value: `https://www.familysearch.org/service/search/catalog/item/${scheme}:${numericId}`,
                      },
                    },
                  },
                },
              ],
            },
            { query: 'Springfield', wiki: false, limit: 5 },
            'production',
            'public'
          );
          expect(res.items[0]?.id).toBe(numericId);
          expect(res.items[0]?.url).toBe(`https://www.familysearch.org/search/catalog/${numericId}`);
          expect(res.returned).toBe(1);
          expect(res.total_is_corpus_estimate).toBe(false);
        }
      )
    );

    // 3. Arbitrary malformed or adversarial ExtData JSON NEVER throws, NEVER pollutes prototype, and NEVER leaks SSNs.
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 60 }),
        fc.stringMatching(/^\d{9}$/),
        fc.stringMatching(/^\d{3}-\d{2}-\d{4}$/),
        (arbitraryRaw, nineDigitSsn, dashedSsn) => {
          const adversarialJson = JSON.stringify({
            PR_SSN: dashedSsn,
            SOC_SEC_NUM: nineDigitSsn,
            HIDDEN_FIELD: nineDigitSsn,
            HIDDEN_DASHED: dashedSsn,
            SAFE_NOTE: 'Springfield',
            __proto__: { evil: true },
            constructor: 'evil',
            prototype: 'evil',
          });
          const res = normalizeRecordResponse(
            {
              fields: [
                { type: 'http://familysearch.org/v1/ExtData', values: [{ text: arbitraryRaw }] },
                { type: 'http://familysearch.org/v1/ExtData', values: [{ text: adversarialJson }] },
              ],
              persons: [
                {
                  id: 'p_1',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'John Smith' }] }],
                },
              ],
            },
            'ark:/61903/1:1:TEST-1234',
            'https://www.familysearch.org/ark:/61903/1:1:TEST-1234',
            'oauth'
          );
          expect('ExtData' in res.record_fields).toBe(false);
          expect(res.record_fields['SAFE_NOTE']).toBe('Springfield');
          for (const [k, v] of Object.entries(res.record_fields)) {
            expect(k.toLowerCase()).not.toContain('ssn');
            expect(k.toLowerCase()).not.toContain('soc_sec');
            expect(v).not.toBe(nineDigitSsn);
            expect(v).not.toBe(dashedSsn);
          }
          expect(({} as Record<string, unknown>)['evil']).toBeUndefined();
        }
      )
    );
  });
});

describe('Dogfood #4 final polish fixes & invariants', () => {
  it('reconstructs 1950 Census names from nameForms[0].parts[] and replaces <Unknown> record/search titles', () => {
    const census1950Payload = {
      description: '#sd_p_1',
      sourceDescriptions: [
        {
          id: 'sd_p_1',
          about: '#p_1',
          titles: [{ value: '<Unknown>, United States, Census, 1950' }],
          identifiers: {
            'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:ABCD-1234'],
          },
        },
        {
          id: 'sd_c_4464515',
          resourceType: 'http://gedcomx.org/Collection',
          titles: [{ value: 'United States, Census, 1950' }],
        },
      ],
      persons: [
        {
          id: 'p_1',
          principal: true,
          names: [
            {
              nameForms: [
                {
                  parts: [
                    {
                      type: 'http://gedcomx.org/Given',
                      value: 'John M',
                      fields: [{ values: [{ type: 'http://gedcomx.org/Original', text: 'John M' }] }],
                    },
                    {
                      type: 'http://gedcomx.org/Surname',
                      value: 'Smith',
                      fields: [{ values: [{ type: 'http://gedcomx.org/Original', text: 'Smith' }] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          id: 'p_2',
          names: [
            {
              nameForms: [
                {
                  parts: [
                    {
                      type: 'http://gedcomx.org/Suffix',
                      fields: [{ values: [{ type: 'http://gedcomx.org/Original', text: 'Jr.' }] }],
                    },
                    {
                      type: 'http://gedcomx.org/Surname',
                      fields: [{ values: [{ type: 'http://gedcomx.org/Original', text: 'Doe' }] }],
                    },
                    {
                      type: 'http://gedcomx.org/Given',
                      fields: [{ values: [{ type: 'http://gedcomx.org/Original', text: 'Jane' }] }],
                    },
                    {
                      type: 'http://gedcomx.org/Prefix',
                      fields: [{ values: [{ type: 'http://gedcomx.org/Original', text: 'Dr.' }] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          id: 'p_3',
          names: [
            {
              nameForms: [
                {
                  parts: [{ value: 'Mary' }, { value: 'Ann' }, { value: 'Roe' }],
                },
              ],
            },
          ],
        },
      ],
    };

    const rec = normalizeRecordResponse(
      census1950Payload,
      'ark:/61903/1:1:ABCD-1234',
      'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
      'browser'
    );
    expect(rec.principal?.name).toBe('John M Smith');
    expect(rec.queried_person?.name).toBe('John M Smith');
    expect(rec.persons.map((p) => p.name)).toEqual(['John M Smith', 'Dr. Jane Doe Jr.', 'Mary Ann Roe']);
    expect(rec.title).toBe('John M Smith, United States, Census, 1950');

    // Bare <Unknown> title is replaced when resolved; unresolved names preserve <Unknown> title untouched.
    const bareUnknown = normalizeRecordResponse(
      {
        sourceDescriptions: [{ id: 'sd1', titles: [{ value: '<Unknown>' }] }],
        persons: [
          {
            id: 'p_1',
            principal: true,
            display: { name: '<Unknown>' },
            names: [
              {
                nameForms: [
                  {
                    parts: [
                      { type: 'http://gedcomx.org/Given', value: 'Alex' },
                      { type: 'http://gedcomx.org/Surname', value: 'Garcia' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      'ark:/61903/1:1:TEST-9001',
      'https://www.familysearch.org/ark:/61903/1:1:TEST-9001',
      'oauth'
    );
    expect(bareUnknown.principal?.name).toBe('Alex Garcia');
    expect(bareUnknown.title).toBe('Alex Garcia');

    const trulyUnknown = normalizeRecordResponse(
      {
        sourceDescriptions: [{ id: 'sd1', titles: [{ value: '<Unknown>, United States, Census, 1950' }] }],
        persons: [{ id: 'p_1', principal: true, names: [{ nameForms: [{ parts: [] }] }] }],
      },
      'ark:/61903/1:1:TEST-9002',
      'https://www.familysearch.org/ark:/61903/1:1:TEST-9002',
      'oauth'
    );
    expect(trulyUnknown.principal?.name).toBe('(unknown name)');
    expect(trulyUnknown.title).toBe('<Unknown>, United States, Census, 1950');

    // normalizePersonResponse, normalizeServicePersonResponse, and normalizeSearchResponse also reconstruct parts[].
    const personRes = normalizePersonResponse(
      {
        persons: [
          {
            id: 'TEST-123',
            names: [
              {
                nameForms: [
                  {
                    parts: [
                      { type: 'http://gedcomx.org/Surname', value: 'Smith' },
                      { type: 'http://gedcomx.org/Given', value: 'John M' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      'TEST-123',
      'production',
      'oauth'
    );
    expect(personRes.name).toBe('John M Smith');

    const svcPerson = normalizeServicePersonResponse(
      {
        person: {
          id: 'TEST-123',
          nameConclusion: {
            details: {
              nameForms: [
                {
                  parts: [
                    { type: 'http://gedcomx.org/Given', value: 'Jane' },
                    { type: 'http://gedcomx.org/Surname', value: 'Doe' },
                  ],
                },
              ],
            },
          },
        },
      },
      'TEST-123',
      'production',
      'browser'
    );
    expect(svcPerson.name).toBe('Jane Doe');

    const searchRes = normalizeSearchResponse(
      {
        results: 1,
        entries: [
          {
            id: 'ABCD-1234',
            title: '<Unknown>, United States, Census, 1950',
            content: {
              gedcomx: {
                persons: [
                  {
                    id: 'p_1',
                    principal: true,
                    names: [
                      {
                        nameForms: [
                          {
                            parts: [
                              { type: 'http://gedcomx.org/Given', value: 'John M' },
                              { type: 'http://gedcomx.org/Surname', value: 'Smith' },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      },
      { scope: 'records', surname: 'Smith', limit: 5 },
      'production',
      'browser'
    );
    expect(searchRes.hits[0]?.name).toBe('John M Smith');
    expect(searchRes.hits[0]?.title).toBe('John M Smith, United States, Census, 1950');
  });

  it('extracts MARC catalog authors with missing space before / while refusing date/fraction slashes', () => {
    expect(extractMarcTitleAuthor('The Rosebud Cemetery : Some County, State/ compiled by Jane Doe')).toBe(
      'Jane Doe'
    );
    expect(extractMarcTitleAuthor('A Smith family history/ by John Smith')).toBe('John Smith');
    expect(extractMarcTitleAuthor('County records/ edited by Mary Roe')).toBe('Mary Roe');
    expect(extractMarcTitleAuthor('Land abstracts/ prepared by Alex Garcia')).toBe('Alex Garcia');
    expect(extractMarcTitleAuthor('Town directory/ written by Jane Doe')).toBe('Jane Doe');
    expect(extractMarcTitleAuthor('Church register/ transcribed by John Smith')).toBe('John Smith');
    expect(extractMarcTitleAuthor('Probate packets/ indexed by Mary Roe')).toBe('Mary Roe');
    expect(extractMarcTitleAuthor('Cemetery inscriptions, 1850-1950/ compiled by Jane Doe')).toBe('Jane Doe');
    expect(extractMarcTitleAuthor('Family history/by John Smith')).toBe('John Smith');

    // Still refuses non-author slashes, date ranges, volume fractions, and double slashes.
    expect(extractMarcTitleAuthor('Tax records, 1880/1890')).toBeNull();
    expect(extractMarcTitleAuthor('Deeds v. 1/2')).toBeNull();
    expect(extractMarcTitleAuthor('Births/deaths/marriages')).toBeNull();
    expect(extractMarcTitleAuthor('City/ County records')).toBeNull();
    expect(extractMarcTitleAuthor('https://example.org//by Jane Doe')).toBeNull();

    const catalogRes = normalizeCatalogResponse(
      {
        totalHits: 2,
        searchHits: [
          {
            metadataHit: {
              score: 9.2,
              metadata: {
                title: 'The Rosebud Cemetery : Some County, State/ compiled by Jane Doe',
                identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/olib:1001' },
              },
            },
          },
          {
            metadataHit: {
              score: 8.4,
              metadata: {
                title: 'A Smith family history/ by John Smith',
                identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:1002' },
              },
            },
          },
        ],
      },
      { place: 'Springfield, Illinois', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(catalogRes.items.map((item) => item.author)).toEqual(['Jane Doe', 'John Smith']);
  });

  it('cleans leading/trailing commas in places and prefers fuller multi-segment fact places over generic country display places', () => {
    expect(normalizePlaceText(', Springfield, Sangamon County, Illinois')).toBe(
      'Springfield, Sangamon County, Illinois'
    );
    expect(normalizePlaceText(' , , Springfield,  Illinois , ')).toBe('Springfield, Illinois');
    expect(normalizePlaceText('Springfield, , Illinois')).toBe('Springfield, Illinois');
    expect(normalizePlaceText(', , ')).toBeNull();
    expect(normalizePlaceText(null)).toBeNull();

    const personRes = normalizePersonResponse(
      {
        persons: [
          {
            id: 'TEST-123',
            display: {
              name: 'John Smith',
              birthDate: '12 May 1880',
              birthPlace: 'United States',
              deathDate: '4 Nov 1954',
              deathPlace: 'Canada',
            },
            facts: [
              {
                type: 'http://gedcomx.org/Birth',
                date: { original: '12 May 1880' },
                place: { original: ', Springfield, Sangamon County, Illinois' },
              },
              {
                type: 'http://gedcomx.org/Death',
                date: { original: '4 Nov 1954' },
                place: { original: ' , , Ottawa, Carleton, Ontario, Canada , ' },
              },
            ],
          },
        ],
      },
      'TEST-123',
      'production',
      'oauth'
    );
    expect(personRes.birth.place).toBe('Springfield, Sangamon County, Illinois');
    expect(personRes.death.place).toBe('Ottawa, Carleton, Ontario, Canada');
    expect(personRes.facts[0]?.place).toBe('Springfield, Sangamon County, Illinois');
    expect(personRes.facts[1]?.place).toBe('Ottawa, Carleton, Ontario, Canada');

    // Specific display places and non-country single-segment display places are preserved (with comma cleanup).
    const preservedRes = normalizePersonResponse(
      {
        persons: [
          {
            id: 'TEST-124',
            display: {
              name: 'Jane Doe',
              birthPlace: ', Springfield, Sangamon, Illinois, United States',
              deathPlace: 'Springfield',
            },
            facts: [
              { type: 'http://gedcomx.org/Birth', place: { original: 'Springfield, Illinois' } },
              { type: 'http://gedcomx.org/Death', place: { original: 'Springfield, Sangamon, Illinois' } },
            ],
          },
        ],
      },
      'TEST-124',
      'production',
      'oauth'
    );
    expect(preservedRes.birth.place).toBe('Springfield, Sangamon, Illinois, United States');
    expect(preservedRes.death.place).toBe('Springfield');

    // Multiple Birth facts choose the most specific cleaned place when display.birthPlace is generic country.
    const multiFactRes = normalizePersonResponse(
      {
        persons: [
          {
            id: 'TEST-125',
            display: { name: 'Alex Garcia', birthPlace: 'United States' },
            facts: [
              { type: 'http://gedcomx.org/Birth', place: { original: 'United States' } },
              {
                type: 'http://gedcomx.org/Birth',
                place: { original: ', Springfield, Sangamon County, Illinois' },
              },
            ],
          },
        ],
      },
      'TEST-125',
      'production',
      'oauth'
    );
    expect(multiFactRes.birth.place).toBe('Springfield, Sangamon County, Illinois');

    // Service person & ancestry normalizers also clean commas and promote specific fact places.
    const svcPerson = normalizeServicePersonResponse(
      {
        person: {
          id: 'TEST-126',
          name: 'Mary Roe',
          birth: { date: '1885', place: 'United States' },
          facts: [{ type: 'Birth', date: '1885', place: ', Springfield, Sangamon County, Illinois' }],
        },
      },
      'TEST-126',
      'production',
      'browser'
    );
    expect(svcPerson.birth.place).toBe('Springfield, Sangamon County, Illinois');
    expect(svcPerson.facts[0]?.place).toBe('Springfield, Sangamon County, Illinois');

    const svcAncestry = normalizeServiceAncestryResponse(
      {
        ancestors: [
          {
            id: 'TEST-126',
            name: 'Mary Roe',
            ahnentafel: 1,
            birth: { date: '1885', place: 'United States' },
            facts: [{ type: 'http://gedcomx.org/Birth', place: { original: ', Springfield, Illinois' } }],
          },
        ],
      },
      'TEST-126',
      1,
      'production',
      'browser'
    );
    expect(svcAncestry.ancestors[0]?.birth_place).toBe('Springfield, Illinois');
  });

  it('parses 3:1 digitized image ARKs as record_image_ark in download and suppresses duplicate plaintext stderr on --json errors', async () => {
    const tmpDir = makeTempDir('kinloom-fs-dogfood4-dl-');
    const outPath = path.join(tmpDir, 'should-not-exist.jpg');

    for (const viewerTarget of [
      'ark:/61903/3:1:ABCD-1234',
      '/ark:/61903/3:1:ABCD-1234',
      'https://www.familysearch.org/ark:/61903/3:1:ABCD-1234',
      'https://www.familysearch.org/ark:/61903/3:1:ABCD-1234/',
      'https://www.familysearch.org/ark:/61903/3:1:ABCD-1234?cc=1325221',
    ]) {
      expect(parseMemoryDownloadTarget(viewerTarget)).toEqual({
        kind: 'record_image_ark',
        ark: 'ark:/61903/3:1:ABCD-1234',
        imageId: '3:1:ABCD-1234',
      });
    }

    // End-to-end CLI fails fast BEFORE network when unauthenticated, creates no file, emits ONLY JSON stdout, and writes ZERO stderr.
    const noAuthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_NON_INTERACTIVE: '1',
    };
    const dlCap = makeTestContext({ env: noAuthEnv });
    const dlRes = await runFamilySearchCommand(
      ['download', 'https://www.familysearch.org/ark:/61903/3:1:ABCD-1234', '--out', outPath, '--json'],
      dlCap.ctx
    );
    expect(dlRes.exitCode).toBe(2);
    expect(dlCap.calls).toHaveLength(0);
    expect(fs.existsSync(outPath)).toBe(false);
    expect(dlCap.stderr).toEqual([]);
    expect(JSON.parse(dlCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INTERACTIVE_HUMAN_AUTH_REQUIRED',
      requires_interactive_human: true,
    });

    // --json suppresses duplicate plaintext stderr for FamilySearchError, CliValidationError, RecordRuntimeError, and generic Error.
    const authErrCap = makeTestContext({ env: noAuthEnv });
    const authErrRes = await runFamilySearchCommand(['person', 'TEST-123', '--json'], authErrCap.ctx);
    expect(authErrRes.exitCode).toBe(2);
    expect(authErrCap.stderr).toEqual([]);
    expect(JSON.parse(authErrCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INTERACTIVE_HUMAN_AUTH_REQUIRED',
      requires_interactive_human: true,
    });

    const validationCap = makeTestContext({ env: noAuthEnv });
    const validationRes = await runFamilySearchCommand(['no-such-cmd', '--json'], validationCap.ctx);
    expect(validationRes.exitCode).toBe(2);
    expect(validationCap.stderr).toEqual([]);
    expect(JSON.parse(validationCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const runtimeErrHandler = createFamilySearchCommand({
      browserFactory: async () => {
        throw new RecordRuntimeError('Simulated runtime failure', 3);
      },
    });
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };
    const rtJsonCap = makeTestContext({ env: browserEnv });
    const rtJsonRes = await runtimeErrHandler(['person', 'TEST-123', '--json'], rtJsonCap.ctx);
    expect(rtJsonRes.exitCode).toBe(3);
    expect(rtJsonCap.stderr).toEqual([]);
    expect(JSON.parse(rtJsonCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'TRANSPORT_ERROR',
      message: 'Simulated runtime failure',
    });

    const genericErrHandler = createFamilySearchCommand({
      browserFactory: async () => {
        throw new Error('Unexpected socket collapse');
      },
    });
    const genericJsonCap = makeTestContext({ env: browserEnv });
    const genericJsonRes = await genericErrHandler(['person', 'TEST-123', '--json'], genericJsonCap.ctx);
    expect(genericJsonRes.exitCode).toBe(1);
    expect(genericJsonCap.stderr).toEqual([]);
    expect(JSON.parse(genericJsonCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'TRANSPORT_ERROR',
      message: 'Unexpected socket collapse',
    });
  });

  it('documents accurate --collection (f.collectionId + partner-restricted caveat) and --exact (m.queryRequireDefault=on + .exact=on) semantics', async () => {
    const tmpDir = makeTempDir('kinloom-fs-dogfood4-help-');
    const helpCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    const helpRes = await runFamilySearchCommand(['search', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    const helpText = helpCap.stdout.join('\n');

    expect(helpText).toContain('f.collectionId');
    expect(helpText).toContain('partner-restricted collections');
    expect(helpText).toContain('record <ARK>');
    expect(helpText).toContain('m.queryRequireDefault=on');
    expect(helpText).toContain('strict required matches');

    expect(FAMILYSEARCH_GUIDE.body).toContain('f.collectionId');
    expect(FAMILYSEARCH_GUIDE.body).toContain('partner-restricted collections');
    expect(FAMILYSEARCH_GUIDE.body).toContain('m.queryRequireDefault=on');
    expect(FAMILYSEARCH_GUIDE.body).toContain('strict required matches');
    expect(FAMILYSEARCH_GUIDE.body).toContain('ark:/61903/3:1:');
    expect(FAMILYSEARCH_GUIDE.body).toContain('IMAGE_RESTRICTED');
  });

  it('satisfies Dogfood #4 property-based invariants for parts[] names, MARC authors, normalized places, and 3:1 ARK rejection', () => {
    // 1. Any permutation of Prefix/Given/Surname/Suffix parts reconstructs canonical order and replaces <Unknown>, prefix.
    fc.assert(
      fc.property(
        fc.constantFrom('Dr.', 'Rev.', 'Mr.'),
        fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
        fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
        fc.constantFrom('Jr.', 'Sr.', 'III'),
        fc.shuffledSubarray([0, 1, 2, 3], { minLength: 4, maxLength: 4 }),
        (prefix, given, surname, suffix, perm) => {
          const orderedParts = [
            { type: 'http://gedcomx.org/Prefix', value: prefix },
            { type: 'http://gedcomx.org/Given', value: given },
            { type: 'http://gedcomx.org/Surname', value: surname },
            { type: 'http://gedcomx.org/Suffix', value: suffix },
          ];
          const shuffled = perm.map((idx) => orderedParts[idx]!);
          const rec = normalizeRecordResponse(
            {
              sourceDescriptions: [
                { id: 'sd1', titles: [{ value: '<Unknown>, United States, Census, 1950' }] },
              ],
              persons: [{ id: 'p_1', principal: true, names: [{ nameForms: [{ parts: shuffled }] }] }],
            },
            'ark:/61903/1:1:ABCD-1234',
            'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
            'browser'
          );
          const expected = `${prefix} ${given} ${surname} ${suffix}`;
          expect(rec.principal?.name).toBe(expected);
          expect(rec.title).toBe(`${expected}, United States, Census, 1950`);
        }
      )
    );

    // 2. MARC titles with optional space before / + role verb always extract the author; date/fraction slashes never do.
    fc.assert(
      fc.property(
        fc.constantFrom(
          'compiled by',
          'edited by',
          'prepared by',
          'written by',
          'transcribed by',
          'indexed by',
          'by'
        ),
        fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
        fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
        fc.boolean(),
        fc.integer({ min: 1700, max: 1999 }),
        fc.integer({ min: 1, max: 20 }),
        (role, first, last, includeSpaceBefore, year, vol) => {
          const space = includeSpaceBefore ? ' ' : '';
          const title = `County records${space}/ ${role} ${first} ${last}`;
          expect(extractMarcTitleAuthor(title)).toBe(`${first} ${last}`);
          expect(extractMarcTitleAuthor(`Tax rolls, ${year}/${year + 1}`)).toBeNull();
          expect(extractMarcTitleAuthor(`Deeds v. ${vol}/${vol + 1}`)).toBeNull();
        }
      )
    );

    // 3. normalizePlaceText never leaves stray leading/trailing/empty commas, and generic countries yield to multi-segment fact places.
    fc.assert(
      fc.property(
        fc.constantFrom('United States', 'Canada', 'England', 'Germany'),
        fc.stringMatching(/^[A-Z][a-z]{2,10}$/),
        fc.stringMatching(/^[A-Z][a-z]{2,10}$/),
        fc.integer({ min: 0, max: 3 }),
        (country, city, state, leadingCommas) => {
          const messy = `${', '.repeat(leadingCommas)}${city},  , ${state}, ${country} , `;
          const cleaned = normalizePlaceText(messy);
          expect(cleaned).toBe(`${city}, ${state}, ${country}`);
          expect(cleaned).not.toMatch(/^[\s,]|[\s,]$|,\s*,|\s{2,}/);

          const person = normalizePersonResponse(
            {
              persons: [
                {
                  id: 'TEST-123',
                  display: { name: 'John Smith', birthPlace: country },
                  facts: [{ type: 'http://gedcomx.org/Birth', place: { original: messy } }],
                },
              ],
            },
            'TEST-123',
            'production',
            'oauth'
          );
          expect(person.birth.place).toBe(`${city}, ${state}, ${country}`);
        }
      )
    );

    // 4. Every 3:1 digitized image ARK (bare or URL) parses to a canonical record_image_ark target.
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/), fc.boolean(), (suffix, asUrl) => {
        const raw = asUrl
          ? `https://www.familysearch.org/ark:/61903/3:1:${suffix}`
          : `ark:/61903/3:1:${suffix}`;
        expect(parseMemoryDownloadTarget(raw)).toEqual({
          kind: 'record_image_ark',
          ark: `ark:/61903/3:1:${suffix}`,
          imageId: `3:1:${suffix}`,
        });
      })
    );
  });
});

describe('Wave 2–3 performance and schema optimizations', () => {
  it('batches record <ARK...> and memories <PID...> over one warm browser handle, keeps 1-arg output unchanged, and handles partial 404/401 errors', async () => {
    const tmpDir = makeTempDir('kinloom-fs-batch-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    let factoryCalls = 0;
    let closeCalls = 0;
    const fetchedUrls: string[] = [];

    const mkRecordBody = (id: string, name: string, year: string) =>
      JSON.stringify({
        description: `#sd_${id}`,
        sourceDescriptions: [
          {
            id: `sd_${id}`,
            titles: [{ value: `${name}, United States Census, ${year}` }],
          },
        ],
        persons: [
          {
            id: `p_${id}`,
            principal: true,
            names: [{ nameForms: [{ fullText: name }] }],
            facts: [
              { type: 'http://gedcomx.org/Census', date: { original: year }, place: { original: 'Ohio' } },
            ],
          },
        ],
      });

    const mkMemoriesBody = (pid: string, memId: string, title: string) =>
      JSON.stringify({
        sourceDescriptions: [
          {
            id: memId,
            mediaType: 'image/jpeg',
            about: `https://familysearch.org/patron/v2/TH-1/${pid}-${memId}.jpg`,
            titles: [{ value: title }],
          },
        ],
      });

    const handler = createFamilySearchCommand({
      browserFactory: async () => {
        factoryCalls += 1;
        return {
          kind: 'cdp',
          cdpUrl: 'http://127.0.0.1:9222',
          async goto(url) {
            return { url, html: '<html><body>ok</body></html>' };
          },
          async currentState() {
            return {
              url: 'https://www.familysearch.org/tree/overview',
              html: '<html><body>ok</body></html>',
            };
          },
          async fetchInContext(url) {
            fetchedUrls.push(url);
            if (url.endsWith('/personas/ABCD-1111')) {
              return {
                status: 200,
                url,
                contentType: 'application/x-gedcomx-v1+json',
                bodyBase64: Buffer.from(mkRecordBody('1111', 'Sidney Jones', '1910')).toString('base64'),
              };
            }
            if (url.endsWith('/personas/ABCD-2222')) {
              return {
                status: 200,
                url,
                contentType: 'application/x-gedcomx-v1+json',
                bodyBase64: Buffer.from(mkRecordBody('2222', 'Zhang Wei', '1920')).toString('base64'),
              };
            }
            if (url.endsWith('/personas/MISS-4040')) {
              return {
                status: 404,
                url,
                contentType: 'text/plain',
                bodyBase64: Buffer.from('Not Found').toString('base64'),
              };
            }
            if (url.endsWith('/personas/LOCK-4010')) {
              return {
                status: 401,
                url,
                contentType: 'text/plain',
                bodyBase64: Buffer.from('Unauthorized partner collection').toString('base64'),
              };
            }
            if (url.endsWith('/personas/WAF-4030')) {
              return {
                status: 403,
                url,
                contentType: 'text/html',
                bodyBase64: Buffer.from(
                  '<html><title>Pardon Our Interruption</title><body>Incapsula incident ID</body></html>'
                ).toString('base64'),
              };
            }
            if (url.includes('/persons/TEST-111/memories')) {
              return {
                status: 200,
                url,
                contentType: 'application/x-gedcomx-v1+json',
                bodyBase64: Buffer.from(mkMemoriesBody('TEST-111', 'mem-1', 'Portrait A')).toString('base64'),
              };
            }
            if (url.includes('/persons/TEST-222/memories')) {
              return {
                status: 200,
                url,
                contentType: 'application/x-gedcomx-v1+json',
                bodyBase64: Buffer.from(mkMemoriesBody('TEST-222', 'mem-2', 'Portrait B')).toString('base64'),
              };
            }
            if (url.includes('/persons/MISS-404/memories')) {
              return {
                status: 404,
                url,
                contentType: 'text/plain',
                bodyBase64: Buffer.from('Not Found').toString('base64'),
              };
            }
            return {
              status: 404,
              url,
              contentType: 'text/plain',
              bodyBase64: Buffer.from('Not Found').toString('base64'),
            };
          },
          async close() {
            closeCalls += 1;
          },
        };
      },
    });

    // 1. Single-target record keeps exact backward-compatible JSON shape (no batch envelope).
    const singleRecCap = makeTestContext({ env });
    const singleRecRes = await handler(['record', 'ark:/61903/1:1:ABCD-1111', '--json'], singleRecCap.ctx);
    expect(singleRecRes.exitCode).toBe(0);
    const singleRecJson = JSON.parse(singleRecCap.stdout.join('\n')) as Record<string, unknown>;
    expect(singleRecJson['batch']).toBeUndefined();
    expect(singleRecJson['ark']).toBe('ark:/61903/1:1:ABCD-1111');
    expect(singleRecJson['privacy_warning']).toBeNull();

    // 2. Multi-ARK record batch acquires browser handle ONCE and preserves healthy records alongside 404 and 401 failures.
    factoryCalls = 0;
    closeCalls = 0;
    fetchedUrls.length = 0;
    const batchRecCap = makeTestContext({ env });
    const batchRecRes = await handler(
      [
        'record',
        'ark:/61903/1:1:ABCD-1111',
        'ark:/61903/1:1:MISS-4040',
        'ark:/61903/1:1:LOCK-4010',
        'https://www.familysearch.org/ark:/61903/1:1:ABCD-2222',
        '--json',
      ],
      batchRecCap.ctx
    );
    expect(batchRecRes.exitCode).toBe(0);
    expect(factoryCalls).toBe(1);
    expect(closeCalls).toBe(1);
    const batchRecJson = JSON.parse(batchRecCap.stdout.join('\n')) as {
      ok: boolean;
      batch: true;
      requested: number;
      succeeded: number;
      failed: number;
      results: Array<
        | { target: string; ok: true; result: { ark: string; principal: { name: string } } }
        | { target: string; ok: false; error_code: string; message: string }
      >;
    };
    expect(batchRecJson.ok).toBe(true);
    expect(batchRecJson.batch).toBe(true);
    expect(batchRecJson.requested).toBe(4);
    expect(batchRecJson.succeeded).toBe(2);
    expect(batchRecJson.failed).toBe(2);
    expect(batchRecJson.results[0]).toMatchObject({
      target: 'ark:/61903/1:1:ABCD-1111',
      ok: true,
      result: { ark: 'ark:/61903/1:1:ABCD-1111', principal: { name: 'Sidney Jones' } },
    });
    expect(batchRecJson.results[1]).toMatchObject({
      target: 'ark:/61903/1:1:MISS-4040',
      ok: false,
      error_code: 'NOT_FOUND',
    });
    expect(batchRecJson.results[2]).toMatchObject({
      target: 'ark:/61903/1:1:LOCK-4010',
      ok: false,
      error_code: 'SESSION_EXPIRED',
    });
    expect(batchRecJson.results[3]).toMatchObject({
      target: 'ark:/61903/1:1:ABCD-2222',
      ok: true,
      result: { ark: 'ark:/61903/1:1:ABCD-2222', principal: { name: 'Zhang Wei' } },
    });

    // 3. Plain-text output for record batch renders summary, healthy record, and error line.
    const batchRecTextCap = makeTestContext({ env });
    const batchRecTextRes = await handler(
      ['record', 'ark:/61903/1:1:ABCD-1111', 'ark:/61903/1:1:MISS-4040'],
      batchRecTextCap.ctx
    );
    expect(batchRecTextRes.exitCode).toBe(0);
    const batchRecText = batchRecTextCap.stdout.join('\n');
    expect(batchRecText).toContain('Record batch: 1/2 succeeded (1 failed)');
    expect(batchRecText).toContain('Sidney Jones, United States Census, 1910 [ark:/61903/1:1:ABCD-1111]');
    expect(batchRecText).toContain('Record ark:/61903/1:1:MISS-4040: ERROR [NOT_FOUND]');

    // 4. All-failed record batch returns exitCode 1 and ok: false.
    const allFailRecCap = makeTestContext({ env });
    const allFailRecRes = await handler(
      ['record', 'ark:/61903/1:1:MISS-4040', 'ark:/61903/1:1:LOCK-4010', '--json'],
      allFailRecCap.ctx
    );
    expect(allFailRecRes.exitCode).toBe(1);
    expect(JSON.parse(allFailRecCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      batch: true,
      requested: 2,
      succeeded: 0,
      failed: 2,
    });

    // 5. --no-continue-on-error fails fast without fetching targets after the first error.
    fetchedUrls.length = 0;
    const failFastRecCap = makeTestContext({ env });
    const failFastRecRes = await handler(
      ['record', 'ark:/61903/1:1:MISS-4040', 'ark:/61903/1:1:ABCD-1111', '--no-continue-on-error', '--json'],
      failFastRecCap.ctx
    );
    expect(failFastRecRes.exitCode).toBe(1);
    expect(JSON.parse(failFastRecCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'NOT_FOUND',
    });
    expect(fetchedUrls.some((u) => u.includes('ABCD-1111'))).toBe(false);

    // 6. ANTI_BOT_CHALLENGE always aborts the batch immediately even with --continue-on-error.
    fetchedUrls.length = 0;
    const wafBatchCap = makeTestContext({ env });
    const wafBatchRes = await handler(
      ['record', 'ark:/61903/1:1:WAF-4030', 'ark:/61903/1:1:ABCD-1111', '--continue-on-error', '--json'],
      wafBatchCap.ctx
    );
    expect(wafBatchRes.exitCode).toBe(1);
    expect(JSON.parse(wafBatchCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'ANTI_BOT_CHALLENGE',
    });
    expect(fetchedUrls.some((u) => u.includes('ABCD-1111'))).toBe(false);

    // 7. Single-PID memories keeps exact backward-compatible JSON shape; multi-PID memories acquires handle ONCE.
    const singleMemCap = makeTestContext({ env });
    const singleMemRes = await handler(['memories', 'TEST-111', '--json'], singleMemCap.ctx);
    expect(singleMemRes.exitCode).toBe(0);
    const singleMemJson = JSON.parse(singleMemCap.stdout.join('\n')) as Record<string, unknown>;
    expect(singleMemJson['batch']).toBeUndefined();
    expect(singleMemJson['pid']).toBe('TEST-111');

    factoryCalls = 0;
    closeCalls = 0;
    const batchMemCap = makeTestContext({ env });
    const batchMemRes = await handler(
      ['memories', 'test-111', 'MISS-404', 'TEST-222', '--json'],
      batchMemCap.ctx
    );
    expect(batchMemRes.exitCode).toBe(0);
    expect(factoryCalls).toBe(1);
    expect(closeCalls).toBe(1);
    const batchMemJson = JSON.parse(batchMemCap.stdout.join('\n')) as {
      ok: boolean;
      batch: true;
      requested: number;
      succeeded: number;
      failed: number;
      results: Array<
        | { target: string; pid: string; ok: true; result: { pid: string; total: number } }
        | { target: string; pid: string; ok: false; error_code: string; message: string }
      >;
    };
    expect(batchMemJson).toMatchObject({
      ok: true,
      batch: true,
      requested: 3,
      succeeded: 2,
      failed: 1,
    });
    expect(batchMemJson.results[0]).toMatchObject({
      target: 'TEST-111',
      pid: 'TEST-111',
      ok: true,
      result: { total: 1 },
    });
    expect(batchMemJson.results[1]).toMatchObject({
      target: 'MISS-404',
      pid: 'MISS-404',
      ok: false,
      error_code: 'NOT_FOUND',
    });
    expect(batchMemJson.results[2]).toMatchObject({
      target: 'TEST-222',
      pid: 'TEST-222',
      ok: true,
      result: { total: 1 },
    });

    // Plain-text output for memories batch + fail-fast --no-continue-on-error on memories.
    const batchMemTextCap = makeTestContext({ env });
    const batchMemTextRes = await handler(['memories', 'TEST-111', 'MISS-404'], batchMemTextCap.ctx);
    expect(batchMemTextRes.exitCode).toBe(0);
    expect(batchMemTextCap.stdout.join('\n')).toContain('Memories batch: 1/2 succeeded (1 failed)');
    expect(batchMemTextCap.stdout.join('\n')).toContain('Memories for MISS-404: ERROR [NOT_FOUND]');

    const failFastMemCap = makeTestContext({ env });
    const failFastMemRes = await handler(
      ['memories', 'MISS-404', 'TEST-111', '--no-continue-on-error', '--json'],
      failFastMemCap.ctx
    );
    expect(failFastMemRes.exitCode).toBe(1);
    expect(JSON.parse(failFastMemCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'NOT_FOUND',
    });

    // 8. Upfront validation rejects 3:1 image viewer ARKs under --no-continue-on-error, invalid PIDs, and >50 targets with ZERO network calls.
    factoryCalls = 0;
    const viewerArkCap = makeTestContext({ env });
    const viewerArkRes = await handler(
      [
        'record',
        'ark:/61903/1:1:ABCD-1111',
        'ark:/61903/3:1:33SQ-G999-111',
        '--no-continue-on-error',
        '--json',
      ],
      viewerArkCap.ctx
    );
    expect(viewerArkRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(viewerArkCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const badPidCap = makeTestContext({ env });
    const badPidRes = await handler(['memories', 'TEST-111', 'not-a-pid', '--json'], badPidCap.ctx);
    expect(badPidRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(badPidCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_IDENTIFIER',
    });

    const tooManyArks = Array.from(
      { length: FAMILYSEARCH_MAX_BATCH_SIZE + 1 },
      (_, idx) => `ark:/61903/1:1:ABCD-${String(1000 + idx)}`
    );
    const overCapRec = makeTestContext({ env });
    const overCapRecRes = await handler(['record', ...tooManyArks, '--json'], overCapRec.ctx);
    expect(overCapRecRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(overCapRec.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const tooManyPids = Array.from(
      { length: FAMILYSEARCH_MAX_BATCH_SIZE + 1 },
      (_, idx) => `AB${String(10 + Math.floor(idx / 10))}-${String(100 + idx)}`
    );
    const overCapMem = makeTestContext({ env });
    const overCapMemRes = await handler(['memories', ...tooManyPids, '--json'], overCapMem.ctx);
    expect(overCapMemRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(overCapMem.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    // 9. OAuth transport batch works cleanly through withSession as well.
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok_batch_oauth',
    };
    const oauthFetch = async (input: string | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes('ABCD-1111')) {
        return new Response(mkRecordBody('1111', 'Sidney Jones', '1910'), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        });
      }
      if (url.includes('ABCD-2222')) {
        return new Response(mkRecordBody('2222', 'Zhang Wei', '1920'), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };
    const oauthBatchCap = makeTestContext({ env: oauthEnv, fetchHandler: oauthFetch });
    const oauthBatchRes = await runFamilySearchCommand(
      ['record', 'ark:/61903/1:1:ABCD-1111', 'ark:/61903/1:1:ABCD-2222', '--json'],
      oauthBatchCap.ctx
    );
    expect(oauthBatchRes.exitCode).toBe(0);
    expect(JSON.parse(oauthBatchCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      batch: true,
      requested: 2,
      succeeded: 2,
      failed: 0,
    });
  });

  it('surfaces marriage_date and marriage_place on person.spouses[] from GEDCOM X Couple and service payloads with zero extra HTTP calls', async () => {
    const personPayload = {
      persons: [
        {
          id: 'TEST-123',
          living: false,
          display: { name: 'Alden Mercer', gender: 'Male', lifespan: '1880-1950' },
        },
        {
          id: 'SPSP-222',
          living: false,
          display: { name: 'Clara Vance', lifespan: '1883-1955' },
        },
        {
          id: 'SPSP-333',
          living: false,
          display: { name: 'Zhang Wei', lifespan: '1885-1960' },
        },
      ],
      relationships: [
        {
          type: 'http://gedcomx.org/Couple',
          person1: { resourceId: 'TEST-123' },
          person2: { resourceId: 'SPSP-222' },
          facts: [
            {
              type: 'http://gedcomx.org/Marriage',
              date: { original: '14 Jun 1905' },
              place: { original: ', , Cook, Illinois, United States' },
            },
          ],
        },
        {
          type: 'http://gedcomx.org/Couple',
          person1: { resourceId: 'SPSP-222' },
          person2: { resourceId: 'TEST-123' },
          facts: [
            {
              type: 'http://gedcomx.org/Marriage',
              place: { original: 'Chicago, Cook, Illinois, United States' },
            },
          ],
        },
        {
          type: 'http://gedcomx.org/Couple',
          person1: { resourceId: 'SPSP-333' },
          person2: { resourceId: 'TEST-123' },
        },
      ],
    };

    const normalized = normalizePersonResponse(personPayload, 'TEST-123', 'production', 'oauth');
    expect(normalized.spouses).toEqual([
      {
        pid: 'SPSP-222',
        name: 'Clara Vance',
        relationship: 'spouse',
        living: false,
        lifespan: '1883-1955',
        marriage_date: '14 Jun 1905',
        marriage_place: 'Cook, Illinois, United States',
      },
      {
        pid: 'SPSP-333',
        name: 'Zhang Wei',
        relationship: 'spouse',
        living: false,
        lifespan: '1885-1960',
        marriage_date: null,
        marriage_place: null,
      },
    ]);

    // Service fallback payload with marriage event and leading commas.
    const servicePerson = normalizeServicePersonResponse(
      {
        data: {
          person: { id: 'TEST-123', name: 'Alden Mercer', living: false },
          familiesAsParent: [
            {
              spouse: { id: 'SPSP-222', name: 'Clara Vance', living: false, lifeSpan: '1883-1955' },
              event: {
                type: 'MARRIAGE',
                details: {
                  date: { original: '14 Jun 1905' },
                  place: { original: ', Springfield, Illinois' },
                },
              },
            },
            {
              spouse: { id: 'SPSP-333', name: 'Zhang Wei', living: false },
              marriageDate: '20 Aug 1920',
              marriagePlace: ', , Detroit, Michigan',
            },
          ],
        },
      },
      'TEST-123',
      'production',
      'browser'
    );
    expect(servicePerson.spouses).toEqual([
      {
        pid: 'SPSP-222',
        name: 'Clara Vance',
        relationship: 'spouse',
        living: false,
        lifespan: '1883-1955',
        marriage_date: '14 Jun 1905',
        marriage_place: 'Springfield, Illinois',
      },
      {
        pid: 'SPSP-333',
        name: 'Zhang Wei',
        relationship: 'spouse',
        living: false,
        lifespan: null,
        marriage_date: '20 Aug 1920',
        marriage_place: 'Detroit, Michigan',
      },
    ]);

    // End-to-end person text and JSON output emit marriage details with zero extra HTTP requests.
    const tmpDir = makeTempDir('kinloom-fs-spouse-marriage-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok_spouse_marriage',
    };
    const seenUrls: string[] = [];
    const fetchHandler = async (input: string | URL): Promise<Response> => {
      seenUrls.push(String(input));
      return new Response(JSON.stringify(personPayload), {
        status: 200,
        headers: { 'content-type': 'application/x-gedcomx-v1+json' },
      });
    };

    const personTextCap = makeTestContext({ env, fetchHandler });
    const personTextRes = await runFamilySearchCommand(['person', 'TEST-123'], personTextCap.ctx);
    expect(personTextRes.exitCode).toBe(0);
    expect(seenUrls).toHaveLength(1);
    expect(personTextCap.stdout.join('\n')).toContain(
      'Clara Vance [SPSP-222] (1883-1955) [m. 14 Jun 1905 | Cook, Illinois, United States]'
    );
  });

  it('surfaces event_type, event_date, and event_place on search hits across obituary, marriage, census, coverage, and vital records', async () => {
    const searchPayload = {
      results: 6,
      entries: [
        {
          id: 'OBIT-1001',
          title: 'Alex Garcia in entry for Alden Mercer, Obituary',
          content: {
            gedcomx: {
              persons: [
                {
                  id: 'p_survivor',
                  principal: false,
                  identifiers: {
                    'http://gedcomx.org/Persistent': ['https://familysearch.org/ark:/61903/1:1:OBIT-1001'],
                  },
                  names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }],
                  facts: [
                    {
                      type: 'http://gedcomx.org/Obituary',
                      date: { original: '15 Mar 1968' },
                      place: { original: ', Springfield, Illinois' },
                    },
                  ],
                },
              ],
            },
          },
        },
        {
          id: 'MARR-2002',
          title: 'Sidney Jones, Marriage',
          content: {
            gedcomx: {
              persons: [
                {
                  id: 'p_groom',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
                },
              ],
              relationships: [
                {
                  type: 'http://gedcomx.org/Couple',
                  facts: [
                    {
                      type: 'http://gedcomx.org/Marriage',
                      date: { original: '12 Jun 1912' },
                      place: { original: 'Cook, Illinois' },
                    },
                  ],
                },
              ],
            },
          },
        },
        {
          id: 'CENS-3003',
          title: 'Clara Vance, United States Census, 1930',
          content: {
            gedcomx: {
              persons: [
                {
                  id: 'p_cens',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'Clara Vance' }] }],
                  facts: [
                    {
                      type: 'http://gedcomx.org/Birth',
                      date: { original: '1890' },
                      place: { original: 'Ohio' },
                    },
                    {
                      type: 'http://gedcomx.org/Residence',
                      date: { original: '1930' },
                      place: { original: 'Detroit, Wayne, Michigan' },
                    },
                  ],
                },
              ],
            },
          },
        },
        {
          id: 'COVG-4004',
          title: 'Zhang Wei in entry for Obituary',
          content: {
            gedcomx: {
              persons: [
                {
                  id: 'p_cov',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'Zhang Wei' }] }],
                  facts: [{ type: 'http://gedcomx.org/Birth', date: { original: '1912' } }],
                },
              ],
              sourceDescriptions: [
                {
                  id: 'sd_cov',
                  coverage: [
                    {
                      recordType: 'http://gedcomx.org/Obituary',
                      temporal: { original: '04 Nov 1974' },
                      spatial: { original: ', , Madison, Wisconsin' },
                    },
                  ],
                },
              ],
            },
          },
        },
        {
          id: 'DEAT-5005',
          title: 'Alden Mercer, Death Certificate',
          content: {
            gedcomx: {
              persons: [
                {
                  id: 'p_death',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
                  facts: [
                    {
                      type: 'http://gedcomx.org/Birth',
                      date: { original: '1875' },
                      place: { original: 'Indiana' },
                    },
                    {
                      type: 'http://gedcomx.org/Death',
                      date: { original: '02 Feb 1941' },
                      place: { original: 'Ohio' },
                    },
                  ],
                },
              ],
            },
          },
        },
        {
          id: 'BARE-6006',
          title: 'Bare Index Entry',
          content: {
            gedcomx: {
              persons: [
                { id: 'p_bare', principal: true, names: [{ nameForms: [{ fullText: 'Bare Index' }] }] },
              ],
              sourceDescriptions: [
                {
                  id: 'sd_bare',
                  coverage: [{ temporal: { formal: '+1900' }, spatial: { description: 'Illinois' } }],
                },
              ],
            },
          },
        },
      ],
    };

    const res = normalizeSearchResponse(
      searchPayload,
      { scope: 'records', surname: 'Mercer', limit: 10 },
      'production',
      'oauth'
    );
    expect(res.hits).toHaveLength(6);
    expect(res.hits[0]).toMatchObject({
      birth_date: null,
      death_date: null,
      event_type: 'Obituary',
      event_date: '15 Mar 1968',
      event_place: 'Springfield, Illinois',
    });
    expect(res.hits[1]).toMatchObject({
      birth_date: null,
      death_date: null,
      event_type: 'Marriage',
      event_date: '12 Jun 1912',
      event_place: 'Cook, Illinois',
    });
    expect(res.hits[2]).toMatchObject({
      birth_date: '1890',
      birth_place: 'Ohio',
      event_type: 'Residence',
      event_date: '1930',
      event_place: 'Detroit, Wayne, Michigan',
    });
    expect(res.hits[3]).toMatchObject({
      birth_date: '1912',
      event_type: 'Obituary',
      event_date: '04 Nov 1974',
      event_place: 'Madison, Wisconsin',
    });
    expect(res.hits[4]).toMatchObject({
      birth_date: '1875',
      death_date: '02 Feb 1941',
      event_type: 'Death',
      event_date: '02 Feb 1941',
      event_place: 'Ohio',
    });
    expect(res.hits[5]).toMatchObject({
      birth_date: null,
      death_date: null,
      event_type: null,
      event_date: '+1900',
      event_place: 'Illinois',
    });

    // Plain-text search output displays primary event metadata when birth_date/birth_place are null.
    const tmpDir = makeTempDir('kinloom-fs-search-event-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok_search_event',
    };
    const searchTextCap = makeTestContext({
      env,
      fetchHandler: async () =>
        new Response(JSON.stringify({ results: 1, entries: [searchPayload.entries[0]] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const searchTextRes = await runFamilySearchCommand(
      ['search', '--scope', 'records', '--surname', 'Garcia'],
      searchTextCap.ctx
    );
    expect(searchTextRes.exitCode).toBe(0);
    expect(searchTextCap.stdout.join('\n')).toContain('Obituary | 15 Mar 1968 | Springfield, Illinois');
  });

  it('flags privacy_warning on post-1945 or recent-birth records and dossiers with living relatives, and keeps null for pre-1945 records', async () => {
    // 1. Pre-1945 census with historical non-principal birth year and a modern citation access date -> null.
    const historical1910 = normalizeRecordResponse(
      {
        sourceDescriptions: [
          {
            id: 'sd_1910',
            titles: [{ value: 'Alden Mercer, United States Census, 1910' }],
            citations: [{ value: '"United States Census, 1910", FamilySearch (accessed 14 March 2026).' }],
          },
        ],
        persons: [
          {
            id: 'p1',
            principal: true,
            names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
            facts: [
              { type: 'http://gedcomx.org/Birth', date: { original: '1875' } },
              { type: 'http://gedcomx.org/Census', date: { original: '1910' } },
            ],
          },
          {
            id: 'p2',
            principal: false,
            names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
            facts: [{ type: 'http://gedcomx.org/Birth', date: { original: '1905' } }],
          },
        ],
      },
      'ark:/61903/1:1:HIST-1910',
      'https://www.familysearch.org/ark:/61903/1:1:HIST-1910',
      'oauth',
      2026
    );
    expect(historical1910.privacy_warning).toBeNull();

    // 2. Pre-1945 obituary inside a wide collection date range (1815-2011) does not false-positive.
    const historicalObit = normalizeRecordResponse(
      {
        sourceDescriptions: [
          {
            id: 'sd_obit',
            titles: [{ value: 'Alden Mercer, Obituary' }],
          },
          {
            id: 'sd_c_1',
            resourceType: 'http://gedcomx.org/Collection',
            titles: [{ value: 'United States, Historical Newspaper Obituaries, 1815-2011' }],
          },
        ],
        persons: [
          {
            id: 'p1',
            principal: true,
            names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
            facts: [{ type: 'http://gedcomx.org/Obituary', date: { original: '10 May 1898' } }],
          },
        ],
      },
      'ark:/61903/1:1:OBIT-1898',
      'https://www.familysearch.org/ark:/61903/1:1:OBIT-1898',
      'oauth',
      2026
    );
    expect(historicalObit.privacy_warning).toBeNull();

    // 3. 1950 Census triggers privacy_warning even when listed people have no birth years.
    const census1950 = normalizeRecordResponse(
      {
        sourceDescriptions: [
          {
            id: 'sd_1950',
            titles: [{ value: 'Alden Mercer, United States Census, 1950' }],
          },
        ],
        persons: [
          {
            id: 'p1',
            principal: true,
            names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
            facts: [{ type: 'http://gedcomx.org/Census', date: { original: '1950' } }],
          },
          {
            id: 'p2',
            principal: false,
            names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }],
          },
        ],
      },
      'ark:/61903/1:1:CENS-1950',
      'https://www.familysearch.org/ark:/61903/1:1:CENS-1950',
      'oauth',
      2026
    );
    expect(census1950.privacy_warning).toBe(FAMILYSEARCH_RECORD_PRIVACY_WARNING);

    // 4. 1940 Census with non-principal child born in 1921 (exactly 105 years before 2026) triggers; 1920 does not.
    const makeChildRecord = (childBirthYear: string) =>
      normalizeRecordResponse(
        {
          sourceDescriptions: [{ id: 'sd_1940', titles: [{ value: 'United States Census, 1940' }] }],
          persons: [
            {
              id: 'p1',
              principal: true,
              names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
              facts: [{ type: 'http://gedcomx.org/Census', date: { original: '1940' } }],
            },
            {
              id: 'p2',
              principal: false,
              names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }],
              facts: [{ type: 'http://gedcomx.org/Birth', date: { original: childBirthYear } }],
            },
          ],
        },
        'ark:/61903/1:1:CENS-1940',
        'https://www.familysearch.org/ark:/61903/1:1:CENS-1940',
        'oauth',
        2026
      );
    expect(makeChildRecord('1921').privacy_warning).toBe(FAMILYSEARCH_RECORD_PRIVACY_WARNING);
    expect(makeChildRecord('1920').privacy_warning).toBeNull();

    // 5. Coverage date, relationship fact, record_fields event year, and non-principal indexed_fields birth year all trigger.
    expect(
      computeRecordPrivacyWarning({
        title: 'Marriage Register',
        collectionTitle: null,
        persons: [],
        principalIndex: -1,
        relationshipFacts: [
          {
            type: 'Marriage',
            date: '14 Jun 1952',
            place: 'Ohio',
            value: null,
            relationship_type: 'Couple',
            person1_id: 'p1',
            person1_name: 'Sidney Jones',
            person2_id: 'p2',
            person2_name: 'Clara Vance',
          },
        ],
        recordFields: {},
        coverageDates: [],
        currentYear: 2026,
      })
    ).toBe(FAMILYSEARCH_RECORD_PRIVACY_WARNING);

    expect(
      computeRecordPrivacyWarning({
        title: 'Obituary',
        collectionTitle: null,
        persons: [],
        principalIndex: -1,
        relationshipFacts: [],
        recordFields: {},
        coverageDates: ['12 Sep 1968'],
        currentYear: 2026,
      })
    ).toBe(FAMILYSEARCH_RECORD_PRIVACY_WARNING);

    expect(
      computeRecordPrivacyWarning({
        title: 'Index Card',
        collectionTitle: null,
        persons: [],
        principalIndex: -1,
        relationshipFacts: [],
        recordFields: { EventDate: '1955' },
        coverageDates: [],
        currentYear: 2026,
      })
    ).toBe(FAMILYSEARCH_RECORD_PRIVACY_WARNING);

    expect(
      computeRecordPrivacyWarning({
        title: 'United States Census, 1950',
        collectionTitle: 'State Marriages, 1865-1950',
        persons: [],
        principalIndex: -1,
        relationshipFacts: [],
        recordFields: {},
        coverageDates: ['1865-1950', '+1865/+1950'],
        currentYear: 2026,
      })
    ).toBeNull();

    expect(
      computeRecordPrivacyWarning({
        title: 'Household Record',
        collectionTitle: null,
        persons: [
          {
            id: 'p1',
            ark: null,
            name: 'Alden Mercer',
            role: 'principal',
            gender: null,
            age: null,
            birth_date: null,
            facts: [],
            indexed_fields: {},
          },
          {
            id: 'p2',
            ark: null,
            name: 'Alex Garcia',
            role: null,
            gender: null,
            age: null,
            birth_date: null,
            facts: [],
            indexed_fields: { BirthYear: '1938' },
          },
        ],
        principalIndex: 0,
        relationshipFacts: [],
        recordFields: {},
        coverageDates: [],
        currentYear: 2026,
      })
    ).toBe(FAMILYSEARCH_RECORD_PRIVACY_WARNING);

    // 6. Dossier privacy_warning: null when everyone is deceased, warns when a non-principal relative is living or potentially living.
    const deceasedPerson = normalizePersonResponse(
      {
        persons: [
          { id: 'TEST-123', living: false, display: { name: 'Alden Mercer', lifespan: '1880-1950' } },
          { id: 'CHLD-111', living: false, display: { name: 'Sidney Jones', lifespan: '1910-1985' } },
        ],
        childAndParentsRelationships: [
          { parent1: { resourceId: 'TEST-123' }, child: { resourceId: 'CHLD-111' } },
        ],
      },
      'TEST-123',
      'production',
      'oauth'
    );
    expect(
      computeDossierPrivacyWarning({ person: deceasedPerson, ancestry: null, currentYear: 2026 })
    ).toBeNull();

    const personWithLivingChild = normalizePersonResponse(
      {
        persons: [
          { id: 'TEST-123', living: false, display: { name: 'Alden Mercer', lifespan: '1910-1980' } },
          { id: 'CHLD-222', living: true, display: { name: 'Alex Garcia', lifespan: 'Living' } },
        ],
        childAndParentsRelationships: [
          { parent1: { resourceId: 'TEST-123' }, child: { resourceId: 'CHLD-222' } },
        ],
      },
      'TEST-123',
      'production',
      'oauth'
    );
    expect(
      computeDossierPrivacyWarning({ person: personWithLivingChild, ancestry: null, currentYear: 2026 })
    ).toBe(FAMILYSEARCH_DOSSIER_PRIVACY_WARNING);

    const personWithOpenRecentLifespan = normalizePersonResponse(
      {
        persons: [
          { id: 'TEST-123', living: false, display: { name: 'Alden Mercer', lifespan: '1910-1980' } },
          { id: 'CHLD-333', display: { name: 'Zhang Wei', lifespan: '1940-' } },
        ],
        childAndParentsRelationships: [
          { parent1: { resourceId: 'TEST-123' }, child: { resourceId: 'CHLD-333' } },
        ],
      },
      'TEST-123',
      'production',
      'oauth'
    );
    expect(
      computeDossierPrivacyWarning({
        person: personWithOpenRecentLifespan,
        ancestry: null,
        currentYear: 2026,
      })
    ).toBe(FAMILYSEARCH_DOSSIER_PRIVACY_WARNING);

    // End-to-end CLI dossier and record plain-text output show PRIVACY WARNING when triggered.
    const tmpDir = makeTempDir('kinloom-fs-privacy-cli-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok_privacy_cli',
    };
    const fetchHandler = async (input: string | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes('/platform/tree/persons/TEST-123?relatives=true')) {
        return new Response(
          JSON.stringify({
            persons: [
              { id: 'TEST-123', living: false, display: { name: 'Alden Mercer', lifespan: '1910-1980' } },
              { id: 'CHLD-222', living: true, display: { name: 'Alex Garcia', lifespan: 'Living' } },
            ],
            childAndParentsRelationships: [
              { parent1: { resourceId: 'TEST-123' }, child: { resourceId: 'CHLD-222' } },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      if (url.includes('/platform/tree/persons/TEST-123/sources')) {
        return new Response(JSON.stringify({ sourceDescriptions: [] }), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        });
      }
      if (url.includes('/platform/tree/ancestry')) {
        return new Response(
          JSON.stringify({
            persons: [
              {
                id: 'TEST-123',
                living: false,
                display: { name: 'Alden Mercer', ascendancyNumber: '1' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      if (url.includes('/platform/tree/persons/TEST-123/memories')) {
        return new Response(null, { status: 204 });
      }
      if (url.includes('/platform/records/personas/CENS-1950')) {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              { id: 'sd1', titles: [{ value: 'Alden Mercer, United States Census, 1950' }] },
            ],
            persons: [
              {
                id: 'p1',
                principal: true,
                names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
                facts: [{ type: 'http://gedcomx.org/Census', date: { original: '1950' } }],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const dossierTextCap = makeTestContext({ env, fetchHandler });
    const dossierTextRes = await runFamilySearchCommand(['dossier', 'TEST-123'], dossierTextCap.ctx);
    expect(dossierTextRes.exitCode).toBe(0);
    expect(dossierTextCap.stdout.join('\n')).toContain(
      `PRIVACY WARNING: ${FAMILYSEARCH_DOSSIER_PRIVACY_WARNING}`
    );

    const dossierJsonCap = makeTestContext({ env, fetchHandler });
    const dossierJsonRes = await runFamilySearchCommand(
      ['dossier', 'TEST-123', '--json'],
      dossierJsonCap.ctx
    );
    expect(dossierJsonRes.exitCode).toBe(0);
    expect(JSON.parse(dossierJsonCap.stdout.join('\n'))).toMatchObject({
      living: false,
      living_warning: null,
      privacy_warning: FAMILYSEARCH_DOSSIER_PRIVACY_WARNING,
    });

    const recTextCap = makeTestContext({ env, fetchHandler });
    const recTextRes = await runFamilySearchCommand(['record', 'ark:/61903/1:1:CENS-1950'], recTextCap.ctx);
    expect(recTextRes.exitCode).toBe(0);
    expect(recTextCap.stdout.join('\n')).toContain(`PRIVACY WARNING: ${FAMILYSEARCH_RECORD_PRIVACY_WARNING}`);
  });

  it('documents multi-ID batching, marriage fields, search event fields, and privacy_warning in help and embedded guide', async () => {
    const tmpDir = makeTempDir('kinloom-fs-wave3-help-');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };

    const recHelpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['record', '--help'], recHelpCap.ctx)).exitCode).toBe(0);
    expect(recHelpCap.stdout.join('\n')).toContain('[ID_OR_ARK_OR_URL2 ...]');
    expect(recHelpCap.stdout.join('\n')).toContain('--continue-on-error');

    const memHelpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['memories', '--help'], memHelpCap.ctx)).exitCode).toBe(0);
    expect(memHelpCap.stdout.join('\n')).toContain('[PID2 ...]');
    expect(memHelpCap.stdout.join('\n')).toContain('--continue-on-error');

    expect(FAMILYSEARCH_GUIDE.body).toContain('marriage_date');
    expect(FAMILYSEARCH_GUIDE.body).toContain('marriage_place');
    expect(FAMILYSEARCH_GUIDE.body).toContain('event_date');
    expect(FAMILYSEARCH_GUIDE.body).toContain('event_place');
    expect(FAMILYSEARCH_GUIDE.body).toContain('privacy_warning');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--continue-on-error');
  });

  it('satisfies property-based invariants for record privacy thresholds, spouse marriage place cleanup, and 3:1 ARK rejection', () => {
    // 1. Event year threshold: with pre-1900 non-principals, privacy_warning is set iff event year >= 1945.
    fc.assert(
      fc.property(fc.integer({ min: 1700, max: 2025 }), (eventYear) => {
        const rec = normalizeRecordResponse(
          {
            sourceDescriptions: [{ id: 'sd1', titles: [{ value: 'Vital Record' }] }],
            persons: [
              {
                id: 'p1',
                principal: true,
                names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
                facts: [
                  { type: 'http://gedcomx.org/Birth', date: { original: '1880' } },
                  { type: 'http://gedcomx.org/Residence', date: { original: String(eventYear) } },
                ],
              },
              {
                id: 'p2',
                principal: false,
                names: [{ nameForms: [{ fullText: 'Clara Vance' }] }],
                facts: [{ type: 'http://gedcomx.org/Birth', date: { original: '1885' } }],
              },
            ],
          },
          'ark:/61903/1:1:PROP-0001',
          'https://www.familysearch.org/ark:/61903/1:1:PROP-0001',
          'oauth',
          2026
        );
        expect(rec.privacy_warning !== null).toBe(eventYear >= 1945);
      })
    );

    // 2. Non-principal birth year window: on a pre-1945 record, privacy_warning is set iff currentYear - birthYear <= 105.
    fc.assert(
      fc.property(
        fc.integer({ min: 2000, max: 2040 }),
        fc.integer({ min: 1850, max: 1999 }),
        (currentYear, nonPrincipalBirthYear) => {
          const rec = normalizeRecordResponse(
            {
              sourceDescriptions: [{ id: 'sd1', titles: [{ value: 'Census Record' }] }],
              persons: [
                {
                  id: 'p1',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
                  facts: [{ type: 'http://gedcomx.org/Census', date: { original: '1940' } }],
                },
                {
                  id: 'p2',
                  principal: false,
                  names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }],
                  facts: [
                    { type: 'http://gedcomx.org/Birth', date: { original: String(nonPrincipalBirthYear) } },
                  ],
                },
              ],
            },
            'ark:/61903/1:1:PROP-0002',
            'https://www.familysearch.org/ark:/61903/1:1:PROP-0002',
            'oauth',
            currentYear
          );
          expect(rec.privacy_warning !== null).toBe(currentYear - nonPrincipalBirthYear <= 105);
        }
      )
    );

    // 3. Spouse marriage place normalization strips leading/empty/trailing commas cleanly.
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z][a-z]{2,10}$/),
        fc.stringMatching(/^[A-Z][a-z]{2,10}$/),
        fc.integer({ min: 1, max: 3 }),
        (county, state, leadingCommas) => {
          const messyPlace = `${', '.repeat(leadingCommas)}${county}, , ${state} ,`;
          const person = normalizePersonResponse(
            {
              persons: [
                { id: 'TEST-123', display: { name: 'Alden Mercer' } },
                { id: 'SPSP-222', display: { name: 'Clara Vance' } },
              ],
              relationships: [
                {
                  type: 'http://gedcomx.org/Couple',
                  person1: { resourceId: 'TEST-123' },
                  person2: { resourceId: 'SPSP-222' },
                  facts: [
                    {
                      type: 'http://gedcomx.org/Marriage',
                      date: { original: '1908' },
                      place: { original: messyPlace },
                    },
                  ],
                },
              ],
            },
            'TEST-123',
            'production',
            'oauth'
          );
          expect(person.spouses[0]?.marriage_date).toBe('1908');
          expect(person.spouses[0]?.marriage_place).toBe(`${county}, ${state}`);
        }
      )
    );

    // 4. parseRecordTarget accepts 1:1 and 1:2 ARKs and rejects all 3:1 viewer ARKs with INVALID_ARGUMENT (exit 2).
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/), fc.boolean(), (suffix, asUrl) => {
        const personaRaw = asUrl
          ? `https://www.familysearch.org/ark:/61903/1:1:${suffix}`
          : `ark:/61903/1:1:${suffix}`;
        expect(parseRecordTarget(personaRaw).ark).toBe(`ark:/61903/1:1:${suffix}`);

        const viewerRaw = asUrl
          ? `https://www.familysearch.org/ark:/61903/3:1:${suffix}`
          : `ark:/61903/3:1:${suffix}`;
        let caught: unknown;
        try {
          parseRecordTarget(viewerRaw);
        } catch (err: unknown) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(FamilySearchError);
        expect((caught as FamilySearchError).errorCode).toBe('INVALID_ARGUMENT');
        expect((caught as FamilySearchError).exitCode).toBe(2);
      })
    );
  });

  it('prevents false-positive privacy_warning on pre-1945 records inside post-1945 collection ranges while flagging 1950 census and 1978 obituary', () => {
    const marriage1914 = normalizeRecordResponse(
      {
        sourceDescriptions: [
          {
            id: 'sd_rec_1914',
            resourceType: 'http://gedcomx.org/Record',
            titles: [{ value: 'Sidney Jones, State Marriages, 1865-1950' }],
            citations: [{ value: '"State Marriages, 1865-1950", FamilySearch (accessed 5 Dec 2026).' }],
            coverage: [{ temporal: { original: '12 Jun 1914' } }],
          },
          {
            id: 'sd_c_1865',
            resourceType: 'http://gedcomx.org/Collection',
            titles: [{ value: 'State Marriages, 1865-1950' }],
            coverage: [{ temporal: { original: '1865-1950', formal: '+1865/+1950' } }],
          },
        ],
        persons: [
          {
            id: 'p1',
            principal: true,
            names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
            facts: [
              { type: 'http://gedcomx.org/Birth', date: { original: '1888' } },
              { type: 'http://gedcomx.org/Marriage', date: { original: '12 Jun 1914' } },
            ],
          },
          {
            id: 'p2',
            principal: false,
            names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }],
            facts: [{ type: 'http://gedcomx.org/Birth', date: { original: '1891' } }],
          },
        ],
        relationships: [
          {
            type: 'http://gedcomx.org/Couple',
            person1: { resource: '#p1' },
            person2: { resource: '#p2' },
            facts: [{ type: 'http://gedcomx.org/Marriage', date: { original: '12 Jun 1914' } }],
          },
        ],
      },
      'ark:/61903/1:1:MARR-1914',
      'https://www.familysearch.org/ark:/61903/1:1:MARR-1914',
      'oauth',
      2026
    );
    expect(marriage1914.collection_title).toBe('State Marriages, 1865-1950');
    expect(marriage1914.privacy_warning).toBeNull();

    const census1950 = normalizeRecordResponse(
      {
        sourceDescriptions: [
          {
            id: 'sd_c_1950',
            resourceType: 'http://gedcomx.org/Collection',
            titles: [{ value: 'United States Census, 1950' }],
          },
        ],
        persons: [
          {
            id: 'p1',
            principal: true,
            names: [{ nameForms: [{ fullText: 'Zhang Wei' }] }],
            facts: [{ type: 'http://gedcomx.org/Census', date: { original: '10 Apr 1950' } }],
          },
        ],
      },
      'ark:/61903/1:1:CENS-1951',
      'https://www.familysearch.org/ark:/61903/1:1:CENS-1951',
      'oauth',
      2026
    );
    expect(census1950.privacy_warning).toBe(FAMILYSEARCH_RECORD_PRIVACY_WARNING);

    const obituary1978 = normalizeRecordResponse(
      {
        sourceDescriptions: [
          {
            id: 'sd_obit_1978',
            titles: [{ value: 'Sidney Jones, Historical Obituaries, 1850-2000' }],
          },
        ],
        persons: [
          {
            id: 'p1',
            principal: true,
            names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
            facts: [
              { type: 'http://gedcomx.org/Birth', date: { original: '1892' } },
              { type: 'http://gedcomx.org/Obituary', date: { original: '4 Oct 1978' } },
            ],
          },
        ],
      },
      'ark:/61903/1:1:OBIT-1978',
      'https://www.familysearch.org/ark:/61903/1:1:OBIT-1978',
      'oauth',
      2026
    );
    expect(obituary1978.privacy_warning).toBe(FAMILYSEARCH_RECORD_PRIVACY_WARNING);
  });

  it('supports --event-year and --event-place on familysearch search, query builders, web URLs, and help/guide docs', async () => {
    const exactQs = buildSearchQueryParams({
      scope: 'records',
      surname: 'Jones',
      eventPlace: 'Springfield, Illinois',
      eventYear: '1914',
      exact: true,
      limit: 10,
    });
    expect(exactQs.get('q.anyPlace')).toBe('Springfield, Illinois');
    expect(exactQs.get('q.anyPlace.exact')).toBe('on');
    expect(exactQs.get('q.anyDate.from')).toBe('1914');
    expect(exactQs.get('q.anyDate.to')).toBe('1914');
    expect(exactQs.get('q.anyDate.exact')).toBe('on');

    const rangeQs = buildSearchQueryParams({
      scope: 'records',
      eventPlace: 'Ohio',
      eventYear: '1910-1920',
      limit: 5,
    });
    expect(rangeQs.get('q.anyPlace')).toBe('Ohio');
    expect(rangeQs.get('q.anyPlace.exact')).toBeNull();
    expect(rangeQs.get('q.anyDate.from')).toBe('1910');
    expect(rangeQs.get('q.anyDate.to')).toBe('1920');
    expect(rangeQs.get('q.anyDate.exact')).toBeNull();

    const gedcomxQuery = buildGedcomXSearchQuery({
      scope: 'records',
      surname: 'Garcia',
      eventPlace: 'Cook County, Illinois',
      eventYear: '1910-1920',
      limit: 10,
    });
    expect(gedcomxQuery).toContain('anyPlace:"Cook County, Illinois"');
    expect(gedcomxQuery).toContain('anyDate.from:+1910');
    expect(gedcomxQuery).toContain('anyDate.to:+1920');

    const webUrl = buildSearchWebUrl('production', {
      scope: 'records',
      surname: 'Garcia',
      eventPlace: 'Cook County, Illinois',
      eventYear: '1914',
      exact: true,
      limit: 10,
    });
    expect(webUrl).toContain('q.anyPlace=Cook+County%2C+Illinois');
    expect(webUrl).toContain('q.anyPlace.exact=on');
    expect(webUrl).toContain('q.anyDate.from=1914');
    expect(webUrl).toContain('q.anyDate.to=1914');
    expect(webUrl).toContain('q.anyDate.exact=on');

    const fetchHandler = async () =>
      new Response(JSON.stringify({ results: 0, entries: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const tmpDir = makeTempDir('kinloom-fs-event-search-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-event-search-token',
    };
    const handler = createFamilySearchCommand();

    const cliCap = makeTestContext({ env, fetchHandler });
    const cliRes = await handler(
      [
        'search',
        '--scope',
        'records',
        '--surname',
        'Jones',
        '--event-place',
        'Ohio',
        '--event-year',
        '1910-1920',
        '--exact',
        '--json',
      ],
      cliCap.ctx
    );
    expect(cliRes.exitCode, cliCap.stderr.join('\n')).toBe(0);
    expect(cliCap.calls[0]?.url).toContain('q.anyPlace=Ohio');
    expect(cliCap.calls[0]?.url).toContain('q.anyPlace.exact=on');
    expect(cliCap.calls[0]?.url).toContain('q.anyDate.from=1910');
    expect(cliCap.calls[0]?.url).toContain('q.anyDate.to=1920');
    expect(cliCap.calls[0]?.url).toContain('q.anyDate.exact=on');

    // Solo --event-year satisfies the required-criteria check; malformed year fails with exit 2.
    const soloYearCap = makeTestContext({ env, fetchHandler });
    const soloYearRes = await handler(['search', '--event-year', '1914', '--json'], soloYearCap.ctx);
    expect(soloYearRes.exitCode).toBe(0);

    const badYearCap = makeTestContext({ env, fetchHandler });
    const badYearRes = await handler(['search', '--event-year', '1920-1910', '--json'], badYearCap.ctx);
    expect(badYearRes.exitCode).toBe(2);
    expect(JSON.parse(badYearCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    // Help text and embedded guide document --event-year, --event-place, and single vs batch JSON envelopes.
    const searchHelpCap = makeTestContext({ env });
    expect((await handler(['search', '--help'], searchHelpCap.ctx)).exitCode).toBe(0);
    const searchHelpText = searchHelpCap.stdout.join('\n');
    expect(searchHelpText).toContain('--event-place');
    expect(searchHelpText).toContain('--event-year');

    const recordHelpCap = makeTestContext({ env });
    expect((await handler(['record', '--help'], recordHelpCap.ctx)).exitCode).toBe(0);
    const recordHelpText = recordHelpCap.stdout.join('\n');
    expect(recordHelpText).toContain('Batch mode (2..50 args)');
    expect(recordHelpText).toContain('results: [{ target, ok: true, result }');

    const memoriesHelpCap = makeTestContext({ env });
    expect((await handler(['memories', '--help'], memoriesHelpCap.ctx)).exitCode).toBe(0);
    const memoriesHelpText = memoriesHelpCap.stdout.join('\n');
    expect(memoriesHelpText).toContain('Batch mode (2..50 args)');
    expect(memoriesHelpText).toContain('results: [{ target, pid, ok: true, result }');

    expect(FAMILYSEARCH_GUIDE.body).toContain('--event-year');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--event-place');
    expect(FAMILYSEARCH_GUIDE.body).toContain('{ target, pid, ok: true, result }');
    expect(FAMILYSEARCH_GUIDE.body).toContain('{ target, ok: true, result }');
  });

  it('extracts collection_id from all GEDCOM X locations on place-filtered search --scope records hits', () => {
    const payload = {
      results: 7,
      entries: [
        {
          id: 'HIT-LINK-01',
          title: 'Sidney Jones, County Marriages',
          links: {
            collection: { href: 'https://www.familysearch.org/search/collection/1488411' },
          },
          content: {
            gedcomx: {
              persons: [
                { id: 'p1', principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] },
              ],
              sourceDescriptions: [{ id: 'sd1', titles: [{ value: 'County Marriages' }] }],
            },
          },
        },
        {
          id: 'HIT-SD-LINK-02',
          title: 'Alex Garcia, State Vital Index',
          content: {
            gedcomx: {
              persons: [{ id: 'p2', principal: true, names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }] }],
              sourceDescriptions: [
                {
                  id: 'sd2',
                  links: {
                    collection: { href: 'https://api.familysearch.org/platform/records/collections/2044112' },
                  },
                },
              ],
            },
          },
        },
        {
          id: 'HIT-ABOUT-SINGULAR-03',
          title: 'Zhang Wei, City Directory',
          content: {
            gedcomx: {
              persons: [{ id: 'p3', principal: true, names: [{ nameForms: [{ fullText: 'Zhang Wei' }] }] }],
              sourceDescriptions: [
                {
                  id: 'sd3',
                  about: 'https://www.familysearch.org/en/search/collection/3055223/details',
                },
              ],
            },
          },
        },
        {
          id: 'HIT-SD-ID-04',
          title: 'Alden Mercer, Census Index',
          content: {
            gedcomx: {
              persons: [
                { id: 'p4', principal: true, names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }] },
              ],
              sourceDescriptions: [{ id: 'sd_c_4066334', titles: [{ value: 'Census Index' }] }],
            },
          },
        },
        {
          id: 'HIT-IDENT-05',
          title: 'Clara Vance, Probate Index',
          content: {
            gedcomx: {
              persons: [{ id: 'p5', principal: true, names: [{ nameForms: [{ fullText: 'Clara Vance' }] }] }],
              sourceDescriptions: [
                {
                  id: 'sd5',
                  identifiers: {
                    'http://gedcomx.org/Persistent': [
                      'https://www.familysearch.org/platform/records/collections/5077445',
                    ],
                  },
                },
              ],
            },
          },
        },
        {
          id: 'HIT-FIELD-06',
          title: 'Sidney Jones, Tax Rolls',
          content: {
            gedcomx: {
              persons: [
                { id: 'p6', principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] },
              ],
              fields: [
                {
                  type: 'http://familysearch.org/v1/CollectionId',
                  values: [{ text: '6088556', labelId: 'COLLECTION_ID' }],
                },
              ],
              sourceDescriptions: [],
            },
          },
        },
        {
          id: 'HIT-PERSON-SRC-07',
          title: 'Alex Garcia, Parish Register',
          content: {
            gedcomx: {
              persons: [
                {
                  id: 'p7',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }],
                  sources: [{ descriptionId: '#sd_c_7099667' }],
                },
              ],
              sourceDescriptions: [],
            },
          },
        },
      ],
    };

    const res = normalizeSearchResponse(
      payload,
      { scope: 'records', place: 'Illinois', limit: 10 },
      'production',
      'oauth'
    );
    expect(res.hits.map((h) => h.collection_id)).toEqual([
      '1488411',
      '2044112',
      '3055223',
      '4066334',
      '5077445',
      '6088556',
      '7099667',
    ]);

    // Explicit collection URL takes priority over local sd_c_1 description ID; query-param and citation fallbacks work.
    expect(
      extractCollectionId({
        sourceDescs: [
          {
            id: 'sd_c_1',
            resourceType: 'http://gedcomx.org/Collection',
            about: 'https://www.familysearch.org/platform/collections/1968530',
          },
        ],
      })
    ).toBe('1968530');
    expect(
      extractCollectionId({
        sourceDescs: [],
        entry: {
          links: {
            self: { href: 'https://www.familysearch.org/search/record/results?f.collectionId=8100778' },
          },
        },
      })
    ).toBe('8100778');
    expect(
      extractCollectionId({
        sourceDescs: [{ id: '9200889', resourceType: 'http://gedcomx.org/Collection' }],
      })
    ).toBe('9200889');
    expect(
      extractCollectionId({
        sourceDescs: [],
        citation: '"County Register", FamilySearch (https://www.familysearch.org/search/collection/9300990).',
      })
    ).toBe('9300990');
    expect(
      extractCollectionId({
        sourceDescs: [],
        entry: { collectionId: 9401112 },
      })
    ).toBe('9401112');
    expect(
      extractCollectionId({
        sourceDescs: [],
        gedcomx: { collection: 'https://www.familysearch.org/search/collection/9502223' },
      })
    ).toBe('9502223');
    expect(
      extractCollectionId({
        sourceDescs: [
          {
            id: 'sd_src_uri',
            sources: [{ description: 'https://api.familysearch.org/platform/records/collections/9603334' }],
          },
        ],
      })
    ).toBe('9603334');
    expect(
      extractCollectionId({
        sourceDescs: [
          {
            id: 'sd_src_ref',
            sources: [{ descriptionId: 'c_9704445' }],
          },
        ],
      })
    ).toBe('9704445');
    expect(
      extractCollectionId({
        sourceDescs: [
          {
            id: 'sd_ident_str',
            identifiers: { 'http://gedcomx.org/Persistent': 'collections/9805556' },
          },
        ],
      })
    ).toBe('9805556');
    expect(
      extractCollectionId({
        sourceDescs: [
          {
            id: 'sd_link_digits',
            links: { collection: { href: '9906667' } },
          },
        ],
      })
    ).toBe('9906667');
    expect(
      extractCollectionId({
        sourceDescs: [
          {
            id: 'sd_fields_col',
            fields: [
              {
                type: 'http://familysearch.org/v1/CollectionId',
                values: [{ text: 'https://www.familysearch.org/search/collection/9917778' }],
              },
            ],
          },
        ],
      })
    ).toBe('9917778');
    expect(
      extractCollectionId({
        sourceDescs: [],
        persons: [
          {
            id: 'p_field_col',
            fields: [{ type: 'http://familysearch.org/v1/Collection', values: [{ text: '9928889' }] }],
          },
        ],
      })
    ).toBe('9928889');
    expect(extractCollectionId({ sourceDescs: [{ id: 'sd_plain' }] })).toBeNull();
  });
});

describe('Wave 5 CLI improvements: source memory IDs, sources batching, resilient record batches, and numeric collection validation', () => {
  it('extracts memory_id on sources[] items and computes deduplicated source_memory_ids on dossier', async () => {
    expect(extractSourceMemoryId('https://www.familysearch.org/photos/artifacts/123456789')).toBe(
      '123456789'
    );
    expect(
      extractSourceMemoryId('https://www.familysearch.org/en/photos/artifacts/234567890?cid=mem_copy')
    ).toBe('234567890');
    expect(
      extractSourceMemoryId('https://api.familysearch.org/platform/memories/memories/345678901/comments')
    ).toBe('345678901');
    expect(extractSourceMemoryId('https://www.familysearch.org/memories/memory/456789012')).toBe('456789012');
    expect(extractSourceMemoryId('https://www.familysearch.org/memories/memories/567890123/')).toBe(
      '567890123'
    );
    expect(extractSourceMemoryId('/photos/artifacts/678901234?ref=source')).toBe('678901234');
    expect(extractSourceMemoryId('/photos/artifacts/678901234')).toBe('678901234');
    expect(extractSourceMemoryId('/tree/person/details/KWC1-234')).toBeNull();
    expect(extractSourceMemoryId('https://www.familysearch.org/photos/artifacts/12345abc')).toBeNull();
    expect(extractSourceMemoryId('https://www.familysearch.org/ark:/61903/1:1:ABCD-1234')).toBeNull();
    expect(extractSourceMemoryId('https://archive.example.com/photos/artifacts/123456789')).toBeNull();
    expect(extractSourceMemoryId('http://[invalid-url')).toBeNull();
    expect(extractSourceMemoryId('not-a-url')).toBeNull();
    expect(extractSourceMemoryId(null)).toBeNull();
    expect(extractSourceMemoryId(undefined)).toBeNull();

    const normalizedSources = normalizeSourcesResponse(
      {
        sourceDescriptions: [
          {
            id: 'SD-MEM-1',
            about: 'https://www.familysearch.org/photos/artifacts/111222333?cid=mem_copy',
            titles: [{ value: 'County Deed Scan (1898)' }],
          },
          {
            id: 'SD-MEM-2',
            about: 'https://www.familysearch.org/platform/memories/memories/222333444',
            titles: [{ value: 'Newspaper Obituary Clipping (1932)' }],
          },
          {
            id: 'SD-MEM-DUP',
            about: 'https://www.familysearch.org/memories/memory/111222333',
            titles: [{ value: 'Duplicate County Deed Reference' }],
          },
          {
            id: 'SD-MEM-EXISTING',
            about: 'https://www.familysearch.org/memories/memories/999888777',
            titles: [{ value: 'Portrait Already In Memories' }],
          },
          {
            id: 'SD-REC-1',
            about: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1111',
            titles: [{ value: 'United States Census, 1910' }],
          },
        ],
      },
      'KWC1-234',
      20,
      'production',
      'browser'
    );
    expect(normalizedSources.sources.map((s) => ({ id: s.id, memory_id: s.memory_id }))).toEqual([
      { id: 'SD-MEM-1', memory_id: '111222333' },
      { id: 'SD-MEM-2', memory_id: '222333444' },
      { id: 'SD-MEM-DUP', memory_id: '111222333' },
      { id: 'SD-MEM-EXISTING', memory_id: '999888777' },
      { id: 'SD-REC-1', memory_id: null },
    ]);

    const serviceSources = normalizeServiceSourcesResponse(
      [
        {
          id: 'SVC-1',
          title: 'Township Plat Map',
          url: 'https://www.familysearch.org/photos/artifacts/333444555',
        },
      ],
      'KWC1-234',
      10,
      'production',
      'browser'
    );
    expect(serviceSources.sources[0]?.memory_id).toBe('333444555');

    const memoriesPayload = normalizeMemoriesResponse(
      {
        sourceDescriptions: [
          {
            id: '999888777',
            mediaType: 'image/jpeg',
            about: 'https://familysearch.org/patron/v2/TH-1/999888777.jpg',
            titles: [{ value: 'Existing Portrait' }],
          },
        ],
      },
      'KWC1-234',
      'all',
      20,
      'production',
      'browser'
    );
    expect(computeDossierSourceMemoryIds(normalizedSources, memoriesPayload)).toEqual([
      '111222333',
      '222333444',
    ]);
    expect(computeDossierSourceMemoryIds(null, memoriesPayload)).toEqual([]);
    expect(computeDossierSourceMemoryIds(normalizedSources, null)).toEqual([
      '111222333',
      '222333444',
      '999888777',
    ]);
    expect(
      computeDossierSourceMemoryIds(
        {
          ...normalizedSources,
          sources: [
            {
              id: 'SD-URL-ONLY',
              title: 'Deed Scan',
              citation: null,
              url: 'https://www.familysearch.org/photos/artifacts/555444333',
              ark: null,
              memory_id: null,
              notes: [],
              modified: null,
            },
          ],
        },
        {
          ...memoriesPayload,
          memories: [
            {
              ...memoriesPayload.memories[0]!,
              id: 'opaque-mem-id',
              url: 'https://www.familysearch.org/memories/memory/555444333',
            },
          ],
        }
      )
    ).toEqual([]);

    const tmpDir = makeTempDir('kinloom-fs-wave5-dossier-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok_wave5_dossier',
    };
    const fetchHandler = async (input: string | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes('/persons/KWC1-234/sources')) {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              {
                id: 'SD-DEED',
                about: 'https://www.familysearch.org/photos/artifacts/111222333',
                titles: [{ value: 'County Deed Scan' }],
              },
              {
                id: 'SD-PORTRAIT',
                about: 'https://www.familysearch.org/memories/memory/999888777',
                titles: [{ value: 'Existing Portrait' }],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      if (url.includes('/persons/KWC1-234/memories')) {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              {
                id: '999888777',
                mediaType: 'image/jpeg',
                about: 'https://familysearch.org/patron/v2/TH-1/999888777.jpg',
                titles: [{ value: 'Existing Portrait' }],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      if (url.includes('/ancestry')) {
        return new Response(
          JSON.stringify({
            persons: [
              {
                id: 'KWC1-234',
                living: false,
                display: { name: 'Sidney Jones', ascendancyNumber: '1', lifespan: '1880-1940' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      if (url.includes('/persons/KWC1-234')) {
        return new Response(
          JSON.stringify({
            persons: [
              {
                id: 'KWC1-234',
                living: false,
                display: { name: 'Sidney Jones', lifespan: '1880-1940' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const dossierJsonCap = makeTestContext({ env, fetchHandler });
    const dossierJsonRes = await runFamilySearchCommand(
      ['dossier', 'KWC1-234', '--json'],
      dossierJsonCap.ctx
    );
    expect(dossierJsonRes.exitCode).toBe(0);
    const dossierJson = JSON.parse(dossierJsonCap.stdout.join('\n')) as {
      source_memory_ids: string[];
      sources: { sources: Array<{ id: string; memory_id: string | null }> };
    };
    expect(dossierJson.source_memory_ids).toEqual(['111222333']);
    expect(dossierJson.sources.sources).toEqual([
      expect.objectContaining({ id: 'SD-DEED', memory_id: '111222333' }),
      expect.objectContaining({ id: 'SD-PORTRAIT', memory_id: '999888777' }),
    ]);

    const dossierTextCap = makeTestContext({ env, fetchHandler });
    const dossierTextRes = await runFamilySearchCommand(['dossier', 'KWC1-234'], dossierTextCap.ctx);
    expect(dossierTextRes.exitCode).toBe(0);
    expect(dossierTextCap.stdout.join('\n')).toContain('Source-only memory IDs: 111222333');

    const sourcesTextCap = makeTestContext({ env, fetchHandler });
    const sourcesTextRes = await runFamilySearchCommand(['sources', 'KWC1-234'], sourcesTextCap.ctx);
    expect(sourcesTextRes.exitCode).toBe(0);
    expect(sourcesTextCap.stdout.join('\n')).toContain('Memory ID: 111222333');
  });

  it('batches sources <PID> [PID2 ...] over one warm handle, preserves single-PID shape, and stops on ANTI_BOT_CHALLENGE', async () => {
    const tmpDir = makeTempDir('kinloom-fs-wave5-sources-batch-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    let factoryCalls = 0;
    let closeCalls = 0;
    const fetchedUrls: string[] = [];

    const mkSourcesBody = (id: string, title: string, about: string) =>
      JSON.stringify({
        sourceDescriptions: [{ id, about, titles: [{ value: title }] }],
      });

    const handler = createFamilySearchCommand({
      browserFactory: async () => {
        factoryCalls += 1;
        return {
          kind: 'cdp',
          cdpUrl: 'http://127.0.0.1:9222',
          async goto(url) {
            return { url, html: '<html><body>ok</body></html>' };
          },
          async currentState() {
            return {
              url: 'https://www.familysearch.org/tree/overview',
              html: '<html><body>ok</body></html>',
            };
          },
          async fetchInContext(url) {
            fetchedUrls.push(url);
            if (url.includes('/persons/TEST-111/sources')) {
              return {
                status: 200,
                url,
                contentType: 'application/x-gedcomx-v1+json',
                bodyBase64: Buffer.from(
                  mkSourcesBody(
                    'SRC-1',
                    'County Deed Book A',
                    'https://www.familysearch.org/photos/artifacts/777666555'
                  )
                ).toString('base64'),
              };
            }
            if (url.includes('/persons/TEST-222/sources')) {
              return {
                status: 200,
                url,
                contentType: 'application/x-gedcomx-v1+json',
                bodyBase64: Buffer.from(
                  mkSourcesBody(
                    'SRC-2',
                    'United States Census, 1920',
                    'https://www.familysearch.org/ark:/61903/1:1:ABCD-2222'
                  )
                ).toString('base64'),
              };
            }
            if (url.includes('/persons/MISS-404/sources')) {
              return {
                status: 404,
                url,
                contentType: 'text/plain',
                bodyBase64: Buffer.from('Not Found').toString('base64'),
              };
            }
            if (url.includes('/persons/WAF1-403/sources')) {
              return {
                status: 403,
                url,
                contentType: 'text/html',
                bodyBase64: Buffer.from(
                  '<html><title>Pardon Our Interruption</title><body>Incapsula incident ID</body></html>'
                ).toString('base64'),
              };
            }
            return {
              status: 404,
              url,
              contentType: 'text/plain',
              bodyBase64: Buffer.from('Not Found').toString('base64'),
            };
          },
          async close() {
            closeCalls += 1;
          },
        };
      },
    });

    const singleCap = makeTestContext({ env });
    const singleRes = await handler(['sources', 'TEST-111', '--json'], singleCap.ctx);
    expect(singleRes.exitCode).toBe(0);
    const singleJson = JSON.parse(singleCap.stdout.join('\n')) as Record<string, unknown>;
    expect(singleJson['batch']).toBeUndefined();
    expect(singleJson['pid']).toBe('TEST-111');
    expect(singleJson['sources']).toEqual([expect.objectContaining({ id: 'SRC-1', memory_id: '777666555' })]);

    factoryCalls = 0;
    closeCalls = 0;
    const batchCap = makeTestContext({ env });
    const batchRes = await handler(['sources', 'test-111', 'MISS-404', 'TEST-222', '--json'], batchCap.ctx);
    expect(batchRes.exitCode).toBe(0);
    expect(factoryCalls).toBe(1);
    expect(closeCalls).toBe(1);
    const batchJson = JSON.parse(batchCap.stdout.join('\n')) as {
      ok: boolean;
      batch: true;
      requested: number;
      succeeded: number;
      failed: number;
      results: Array<Record<string, unknown>>;
    };
    expect(batchJson).toMatchObject({
      ok: true,
      batch: true,
      requested: 3,
      succeeded: 2,
      failed: 1,
    });
    expect(batchJson.results[0]).toMatchObject({
      target: 'TEST-111',
      pid: 'TEST-111',
      ok: true,
      result: { total: 1, sources: [expect.objectContaining({ memory_id: '777666555' })] },
    });
    expect(batchJson.results[1]).toMatchObject({
      target: 'MISS-404',
      pid: 'MISS-404',
      ok: false,
      error_code: 'NOT_FOUND',
    });
    expect(batchJson.results[2]).toMatchObject({
      target: 'TEST-222',
      pid: 'TEST-222',
      ok: true,
      result: {
        total: 1,
        sources: [expect.objectContaining({ ark: 'ark:/61903/1:1:ABCD-2222', memory_id: null })],
      },
    });

    const batchTextCap = makeTestContext({ env });
    const batchTextRes = await handler(['sources', 'TEST-111', 'MISS-404'], batchTextCap.ctx);
    expect(batchTextRes.exitCode).toBe(0);
    const batchText = batchTextCap.stdout.join('\n');
    expect(batchText).toContain('Sources batch: 1/2 succeeded (1 failed)');
    expect(batchText).toContain('Memory ID: 777666555');
    expect(batchText).toContain('Sources for MISS-404: ERROR [NOT_FOUND]');

    const allFailCap = makeTestContext({ env });
    const allFailRes = await handler(['sources', 'MISS-404', 'MISS-404', '--json'], allFailCap.ctx);
    expect(allFailRes.exitCode).toBe(1);
    expect(JSON.parse(allFailCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      batch: true,
      requested: 2,
      succeeded: 0,
      failed: 2,
    });

    fetchedUrls.length = 0;
    const failFastCap = makeTestContext({ env });
    const failFastRes = await handler(
      ['sources', 'MISS-404', 'TEST-111', '--no-continue-on-error', '--json'],
      failFastCap.ctx
    );
    expect(failFastRes.exitCode).toBe(1);
    expect(JSON.parse(failFastCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'NOT_FOUND',
    });
    expect(fetchedUrls.some((u) => u.includes('TEST-111'))).toBe(false);

    fetchedUrls.length = 0;
    const wafCap = makeTestContext({ env });
    const wafRes = await handler(
      ['sources', 'WAF1-403', 'TEST-111', '--continue-on-error', '--json'],
      wafCap.ctx
    );
    expect(wafRes.exitCode).toBe(1);
    expect(JSON.parse(wafCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'ANTI_BOT_CHALLENGE',
    });
    expect(fetchedUrls.some((u) => u.includes('TEST-111'))).toBe(false);

    factoryCalls = 0;
    const badPidCap = makeTestContext({ env });
    const badPidRes = await handler(['sources', 'TEST-111', 'not-a-pid', '--json'], badPidCap.ctx);
    expect(badPidRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(badPidCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_IDENTIFIER',
    });

    const tooManyPids = Array.from(
      { length: FAMILYSEARCH_MAX_BATCH_SIZE + 1 },
      (_, idx) => `AB${String(10 + Math.floor(idx / 10))}-${String(100 + idx)}`
    );
    const overCap = makeTestContext({ env });
    const overRes = await handler(['sources', ...tooManyPids, '--json'], overCap.ctx);
    expect(overRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(overCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const helpCap = makeTestContext({ env });
    const helpRes = await handler(['sources', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    const helpText = helpCap.stdout.join('\n');
    expect(helpText).toContain('sources <PID> [PID2 ...]');
    expect(helpText).toContain('Single PID (1 arg)');
    expect(helpText).toContain('Batch mode (2..50 args)');
    expect(helpText).toContain('memory_id');
    expect(FAMILYSEARCH_GUIDE.body).toContain('sources KWC1-234 M2AB-345');
    expect(FAMILYSEARCH_GUIDE.body).toContain('source_memory_ids');
  });

  it('continues fetching valid 1:1 ARKs in batch record when a 3:1 image ARK or bad target is present under --continue-on-error', async () => {
    const tmpDir = makeTempDir('kinloom-fs-wave5-record-batch-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    let factoryCalls = 0;
    const fetchedUrls: string[] = [];

    const mkRecordBody = (id: string, name: string) =>
      JSON.stringify({
        description: `#sd_${id}`,
        sourceDescriptions: [{ id: `sd_${id}`, titles: [{ value: `${name}, United States Census, 1910` }] }],
        persons: [
          {
            id: `p_${id}`,
            principal: true,
            names: [{ nameForms: [{ fullText: name }] }],
            facts: [
              { type: 'http://gedcomx.org/Census', date: { original: '1910' }, place: { original: 'Ohio' } },
            ],
          },
        ],
      });

    const handler = createFamilySearchCommand({
      browserFactory: async () => {
        factoryCalls += 1;
        return {
          kind: 'cdp',
          cdpUrl: 'http://127.0.0.1:9222',
          async goto(url) {
            return { url, html: '<html><body>ok</body></html>' };
          },
          async currentState() {
            return {
              url: 'https://www.familysearch.org/tree/overview',
              html: '<html><body>ok</body></html>',
            };
          },
          async fetchInContext(url) {
            fetchedUrls.push(url);
            if (url.endsWith('/personas/ABCD-1111')) {
              return {
                status: 200,
                url,
                contentType: 'application/x-gedcomx-v1+json',
                bodyBase64: Buffer.from(mkRecordBody('1111', 'Sidney Jones')).toString('base64'),
              };
            }
            if (url.endsWith('/personas/ABCD-2222')) {
              return {
                status: 200,
                url,
                contentType: 'application/x-gedcomx-v1+json',
                bodyBase64: Buffer.from(mkRecordBody('2222', 'Alex Garcia')).toString('base64'),
              };
            }
            return {
              status: 404,
              url,
              contentType: 'text/plain',
              bodyBase64: Buffer.from('Not Found').toString('base64'),
            };
          },
          async close() {},
        };
      },
    });

    const mixedCap = makeTestContext({ env });
    const mixedRes = await handler(
      [
        'record',
        'ark:/61903/1:1:ABCD-1111',
        'https://www.familysearch.org/ark:/61903/3:1:33SQ-G999-111',
        'not-a-valid-ark',
        'ark:/61903/1:1:ABCD-2222',
        '--json',
      ],
      mixedCap.ctx
    );
    expect(mixedRes.exitCode).toBe(0);
    expect(factoryCalls).toBe(1);
    expect(fetchedUrls.some((u) => u.includes('3:1:'))).toBe(false);
    const mixedJson = JSON.parse(mixedCap.stdout.join('\n')) as {
      ok: boolean;
      batch: true;
      requested: number;
      succeeded: number;
      failed: number;
      results: Array<Record<string, unknown>>;
    };
    expect(mixedJson).toMatchObject({
      ok: true,
      batch: true,
      requested: 4,
      succeeded: 2,
      failed: 2,
    });
    expect(mixedJson.results[0]).toMatchObject({
      target: 'ark:/61903/1:1:ABCD-1111',
      ok: true,
      result: { ark: 'ark:/61903/1:1:ABCD-1111', principal: { name: 'Sidney Jones' } },
    });
    expect(mixedJson.results[1]).toMatchObject({
      target: 'ark:/61903/3:1:33SQ-G999-111',
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });
    expect(mixedJson.results[2]).toMatchObject({
      target: 'not-a-valid-ark',
      ok: false,
      error_code: 'INVALID_IDENTIFIER',
    });
    expect(mixedJson.results[3]).toMatchObject({
      target: 'ark:/61903/1:1:ABCD-2222',
      ok: true,
      result: { ark: 'ark:/61903/1:1:ABCD-2222', principal: { name: 'Alex Garcia' } },
    });

    factoryCalls = 0;
    const singleViewerCap = makeTestContext({ env });
    const singleViewerRes = await handler(
      ['record', 'ark:/61903/3:1:33SQ-G999-111', '--json'],
      singleViewerCap.ctx
    );
    expect(singleViewerRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(singleViewerCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const allInvalidCap = makeTestContext({ env });
    const allInvalidRes = await handler(
      ['record', 'ark:/61903/3:1:33SQ-G999-111', 'ark:/61903/3:1:33SQ-G999-222', '--json'],
      allInvalidCap.ctx
    );
    expect(allInvalidRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(allInvalidCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const strictBatchCap = makeTestContext({ env });
    const strictBatchRes = await handler(
      [
        'record',
        'ark:/61903/1:1:ABCD-1111',
        'ark:/61903/3:1:33SQ-G999-111',
        '--no-continue-on-error',
        '--json',
      ],
      strictBatchCap.ctx
    );
    expect(strictBatchRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(strictBatchCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });
  });

  it('validates --collection is numeric upfront on familysearch search and query builders', async () => {
    expect(validateCollectionId(undefined)).toBeUndefined();
    expect(validateCollectionId(' 2215693 ')).toBe('2215693');

    for (const bad of ['State, Obituaries', '', '   ', '2215693a', '-2215693', 'collection/2215693']) {
      expect(() => validateCollectionId(bad)).toThrowError(FamilySearchError);
      try {
        validateCollectionId(bad);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(FamilySearchError);
        const fsErr = err as FamilySearchError;
        expect(fsErr.errorCode).toBe('INVALID_ARGUMENT');
        expect(fsErr.exitCode).toBe(2);
        expect(fsErr.message).toBe(
          `Invalid --collection value '${bad}'. Expected a numeric FamilySearch collection ID (for example, 2215693).`
        );
      }
    }

    expect(() =>
      buildSearchQueryParams({
        scope: 'records',
        given: 'Sidney',
        surname: 'Jones',
        collection: 'State, Obituaries',
        limit: 10,
      })
    ).toThrowError(/Invalid --collection value 'State, Obituaries'/);
    expect(() =>
      buildGedcomXSearchQuery({
        scope: 'tree',
        given: 'Sidney',
        collection: 'NotNumeric',
        limit: 10,
      })
    ).toThrowError(/Invalid --collection value 'NotNumeric'/);
    expect(() =>
      buildSearchWebUrl('production', {
        scope: 'records',
        given: 'Sidney',
        collection: 'NotNumeric',
        limit: 10,
      })
    ).toThrowError(/Invalid --collection value 'NotNumeric'/);

    const tmpDir = makeTempDir('kinloom-fs-wave5-collection-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };
    let factoryCalls = 0;
    const handler = createFamilySearchCommand({
      browserFactory: async () => {
        factoryCalls += 1;
        throw new Error('browserFactory must not be called when --collection validation fails');
      },
    });

    const badRecCap = makeTestContext({ env });
    const badRecRes = await handler(
      [
        'search',
        '--scope',
        'records',
        '--given',
        'Sidney',
        '--surname',
        'Jones',
        '--collection',
        'State, Obituaries',
        '--json',
      ],
      badRecCap.ctx
    );
    expect(badRecRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(badRecCap.stdout.join('\n'))).toEqual({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
      requires_interactive_human: false,
      message:
        "Invalid --collection value 'State, Obituaries'. Expected a numeric FamilySearch collection ID (for example, 2215693).",
    });

    const badTreeCap = makeTestContext({ env });
    const badTreeRes = await handler(
      ['search', '--scope', 'tree', '--name', 'Zhang Wei', '--collection', 'US-1940', '--json'],
      badTreeCap.ctx
    );
    expect(badTreeRes.exitCode).toBe(2);
    expect(factoryCalls).toBe(0);
    expect(JSON.parse(badTreeCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });
  });

  it('satisfies Wave 5 property-based invariants for source memory extraction, dossier deduplication, and numeric collection validation', () => {
    const digitsArb = fc.stringMatching(/^[0-9]{1,12}$/);
    const pathKindArb = fc.constantFrom(
      '/photos/artifacts/',
      '/en/photos/artifacts/',
      '/platform/memories/memories/',
      '/memories/memory/',
      '/memories/memories/'
    );
    const hostArb = fc.constantFrom(
      'www.familysearch.org',
      'api.familysearch.org',
      'familysearch.org',
      'beta.familysearch.org'
    );

    fc.assert(
      fc.property(hostArb, pathKindArb, digitsArb, (host, prefix, id) => {
        expect(extractSourceMemoryId(`https://${host}${prefix}${id}?cid=mem_copy`)).toBe(id);
        expect(extractSourceMemoryId(`https://archive.example.com${prefix}${id}`)).toBeNull();
      }),
      { numRuns: 50 }
    );

    fc.assert(
      fc.property(
        fc.array(digitsArb, { maxLength: 10 }),
        fc.array(digitsArb, { maxLength: 10 }),
        (srcIds, memIds) => {
          const sources = {
            ok: true as const,
            pid: 'KWC1-234',
            total: srcIds.length,
            truncated: false,
            sources: srcIds.map((id, idx) => ({
              id: `src-${idx}`,
              title: `Source ${idx}`,
              citation: null,
              url: `https://www.familysearch.org/photos/artifacts/${id}`,
              ark: null,
              memory_id: id,
              notes: [],
              modified: null,
            })),
            url: 'https://www.familysearch.org/tree/person/sources/KWC1-234',
            transport: 'browser' as const,
          };
          const memories = {
            ok: true as const,
            pid: 'KWC1-234',
            filter_type: 'all' as const,
            total: memIds.length,
            truncated: false,
            memories: memIds.map((id) => ({
              id,
              title: `Memory ${id}`,
              media_type: 'document' as const,
              content_type: 'application/pdf',
              url: `https://www.familysearch.org/memories/memory/${id}`,
              artifact_url: null,
              thumbnail_url: null,
              width: null,
              height: null,
              size: null,
              filename: null,
              description: null,
            })),
            url: 'https://www.familysearch.org/tree/person/memories/KWC1-234',
            transport: 'browser' as const,
          };
          const out = computeDossierSourceMemoryIds(sources, memories);
          const memSet = new Set(memIds);
          expect(new Set(out).size).toBe(out.length);
          for (const id of out) {
            expect(memSet.has(id)).toBe(false);
          }
        }
      ),
      { numRuns: 50 }
    );

    fc.assert(
      fc.property(digitsArb, (digits) => {
        expect(validateCollectionId(digits)).toBe(digits);
        const qs = buildSearchQueryParams({
          scope: 'records',
          surname: 'Jones',
          collection: digits,
          limit: 5,
        });
        expect(qs.get('q.collectionId')).toBe(digits);
      }),
      { numRuns: 50 }
    );

    const nonNumericArb = fc.string({ minLength: 1, maxLength: 32 }).filter((s) => !/^\d+$/.test(s.trim()));
    fc.assert(
      fc.property(nonNumericArb, (bad) => {
        let caught: unknown;
        try {
          validateCollectionId(bad);
        } catch (err: unknown) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(FamilySearchError);
        const fsErr = caught as FamilySearchError;
        expect(fsErr.errorCode).toBe('INVALID_ARGUMENT');
        expect(fsErr.exitCode).toBe(2);
      }),
      { numRuns: 50 }
    );
  });

  it('wires relationship search options across query params, GEDCOM X summary, web URL, CLI command, help, and guide', async () => {
    const relParams = {
      scope: 'records' as const,
      given: 'Sidney',
      surname: 'Jones',
      fatherGiven: 'Morgan',
      fatherSurname: 'Jones',
      motherGiven: 'Taylor',
      motherSurname: 'Brooks',
      spouseGiven: 'Alex',
      spouseSurname: 'Garcia',
      limit: 10,
    };

    const plainQs = buildSearchQueryParams(relParams);
    expect(plainQs.get('q.fatherGivenName')).toBe('Morgan');
    expect(plainQs.get('q.fatherSurname')).toBe('Jones');
    expect(plainQs.get('q.motherGivenName')).toBe('Taylor');
    expect(plainQs.get('q.motherSurname')).toBe('Brooks');
    expect(plainQs.get('q.spouseGivenName')).toBe('Alex');
    expect(plainQs.get('q.spouseSurname')).toBe('Garcia');
    expect(plainQs.get('q.fatherGivenName.exact')).toBeNull();
    expect(plainQs.get('q.spouseSurname.exact')).toBeNull();

    const exactQs = buildSearchQueryParams({ ...relParams, exact: true });
    expect(exactQs.get('q.fatherGivenName.exact')).toBe('on');
    expect(exactQs.get('q.fatherSurname.exact')).toBe('on');
    expect(exactQs.get('q.motherGivenName.exact')).toBe('on');
    expect(exactQs.get('q.motherSurname.exact')).toBe('on');
    expect(exactQs.get('q.spouseGivenName.exact')).toBe('on');
    expect(exactQs.get('q.spouseSurname.exact')).toBe('on');

    const gedcomxQuery = buildGedcomXSearchQuery({ ...relParams, exact: true });
    expect(gedcomxQuery).toContain('fatherGivenName:"Morgan"');
    expect(gedcomxQuery).toContain('fatherSurname:"Jones"');
    expect(gedcomxQuery).toContain('motherGivenName:"Taylor"');
    expect(gedcomxQuery).toContain('motherSurname:"Brooks"');
    expect(gedcomxQuery).toContain('spouseGivenName:"Alex"');
    expect(gedcomxQuery).toContain('spouseSurname:"Garcia"');

    const webUrl = new URL(buildSearchWebUrl('production', { ...relParams, exact: true }));
    expect(webUrl.searchParams.get('q.fatherGivenName')).toBe('Morgan');
    expect(webUrl.searchParams.get('q.fatherGivenName.exact')).toBe('on');
    expect(webUrl.searchParams.get('q.fatherSurname')).toBe('Jones');
    expect(webUrl.searchParams.get('q.fatherSurname.exact')).toBe('on');
    expect(webUrl.searchParams.get('q.motherGivenName')).toBe('Taylor');
    expect(webUrl.searchParams.get('q.motherGivenName.exact')).toBe('on');
    expect(webUrl.searchParams.get('q.motherSurname')).toBe('Brooks');
    expect(webUrl.searchParams.get('q.motherSurname.exact')).toBe('on');
    expect(webUrl.searchParams.get('q.spouseGivenName')).toBe('Alex');
    expect(webUrl.searchParams.get('q.spouseGivenName.exact')).toBe('on');
    expect(webUrl.searchParams.get('q.spouseSurname')).toBe('Garcia');
    expect(webUrl.searchParams.get('q.spouseSurname.exact')).toBe('on');

    // Boundary: whitespace-only relationship fields are omitted cleanly
    const blankQs = buildSearchQueryParams({
      scope: 'records',
      surname: 'Jones',
      fatherGiven: '   ',
      fatherSurname: '',
      motherGiven: ' ',
      motherSurname: ' ',
      spouseGiven: ' ',
      spouseSurname: ' ',
      limit: 5,
    });
    expect(blankQs.has('q.fatherGivenName')).toBe(false);
    expect(blankQs.has('q.motherSurname')).toBe(false);
    expect(blankQs.has('q.spouseGivenName')).toBe(false);

    // Typo suggestions cover relationship flags via CLI validation errors
    const tmpDir = makeTempDir('fs-rel-search-');
    const typoFatherCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    const typoFatherRes = await runFamilySearchCommand(
      ['search', '--father', 'Morgan', '--json'],
      typoFatherCap.ctx
    );
    expect(typoFatherRes.exitCode).toBe(2);
    expect(JSON.parse(typoFatherCap.stdout.join('\n')).message).toContain('--father-given');

    const typoMotherCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    const typoMotherRes = await runFamilySearchCommand(
      ['search', '--mothergiven', 'Taylor', '--json'],
      typoMotherCap.ctx
    );
    expect(typoMotherRes.exitCode).toBe(2);
    expect(JSON.parse(typoMotherCap.stdout.join('\n')).message).toContain('--mother-given');

    const typoSpouseCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    const typoSpouseRes = await runFamilySearchCommand(
      ['search', '--spousesurname', 'Garcia', '--json'],
      typoSpouseCap.ctx
    );
    expect(typoSpouseRes.exitCode).toBe(2);
    expect(JSON.parse(typoSpouseCap.stdout.join('\n')).message).toContain('--spouse-surname');

    // Help and guide document all 6 flags
    const helpCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    expect((await runFamilySearchCommand(['search', '--help'], helpCap.ctx)).exitCode).toBe(0);
    const helpText = helpCap.stdout.join('\n');
    for (const flag of [
      '--father-given',
      '--father-surname',
      '--mother-given',
      '--mother-surname',
      '--spouse-given',
      '--spouse-surname',
    ]) {
      expect(helpText).toContain(flag);
      expect(FAMILYSEARCH_GUIDE.body).toContain(flag);
    }

    // End-to-end CLI dispatch with OAuth mock: relationship-only search succeeds and forwards q.* params
    const env = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };
    saveSession(env, {
      schema: 1,
      mode: 'oauth',
      env: 'production',
      client_id: 'synthetic-client',
      access_token: 'synthetic-token',
      token_type: 'Bearer',
      obtained_at: '2026-12-05T00:00:00.000Z',
    });
    const relCliCap = makeTestContext({
      env,
      fetchHandler: () =>
        new Response(JSON.stringify({ results: 0, entries: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const relCliRes = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--father-given',
        'Morgan',
        '--father-surname',
        'Jones',
        '--mother-given',
        'Taylor',
        '--mother-surname',
        'Brooks',
        '--spouse-given',
        'Alex',
        '--spouse-surname',
        'Garcia',
        '--exact',
        '--mode',
        'oauth',
        '--json',
      ],
      relCliCap.ctx
    );
    expect(relCliRes.exitCode).toBe(0);
    expect(relCliCap.calls).toHaveLength(1);
    const reqUrl = new URL(relCliCap.calls[0]!.url);
    expect(reqUrl.pathname).toBe('/service/search/hr/v2/personas');
    expect(reqUrl.searchParams.get('q.fatherGivenName')).toBe('Morgan');
    expect(reqUrl.searchParams.get('q.fatherGivenName.exact')).toBe('on');
    expect(reqUrl.searchParams.get('q.fatherSurname')).toBe('Jones');
    expect(reqUrl.searchParams.get('q.fatherSurname.exact')).toBe('on');
    expect(reqUrl.searchParams.get('q.motherGivenName')).toBe('Taylor');
    expect(reqUrl.searchParams.get('q.motherGivenName.exact')).toBe('on');
    expect(reqUrl.searchParams.get('q.motherSurname')).toBe('Brooks');
    expect(reqUrl.searchParams.get('q.motherSurname.exact')).toBe('on');
    expect(reqUrl.searchParams.get('q.spouseGivenName')).toBe('Alex');
    expect(reqUrl.searchParams.get('q.spouseGivenName.exact')).toBe('on');
    expect(reqUrl.searchParams.get('q.spouseSurname')).toBe('Garcia');
    expect(reqUrl.searchParams.get('q.spouseSurname.exact')).toBe('on');
  });

  it('extracts lifespan, parents, and spouses on tree search hits while keeping records hits empty', async () => {
    const treeResult = normalizeSearchResponse(
      {
        results: 5,
        entries: [
          {
            id: 'TEST-101',
            title: 'Sidney Jones',
            content: {
              gedcomx: {
                id: 'ark:/61903/4:1:TEST-101',
                persons: [
                  { id: 'TEST-201', display: { name: 'Morgan Jones' } },
                  { id: 'TEST-202', display: { name: 'Taylor Brooks' } },
                  {
                    id: 'TEST-101',
                    display: {
                      name: 'Sidney Jones',
                      lifespan: '1882-1954',
                      birthDate: '14 May 1882',
                      deathDate: '3 Nov 1954',
                    },
                  },
                  { id: 'TEST-301', display: { name: 'Alex Garcia' } },
                  { id: 'TEST-302', display: { name: 'Robin Patel' } },
                  { id: 'TEST-401', display: { name: 'Jordan Jones' } },
                  { id: 'TEST-999', display: { name: '<Unknown>' } },
                ],
                relationships: [
                  {
                    type: 'http://gedcomx.org/ParentChild',
                    person1: { resourceId: 'TEST-201' },
                    person2: { resourceId: 'TEST-101' },
                  },
                  {
                    type: 'http://gedcomx.org/ParentChild',
                    person1: {
                      resource: 'https://www.familysearch.org/platform/tree/persons/TEST-202?flag=fsh',
                    },
                    person2: { resource: '#TEST-101' },
                  },
                  {
                    // Duplicate parent link should deduplicate
                    type: 'http://gedcomx.org/ParentChild',
                    person1: { resource: '#TEST-201' },
                    person2: { resourceId: 'TEST-101' },
                  },
                  {
                    // Child of primary must NOT appear in parents
                    type: 'http://gedcomx.org/ParentChild',
                    person1: { resourceId: 'TEST-101' },
                    person2: { resourceId: 'TEST-401' },
                  },
                  {
                    // Unknown-name parent is ignored
                    type: 'http://gedcomx.org/ParentChild',
                    person1: { resourceId: 'TEST-999' },
                    person2: { resourceId: 'TEST-101' },
                  },
                  {
                    type: 'http://gedcomx.org/Couple',
                    person1: { resourceId: 'TEST-101' },
                    person2: { resourceId: 'TEST-301' },
                  },
                  {
                    type: 'http://gedcomx.org/Couple',
                    person1: { resource: '#TEST-302' },
                    person2: { resourceId: 'TEST-101' },
                  },
                  {
                    // Self-link is ignored
                    type: 'http://gedcomx.org/Couple',
                    person1: { resourceId: 'TEST-101' },
                    person2: { resourceId: 'TEST-101' },
                  },
                ],
              },
            },
          },
          {
            // No display.lifespan -> computed birthYear-deathYear; parents via childAndParentsRelationships
            id: 'TEST-102',
            title: 'Zhang Wei',
            content: {
              gedcomx: {
                persons: [
                  {
                    id: 'TEST-102',
                    principal: true,
                    display: { name: 'Zhang Wei', birthDate: '12 Jan 1890', deathDate: '8 Aug 1965' },
                  },
                  { id: 'TEST-211', display: { name: 'Zhang Lin' } },
                  { id: 'TEST-212', display: { name: 'Chen Mei' } },
                  { id: 'TEST-299', display: { name: 'Other Child' } },
                ],
                childAndParentsRelationships: [
                  {
                    child: { resourceId: 'TEST-102' },
                    father: { resourceId: 'TEST-211' },
                    mother: { resource: '#TEST-212' },
                  },
                  {
                    // Unrelated child row is skipped
                    child: { resourceId: 'TEST-299' },
                    parent1: { resourceId: 'TEST-102' },
                  },
                ],
              },
            },
          },
          {
            // Birth year only -> "1875-"
            id: 'TEST-103',
            title: 'Casey Park',
            content: {
              gedcomx: {
                persons: [{ id: 'TEST-103', display: { name: 'Casey Park', birthDate: 'about 1875' } }],
              },
            },
          },
          {
            // Death year only -> "-1920"
            id: 'TEST-104',
            title: 'Riley Quinn',
            content: {
              gedcomx: {
                persons: [{ id: 'TEST-104', display: { name: 'Riley Quinn', deathDate: '1920' } }],
              },
            },
          },
          {
            // No dates or relationships -> null / empty arrays
            id: 'TEST-105',
            title: 'Jamie Ortiz',
            content: {
              gedcomx: {
                persons: [{ display: { name: 'Jamie Ortiz' } }],
              },
            },
          },
        ],
      },
      { scope: 'tree', surname: 'Jones', limit: 10 },
      'production',
      'oauth'
    );

    expect(treeResult.hits[0]).toMatchObject({
      id: 'TEST-101',
      name: 'Sidney Jones',
      lifespan: '1882-1954',
      parents: ['Morgan Jones', 'Taylor Brooks'],
      spouses: ['Alex Garcia', 'Robin Patel'],
    });
    expect(treeResult.hits[1]).toMatchObject({
      id: 'TEST-102',
      lifespan: '1890-1965',
      parents: ['Zhang Lin', 'Chen Mei'],
      spouses: [],
    });
    expect(treeResult.hits[2]).toMatchObject({
      id: 'TEST-103',
      lifespan: '1875-',
      parents: [],
      spouses: [],
    });
    expect(treeResult.hits[3]).toMatchObject({
      id: 'TEST-104',
      lifespan: '-1920',
      parents: [],
      spouses: [],
    });
    expect(treeResult.hits[4]).toMatchObject({
      id: 'TEST-105',
      lifespan: null,
      parents: [],
      spouses: [],
    });

    // Records scope leaves lifespan null while populating parents/spouses from GEDCOM X relationships
    const recordsResult = normalizeSearchResponse(
      {
        results: 1,
        entries: [
          {
            id: 'ark:/61903/1:1:ABCD-1234',
            title: 'Sidney Jones, United States Census, 1920',
            content: {
              gedcomx: {
                persons: [
                  {
                    id: 'p_1',
                    principal: true,
                    display: { name: 'Sidney Jones', lifespan: '1882-1954', birthDate: '1882' },
                  },
                  { id: 'p_2', display: { name: 'Morgan Jones' } },
                ],
                relationships: [
                  {
                    type: 'http://gedcomx.org/ParentChild',
                    person1: { resourceId: 'p_2' },
                    person2: { resourceId: 'p_1' },
                  },
                ],
              },
            },
          },
        ],
      },
      { scope: 'records', surname: 'Jones', limit: 5 },
      'production',
      'oauth'
    );
    expect(recordsResult.hits[0]).toMatchObject({
      lifespan: null,
      parents: ['Morgan Jones'],
      spouses: [],
    });

    // Text-mode CLI output surfaces tree hit lifespan
    const tmpDir = makeTempDir('fs-tree-hits-');
    const textEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };
    saveSession(textEnv, {
      schema: 1,
      mode: 'oauth',
      env: 'production',
      client_id: 'synthetic-client',
      access_token: 'synthetic-token',
      token_type: 'Bearer',
      obtained_at: '2026-12-05T00:00:00.000Z',
    });
    const textCap = makeTestContext({
      env: textEnv,
      fetchHandler: () =>
        new Response(
          JSON.stringify({
            results: 1,
            entries: [
              {
                id: 'TEST-101',
                title: 'Sidney Jones',
                content: {
                  gedcomx: {
                    persons: [{ id: 'TEST-101', display: { name: 'Sidney Jones', lifespan: '1882-1954' } }],
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
    });
    const textRes = await runFamilySearchCommand(
      ['search', '--scope', 'tree', '--name', 'Sidney Jones', '--mode', 'oauth'],
      textCap.ctx
    );
    expect(textRes.exitCode).toBe(0);
    expect(textCap.stdout.join('\n')).toContain('1882-1954');
  });

  it('satisfies property-based invariants for relationship search params and tree hit lifespan/relatives extraction', () => {
    const tokenArb = fc.stringMatching(/^[A-Za-z]{2,12}$/);
    fc.assert(
      fc.property(
        tokenArb,
        tokenArb,
        tokenArb,
        tokenArb,
        tokenArb,
        tokenArb,
        fc.boolean(),
        (fg, fs, mg, ms, sg, ss, exact) => {
          const params = {
            scope: 'records' as const,
            fatherGiven: ` ${fg} `,
            fatherSurname: fs,
            motherGiven: mg,
            motherSurname: ms,
            spouseGiven: sg,
            spouseSurname: ss,
            exact,
            limit: 10,
          };
          const qs = buildSearchQueryParams(params);
          const web = new URL(buildSearchWebUrl('production', params));
          const gx = buildGedcomXSearchQuery(params);

          const pairs: readonly [string, string][] = [
            ['q.fatherGivenName', fg],
            ['q.fatherSurname', fs],
            ['q.motherGivenName', mg],
            ['q.motherSurname', ms],
            ['q.spouseGivenName', sg],
            ['q.spouseSurname', ss],
          ];
          for (const [key, expected] of pairs) {
            expect(qs.get(key)).toBe(expected);
            expect(web.searchParams.get(key)).toBe(expected);
            expect(qs.get(`${key}.exact`)).toBe(exact ? 'on' : null);
            expect(web.searchParams.get(`${key}.exact`)).toBe(exact ? 'on' : null);
            expect(gx).toContain(`${key.slice(2)}:"${expected}"`);
          }
        }
      ),
      { numRuns: 50 }
    );

    const yearArb = fc.integer({ min: 1700, max: 2020 }).map(String);
    fc.assert(
      fc.property(
        fc.uniqueArray(tokenArb, { minLength: 0, maxLength: 3 }),
        fc.uniqueArray(tokenArb, { minLength: 0, maxLength: 3 }),
        yearArb,
        yearArb,
        (parentTokens, spouseTokens, birthYear, deathYear) => {
          const persons: Record<string, unknown>[] = [
            {
              id: 'TEST-001',
              display: {
                name: 'Primary Person',
                birthDate: `10 Mar ${birthYear}`,
                deathDate: `20 Oct ${deathYear}`,
              },
            },
          ];
          const relationships: Record<string, unknown>[] = [];
          parentTokens.forEach((tok, idx) => {
            const pid = `TEST-P0${idx}`;
            persons.push({ id: pid, display: { name: `Parent ${tok}` } });
            relationships.push({
              type: 'http://gedcomx.org/ParentChild',
              person1: { resourceId: pid },
              person2: { resourceId: 'TEST-001' },
            });
          });
          spouseTokens.forEach((tok, idx) => {
            const pid = `TEST-S0${idx}`;
            persons.push({ id: pid, display: { name: `Spouse ${tok}` } });
            relationships.push({
              type: 'http://gedcomx.org/Couple',
              person1: { resourceId: 'TEST-001' },
              person2: { resourceId: pid },
            });
          });
          const res = normalizeSearchResponse(
            {
              results: 1,
              entries: [
                { id: 'TEST-001', title: 'Primary Person', content: { gedcomx: { persons, relationships } } },
              ],
            },
            { scope: 'tree', name: 'Primary Person', limit: 5 },
            'production',
            'oauth'
          );
          const hit = res.hits[0]!;
          expect(hit.lifespan).toBe(`${birthYear}-${deathYear}`);
          expect(hit.parents).toEqual(parentTokens.map((t) => `Parent ${t}`));
          expect(hit.spouses).toEqual(spouseTokens.map((t) => `Spouse ${t}`));
          expect(hit.parents).not.toContain('Primary Person');
          expect(hit.spouses).not.toContain('Primary Person');
        }
      ),
      { numRuns: 50 }
    );
  });

  it('sandboxes test contexts away from the real user config directory', () => {
    const bareCap = makeTestContext({});
    const tokenOnlyCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-token' },
    });
    const realConfigDir = path.join(os.homedir(), '.config', 'kinloom', 'familysearch');

    for (const cap of [bareCap, tokenOnlyCap]) {
      const resolvedDir = resolveConfigDir(cap.ctx.env);
      expect(resolvedDir).not.toBe(realConfigDir);
      expect(resolvedDir.startsWith(os.tmpdir())).toBe(true);
      expect(cap.ctx.env['HOME']?.startsWith(os.tmpdir())).toBe(true);
      expect(cap.ctx.env['XDG_CONFIG_HOME']?.startsWith(os.tmpdir())).toBe(true);
      expect(cap.ctx.env['APPDATA']?.startsWith(os.tmpdir())).toBe(true);
    }

    const savedPath = saveSession(bareCap.ctx.env, {
      schema: 1,
      mode: 'oauth',
      env: 'production',
      client_id: 'synthetic-client',
      access_token: 'synthetic-token',
      token_type: 'Bearer',
      obtained_at: '2026-12-05T00:00:00.000Z',
    });
    expect(savedPath.startsWith(os.tmpdir())).toBe(true);
    expect(savedPath).not.toBe(path.join(realConfigDir, 'session.json'));
  });

  it('defaults familysearch sources --limit to 100 and exposes truncated on sources and memories', async () => {
    const makeSourceDescriptions = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `SD-${idx + 1}`,
        about: `https://www.familysearch.org/ark:/61903/1:1:SYN-${String(idx + 1).padStart(4, '0')}`,
        titles: [{ value: `Synthetic Source ${idx + 1}` }],
        citations: [{ value: `Synthetic citation ${idx + 1}.` }],
      }));

    // Domain normalizer boundary checks: 0 items, exact limit, limit + 1, and service fallbacks.
    const emptySources = normalizeSourcesResponse(
      { sourceDescriptions: [] },
      'KWC1-234',
      100,
      'production',
      'oauth'
    );
    expect(emptySources).toMatchObject({ total: 0, truncated: false });
    expect(emptySources.sources).toHaveLength(0);

    const exactSources = normalizeSourcesResponse(
      { sourceDescriptions: makeSourceDescriptions(100) },
      'KWC1-234',
      100,
      'production',
      'oauth'
    );
    expect(exactSources).toMatchObject({ total: 100, truncated: false });
    expect(exactSources.sources).toHaveLength(100);

    const truncatedSources = normalizeSourcesResponse(
      { sourceDescriptions: makeSourceDescriptions(101) },
      'KWC1-234',
      100,
      'production',
      'oauth'
    );
    expect(truncatedSources).toMatchObject({ total: 101, truncated: true });
    expect(truncatedSources.sources).toHaveLength(100);

    const serviceTruncatedSources = normalizeServiceSourcesResponse(
      {
        sources: Array.from({ length: 4 }, (_, idx) => ({
          id: `SVC-${idx + 1}`,
          title: `Service Source ${idx + 1}`,
        })),
      },
      'KWC1-234',
      3,
      'production',
      'browser'
    );
    expect(serviceTruncatedSources).toMatchObject({ total: 4, truncated: true });
    expect(serviceTruncatedSources.sources).toHaveLength(3);

    const serviceExactSources = normalizeServiceSourcesResponse(
      {
        sources: Array.from({ length: 3 }, (_, idx) => ({
          id: `SVC-${idx + 1}`,
          title: `Service Source ${idx + 1}`,
        })),
      },
      'KWC1-234',
      3,
      'production',
      'browser'
    );
    expect(serviceExactSources).toMatchObject({ total: 3, truncated: false });

    // Memories normalizers compute truncated after filter_type filtering.
    const memDescs = [
      { id: '101', mediaType: 'image/jpeg', titles: [{ value: 'Photo 1' }] },
      { id: '102', mediaType: 'image/jpeg', titles: [{ value: 'Photo 2' }] },
      { id: '103', mediaType: 'image/jpeg', titles: [{ value: 'Photo 3' }] },
      { id: '104', resourceType: 'http://gedcomx.org/Story', titles: [{ value: 'Story 1' }] },
    ];
    expect(
      normalizeMemoriesResponse(
        { sourceDescriptions: memDescs },
        'KWC1-234',
        'photo',
        2,
        'production',
        'oauth'
      )
    ).toMatchObject({ total: 3, truncated: true });
    expect(
      normalizeMemoriesResponse(
        { sourceDescriptions: memDescs },
        'KWC1-234',
        'photo',
        3,
        'production',
        'oauth'
      )
    ).toMatchObject({ total: 3, truncated: false });
    expect(
      normalizeMemoriesResponse(
        { sourceDescriptions: memDescs },
        'KWC1-234',
        'story',
        2,
        'production',
        'oauth'
      )
    ).toMatchObject({ total: 1, truncated: false });
    expect(
      normalizeServiceMemoriesResponse(
        {
          memories: [
            { id: '201', category: 'IMAGE', title: 'Service Photo 1' },
            { id: '202', category: 'IMAGE', title: 'Service Photo 2' },
          ],
        },
        'KWC1-234',
        'photo',
        1,
        'production',
        'browser'
      )
    ).toMatchObject({ total: 2, truncated: true });
    expect(
      normalizeServiceMemoriesResponse(
        {
          memories: [{ id: '201', category: 'IMAGE', title: 'Service Photo 1' }],
        },
        'KWC1-234',
        'photo',
        1,
        'production',
        'browser'
      )
    ).toMatchObject({ total: 1, truncated: false });

    // End-to-end CLI single and batch tests with default --limit 100 and explicit override.
    const tmpDir = makeTempDir('kinloom-fs-sources-limit100-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-sources-token',
    };
    const fetchHandler = (url: string): Response => {
      if (url.includes('/platform/tree/persons/KWC1-234/sources')) {
        return new Response(JSON.stringify({ sourceDescriptions: makeSourceDescriptions(58) }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/platform/tree/persons/M2AB-345/sources')) {
        return new Response(JSON.stringify({ sourceDescriptions: makeSourceDescriptions(105) }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/platform/tree/persons/KWC1-234/memories')) {
        return new Response(JSON.stringify({ sourceDescriptions: memDescs }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    // 58 sources returns all 58 with default --limit 100 (eliminating unnecessary second calls).
    const cap58 = makeTestContext({ env, fetchHandler });
    expect((await runFamilySearchCommand(['sources', 'KWC1-234', '--json'], cap58.ctx)).exitCode).toBe(0);
    const json58 = JSON.parse(cap58.stdout.join('\n')) as {
      total: number;
      truncated: boolean;
      sources: unknown[];
    };
    expect(json58.total).toBe(58);
    expect(json58.sources).toHaveLength(58);
    expect(json58.truncated).toBe(false);

    // 105 sources returns 100 with truncated: true by default, and all 105 with --limit 120.
    const cap105 = makeTestContext({ env, fetchHandler });
    expect((await runFamilySearchCommand(['sources', 'M2AB-345', '--json'], cap105.ctx)).exitCode).toBe(0);
    const json105 = JSON.parse(cap105.stdout.join('\n')) as {
      total: number;
      truncated: boolean;
      sources: unknown[];
    };
    expect(json105.total).toBe(105);
    expect(json105.sources).toHaveLength(100);
    expect(json105.truncated).toBe(true);

    const capOverride = makeTestContext({ env, fetchHandler });
    expect(
      (await runFamilySearchCommand(['sources', 'M2AB-345', '--limit', '120', '--json'], capOverride.ctx))
        .exitCode
    ).toBe(0);
    const jsonOverride = JSON.parse(capOverride.stdout.join('\n')) as {
      total: number;
      truncated: boolean;
      sources: unknown[];
    };
    expect(jsonOverride.total).toBe(105);
    expect(jsonOverride.sources).toHaveLength(105);
    expect(jsonOverride.truncated).toBe(false);

    // Batch mode uses default limit 100 and marks truncated per PID.
    const batchCap = makeTestContext({ env, fetchHandler });
    expect(
      (await runFamilySearchCommand(['sources', 'KWC1-234', 'M2AB-345', '--json'], batchCap.ctx)).exitCode
    ).toBe(0);
    const batchJson = JSON.parse(batchCap.stdout.join('\n')) as {
      results: Array<{
        pid: string;
        ok: boolean;
        result: { total: number; truncated: boolean; sources: unknown[] };
      }>;
    };
    expect(batchJson.results[0]?.result).toMatchObject({ total: 58, truncated: false });
    expect(batchJson.results[0]?.result.sources).toHaveLength(58);
    expect(batchJson.results[1]?.result).toMatchObject({ total: 105, truncated: true });
    expect(batchJson.results[1]?.result.sources).toHaveLength(100);

    // Plain-text output indicates truncation on both sources and memories.
    const srcTextCap = makeTestContext({ env, fetchHandler });
    expect((await runFamilySearchCommand(['sources', 'M2AB-345'], srcTextCap.ctx)).exitCode).toBe(0);
    expect(srcTextCap.stdout.join('\n')).toContain('showing 100; truncated, pass a higher --limit');

    const memTextCap = makeTestContext({ env, fetchHandler });
    expect(
      (await runFamilySearchCommand(['memories', 'KWC1-234', '--limit', '2'], memTextCap.ctx)).exitCode
    ).toBe(0);
    expect(memTextCap.stdout.join('\n')).toContain('showing=2, truncated');

    // Help and guide reflect default 100 and truncated field.
    const srcHelpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['sources', '--help'], srcHelpCap.ctx)).exitCode).toBe(0);
    const srcHelp = srcHelpCap.stdout.join('\n');
    expect(srcHelp).toContain('default: 100');
    expect(srcHelp).toContain('truncated');

    const memHelpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['memories', '--help'], memHelpCap.ctx)).exitCode).toBe(0);
    expect(memHelpCap.stdout.join('\n')).toContain('truncated');

    expect(FAMILYSEARCH_GUIDE.body).toContain('default `--limit 100`');
    expect(FAMILYSEARCH_GUIDE.body).toContain('truncated');
  });

  it('exposes pid and living on search --scope tree hits and keeps them null on --scope records', async () => {
    const treeResult = normalizeSearchResponse(
      {
        results: 5,
        entries: [
          {
            // Deceased person with open-ended lifespan "1882-" -> living: false avoids extra person call.
            id: 'TEST-101',
            title: 'Sidney Jones',
            content: {
              gedcomx: {
                persons: [
                  {
                    id: 'TEST-101',
                    living: false,
                    display: { name: 'Sidney Jones', lifespan: '1882-' },
                  },
                ],
              },
            },
          },
          {
            // Matched primary is NOT persons[0]; living reads from matched primary, not parent at index 0.
            id: 'test-102',
            title: 'Alex Garcia',
            content: {
              gedcomx: {
                persons: [
                  { id: 'TEST-201', living: false, display: { name: 'Morgan Garcia' } },
                  { id: 'TEST-102', living: true, display: { name: 'Alex Garcia', lifespan: 'Living' } },
                ],
              },
            },
          },
          {
            // Missing living field -> null (never coerced to false); PID extracted from links.person.href.
            id: 'urn:fs:hit-3',
            title: 'Zhang Wei',
            links: {
              person: { href: 'https://www.familysearch.org/platform/tree/persons/TEST-103' },
            },
            content: {
              gedcomx: {
                persons: [{ display: { name: 'Zhang Wei', birthDate: '1890' } }],
              },
            },
          },
          {
            // Non-boolean living value -> null; non-PID id with no PID elsewhere -> pid: null, id preserved.
            id: 'opaque-hit-4',
            title: 'Casey Park',
            content: {
              gedcomx: {
                persons: [{ living: 'false', display: { name: 'Casey Park' } }],
              },
            },
          },
        ],
      },
      { scope: 'tree', surname: 'Jones', limit: 10 },
      'production',
      'oauth'
    );

    expect(treeResult.hits[0]).toMatchObject({
      id: 'TEST-101',
      pid: 'TEST-101',
      living: false,
      lifespan: '1882-',
    });
    expect(treeResult.hits[1]).toMatchObject({
      id: 'test-102',
      pid: 'TEST-102',
      living: true,
    });
    expect(treeResult.hits[2]).toMatchObject({
      id: 'urn:fs:hit-3',
      pid: 'TEST-103',
      living: null,
    });
    expect(treeResult.hits[3]).toMatchObject({
      id: 'opaque-hit-4',
      pid: null,
      living: null,
    });

    // Records scope always sets pid: null and living: null while preserving id.
    const recordsResult = normalizeSearchResponse(
      {
        results: 1,
        entries: [
          {
            id: 'ark:/61903/1:1:ABCD-1234',
            title: 'Sidney Jones, 1900 Census',
            content: {
              gedcomx: {
                persons: [
                  {
                    id: 'TEST-101',
                    principal: true,
                    living: false,
                    display: { name: 'Sidney Jones', birthDate: '1882' },
                  },
                ],
              },
            },
          },
        ],
      },
      { scope: 'records', surname: 'Jones', limit: 5 },
      'production',
      'oauth'
    );
    expect(recordsResult.hits[0]).toMatchObject({
      id: 'ark:/61903/1:1:ABCD-1234',
      pid: null,
      living: null,
    });

    // End-to-end CLI JSON and text output surface pid, living, and [LIVING] tag.
    const tmpDir = makeTempDir('kinloom-fs-tree-pid-living-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-tree-search-token',
    };
    const fetchHandler = () =>
      new Response(
        JSON.stringify({
          results: 2,
          entries: [
            {
              id: 'TEST-101',
              title: 'Sidney Jones',
              content: {
                gedcomx: {
                  persons: [
                    { id: 'TEST-101', living: false, display: { name: 'Sidney Jones', lifespan: '1882-' } },
                  ],
                },
              },
            },
            {
              id: 'TEST-102',
              title: 'Alex Garcia',
              content: {
                gedcomx: {
                  persons: [
                    { id: 'TEST-102', living: true, display: { name: 'Alex Garcia', lifespan: 'Living' } },
                  ],
                },
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    const jsonCap = makeTestContext({ env, fetchHandler });
    expect(
      (
        await runFamilySearchCommand(
          ['search', '--scope', 'tree', '--surname', 'Jones', '--json'],
          jsonCap.ctx
        )
      ).exitCode
    ).toBe(0);
    const parsedJson = JSON.parse(jsonCap.stdout.join('\n')) as {
      hits: Array<{ id: string; pid: string | null; living: boolean | null }>;
    };
    expect(parsedJson.hits).toEqual([
      expect.objectContaining({ id: 'TEST-101', pid: 'TEST-101', living: false }),
      expect.objectContaining({ id: 'TEST-102', pid: 'TEST-102', living: true }),
    ]);

    const textCap = makeTestContext({ env, fetchHandler });
    expect(
      (await runFamilySearchCommand(['search', '--scope', 'tree', '--surname', 'Jones'], textCap.ctx))
        .exitCode
    ).toBe(0);
    const textOut = textCap.stdout.join('\n');
    expect(textOut).toContain('Sidney Jones | 1882-');
    expect(textOut).toContain('Alex Garcia | Living | [LIVING]');
    expect(FAMILYSEARCH_GUIDE.body).toContain('`pid`');
    expect(FAMILYSEARCH_GUIDE.body).toContain('`living`');
  });
});

describe('Between-Wave Pass #10: records relatives, strict --exact, 3:1 image downloads, and sources dedupe/titles', () => {
  it('populates parents and spouses on --scope records hits from GEDCOM X relationships without leaking non-relatives', () => {
    const res = normalizeSearchResponse(
      {
        results: 2,
        entries: [
          {
            id: 'ABCD-1001',
            content: {
              gedcomx: {
                persons: [
                  {
                    id: 'p_10',
                    principal: true,
                    display: { name: 'Morgan Jones', birthDate: '1845' },
                    identifiers: {
                      'http://gedcomx.org/Persistent': [
                        'https://www.familysearch.org/ark:/61903/1:1:ABCD-1000',
                      ],
                    },
                  },
                  {
                    id: 'p_11',
                    principal: true,
                    display: { name: 'Taylor Brooks', birthDate: '1848' },
                    identifiers: {
                      'http://gedcomx.org/Persistent': [
                        'https://www.familysearch.org/ark:/61903/1:1:ABCD-1002',
                      ],
                    },
                  },
                  {
                    id: 'p_12',
                    principal: true,
                    display: { name: 'Sidney Jones', birthDate: '1872' },
                    identifiers: {
                      'http://gedcomx.org/Persistent': [
                        'https://www.familysearch.org/ark:/61903/1:1:ABCD-1001',
                      ],
                    },
                  },
                  {
                    id: 'p_13',
                    principal: false,
                    display: { name: 'Alex Garcia', birthDate: '1874' },
                    identifiers: {
                      'http://gedcomx.org/Persistent': [
                        'https://www.familysearch.org/ark:/61903/1:1:ABCD-1003',
                      ],
                    },
                  },
                  {
                    id: 'p_14',
                    principal: false,
                    display: { name: 'Robin Jones', birthDate: '1896' },
                  },
                ],
                relationships: [
                  {
                    type: 'http://gedcomx.org/ParentChild',
                    person1: { resource: '#p_10', resourceId: 'p_10' },
                    person2: { resource: '#p_12', resourceId: 'p_12' },
                  },
                  {
                    type: 'http://gedcomx.org/ParentChild',
                    person1: {
                      resource: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1002',
                    },
                    person2: { resourceId: 'p_12' },
                  },
                  {
                    type: 'http://gedcomx.org/Couple',
                    person1: { resourceId: 'p_10' },
                    person2: { resourceId: 'p_11' },
                  },
                  {
                    type: 'http://gedcomx.org/Couple',
                    person1: { resourceId: 'p_12' },
                    person2: { resourceId: 'p_13' },
                  },
                  {
                    type: 'http://gedcomx.org/ParentChild',
                    person1: { resourceId: 'p_12' },
                    person2: { resourceId: 'p_14' },
                  },
                ],
              },
            },
          },
          {
            id: 'ABCD-2001',
            content: {
              gedcomx: {
                persons: [
                  {
                    id: 'p_20',
                    principal: true,
                    display: { name: 'Zhang Wei', birthDate: '1855' },
                    identifiers: {
                      'http://gedcomx.org/Persistent': [
                        'https://www.familysearch.org/ark:/61903/1:1:ABCD-2001',
                      ],
                    },
                  },
                  { id: 'p_21', principal: true, display: { name: 'Alden Mercer' } },
                ],
              },
            },
          },
        ],
      },
      { scope: 'records', surname: 'Jones', limit: 10 },
      'production',
      'browser'
    );

    expect(res.hits[0]).toMatchObject({
      ark: 'ark:/61903/1:1:ABCD-1001',
      name: 'Sidney Jones',
      parents: ['Morgan Jones', 'Taylor Brooks'],
      spouses: ['Alex Garcia'],
      lifespan: null,
      pid: null,
      living: null,
    });
    expect(res.hits[1]).toMatchObject({
      ark: 'ark:/61903/1:1:ABCD-2001',
      name: 'Zhang Wei',
      parents: [],
      spouses: [],
    });
  });

  it('sends m.queryRequireDefault=on alongside .exact=on when --exact is set on records and tree search', () => {
    const exactParams = {
      scope: 'records' as const,
      given: 'Sidney',
      surname: 'Jones',
      eventYear: '1874',
      collection: '1417683',
      exact: true,
      limit: 10,
    };
    const exactQs = buildSearchQueryParams(exactParams);
    expect(exactQs.get('q.givenName')).toBe('Sidney');
    expect(exactQs.get('q.givenName.exact')).toBe('on');
    expect(exactQs.get('q.surname')).toBe('Jones');
    expect(exactQs.get('q.surname.exact')).toBe('on');
    expect(exactQs.get('q.anyDate.from')).toBe('1874');
    expect(exactQs.get('q.anyDate.to')).toBe('1874');
    expect(exactQs.get('q.anyDate.exact')).toBe('on');
    expect(exactQs.get('m.queryRequireDefault')).toBe('on');

    const exactWebUrl = new URL(buildSearchWebUrl('production', exactParams));
    expect(exactWebUrl.searchParams.get('m.queryRequireDefault')).toBe('on');
    expect(exactWebUrl.searchParams.get('q.givenName.exact')).toBe('on');
    expect(exactWebUrl.searchParams.get('q.anyDate.exact')).toBe('on');

    const nonExactQs = buildSearchQueryParams({ ...exactParams, exact: false });
    expect(nonExactQs.get('m.queryRequireDefault')).toBeNull();
    expect(nonExactQs.get('q.givenName.exact')).toBeNull();
    const nonExactWebUrl = new URL(buildSearchWebUrl('production', { ...exactParams, exact: false }));
    expect(nonExactWebUrl.searchParams.get('m.queryRequireDefault')).toBeNull();
  });

  it('downloads viewable 3:1 historical record images in browser and OAuth modes and returns structured errors for restricted or unavailable scans', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pass10-31-');
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

    // Pure metadata resolver covers available (GEDCOM X + DAS JSON), restricted, and unavailable cases
    expect(
      resolveRecordImageDownload(
        {
          links: {
            'image-stream-image-dist': {
              href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1951-25163-2938-98/dist.jpg',
            },
          },
          sourceDescriptions: [
            {
              rights: [
                'http://familysearch.org/accessControl?restricted=false&allowDownload=true&allowPrint=true&authorized=true',
              ],
            },
          ],
        },
        'ark:/61903/3:1:TEST-0001'
      )
    ).toEqual({
      status: 'available',
      apid: 'TH-1951-25163-2938-98',
      distUrl:
        'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1951-25163-2938-98/dist.jpg',
    });

    expect(
      resolveRecordImageDownload(
        {
          apid: 'TH-100-200',
          link: [
            {
              rel: 'stream-image-dist',
              href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-100-200/dist.jpg',
            },
          ],
        },
        'ark:/61903/3:1:TEST-0002'
      )
    ).toEqual({
      status: 'available',
      apid: 'TH-100-200',
      distUrl: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-100-200/dist.jpg',
    });

    expect(
      resolveRecordImageDownload(
        {
          sourceDescriptions: [
            {
              rights: [
                'http://familysearch.org/accessControl?restricted=true&allowDownload=false&authorized=false',
              ],
            },
          ],
          links: {
            'image-stream-image-dist': {
              href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1/dist.jpg',
            },
          },
        },
        'ark:/61903/3:1:TEST-0003'
      ).status
    ).toBe('restricted');

    expect(
      resolveRecordImageDownload(
        {
          sourceDescriptions: [
            {
              rights: [
                'http://familysearch.org/accessControl?restricted=false&allowDownload=false&authorized=true',
              ],
            },
          ],
        },
        'ark:/61903/3:1:TEST-0004'
      ).status
    ).toBe('restricted');

    expect(
      resolveRecordImageDownload(
        {
          sourceDescriptions: [{ rights: ['http://familysearch.org/accessControl?restricted=true'] }],
        },
        'ark:/61903/3:1:TEST-0005'
      ).status
    ).toBe('restricted');

    expect(resolveRecordImageDownload({ links: {} }, 'ark:/61903/3:1:TEST-0006').status).toBe('unavailable');
    expect(resolveRecordImageDownload(null, 'ark:/61903/3:1:TEST-0007').status).toBe('unavailable');

    expect(
      buildRecordImageDirectDownloadUrl(
        'https://www.familysearch.org',
        'TH-1951-25163-2938-98',
        '3:1:TEST-0001'
      )
    ).toBe('https://www.familysearch.org/das/v2/TH-1951-25163-2938-98/dist.jpg?redirect=false');
    expect(buildRecordImageDirectDownloadUrl('https://www.familysearch.org', null, '3:1:TEST-0001')).toBe(
      'https://www.familysearch.org/das/v2/3%3A1%3ATEST-0001/dist.jpg?redirect=false'
    );

    // 1. Browser transport happy path via full URL
    const fetchedBrowserUrls: string[] = [];
    const browserHandler = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return { url: 'https://www.familysearch.org/en/', html: '<html><body>Signed in</body></html>' };
        },
        async fetchInContext(url) {
          fetchedBrowserUrls.push(url);
          if (url.endsWith('/ark:/61903/3:1:SCAN-0001')) {
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  sourceDescriptions: [
                    {
                      rights: [
                        'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
                      ],
                    },
                  ],
                  links: {
                    'image-stream-image-dist': {
                      href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-SCAN-1/dist.jpg',
                    },
                  },
                })
              ).toString('base64'),
            };
          }
          if (url === 'https://www.familysearch.org/das/v2/TH-SCAN-1/dist.jpg?redirect=false') {
            return {
              status: 200,
              url,
              contentType: 'image/jpeg',
              bodyBase64: fakeJpeg.toString('base64'),
            };
          }
          if (url.endsWith('/ark:/61903/3:1:LOCK-403')) {
            return {
              status: 403,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(JSON.stringify({ error: 'Forbidden' })).toString('base64'),
            };
          }
          if (url.endsWith('/ark:/61903/3:1:LOCK-RIGHTS')) {
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  sourceDescriptions: [
                    {
                      rights: [
                        'http://familysearch.org/accessControl?restricted=true&allowDownload=false&authorized=false',
                      ],
                    },
                  ],
                })
              ).toString('base64'),
            };
          }
          if (url.endsWith('/ark:/61903/3:1:LOCK-BIN')) {
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  links: {
                    'image-stream-image-dist': {
                      href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-LOCK-BIN/dist.jpg',
                    },
                  },
                })
              ).toString('base64'),
            };
          }
          if (url === 'https://www.familysearch.org/das/v2/TH-LOCK-BIN/dist.jpg?redirect=false') {
            return {
              status: 403,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(JSON.stringify({ error: 'Forbidden' })).toString('base64'),
            };
          }
          if (url.endsWith('/ark:/61903/3:1:NO-STREAM')) {
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(JSON.stringify({ links: {} })).toString('base64'),
            };
          }
          return { status: 404, url, contentType: 'text/plain', bodyBase64: '' };
        },
        async close() {},
      }),
    });

    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    };
    const scanOut = path.join(tmpDir, 'census-scan.jpg');
    const okCap = makeTestContext({ env: browserEnv });
    const okRes = await browserHandler(
      [
        'download',
        'https://www.familysearch.org/ark:/61903/3:1:SCAN-0001?cc=1417683',
        '--out',
        scanOut,
        '--json',
      ],
      okCap.ctx
    );
    expect(okRes.exitCode, okCap.stderr.join('\n')).toBe(0);
    expect(fs.readFileSync(scanOut)).toEqual(fakeJpeg);
    expect(JSON.parse(okCap.stdout.join('\n'))).toEqual({
      ok: true,
      source_url: 'https://www.familysearch.org/das/v2/TH-SCAN-1/dist.jpg?redirect=false',
      path: scanOut,
      output_path: scanOut,
      bytes: fakeJpeg.length,
      sha256: crypto.createHash('sha256').update(fakeJpeg).digest('hex'),
      content_type: 'image/jpeg',
      extension_mismatch: false,
      suggested_extension: null,
      ark: 'ark:/61903/3:1:SCAN-0001',
      dgs_number: null,
      image_number: null,
      viewer_url: 'https://www.familysearch.org/ark:/61903/3:1:SCAN-0001',
      transport: 'browser',
    });
    expect(fetchedBrowserUrls).toEqual([
      'https://www.familysearch.org/ark:/61903/3:1:SCAN-0001',
      'https://www.familysearch.org/das/v2/TH-SCAN-1/parents',
      'https://www.familysearch.org/das/v2/TH-SCAN-1/dist.jpg?redirect=false',
    ]);

    // 2. Partner-restricted and unavailable cases fail cleanly without writing output file
    for (const [ark, expectedCode] of [
      ['ark:/61903/3:1:LOCK-403', 'IMAGE_RESTRICTED'],
      ['ark:/61903/3:1:LOCK-RIGHTS', 'IMAGE_RESTRICTED'],
      ['ark:/61903/3:1:LOCK-BIN', 'IMAGE_RESTRICTED'],
      ['ark:/61903/3:1:NO-STREAM', 'IMAGE_UNAVAILABLE'],
      ['ark:/61903/3:1:MISSING-404', 'NOT_FOUND'],
    ] as const) {
      const blockedOut = path.join(tmpDir, `${ark.slice(-6)}.jpg`);
      const blockedCap = makeTestContext({ env: browserEnv });
      const blockedRes = await browserHandler(
        ['download', ark, '--out', blockedOut, '--json'],
        blockedCap.ctx
      );
      expect(blockedRes.exitCode).toBe(1);
      expect(fs.existsSync(blockedOut)).toBe(false);
      expect(JSON.parse(blockedCap.stdout.join('\n'))).toMatchObject({
        ok: false,
        error_code: expectedCode,
        requires_interactive_human: false,
      });
    }

    // 3. OAuth transport downloads 3:1 image and handles HTTP 403 as IMAGE_RESTRICTED
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-oauth-tok',
    };
    const oauthOut = path.join(tmpDir, 'oauth-scan.jpg');
    const oauthCap = makeTestContext({
      env: oauthEnv,
      fetchHandler: (url) => {
        if (url === 'https://api.familysearch.org/ark:/61903/3:1:OAUTH-0001') {
          return new Response(
            JSON.stringify({
              sourceDescriptions: [
                {
                  rights: [
                    'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
                  ],
                },
              ],
              links: {
                'image-stream-image-dist': {
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-OAUTH-1/dist.jpg',
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
          );
        }
        if (
          url ===
          'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-OAUTH-1/dist.jpg'
        ) {
          return new Response(fakeJpeg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        if (url === 'https://api.familysearch.org/ark:/61903/3:1:OAUTH-403') {
          return new Response(JSON.stringify({ error: 'Forbidden' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('not found', { status: 404 });
      },
    });
    const oauthOk = await runFamilySearchCommand(
      ['download', 'ark:/61903/3:1:OAUTH-0001', '--out', oauthOut, '--json'],
      oauthCap.ctx
    );
    expect(oauthOk.exitCode).toBe(0);
    expect(JSON.parse(oauthCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      output_path: oauthOut,
      bytes: fakeJpeg.length,
      content_type: 'image/jpeg',
      ark: 'ark:/61903/3:1:OAUTH-0001',
      transport: 'oauth',
    });

    const oauthRestrictedCap = makeTestContext({
      env: oauthEnv,
      fetchHandler: () =>
        new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const oauthRestricted = await runFamilySearchCommand(
      ['download', 'ark:/61903/3:1:OAUTH-403', '--out', path.join(tmpDir, 'nope.jpg'), '--json'],
      oauthRestrictedCap.ctx
    );
    expect(oauthRestricted.exitCode).toBe(1);
    expect(JSON.parse(oauthRestrictedCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'IMAGE_RESTRICTED',
      requires_interactive_human: false,
    });

    // 4. Download --help documents 3:1 historical record scan support
    const helpCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    const helpRes = await runFamilySearchCommand(['download', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('ark:/61903/3:1:*');
    expect(helpCap.stdout.join('\n')).toContain('IMAGE_RESTRICTED');
  });

  it('deduplicates identical source attachments and replaces <Unknown> or empty titles cleanly in GEDCOM X and service responses', () => {
    const gedcomxSources = normalizeSourcesResponse(
      {
        sourceDescriptions: [
          {
            id: 'SD-1',
            about: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
            titles: [{ value: '<Unknown>' }],
            citations: [
              {
                value:
                  '"United States, Census, 1880", FamilySearch (https://www.familysearch.org/ark:/61903/1:1:ABCD-1234 : Tue Oct 07 2025), Entry for Sidney Jones and Alex Garcia, 1880.',
              },
            ],
            notes: [{ text: 'First attachment note' }],
          },
          {
            // Exact duplicate ARK + resolved title + citation (different SD id, extra note)
            id: 'SD-2',
            about: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234?cc=1417683',
            titles: [{ value: '<Unknown>' }],
            citations: [
              {
                value:
                  '"United States, Census, 1880", FamilySearch (https://www.familysearch.org/ark:/61903/1:1:ABCD-1234 : Tue Oct 07 2025), Entry for Sidney Jones and Alex Garcia, 1880.',
              },
            ],
            notes: [{ text: 'First attachment note' }, { text: 'Second unique note' }],
          },
          {
            // Same ARK + title but distinct citation must be preserved
            id: 'SD-3',
            about: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
            titles: [{ value: 'United States, Census, 1880 (Entry for Sidney Jones and Alex Garcia, 1880)' }],
            citations: [{ value: 'Alternate transcribed census extract for Sidney Jones, 1880.' }],
          },
          {
            // Missing title & citation, ARK fallback
            id: 'SD-4',
            about: 'https://www.familysearch.org/ark:/61903/1:1:EFGH-5678',
            titles: [{ value: '<Unknown>' }],
          },
          {
            // <Unknown>, prefix stripped cleanly
            id: 'SD-5',
            about: 'https://www.familysearch.org/ark:/61903/1:1:IJKL-9012',
            titles: [{ value: '<Unknown>, United States, Census, 1950' }],
          },
          {
            // Truly empty unlocated source still falls back to (untitled source)
            id: 'SD-6',
            notes: [{ text: 'Oral family note' }],
          },
        ],
      },
      'TEST-101',
      50,
      'production',
      'browser'
    );

    expect(gedcomxSources.total).toBe(5);
    expect(gedcomxSources.sources.map((s) => s.title)).toEqual([
      'United States, Census, 1880 (Entry for Sidney Jones and Alex Garcia, 1880)',
      'United States, Census, 1880 (Entry for Sidney Jones and Alex Garcia, 1880)',
      'FamilySearch Record (ark:/61903/1:1:EFGH-5678)',
      'United States, Census, 1950',
      '(untitled source)',
    ]);
    expect(gedcomxSources.sources[0]?.notes).toEqual(['First attachment note', 'Second unique note']);

    // Service sources response also deduplicates and resolves <Unknown> titles
    const serviceSources = normalizeServiceSourcesResponse(
      {
        sources: [
          {
            id: 'svc-1',
            title: '<Unknown>',
            url: 'https://www.familysearch.org/ark:/61903/3:1:IMG-9999',
          },
          {
            id: 'svc-2',
            title: '<Unknown>',
            url: 'https://www.familysearch.org/ark:/61903/3:1:IMG-9999/',
          },
          {
            id: 'svc-3',
            title: 'Unknown',
            url: 'https://www.familysearch.org/memories/memory/778899',
          },
        ],
      },
      'TEST-101',
      50,
      'production',
      'browser'
    );
    expect(serviceSources.total).toBe(2);
    expect(serviceSources.sources.map((s) => s.title)).toEqual([
      'FamilySearch Image (ark:/61903/3:1:IMG-9999)',
      'FamilySearch Memory (778899)',
    ]);
  });

  it('covers 3:1 download error branches (challenge, login redirect, 500, invalid JSON, OAuth restricted/unavailable) and source fallback title/dedupe edges', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pass10-edges-');

    // Resolver edge cases: string rights, non-accessControl rights, malformed accessControl URI, dist.jpg URL match without rel
    expect(
      resolveRecordImageDownload(
        {
          rights: 'http://familysearch.org/rights/terms',
          sourceDescriptions: [
            { rights: ['http://familysearch.org/accessControl?restricted=false', 'not-a-url-accessControl'] },
          ],
          link: [
            {
              rel: 'other',
              href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-9/dist.jpg',
            },
          ],
        },
        'ark:/61903/3:1:EDGE-1'
      )
    ).toEqual({
      status: 'available',
      apid: 'TH-9',
      distUrl: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-9/dist.jpg',
    });

    // Source fallback titles & dedupe edge cases: plain citation, long citation, 3:2 ARK, 1:2/generic ARK, plain URL, unlocated dedupe, missing-citation merge
    const longText = `Transcribed parish register entry for Sidney Jones in Springfield county covering ${'historical details '.repeat(12)}end.`;
    const edgeSources = normalizeSourcesResponse(
      {
        sourceDescriptions: [
          { id: 'E1', titles: [{ value: '<Unknown>' }], citations: [{ value: longText }] },
          {
            id: 'E2',
            titles: [{ value: '<Unknown>' }],
            about: 'https://www.familysearch.org/ark:/61903/3:2:MEM-1',
          },
          {
            id: 'E3',
            titles: [{ value: '<Unknown>' }],
            about: 'https://www.familysearch.org/ark:/61903/9:9:GEN-1',
          },
          { id: 'E4', titles: [{ value: '<Unknown>' }], about: 'https://example.org/parish/register/' },
          { id: 'E5', titles: [{ value: '<Unknown>' }], about: 'https://example.org/' },
          {
            id: 'E6',
            titles: [{ value: 'Census 1880' }],
            about: 'https://www.familysearch.org/ark:/61903/1:1:MERGE-1',
          },
          {
            id: 'E7',
            titles: [{ value: 'Census 1880' }],
            about: 'https://www.familysearch.org/ark:/61903/1:1:MERGE-1',
            citations: [{ value: 'Full census citation for Sidney Jones.' }],
          },
          { id: 'E8', titles: [{ value: 'Oral Note' }], notes: [{ text: 'Shared note' }] },
          { id: 'E9', titles: [{ value: 'Oral Note' }], notes: [{ text: 'Shared note' }] },
          { id: 'E10', titles: [{ value: '<Unknown>, ' }], about: 'https://example.org/fallback?b=2&a=1' },
          { id: 'E11', titles: [{ value: '<Unknown>, ' }], about: 'https://example.org/fallback?a=1&b=2' },
        ],
      },
      'TEST-101',
      50,
      'production',
      'browser'
    );
    expect(edgeSources.total).toBe(8);
    expect(edgeSources.sources[0]?.title.endsWith('...')).toBe(true);
    expect(edgeSources.sources[1]?.title).toBe('FamilySearch Memory (ark:/61903/3:2:MEM-1)');
    expect(edgeSources.sources[2]?.title).toBe('FamilySearch Source (ark:/61903/9:9:GEN-1)');
    expect(edgeSources.sources[3]?.title).toBe('Source (example.org/parish/register)');
    expect(edgeSources.sources[4]?.title).toBe('Source (example.org)');
    expect(edgeSources.sources[5]?.citation).toBe('Full census citation for Sidney Jones.');
    expect(edgeSources.sources[6]?.title).toBe('Oral Note');
    expect(edgeSources.sources[7]?.title).toBe('Source (example.org/fallback)');

    // Browser transport 3:1 error paths: metadata challenge, metadata 401, metadata 500, metadata invalid JSON, binary challenge, binary login redirect
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    };
    const cases: ReadonlyArray<{
      readonly ark: string;
      readonly expectedCode: string;
      readonly metaRes: { status: number; url: string; contentType: string; body: string };
      readonly imgRes?: { status: number; url: string; contentType: string; body: string };
    }> = [
      {
        ark: 'ark:/61903/3:1:WAF-META',
        expectedCode: 'ANTI_BOT_CHALLENGE',
        metaRes: {
          status: 403,
          url: 'https://www.familysearch.org/ark:/61903/3:1:WAF-META',
          contentType: 'text/html',
          body: '<html><title>Pardon Our Interruption</title></html>',
        },
      },
      {
        ark: 'ark:/61903/3:1:EXP-META',
        expectedCode: 'SESSION_EXPIRED',
        metaRes: {
          status: 401,
          url: 'https://www.familysearch.org/ark:/61903/3:1:EXP-META',
          contentType: 'application/json',
          body: '{}',
        },
      },
      {
        ark: 'ark:/61903/3:1:ERR-500',
        expectedCode: 'TRANSPORT_ERROR',
        metaRes: {
          status: 500,
          url: 'https://www.familysearch.org/ark:/61903/3:1:ERR-500',
          contentType: 'text/plain',
          body: 'boom',
        },
      },
      {
        ark: 'ark:/61903/3:1:BAD-JSON',
        expectedCode: 'TRANSPORT_ERROR',
        metaRes: {
          status: 200,
          url: 'https://www.familysearch.org/ark:/61903/3:1:BAD-JSON',
          contentType: 'application/json',
          body: '{not-json',
        },
      },
      {
        ark: 'ark:/61903/3:1:WAF-BIN',
        expectedCode: 'ANTI_BOT_CHALLENGE',
        metaRes: {
          status: 200,
          url: 'https://www.familysearch.org/ark:/61903/3:1:WAF-BIN',
          contentType: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-WAF/dist.jpg',
              },
            },
          }),
        },
        imgRes: {
          status: 403,
          url: 'https://www.familysearch.org/das/v2/TH-WAF/dist.jpg?redirect=false',
          contentType: 'text/html',
          body: '<html><title>Pardon Our Interruption</title></html>',
        },
      },
      {
        ark: 'ark:/61903/3:1:LOGIN-BIN',
        expectedCode: 'SESSION_EXPIRED',
        metaRes: {
          status: 200,
          url: 'https://www.familysearch.org/ark:/61903/3:1:LOGIN-BIN',
          contentType: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-LOGIN/dist.jpg',
              },
            },
          }),
        },
        imgRes: {
          status: 200,
          url: 'https://ident.familysearch.org/cis-web/oauth2/v3/authorization',
          contentType: 'text/html',
          body: '<html><title>Sign In - FamilySearch</title></html>',
        },
      },
    ];

    for (const c of cases) {
      const handler = createFamilySearchCommand({
        browserFactory: async () => ({
          kind: 'cdp',
          cdpUrl: 'http://127.0.0.1:9222',
          async goto(url) {
            return { url, html: '<html><body>Signed in</body></html>' };
          },
          async currentState() {
            return { url: 'https://www.familysearch.org/en/', html: '<html><body>Signed in</body></html>' };
          },
          async fetchInContext(url) {
            const picked = url.includes('/das/v2/') && c.imgRes ? c.imgRes : c.metaRes;
            return {
              status: picked.status,
              url: picked.url,
              contentType: picked.contentType,
              bodyBase64: Buffer.from(picked.body).toString('base64'),
            };
          },
          async close() {},
        }),
      });
      const cap = makeTestContext({ env: browserEnv });
      const res = await handler(
        ['download', c.ark, '--out', path.join(tmpDir, `${c.ark.slice(-6)}.jpg`), '--json'],
        cap.ctx
      );
      expect(res.exitCode).toBe(1);
      expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({ ok: false, error_code: c.expectedCode });
    }

    // OAuth 3:1 rights-restricted and unavailable branches
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-oauth-edge',
    };
    const oauthRightsCap = makeTestContext({
      env: oauthEnv,
      fetchHandler: () =>
        new Response(
          JSON.stringify({
            sourceDescriptions: [{ rights: ['http://familysearch.org/accessControl?authorized=false'] }],
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        ),
    });
    expect(
      (
        await runFamilySearchCommand(
          ['download', 'ark:/61903/3:1:OAUTH-LOCK', '--out', path.join(tmpDir, 'ol.jpg'), '--json'],
          oauthRightsCap.ctx
        )
      ).exitCode
    ).toBe(1);
    expect(JSON.parse(oauthRightsCap.stdout.join('\n'))).toMatchObject({ error_code: 'IMAGE_RESTRICTED' });

    const oauthUnavailCap = makeTestContext({
      env: oauthEnv,
      fetchHandler: () =>
        new Response(JSON.stringify({ links: {} }), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        }),
    });
    expect(
      (
        await runFamilySearchCommand(
          ['download', 'ark:/61903/3:1:OAUTH-NONE', '--out', path.join(tmpDir, 'on.jpg'), '--json'],
          oauthUnavailCap.ctx
        )
      ).exitCode
    ).toBe(1);
    expect(JSON.parse(oauthUnavailCap.stdout.join('\n'))).toMatchObject({ error_code: 'IMAGE_UNAVAILABLE' });
  });

  it('satisfies Pass #10 property-based invariants for --exact m.queryRequireDefault and idempotent source deduplication', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
        fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
        fc.boolean(),
        (given, surname, exact) => {
          const qs = buildSearchQueryParams({ scope: 'records', given, surname, exact, limit: 5 });
          expect(qs.get('m.queryRequireDefault')).toBe(exact ? 'on' : null);
          expect(qs.get('q.givenName.exact')).toBe(exact ? 'on' : null);
          expect(qs.get('q.surname.exact')).toBe(exact ? 'on' : null);
        }
      ),
      { numRuns: 50 }
    );

    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
        fc.integer({ min: 2, max: 5 }),
        (arkSuffix, copies) => {
          const descs = Array.from({ length: copies }, (_, idx) => ({
            id: `SD-${idx + 1}`,
            about: `https://www.familysearch.org/ark:/61903/1:1:${arkSuffix}`,
            titles: [{ value: '<Unknown>' }],
          }));
          const normalized = normalizeSourcesResponse(
            { sourceDescriptions: descs },
            'TEST-101',
            50,
            'production',
            'oauth'
          );
          expect(normalized.total).toBe(1);
          expect(normalized.sources[0]?.title).toBe(`FamilySearch Record (ark:/61903/1:1:${arkSuffix})`);
          expect(normalized.sources[0]?.title).not.toContain('<Unknown>');
        }
      ),
      { numRuns: 50 }
    );
  });
});

describe('Between-Wave Pass #11: HTTP 429 backoff/RATE_LIMITED, search image_ark, aliases/--exact-surname, and catalog --id', () => {
  it('computes bounded Retry-After and jittered exponential backoff delays deterministically', () => {
    const now = Date.parse('2026-12-05T17:00:00Z');
    expect(computeRateLimitDelayMs({ retryIndex: 0, retryAfterHeader: '2', nowMs: now })).toBe(2000);
    expect(computeRateLimitDelayMs({ retryIndex: 0, retryAfterHeader: '999', nowMs: now })).toBe(
      FAMILYSEARCH_RATE_LIMIT_MAX_DELAY_MS
    );
    expect(
      computeRateLimitDelayMs({
        retryIndex: 0,
        retryAfterHeader: 'Sat, 05 Dec 2026 17:00:04 GMT',
        nowMs: now,
      })
    ).toBe(4000);

    // Invalid Retry-After falls back to bounded exponential backoff with jitter.
    expect(
      computeRateLimitDelayMs({
        retryIndex: 0,
        retryAfterHeader: 'not-a-date',
        nowMs: now,
        random: () => 0,
      })
    ).toBe(250);
    expect(
      computeRateLimitDelayMs({
        retryIndex: 0,
        retryAfterHeader: null,
        nowMs: now,
        random: () => 1,
      })
    ).toBe(500);
    expect(
      computeRateLimitDelayMs({
        retryIndex: 1,
        retryAfterHeader: null,
        nowMs: now,
        random: () => 1,
      })
    ).toBe(1000);
    expect(
      computeRateLimitDelayMs({
        retryIndex: 2,
        retryAfterHeader: null,
        nowMs: now,
        random: () => 0.5,
      })
    ).toBe(1500);
    expect(
      computeRateLimitDelayMs({
        retryIndex: 2,
        retryAfterHeader: null,
        nowMs: now,
        random: () => Number.NaN,
      })
    ).toBe(1500);

    // assertValidBinaryDownloadResponse emits RATE_LIMITED for HTTP 429.
    expect(() =>
      assertValidBinaryDownloadResponse({
        status: 429,
        url: 'https://www.familysearch.org/das/v2/3:1:TEST/dist.jpg',
        contentType: 'application/json',
        bytes: Buffer.from('{}'),
      })
    ).toThrow(FamilySearchError);
    try {
      assertValidBinaryDownloadResponse({
        status: 429,
        url: 'https://www.familysearch.org/das/v2/3:1:TEST/dist.jpg',
        contentType: 'application/json',
        bytes: Buffer.from('{}'),
      });
    } catch (err) {
      expect(err).toBeInstanceOf(FamilySearchError);
      expect((err as FamilySearchError).errorCode).toBe('RATE_LIMITED');
      expect((err as FamilySearchError).status).toBe(429);
    }
  });

  it('retries transient HTTP 429 with jittered backoff and emits typed RATE_LIMITED when exhausted in browser and OAuth transports', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p11-429-');
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    };
    saveSession(browserEnv, {
      schema: 1,
      mode: 'browser',
      env: 'production',
      profile_dir: path.join(tmpDir, 'profile'),
      authenticated_at: '2026-12-05T12:00:00Z',
    });

    // 1. Browser transport recovers after two 429 responses (first with Retry-After, second jittered).
    let browserAttempts = 0;
    const browserSleeps: number[] = [];
    const recoveringBrowserHandler = createFamilySearchCommand({
      random: () => 1,
      browserFactory: async () => ({
        kind: 'persistent',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          browserAttempts += 1;
          if (browserAttempts === 1) {
            return {
              status: 429,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{"error":"too many requests"}').toString('base64'),
              retryAfter: '2',
            };
          }
          if (browserAttempts === 2) {
            return {
              status: 429,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{"error":"too many requests"}').toString('base64'),
            };
          }
          return {
            status: 200,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from(JSON.stringify({ results: 1, entries: [] })).toString('base64'),
          };
        },
        async close() {},
      }),
    });
    const recCap = makeTestContext({
      env: browserEnv,
      sleepFn: async (ms) => {
        browserSleeps.push(ms);
      },
    });
    const recRes = await recoveringBrowserHandler(
      ['search', '--scope', 'records', '--surname', 'Smith', '--json'],
      recCap.ctx
    );
    expect(recRes.exitCode, recCap.stderr.join('\n')).toBe(0);
    expect(browserAttempts).toBe(3);
    expect(browserSleeps).toEqual([2000, 1000]);

    // 2. Browser transport emits RATE_LIMITED after retries exhaust (1 + 3 retries = 4 attempts).
    let exhaustedBrowserAttempts = 0;
    const exhaustedBrowserSleeps: number[] = [];
    const exhaustedBrowserHandler = createFamilySearchCommand({
      random: () => 0,
      browserFactory: async () => ({
        kind: 'persistent',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          exhaustedBrowserAttempts += 1;
          return {
            status: 429,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from('{"error":"rate limit"}').toString('base64'),
          };
        },
        async close() {},
      }),
    });
    const exhCap = makeTestContext({
      env: browserEnv,
      sleepFn: async (ms) => {
        exhaustedBrowserSleeps.push(ms);
      },
    });
    const exhRes = await exhaustedBrowserHandler(
      ['search', '--scope', 'records', '--surname', 'Smith', '--json'],
      exhCap.ctx
    );
    expect(exhRes.exitCode).toBe(1);
    expect(exhaustedBrowserAttempts).toBe(FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES + 1);
    expect(exhaustedBrowserSleeps).toEqual([250, 500, 1000]);
    expect(JSON.parse(exhCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'RATE_LIMITED',
      requires_interactive_human: false,
      status: 429,
    });

    // 3. Browser transport never retries a 429 that carries an anti-bot/WAF challenge.
    let challengeAttempts = 0;
    const challengeSleeps: number[] = [];
    const challengeBrowserHandler = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'persistent',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          challengeAttempts += 1;
          return {
            status: 429,
            url,
            contentType: 'text/html',
            bodyBase64: Buffer.from('<html><title>Pardon Our Interruption</title></html>').toString('base64'),
          };
        },
        async close() {},
      }),
    });
    const chalCap = makeTestContext({
      env: browserEnv,
      sleepFn: async (ms) => {
        challengeSleeps.push(ms);
      },
    });
    const chalRes = await challengeBrowserHandler(
      ['search', '--scope', 'records', '--surname', 'Smith', '--json'],
      chalCap.ctx
    );
    expect(chalRes.exitCode).toBe(1);
    expect(challengeAttempts).toBe(1);
    expect(challengeSleeps).toEqual([]);
    expect(JSON.parse(chalCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'ANTI_BOT_CHALLENGE',
    });

    // 4. Browser 3:1 metadata 429 and cross-origin downloadDirectViaNode 429 emit RATE_LIMITED.
    const imgMeta429Cap = makeTestContext({ env: browserEnv });
    const imgMeta429Res = await exhaustedBrowserHandler(
      ['download', 'ark:/61903/3:1:RATE-LIMIT', '--out', path.join(tmpDir, 'rl.jpg'), '--json'],
      imgMeta429Cap.ctx
    );
    expect(imgMeta429Res.exitCode).toBe(1);
    expect(JSON.parse(imgMeta429Cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'RATE_LIMITED',
      status: 429,
    });

    let cdnAttempts = 0;
    const cdnSleeps: number[] = [];
    const cdn429Cap = makeTestContext({
      env: browserEnv,
      sleepFn: async (ms) => {
        cdnSleeps.push(ms);
      },
      fetchHandler: () => {
        cdnAttempts += 1;
        return new Response('slow down', {
          status: 429,
          headers: { 'content-type': 'text/plain', 'retry-after': '1' },
        });
      },
    });
    const cdnHandler = createFamilySearchCommand({ random: () => 0.5 });
    const cdnRes = await cdnHandler(
      [
        'download',
        'https://media.familysearchcdn.org/artifacts/sample.jpg',
        '--out',
        path.join(tmpDir, 'cdn-rl.jpg'),
        '--json',
      ],
      cdn429Cap.ctx
    );
    expect(cdnRes.exitCode).toBe(1);
    expect(cdnAttempts).toBe(FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES + 1);
    expect(cdnSleeps).toEqual([1000, 1000, 1000]);
    expect(JSON.parse(cdn429Cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'RATE_LIMITED',
      status: 429,
    });

    // 5. OAuth transport recovers after transient 429 and emits RATE_LIMITED when exhausted.
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-oauth-429-token',
    };
    const oauthHandler = createFamilySearchCommand({ random: () => 1 });
    let oauthRecAttempts = 0;
    const oauthRecSleeps: number[] = [];
    const oauthRecCap = makeTestContext({
      env: oauthEnv,
      sleepFn: async (ms) => {
        oauthRecSleeps.push(ms);
      },
      fetchHandler: () => {
        oauthRecAttempts += 1;
        if (oauthRecAttempts === 1) {
          return new Response('{}', {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '3' },
          });
        }
        return new Response(JSON.stringify({ results: 0, entries: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const oauthRecRes = await oauthHandler(
      ['search', '--scope', 'records', '--surname', 'Smith', '--json'],
      oauthRecCap.ctx
    );
    expect(oauthRecRes.exitCode).toBe(0);
    expect(oauthRecAttempts).toBe(2);
    expect(oauthRecSleeps).toEqual([3000]);

    let oauthExhAttempts = 0;
    const oauthExhSleeps: number[] = [];
    const oauthExhCap = makeTestContext({
      env: oauthEnv,
      sleepFn: async (ms) => {
        oauthExhSleeps.push(ms);
      },
      fetchHandler: () => {
        oauthExhAttempts += 1;
        return new Response('{}', { status: 429, headers: { 'content-type': 'application/json' } });
      },
    });
    const oauthExhRes = await oauthHandler(
      ['search', '--scope', 'records', '--surname', 'Smith', '--json'],
      oauthExhCap.ctx
    );
    expect(oauthExhRes.exitCode).toBe(1);
    expect(oauthExhAttempts).toBe(FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES + 1);
    expect(oauthExhSleeps).toEqual([500, 1000, 2000]);
    expect(JSON.parse(oauthExhCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'RATE_LIMITED',
      requires_interactive_human: false,
      status: 429,
    });
  });

  it('extracts image_ark on search --scope records hits from sourceDescriptions, links, and fields while keeping --scope tree null', () => {
    // Live-shaped hr/v2/personas entry with two DigitalArtifacts: prefers Record.sources order (sd_da1 over sd_da2).
    const payload = {
      results: 2,
      entries: [
        {
          id: 'M6P6-1RJ',
          score: 120,
          content: {
            gedcomx: {
              persons: [
                {
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'John Smith' }] }],
                },
              ],
              sourceDescriptions: [
                {
                  id: 'sd_da2',
                  resourceType: 'http://gedcomx.org/DigitalArtifact',
                  about: 'https://www.familysearch.org/ark:/61903/3:1:33S7-9YBZ-R8B',
                },
                {
                  id: 'src_r_1',
                  resourceType: 'http://gedcomx.org/Record',
                  sources: [
                    { description: '#sd_da1', descriptionId: 'sd_da1' },
                    { description: '#sd_da2', descriptionId: 'sd_da2' },
                  ],
                  titles: [{ value: 'Household of John Smith, "United States, Census, 1880"' }],
                },
                {
                  id: 'sd_da1',
                  resourceType: 'http://gedcomx.org/DigitalArtifact',
                  identifiers: {
                    'http://gedcomx.org/Persistent': [
                      'https://www.familysearch.org/ark:/61903/3:1:33SQ-GYBZ-R43',
                    ],
                  },
                  about: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-GYBZ-R43',
                },
              ],
            },
          },
        },
        {
          id: 'ABCD-999',
          score: 80,
          content: {
            gedcomx: {
              persons: [{ principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] }],
              sourceDescriptions: [{ id: 'src_r_2', resourceType: 'http://gedcomx.org/Record' }],
            },
          },
        },
      ],
    };

    const recordsResult = normalizeSearchResponse(
      payload,
      { scope: 'records', given: 'John', surname: 'Smith', limit: 10 },
      'production',
      'browser'
    );
    expect(recordsResult.hits[0]?.image_ark).toBe('ark:/61903/3:1:33SQ-GYBZ-R43');
    expect(recordsResult.hits[1]?.image_ark).toBeNull();

    // Direct helper fallback branches: descriptor arkName, non-DigitalArtifact SD link, entry.links, gedcomx.fields.
    expect(
      extractSearchHitImageArk({
        sourceDescs: [
          {
            id: 'sd_da1',
            resourceType: 'http://gedcomx.org/DigitalArtifact',
            descriptor: {
              resource:
                'https://www.familysearch.org/service/cds/recapi/collections/1417683?arkName=3:1:DESC-1234',
            },
          },
        ],
      })
    ).toBe('ark:/61903/3:1:DESC-1234');

    expect(
      extractSearchHitImageArk({
        sourceDescs: [
          {
            id: 'sd_other',
            links: { image: { href: 'https://www.familysearch.org/ark:/61903/3:1:LINK-5678' } },
          },
        ],
      })
    ).toBe('ark:/61903/3:1:LINK-5678');

    expect(
      extractSearchHitImageArk({
        sourceDescs: [],
        entry: {
          links: {
            'digital-artifact': { href: 'https://www.familysearch.org/ark:/61903/3:1:ENTRY-9012' },
          },
        },
      })
    ).toBe('ark:/61903/3:1:ENTRY-9012');

    expect(
      extractSearchHitImageArk({
        sourceDescs: [],
        gedcomx: {
          fields: [
            {
              values: [{ text: 'https://www.familysearch.org/ark:/61903/3:1:FIELD-3456' }],
            },
          ],
        },
      })
    ).toBe('ark:/61903/3:1:FIELD-3456');

    // Tree scope keeps image_ark null even if sourceDescriptions carry a 3:1 ARK.
    const treeResult = normalizeSearchResponse(
      payload,
      { scope: 'tree', given: 'John', surname: 'Smith', limit: 10 },
      'production',
      'browser'
    );
    expect(treeResult.hits[0]?.image_ark).toBeNull();
  });

  it('accepts symmetric *-given-name aliases and --exact-surname across query builders, CLI, help, and guide', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p11-flags-');

    // --exact-surname sets q.surname.exact=on and m.queryRequireDefault=on without q.givenName.exact=on.
    const exactSurnameParams = {
      scope: 'records' as const,
      given: 'Alden',
      surname: 'Mercer',
      eventYear: '1880',
      exactSurname: true,
      limit: 10,
    };
    const qs = buildSearchQueryParams(exactSurnameParams);
    expect(qs.get('q.givenName')).toBe('Alden');
    expect(qs.has('q.givenName.exact')).toBe(false);
    expect(qs.get('q.surname')).toBe('Mercer');
    expect(qs.get('q.surname.exact')).toBe('on');
    expect(qs.get('q.anyDate.from')).toBe('1880');
    expect(qs.get('q.anyDate.to')).toBe('1880');
    expect(qs.has('q.anyDate.exact')).toBe(false);
    expect(qs.get('m.queryRequireDefault')).toBe('on');

    const webUrl = new URL(buildSearchWebUrl('production', exactSurnameParams));
    expect(webUrl.searchParams.get('q.surname.exact')).toBe('on');
    expect(webUrl.searchParams.get('m.queryRequireDefault')).toBe('on');
    expect(webUrl.searchParams.has('q.givenName.exact')).toBe(false);

    expect(buildGedcomXSearchQuery(exactSurnameParams)).toContain('surnameExact:on');
    expect(buildGedcomXSearchQuery(exactSurnameParams)).not.toContain('exact:on');

    // End-to-end CLI with --father-given-name, --mother-given-name, --spouse-given-name, and --exact-surname.
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p11-alias-token',
    };
    const aliasCap = makeTestContext({
      env: oauthEnv,
      fetchHandler: () =>
        new Response(JSON.stringify({ results: 0, entries: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const aliasRes = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--given-name',
        'Alden',
        '--surname',
        'Mercer',
        '--father-given-name',
        'Thomas',
        '--mother-given-name',
        'Eleanor',
        '--spouse-given-name',
        'Clara',
        '--exact-surname',
        '--json',
      ],
      aliasCap.ctx
    );
    expect(aliasRes.exitCode, aliasCap.stderr.join('\n')).toBe(0);
    const reqUrl = new URL(aliasCap.calls[0]!.url);
    expect(reqUrl.searchParams.get('q.givenName')).toBe('Alden');
    expect(reqUrl.searchParams.has('q.givenName.exact')).toBe(false);
    expect(reqUrl.searchParams.get('q.surname')).toBe('Mercer');
    expect(reqUrl.searchParams.get('q.surname.exact')).toBe('on');
    expect(reqUrl.searchParams.get('m.queryRequireDefault')).toBe('on');
    expect(reqUrl.searchParams.get('q.fatherGivenName')).toBe('Thomas');
    expect(reqUrl.searchParams.get('q.motherGivenName')).toBe('Eleanor');
    expect(reqUrl.searchParams.get('q.spouseGivenName')).toBe('Clara');

    // Help and guide document all new flags and behaviors.
    const helpCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    expect((await runFamilySearchCommand(['search', '--help'], helpCap.ctx)).exitCode).toBe(0);
    const helpText = helpCap.stdout.join('\n');
    for (const token of [
      '--father-given-name',
      '--mother-given-name',
      '--spouse-given-name',
      '--exact-surname',
    ]) {
      expect(helpText).toContain(token);
      expect(FAMILYSEARCH_GUIDE.body).toContain(token);
    }
    expect(FAMILYSEARCH_GUIDE.body).toContain('RATE_LIMITED');
    expect(FAMILYSEARCH_GUIDE.body).toContain('image_ark');
    expect(FAMILYSEARCH_GUIDE.body).toContain('catalog --id');
  });

  it('supports catalog --id lookup and surfaces dgs_numbers, film_numbers, and structured films across public, OAuth, and browser modes', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p11-catalog-');

    // parseCatalogIdTarget accepts bare ID, koha/olib prefix, and catalog URLs, and rejects invalid/foreign inputs.
    expect(parseCatalogIdTarget('513294')).toBe('513294');
    expect(parseCatalogIdTarget('koha:513294')).toBe('513294');
    expect(parseCatalogIdTarget('olib:233154')).toBe('233154');
    expect(parseCatalogIdTarget('https://www.familysearch.org/search/catalog/513294')).toBe('513294');
    expect(parseCatalogIdTarget('https://www.familysearch.org/en/search/catalog/513294')).toBe('513294');
    expect(parseCatalogIdTarget('https://www.familysearch.org/service/search/catalog/item/koha:233154')).toBe(
      '233154'
    );
    expect(() => parseCatalogIdTarget('')).toThrow(FamilySearchError);
    expect(() => parseCatalogIdTarget('not-a-number')).toThrow(FamilySearchError);
    expect(() => parseCatalogIdTarget('https://www.familysearch.org/tree/person/KWC1-234')).toThrow(
      FamilySearchError
    );
    expect(() => parseCatalogIdTarget('https://evil.example.com/search/catalog/513294')).toThrow(
      FamilySearchError
    );
    expect(buildCatalogItemRequestUrl('koha:513294', 'production')).toBe(
      'https://www.familysearch.org/service/search/catalog/item/513294'
    );

    // Single film_note object (live catalog item 513294 shape)
    const singleFilmPayload = {
      source: {
        titleno: 513294,
        display_title: 'Sangamon County 1880 census / transcribed by Alden Mercer',
        format: 'Book, Microfilm 35mm',
        inclusive_dates: '1880',
        available_online: 'Y',
        author: { display_text: 'Mercer, Alden' },
        subject: { text: 'United States, Illinois, Sangamon - Census - 1880' },
        note: [
          { text: 'Includes surname index.' },
          {
            text: '<strong><a href="https://www.familysearch.org/library/books/1">View digital</a></strong>',
          },
        ],
        copy: [{ copy_location: 'FamilySearch Library' }],
        film_note: {
          digital_film_no: '7561279',
          filmno: '1697986',
          items: 'Item 3',
          text: 'Starts at frame 228',
          copy_location: 'FamilySearch Library',
          digital_film_rights: '',
          volume: '',
          inclusive_dates: '',
        },
      },
    };
    const singleDetail = normalizeCatalogItemResponse(singleFilmPayload, '513294', 'production', 'browser');
    expect(singleDetail).toEqual({
      ok: true,
      mode: 'catalog_item',
      id: '513294',
      title: 'Sangamon County 1880 census / transcribed by Alden Mercer',
      author: 'Mercer, Alden',
      format: 'Book, Microfilm 35mm',
      inclusive_dates: '1880',
      available_online: true,
      online_urls: ['https://www.familysearch.org/library/books/1'],
      subjects: ['United States, Illinois, Sangamon - Census - 1880'],
      notes: ['Includes surname index.', 'View digital'],
      repositories: ['FamilySearch Library'],
      dgs_numbers: ['007561279'],
      film_numbers: ['1697986'],
      films: [
        {
          dgs_number: '007561279',
          film_number: '1697986',
          note: 'Starts at frame 228',
          items: 'Item 3',
          volume: null,
          inclusive_dates: null,
          digital_film_rights: null,
          available_online: true,
          location: 'FamilySearch Library',
        },
      ],
      url: 'https://www.familysearch.org/search/catalog/513294',
      transport: 'browser',
    });

    // Multi-film film_note array (live catalog item 233154 shape) + deduplication + available_online: 'N'
    const multiFilmPayload = {
      source: {
        titleno: 233154,
        title: '1880 census of Kennebec County, Maine',
        available_online: 'N',
        film_note: [
          {
            digital_film_no: '9066406',
            filmno: '11316',
            text: 'Surnames A - R',
            copy_location: 'FamilySearch Library',
          },
          {
            digital_film_no: '9066407',
            filmno: '11317',
            text: 'Surnames S - Z',
            copy_location: 'FamilySearch Library',
          },
          { digital_film_no: '9066406', filmno: '11316', text: 'Duplicate reel note' },
        ],
      },
    };
    const multiDetail = normalizeCatalogItemResponse(multiFilmPayload, '233154', 'production', 'oauth');
    expect(multiDetail.available_online).toBeNull();
    expect(multiDetail.online_urls).toEqual([]);
    expect(multiDetail.dgs_numbers).toEqual(['009066406', '009066407']);
    expect(multiDetail.film_numbers).toEqual(['11316', '11317']);
    expect(multiDetail.films).toHaveLength(3);

    // Empty payload throws NOT_FOUND.
    expect(() => normalizeCatalogItemResponse({}, '513294', 'production', 'public')).toThrow(
      FamilySearchError
    );

    // normalizeCatalogResponse extracts dgs_numbers and film_numbers when present in search payload.
    const searchWithFilms = normalizeCatalogResponse(
      {
        totalHits: 1,
        searchHits: [
          {
            metadataHit: {
              score: 99,
              metadata: {
                title: [{ value: 'Census microfilms' }],
                identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:233154' },
                digitalFilmNumbers: ['9066406'],
                filmNumbers: ['11316'],
              },
            },
          },
        ],
      },
      { query: 'Census', wiki: false, limit: 5 },
      'production',
      'browser'
    );
    expect(searchWithFilms.items[0]?.dgs_numbers).toEqual(['009066406']);
    expect(searchWithFilms.items[0]?.film_numbers).toEqual(['11316']);

    // CLI catalog --id rejects combining --id with --wiki (exit code 2).
    const conflictCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    expect(
      (await runFamilySearchCommand(['catalog', '--id', '513294', '--wiki', '--json'], conflictCap.ctx))
        .exitCode
    ).toBe(2);

    // CLI catalog --id via public fetch (JSON and plain text).
    const pubJsonCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
      fetchHandler: () =>
        new Response(JSON.stringify(singleFilmPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const pubJsonRes = await runFamilySearchCommand(
      ['catalog', '--id', 'koha:513294', '--json'],
      pubJsonCap.ctx
    );
    expect(pubJsonRes.exitCode, pubJsonCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(pubJsonCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'catalog_item',
      id: '513294',
      dgs_numbers: ['007561279'],
      film_numbers: ['1697986'],
      transport: 'public',
    });

    const pubTextCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
      fetchHandler: () =>
        new Response(JSON.stringify(singleFilmPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect((await runFamilySearchCommand(['catalog', '--id', '513294'], pubTextCap.ctx)).exitCode).toBe(0);
    const detailText = pubTextCap.stdout.join('\n');
    expect(detailText).toContain('DGS numbers: 007561279');
    expect(detailText).toContain('Film numbers: 1697986');
    expect(detailText).toContain('DGS 007561279 | Film 1697986 | Item 3 | Starts at frame 228');

    // CLI catalog --id via OAuth and browser transports.
    const oauthCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-cat-oauth',
      },
      fetchHandler: () =>
        new Response(JSON.stringify(multiFilmPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(
      (await runFamilySearchCommand(['catalog', '--id', '233154', '--json'], oauthCap.ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(oauthCap.stdout.join('\n'))).toMatchObject({
      id: '233154',
      dgs_numbers: ['009066406', '009066407'],
      transport: 'oauth',
    });

    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    };
    saveSession(browserEnv, {
      schema: 1,
      mode: 'browser',
      env: 'production',
      profile_dir: path.join(tmpDir, 'profile'),
      authenticated_at: '2026-12-05T12:00:00Z',
    });
    const browserHandler = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'persistent',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          return {
            status: 200,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from(JSON.stringify(multiFilmPayload)).toString('base64'),
          };
        },
        async close() {},
      }),
    });
    const browserCap = makeTestContext({ env: browserEnv });
    expect((await browserHandler(['catalog', '--id', '233154', '--json'], browserCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(browserCap.stdout.join('\n'))).toMatchObject({
      id: '233154',
      dgs_numbers: ['009066406', '009066407'],
      transport: 'browser',
    });

    // Cover fallback branches on computeRateLimitDelayMs, extractSearchHitImageArk, normalizeCatalogItemResponse, and plain text formatting.
    const defaultRandDelay = computeRateLimitDelayMs({ retryIndex: 1, nowMs: 1_700_000_000_000 });
    expect(defaultRandDelay).toBeGreaterThanOrEqual(500);
    expect(defaultRandDelay).toBeLessThanOrEqual(1000);

    expect(
      extractSearchHitImageArk({
        sourceDescs: [
          {
            id: 'src_r_ref',
            resourceType: 'http://gedcomx.org/Record',
            sources: [{}, { description: '#missing_id' }, { description: '#sd_by_hash' }],
          },
          {
            id: 'sd_by_hash',
            resourceType: 'digitalartifact',
            about: 'https://www.familysearch.org/ark:/61903/3:1:HASH-REF1',
          },
        ],
      })
    ).toBe('ark:/61903/3:1:HASH-REF1');

    expect(
      extractSearchHitImageArk({
        sourceDescs: [],
        gedcomx: {
          links: { image: { href: 'https://www.familysearch.org/ark:/61903/3:1:GX-LINK1' } },
        },
      })
    ).toBe('ark:/61903/3:1:GX-LINK1');

    expect(
      extractSearchHitImageArk({
        sourceDescs: [],
        gedcomx: {
          fields: [{ values: [{ resource: 'https://www.familysearch.org/ark:/61903/3:1:GX-FLD1' }] }],
        },
      })
    ).toBe('ark:/61903/3:1:GX-FLD1');

    const minimalDetail = normalizeCatalogItemResponse(
      {
        title: 'Untitled Microfilm Register / by Clara Vance',
        copy: { location: 'State Archive' },
        film_note: [
          { digital_film_no: 7561280, filmno: 1697987, volume: 'Vol. 2', location: 'Branch Library' },
          { digital_film_no: '', filmno: '' },
        ],
      },
      '777777',
      'production',
      'public'
    );
    expect(minimalDetail).toMatchObject({
      id: '777777',
      author: 'Clara Vance',
      available_online: true,
      dgs_numbers: ['007561280'],
      film_numbers: ['1697987'],
      repositories: ['State Archive', 'Branch Library'],
    });
    expect(minimalDetail.films).toHaveLength(1);
    expect(minimalDetail.films[0]?.volume).toBe('Vol. 2');
    expect(minimalDetail.films[0]?.available_online).toBe(true);

    // Plain-text formatting with minimal catalog item (no optional fields populated).
    const minTextCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p11-cat-min-') },
      fetchHandler: () =>
        new Response(JSON.stringify({ source: { titleno: 888888 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect((await runFamilySearchCommand(['catalog', '--id', '888888'], minTextCap.ctx)).exitCode).toBe(0);
    expect(minTextCap.stdout.join('\n')).toContain('Catalog item [888888]: (untitled catalog entry)');
  });

  it('satisfies Pass #11 property-based invariants for bounded rate-limit delays and --exact-surname query params', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.option(fc.integer({ min: 0, max: 3600 }).map(String), { nil: undefined }),
        (retryIndex, rand, retryAfterHeader) => {
          const delay = computeRateLimitDelayMs({
            retryIndex,
            retryAfterHeader,
            nowMs: 1_700_000_000_000,
            random: () => rand,
          });
          expect(delay).toBeGreaterThanOrEqual(0);
          expect(delay).toBeLessThanOrEqual(FAMILYSEARCH_RATE_LIMIT_MAX_DELAY_MS);
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
        fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
        (given, surname) => {
          const qs = buildSearchQueryParams({
            scope: 'records',
            given,
            surname,
            exactSurname: true,
            limit: 5,
          });
          expect(qs.get('q.surname.exact')).toBe('on');
          expect(qs.get('m.queryRequireDefault')).toBe('on');
          expect(qs.has('q.givenName.exact')).toBe(false);
        }
      ),
      { numRuns: 50 }
    );
  });
});

describe('Between-Wave Pass #12: record film metadata, film command + download --offset, search collection_title/image_ark, and --exact-year/--exact-place', () => {
  it('extracts normalized top-level fhl_film_number, digital_film_number, and image_number on record payloads without breaking SSN stripping', () => {
    const rawPayload = {
      description: '#sd_p1',
      sourceDescriptions: [
        {
          id: 'sd_p1',
          about: '#p1',
          titles: [{ value: 'Sidney Jones, "United States, Census, 1880"' }],
          citations: [{ value: '"United States, Census, 1880", FamilySearch.' }],
        },
        {
          id: 'sd_c_1417683',
          resourceType: 'http://gedcomx.org/Collection',
          titles: [{ value: 'United States, Census, 1880' }],
        },
        {
          id: 'sd_r1',
          resourceType: 'http://gedcomx.org/Record',
          about: 'https://www.familysearch.org/ark:/61903/1:2:SYN-REC1',
          fields: [
            {
              type: 'http://familysearch.org/types/fields/DigitalFilmNbr',
              values: [{ labelId: 'FS_DIGITAL_FILM_NBR', text: '007600123' }],
            },
          ],
        },
      ],
      persons: [
        {
          id: 'p1',
          principal: true,
          names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
          facts: [{ type: 'http://gedcomx.org/Census', date: { original: '1880' } }],
        },
      ],
      fields: [
        {
          type: 'http://familysearch.org/types/fields/FilmNbr',
          values: [{ labelId: 'FS_FILM_NBR', text: '1254078' }],
        },
        {
          type: 'http://familysearch.org/types/fields/ExtFilmNbr',
          values: [{ labelId: 'EXT_FILM_NBR', text: '0078' }],
        },
        {
          type: 'http://familysearch.org/types/fields/FsUnsupported',
          values: [
            {
              labelId: 'FS_UNSUPPORTED',
              text: '{"misc_flag":"V"}; {"FS_IMAGE_NBR":"00742","FS_IMS_IMAGE_ID":"005157315_00742"}',
            },
          ],
        },
        {
          type: 'http://familysearch.org/types/fields/UnknownNineDigits',
          values: [{ labelId: 'UNLABELED_NINE_DIGIT', text: '123456789' }],
        },
      ],
    };

    const rec = normalizeRecordResponse(
      rawPayload,
      'ark:/61903/1:1:SYN-REC1',
      'https://www.familysearch.org/ark:/61903/1:1:SYN-REC1',
      'browser',
      2026
    );
    expect(rec.fhl_film_number).toBe('1254078');
    expect(rec.digital_film_number).toBe('007600123');
    expect(rec.image_number).toBe('742');
    expect('UNLABELED_NINE_DIGIT' in rec.record_fields).toBe(false);

    // Fallback when DGS and image number exist only inside semicolon-delimited FsUnsupported FS_IMS_IMAGE_ID.
    const fromUnsupported = extractRecordFilmMetadata({
      recordFields: {
        FilmNbr: '945406',
        FsUnsupported:
          '{"misc_flag":"V"}; {"FS_IMS_IMAGE_ID":"005157315_00089","__proto__":{"polluted":true}}',
      },
    });
    expect(fromUnsupported).toEqual({
      fhl_film_number: '945406',
      digital_film_number: '005157315',
      image_number: '89',
    });

    // Fallback from sourceDescriptions dgs: URI and ImageNbr with non-numeric suffix.
    const fromSd = extractRecordFilmMetadata({
      sourceDescs: [
        {
          id: 'sd_da1',
          resourceType: 'http://gedcomx.org/DigitalArtifact',
          about: 'https://www.familysearch.org/das/v2/dgs:008123456',
          fields: [
            {
              type: 'http://familysearch.org/types/fields/ImageNbr',
              values: [{ labelId: 'FS_IMAGE_NBR', text: '0000' }],
            },
          ],
        },
      ],
    });
    expect(fromSd).toEqual({
      fhl_film_number: null,
      digital_film_number: '008123456',
      image_number: '0',
    });
  });

  it('parses film targets, image navigation, DAS parents/nodes/children, and runs film and download --offset across browser and OAuth transports', async () => {
    expect(parseFilmTarget('007600123')).toEqual({ kind: 'dgs', dgsNumber: '007600123' });
    expect(parseFilmTarget('dgs:007600123')).toEqual({ kind: 'dgs', dgsNumber: '007600123' });
    expect(
      parseFilmTarget(
        'https://www.familysearch.org/en/records/images/search-results?imageGroupNumbers=007600123'
      )
    ).toEqual({ kind: 'dgs', dgsNumber: '007600123' });
    expect(parseFilmTarget('https://www.familysearch.org/search/film/007600123')).toEqual({
      kind: 'dgs',
      dgsNumber: '007600123',
    });
    expect(parseFilmTarget('ark:/61903/3:1:33SQ-SYNTH-002')).toEqual({
      kind: 'image_ark',
      ark: 'ark:/61903/3:1:33SQ-SYNTH-002',
      imageId: '3:1:33SQ-SYNTH-002',
    });
    expect(() => parseFilmTarget('ark:/61903/1:1:ABCD-1234')).toThrow(FamilySearchError);
    expect(() => parseFilmTarget('not-a-film')).toThrow(FamilySearchError);
    expect(() => parseFilmTarget('https://www.familysearch.org/tree/person/details/KWC1-234')).toThrow(
      FamilySearchError
    );

    expect(parseMemoryDownloadTarget('dgs:007600123.007600123_00143')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:007600123.007600123_00143',
      dgsNumber: '007600123',
      frameName: '007600123_00143',
    });
    expect(parseMemoryDownloadTarget('TH-1961-44606-12211-48')).toEqual({
      kind: 'das_apid',
      apid: 'TH-1961-44606-12211-48',
    });
    expect(buildFilmViewerUrl('production', '007600123')).toBe(
      'https://www.familysearch.org/en/records/images/search-results?imageGroupNumbers=007600123'
    );

    const nav = extractRecordImageNavigation({
      links: {
        prev: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-001?cc=1417683' },
        next: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-003?cc=1417683' },
        'image-parents': {
          href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1961-44606-12069-76/parents',
        },
        self: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-002', offset: 19, results: 25 },
      },
    });
    expect(nav).toEqual({
      apid: 'TH-1961-44606-12069-76',
      prev_image_ark: 'ark:/61903/3:1:33SQ-SYNTH-001',
      next_image_ark: 'ark:/61903/3:1:33SQ-SYNTH-003',
      waypoint_image_index: 19,
      waypoint_image_count: 25,
    });
    expect(
      parseDasParentsResponse({
        parents: [{ parentApid: 'TH-1961-44606-11693-30', nameSpace: 'dgs', childName: '007600123_00142' }],
      })
    ).toEqual({
      dgs_number: '007600123',
      film_apid: 'TH-1961-44606-11693-30',
      child_name: '007600123_00142',
      image_number: 142,
    });
    expect(
      parseDasFilmNodeResponse(
        { name: '007600123', apid: 'TH-1961-44606-11693-30', childCount: 681 },
        '007600123'
      )
    ).toEqual({
      dgs_number: '007600123',
      film_apid: 'TH-1961-44606-11693-30',
      total_images: 681,
      restricted: null,
    });
    const parsedFrames = parseDasFilmChildrenResponse(
      {
        children: [
          {
            apid: 'TH-1961-44606-12251-72',
            locator: 'dgs:007600123.007600123_00141',
            name: '007600123_00141',
            order: 141,
          },
          {
            apid: 'TH-1961-44606-12069-76',
            locator: 'dgs:007600123.007600123_00142',
            name: '007600123_00142',
            order: 142,
          },
          {
            apid: 'TH-1961-44606-12211-48',
            locator: 'dgs:007600123.007600123_00143',
            name: '007600123_00143',
            order: 143,
          },
        ],
      },
      '007600123',
      'production'
    );
    expect(parsedFrames).toHaveLength(3);
    const assembled = assembleFilmResult({
      dgsNumber: '007600123',
      filmApid: 'TH-1961-44606-11693-30',
      totalImages: 681,
      start: 141,
      limit: 3,
      fetchedFrames: parsedFrames,
      currentImageNumber: 142,
      currentImageArk: 'ark:/61903/3:1:33SQ-SYNTH-002',
      prevImageArk: 'ark:/61903/3:1:33SQ-SYNTH-001',
      nextImageArk: 'ark:/61903/3:1:33SQ-SYNTH-003',
      waypointImageIndex: 19,
      waypointImageCount: 25,
      env: 'production',
      transport: 'browser',
    });
    expect(assembled.prev_frame?.ark).toBe('ark:/61903/3:1:33SQ-SYNTH-001');
    expect(assembled.next_frame?.ark).toBe('ark:/61903/3:1:33SQ-SYNTH-003');
    expect(assembled.frames[1]?.ark).toBe('ark:/61903/3:1:33SQ-SYNTH-002');
    expect(assembled.truncated).toBe(true);
    expect(resolveDasNodeDownload(null, 'TH-1').status).toBe('unavailable');

    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const tmpDir = makeTempDir('kinloom-fs-p12-film-');
    const mkFilmHandlers = (url: string): { status: number; ct: string; body: Buffer | string } => {
      if (url.endsWith('/ark:/61903/3:1:33SQ-SYNTH-002')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            rights: [
              'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
            ],
            links: {
              prev: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-001?cc=1417683' },
              next: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-003?cc=1417683' },
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1961-44606-12069-76/dist.jpg',
              },
              'image-parents': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1961-44606-12069-76/parents',
              },
              self: {
                href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-002',
                offset: 19,
                results: 25,
              },
            },
          }),
        };
      }
      if (url.endsWith('/ark:/61903/3:1:33SQ-SYNTH-003')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            rights: [
              'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
            ],
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1961-44606-12211-48/dist.jpg',
              },
            },
          }),
        };
      }
      if (url.endsWith('/ark:/61903/3:1:3QS7-NO-LINKS')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            rights: [
              'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
            ],
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1961-44606-12069-76/dist.jpg',
              },
            },
          }),
        };
      }
      if (url.includes('/das/v2/TH-1961-44606-12069-76/parents')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({
            parents: [
              { parentApid: 'TH-1961-44606-11693-30', nameSpace: 'dgs', childName: '007600123_00142' },
            ],
          }),
        };
      }
      if (url.includes('/das/v2/dgs%3A007600123/children?pos=142&count=1')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({
            children: [
              {
                apid: 'TH-1961-44606-12211-48',
                locator: 'dgs:007600123.007600123_00143',
                name: '007600123_00143',
                order: 143,
              },
            ],
          }),
        };
      }
      if (url.includes('/das/v2/dgs%3A007600123/children')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({
            position: '143',
            children: [
              {
                apid: 'TH-1961-44606-12251-72',
                locator: 'dgs:007600123.007600123_00141',
                name: '007600123_00141',
                order: 141,
              },
              {
                apid: 'TH-1961-44606-12069-76',
                locator: 'dgs:007600123.007600123_00142',
                name: '007600123_00142',
                order: 142,
              },
              {
                apid: 'TH-1961-44606-12211-48',
                locator: 'dgs:007600123.007600123_00143',
                name: '007600123_00143',
                order: 143,
              },
            ],
          }),
        };
      }
      if (url.endsWith('/das/v2/dgs%3A007600123')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({
            name: '007600123',
            apid: 'TH-1961-44606-11693-30',
            childCount: 681,
          }),
        };
      }
      if (
        url.endsWith('/das/v2/TH-1961-44606-12211-48') ||
        url.endsWith('/das/v2/dgs%3A007600123.007600123_00143')
      ) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({
            apid: 'TH-1961-44606-12211-48',
            link: [
              {
                rel: 'stream-image-dist',
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1961-44606-12211-48/dist.jpg',
              },
            ],
          }),
        };
      }
      if (url.includes('/TH-1961-44606-12211-48/dist.jpg')) {
        return { status: 200, ct: 'image/jpeg', body: jpegBytes };
      }
      return { status: 404, ct: 'application/json', body: JSON.stringify({ error: 'Not Found' }) };
    };

    // Browser mode: film by DGS, film by 3:1 ARK, plain text, download by locator, download by --offset (direct link + DAS fallback).
    const browserCmd = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        fetchOverride: (url) => {
          const r = mkFilmHandlers(url);
          return {
            status: r.status,
            url,
            contentType: r.ct,
            bodyBase64: (typeof r.body === 'string' ? Buffer.from(r.body, 'utf8') : r.body).toString(
              'base64'
            ),
          };
        },
      }),
    });
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    const filmDgsCap = makeTestContext({ env: browserEnv });
    expect(
      (await browserCmd(['film', '007600123', '--start', '141', '--limit', '3', '--json'], filmDgsCap.ctx))
        .exitCode
    ).toBe(0);
    const filmDgsJson = JSON.parse(filmDgsCap.stdout.join('\n')) as {
      dgs_number: string;
      total_images: number;
      frames: Array<{ image_number: number; locator: string; apid: string }>;
    };
    expect(filmDgsJson.dgs_number).toBe('007600123');
    expect(filmDgsJson.total_images).toBe(681);
    expect(filmDgsJson.frames.map((f) => f.image_number)).toEqual([141, 142, 143]);

    const filmArkCap = makeTestContext({ env: browserEnv });
    expect(
      (await browserCmd(['film', 'ark:/61903/3:1:33SQ-SYNTH-002', '--json'], filmArkCap.ctx)).exitCode
    ).toBe(0);
    const filmArkJson = JSON.parse(filmArkCap.stdout.join('\n')) as {
      current_image_number: number;
      prev_image_ark: string;
      next_image_ark: string;
      prev_frame: { image_number: number } | null;
      next_frame: { image_number: number } | null;
    };
    expect(filmArkJson.current_image_number).toBe(142);
    expect(filmArkJson.prev_image_ark).toBe('ark:/61903/3:1:33SQ-SYNTH-001');
    expect(filmArkJson.next_image_ark).toBe('ark:/61903/3:1:33SQ-SYNTH-003');
    expect(filmArkJson.prev_frame?.image_number).toBe(141);
    expect(filmArkJson.next_frame?.image_number).toBe(143);

    const filmTextCap = makeTestContext({ env: browserEnv });
    expect((await browserCmd(['film', 'ark:/61903/3:1:33SQ-SYNTH-002'], filmTextCap.ctx)).exitCode).toBe(0);
    expect(filmTextCap.stdout.join('\n')).toContain('DGS Film 007600123 (681 images');
    expect(filmTextCap.stdout.join('\n')).toContain('Next: #143 ark:/61903/3:1:33SQ-SYNTH-003');

    // Download via --offset 1 (direct next_image_ark path)
    const outAdj1 = path.join(tmpDir, 'adj1.jpg');
    const dlAdj1Cap = makeTestContext({ env: browserEnv });
    expect(
      (
        await browserCmd(
          ['download', 'ark:/61903/3:1:33SQ-SYNTH-002', '--offset', '1', '--out', outAdj1, '--json'],
          dlAdj1Cap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(dlAdj1Cap.stdout.join('\n'))).toMatchObject({
      ok: true,
      ark: 'ark:/61903/3:1:33SQ-SYNTH-003',
      bytes: jpegBytes.length,
    });

    // Download via --offset 1 (DAS parents+children fallback when 3:1 has no prev/next links)
    const outAdj2 = path.join(tmpDir, 'adj2.jpg');
    const dlAdj2Cap = makeTestContext({ env: browserEnv });
    expect(
      (
        await browserCmd(
          ['download', 'ark:/61903/3:1:3QS7-NO-LINKS', '--offset', '1', '--out', outAdj2, '--json'],
          dlAdj2Cap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(dlAdj2Cap.stdout.join('\n'))).toMatchObject({
      ok: true,
      ark: null,
      bytes: jpegBytes.length,
    });

    // Download via DAS frame locator directly
    const outLoc = path.join(tmpDir, 'loc.jpg');
    const dlLocCap = makeTestContext({ env: browserEnv });
    expect(
      (
        await browserCmd(
          ['download', 'dgs:007600123.007600123_00143', '--out', outLoc, '--json'],
          dlLocCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(fs.readFileSync(outLoc).equals(jpegBytes)).toBe(true);

    // Reject --offset on non-3:1 targets upfront (exit 2)
    const badOffsetCap = makeTestContext({ env: browserEnv });
    expect(
      (
        await browserCmd(
          ['download', '98765432', '--offset', '1', '--out', path.join(tmpDir, 'bad.jpg'), '--json'],
          badOffsetCap.ctx
        )
      ).exitCode
    ).toBe(2);

    // OAuth mode: film + download --offset + DAS APID download
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p12-oauth-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p12-token',
    };
    const oauthFetch = (url: string): Response => {
      const r = mkFilmHandlers(url);
      return new Response(r.body, { status: r.status, headers: { 'content-type': r.ct } });
    };
    const oauthFilmCap = makeTestContext({ env: oauthEnv, fetchHandler: oauthFetch });
    expect(
      (await runFamilySearchCommand(['film', 'ark:/61903/3:1:33SQ-SYNTH-002', '--json'], oauthFilmCap.ctx))
        .exitCode
    ).toBe(0);
    expect(JSON.parse(oauthFilmCap.stdout.join('\n'))).toMatchObject({
      dgs_number: '007600123',
      current_image_number: 142,
      transport: 'oauth',
    });

    const oauthOut = path.join(tmpDir, 'oauth-apid.jpg');
    const oauthDlCap = makeTestContext({ env: oauthEnv, fetchHandler: oauthFetch });
    expect(
      (
        await runFamilySearchCommand(
          ['download', 'TH-1961-44606-12211-48', '--out', oauthOut, '--json'],
          oauthDlCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(fs.readFileSync(oauthOut).equals(jpegBytes)).toBe(true);

    const oauthAdjOut = path.join(tmpDir, 'oauth-adj.jpg');
    const oauthAdjCap = makeTestContext({ env: oauthEnv, fetchHandler: oauthFetch });
    expect(
      (
        await runFamilySearchCommand(
          ['download', 'ark:/61903/3:1:3QS7-NO-LINKS', '--offset', '1', '--out', oauthAdjOut, '--json'],
          oauthAdjCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(fs.readFileSync(oauthAdjOut).equals(jpegBytes)).toBe(true);

    // Help text includes film subcommand and --offset on download
    const filmHelpCap = makeTestContext({ env: oauthEnv });
    expect((await runFamilySearchCommand(['film', '--help'], filmHelpCap.ctx)).exitCode).toBe(0);
    expect(filmHelpCap.stdout.join('\n')).toContain('DGS_OR_3_1_ARK');
    const rootHelpCap = makeTestContext({ env: oauthEnv });
    expect((await runFamilySearchCommand(['--help'], rootHelpCap.ctx)).exitCode).toBe(0);
    expect(rootHelpCap.stdout.join('\n')).toContain('film');
  });

  it('prefers canonical collection_title over auto-collections, broadens search image_ark extraction, and supports --exact-year and --exact-place without touching givenName.exact', async () => {
    const searchResult = normalizeSearchResponse(
      {
        results: 1,
        entries: [
          {
            id: 'SYN-1900',
            title: 'Household of Alden Mercer, "United States, Census, 1900"',
            content: {
              gedcomx: {
                persons: [
                  {
                    id: 'p1',
                    principal: true,
                    names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
                    facts: [
                      {
                        type: 'http://gedcomx.org/Census',
                        date: { original: '1900' },
                        place: { original: 'Springfield, Sangamon, Illinois, United States' },
                      },
                    ],
                  },
                ],
                sourceDescriptions: [
                  {
                    id: 'sd_auto_M9JT-92D',
                    resourceType: 'http://familysearch.org/types/collection/auto',
                    titles: [{ value: 'United States, Residences, Census, 1930' }],
                  },
                  {
                    id: 'sd_c_1325221',
                    resourceType: 'http://gedcomx.org/Collection',
                    about: 'https://www.familysearch.org/service/cds/recapi/collections/1325221',
                    titles: [{ value: 'United States, Census, 1900' }],
                  },
                  {
                    id: 'sd_r1',
                    resourceType: 'http://gedcomx.org/Record',
                    identifiers: {
                      'http://familysearch.org/custom': [
                        'https://www.familysearch.org/ark:/61903/3:1:S3HY-SYNTH-1900',
                      ],
                    },
                  },
                ],
              },
            },
          },
        ],
      },
      { scope: 'records', given: 'Alden', surname: 'Mercer', limit: 10 },
      'production',
      'browser'
    );
    expect(searchResult.hits[0]?.collection_id).toBe('1325221');
    expect(searchResult.hits[0]?.collection_title).toBe('United States, Census, 1900');
    expect(searchResult.hits[0]?.image_ark).toBe('ark:/61903/3:1:S3HY-SYNTH-1900');

    // Direct extractSearchHitImageArk check on sd.fields and arbitrary entry.links key
    expect(
      extractSearchHitImageArk({
        sourceDescs: [
          {
            id: 'sd_r',
            fields: [
              {
                type: 'http://familysearch.org/types/fields/ImageArk',
                values: [{ text: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-FIELD-1' }],
              },
            ],
          },
        ],
      })
    ).toBe('ark:/61903/3:1:33SQ-FIELD-1');

    // --exact-year and --exact-place query params, web URL, GEDCOM X summary, and CLI routing
    const params = {
      scope: 'records' as const,
      given: 'Alden',
      surname: 'Mercer',
      eventYear: '1880',
      birthYear: '1850-1855',
      deathYear: '1920',
      place: 'Illinois',
      residencePlace: 'Springfield, Illinois',
      birthPlace: 'Ohio',
      deathPlace: 'Michigan',
      exactYear: true,
      exactPlace: true,
      limit: 10,
    };
    const qs = buildSearchQueryParams(params);
    expect(qs.get('q.anyDate.exact')).toBe('on');
    expect(qs.get('q.birthLikeDate.exact')).toBe('on');
    expect(qs.get('q.deathLikeDate.exact')).toBe('on');
    expect(qs.get('q.anyPlace.exact')).toBe('on');
    expect(qs.get('q.residenceLikePlace.exact')).toBe('on');
    expect(qs.get('q.birthLikePlace.exact')).toBe('on');
    expect(qs.get('q.deathLikePlace.exact')).toBe('on');
    expect(qs.get('m.queryRequireDefault')).toBe('on');
    expect(qs.has('q.givenName.exact')).toBe(false);
    expect(qs.has('q.surname.exact')).toBe(false);

    const webUrl = new URL(buildSearchWebUrl('production', params));
    expect(webUrl.searchParams.get('q.anyDate.exact')).toBe('on');
    expect(webUrl.searchParams.get('q.anyPlace.exact')).toBe('on');
    expect(webUrl.searchParams.get('m.queryRequireDefault')).toBe('on');
    expect(webUrl.searchParams.has('q.givenName.exact')).toBe(false);

    const summary = buildGedcomXSearchQuery(params);
    expect(summary).toContain('yearExact:on');
    expect(summary).toContain('placeExact:on');
    expect(summary).not.toContain('exact:on');

    const capturedUrls: string[] = [];
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p12-exact-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-exact-token',
    };
    const searchCap = makeTestContext({
      env,
      fetchHandler: (url) => {
        capturedUrls.push(url);
        return new Response(
          JSON.stringify({
            results: 1,
            entries: [
              {
                id: 'SYN-1880',
                title: 'Alden Mercer, "United States, Census, 1880"',
                content: {
                  gedcomx: {
                    persons: [
                      { id: 'p1', principal: true, names: [{ nameForms: [{ fullText: 'Alden M Mercer' }] }] },
                    ],
                    sourceDescriptions: [
                      {
                        id: 'sd_c_1417683',
                        resourceType: 'http://gedcomx.org/Collection',
                        titles: [{ value: 'United States, Census, 1880' }],
                      },
                    ],
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    expect(
      (
        await runFamilySearchCommand(
          [
            'search',
            '--scope',
            'records',
            '--given',
            'Alden',
            '--surname',
            'Mercer',
            '--event-year',
            '1880',
            '--event-place',
            'Illinois',
            '--exact-year',
            '--exact-place',
          ],
          searchCap.ctx
        )
      ).exitCode
    ).toBe(0);
    const reqUrl = new URL(capturedUrls[0] ?? 'https://www.familysearch.org');
    expect(reqUrl.searchParams.get('q.anyDate.exact')).toBe('on');
    expect(reqUrl.searchParams.get('q.anyPlace.exact')).toBe('on');
    expect(reqUrl.searchParams.get('m.queryRequireDefault')).toBe('on');
    expect(reqUrl.searchParams.has('q.givenName.exact')).toBe(false);
    expect(searchCap.stdout.join('\n')).toContain('United States, Census, 1880');

    // Help and guide document --exact-year and --exact-place
    const helpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['search', '--help'], helpCap.ctx)).exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('--exact-year');
    expect(helpCap.stdout.join('\n')).toContain('--exact-place');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--exact-year');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--exact-place');
  });

  it('covers Pass #12 film, download --offset, DAS node, and collection_title error and fallback branches', async () => {
    // Domain fallback branches
    expect(() => parseFilmTarget('')).toThrow(FamilySearchError);
    expect(parseFilmTarget('https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-002')).toEqual({
      kind: 'image_ark',
      ark: 'ark:/61903/3:1:33SQ-SYNTH-002',
      imageId: '3:1:33SQ-SYNTH-002',
    });
    expect(extractRecordImageNavigation(null)).toEqual({
      apid: null,
      prev_image_ark: null,
      next_image_ark: null,
      waypoint_image_index: null,
      waypoint_image_count: null,
    });
    expect(
      extractRecordImageNavigation({
        link: [
          {
            rel: 'node',
            href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1961-44606-12069-76',
          },
        ],
      }).apid
    ).toBe('TH-1961-44606-12069-76');
    expect(parseDasParentsResponse(null)).toBeNull();
    expect(parseDasParentsResponse({ parents: [] })).toBeNull();
    expect(parseDasParentsResponse({ parents: [{ nameSpace: 'dgs', childName: 'invalid' }] })).toBeNull();
    expect(parseDasFilmNodeResponse(null, '007600123')).toEqual({
      dgs_number: '007600123',
      film_apid: null,
      total_images: 0,
      restricted: null,
    });
    expect(parseDasFilmChildrenResponse(null, '007600123', 'production')).toEqual([]);
    const fallbackFrames = parseDasFilmChildrenResponse(
      {
        children: [
          { apid: 'TH-1-2-3-4', name: '007600123_00009' },
          { apid: 'TH-1-2-3-5', name: 'unnumbered_frame' },
          { apid: '', name: 'skip' },
        ],
      },
      '007600123',
      'production'
    );
    expect(fallbackFrames.map((f) => f.image_number)).toEqual([9, 2]);
    expect(
      extractSearchHitImageArk({
        sourceDescs: [],
        entry: {
          link: [{ rel: 'other', href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-LINK-1' }],
        },
      })
    ).toBe('ark:/61903/3:1:33SQ-LINK-1');

    // collectionName direct extraction and auto-collection fallback when no canonical collection exists
    const colFallback = normalizeSearchResponse(
      {
        results: 2,
        entries: [
          {
            id: 'SYN-C1',
            collectionName: 'Direct Collection Name',
            content: {
              gedcomx: { persons: [{ id: 'p1', names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }] }] },
            },
          },
          {
            id: 'SYN-C2',
            content: {
              gedcomx: {
                persons: [{ id: 'p2', names: [{ nameForms: [{ fullText: 'Clara Vance' }] }] }],
                sourceDescriptions: [
                  {
                    id: 'sd_auto_X1',
                    resourceType: 'http://familysearch.org/types/collection/auto',
                    titles: [{ value: 'Auto Fallback Collection' }],
                  },
                ],
              },
            },
          },
        ],
      },
      { scope: 'records', given: 'Alden', limit: 5 },
      'production',
      'oauth'
    );
    expect(colFallback.hits[0]?.collection_title).toBe('Direct Collection Name');
    expect(colFallback.hits[1]?.collection_title).toBe('Auto Fallback Collection');

    const tmpDir = makeTempDir('kinloom-fs-p12-edges-');
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const mkEdgeResp = (url: string): { status: number; ct: string; body: Buffer | string } => {
      if (url.endsWith('/ark:/61903/3:1:33SQ-RESTRICTED')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            rights: ['http://familysearch.org/accessControl?restricted=true&authorized=false'],
          }),
        };
      }
      if (url.endsWith('/ark:/61903/3:1:33SQ-UNAVAIL')) {
        return { status: 200, ct: 'application/x-gedcomx-v1+json', body: JSON.stringify({ links: {} }) };
      }
      if (url.endsWith('/ark:/61903/3:1:33SQ-NO-PARENT')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            rights: [
              'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
            ],
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1-2-3-99/dist.jpg',
              },
            },
          }),
        };
      }
      if (url.includes('/das/v2/TH-1-2-3-99/parents')) {
        return { status: 200, ct: 'application/json', body: JSON.stringify({ parents: [] }) };
      }
      if (url.endsWith('/ark:/61903/3:1:33SQ-FRAME1')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            rights: [
              'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
            ],
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1-2-3-1/dist.jpg',
              },
            },
          }),
        };
      }
      if (url.includes('/das/v2/TH-1-2-3-1/parents')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({
            parents: [{ parentApid: 'TH-1-2-3-0', nameSpace: 'dgs', childName: '007600999_00001' }],
          }),
        };
      }
      if (url.includes('/das/v2/dgs%3A007600999/children')) {
        if (url.includes('pos=0')) {
          return {
            status: 200,
            ct: 'application/json',
            body: JSON.stringify({
              children: [{ apid: 'TH-1-2-3-1', name: '007600999_00001', order: 1 }],
            }),
          };
        }
        return { status: 200, ct: 'application/json', body: JSON.stringify({ children: [] }) };
      }
      if (url.endsWith('/das/v2/dgs%3A007600999')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({ name: '007600999', apid: 'TH-1-2-3-0', childCount: 1 }),
        };
      }
      if (url.endsWith('/das/v2/TH-1-2-3-77')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({
            rights: ['http://familysearch.org/accessControl?restricted=true&authorized=false'],
          }),
        };
      }
      if (url.endsWith('/das/v2/TH-1-2-3-88')) {
        return { status: 200, ct: 'application/json', body: JSON.stringify({ name: 'no-stream' }) };
      }
      if (url.endsWith('/ark:/61903/3:1:33SQ-PREV-SRC')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            rights: [
              'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
            ],
            links: {
              prev: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-PREV-DST' },
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1-2-3-2/dist.jpg',
              },
            },
          }),
        };
      }
      if (url.endsWith('/ark:/61903/3:1:33SQ-PREV-DST')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            rights: [
              'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
            ],
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1-2-3-3/dist.jpg',
              },
            },
          }),
        };
      }
      if (url.includes('/TH-1-2-3-3/dist.jpg')) {
        return { status: 200, ct: 'image/jpeg', body: jpegBytes };
      }
      return { status: 404, ct: 'application/json', body: JSON.stringify({ error: 'Not Found' }) };
    };

    const runChecks = async (
      cmd: ReturnType<typeof createFamilySearchCommand>,
      env: NodeJS.ProcessEnv,
      fetchHandler?: (url: string) => Response
    ) => {
      const invoke = async (args: string[]) => {
        const cap = makeTestContext({ env, ...(fetchHandler ? { fetchHandler } : {}) });
        const res = await cmd(args, cap.ctx);
        return { exitCode: res.exitCode, json: JSON.parse(cap.stdout.join('\n')) as Record<string, unknown> };
      };
      const outPath = path.join(tmpDir, 'edge.jpg');
      expect(
        (
          await invoke([
            'download',
            'ark:/61903/3:1:33SQ-RESTRICTED',
            '--offset',
            '1',
            '--out',
            outPath,
            '--json',
          ])
        ).json['error_code']
      ).toBe('IMAGE_RESTRICTED');
      expect(
        (
          await invoke([
            'download',
            'ark:/61903/3:1:33SQ-UNAVAIL',
            '--offset',
            '1',
            '--out',
            outPath,
            '--json',
          ])
        ).json['error_code']
      ).toBe('IMAGE_UNAVAILABLE');
      expect(
        (
          await invoke([
            'download',
            'ark:/61903/3:1:33SQ-NO-PARENT',
            '--offset',
            '1',
            '--out',
            outPath,
            '--json',
          ])
        ).json['error_code']
      ).toBe('IMAGE_UNAVAILABLE');
      expect(
        (
          await invoke([
            'download',
            'ark:/61903/3:1:33SQ-FRAME1',
            '--offset',
            '-1',
            '--out',
            outPath,
            '--json',
          ])
        ).json['error_code']
      ).toBe('NOT_FOUND');
      expect(
        (
          await invoke([
            'download',
            'ark:/61903/3:1:33SQ-FRAME1',
            '--offset',
            '5',
            '--out',
            outPath,
            '--json',
          ])
        ).json['error_code']
      ).toBe('NOT_FOUND');
      expect((await invoke(['download', 'TH-1-2-3-77', '--out', outPath, '--json'])).json['error_code']).toBe(
        'IMAGE_RESTRICTED'
      );
      expect((await invoke(['download', 'TH-1-2-3-88', '--out', outPath, '--json'])).json['error_code']).toBe(
        'IMAGE_UNAVAILABLE'
      );
      expect(
        (
          await invoke([
            'download',
            'ark:/61903/3:1:33SQ-PREV-SRC',
            '--offset',
            '-1',
            '--out',
            outPath,
            '--json',
          ])
        ).json['ark']
      ).toBe('ark:/61903/3:1:33SQ-PREV-DST');
      expect((await invoke(['film', 'ark:/61903/3:1:33SQ-UNAVAIL', '--json'])).json['error_code']).toBe(
        'IMAGE_UNAVAILABLE'
      );
      expect((await invoke(['film', 'ark:/61903/3:1:33SQ-NO-PARENT', '--json'])).json['error_code']).toBe(
        'IMAGE_UNAVAILABLE'
      );
      expect((await invoke(['film', '007600999', '--json'])).json['dgs_number']).toBe('007600999');
    };

    const browserCmd = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        fetchOverride: (url) => {
          const r = mkEdgeResp(url);
          return {
            status: r.status,
            url,
            contentType: r.ct,
            bodyBase64: (typeof r.body === 'string' ? Buffer.from(r.body, 'utf8') : r.body).toString(
              'base64'
            ),
          };
        },
      }),
    });
    await runChecks(browserCmd, {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    });

    await runChecks(
      createFamilySearchCommand(),
      {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p12-edge-oauth-'),
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-edge-token',
      },
      (url) => {
        const r = mkEdgeResp(url);
        return new Response(r.body, { status: r.status, headers: { 'content-type': r.ct } });
      }
    );
  });

  it('satisfies Pass #12 property-based invariants for --exact-year/--exact-place and DGS film metadata', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1750, max: 1950 }).map(String),
        fc.stringMatching(/^[A-Z][a-z]{3,10}$/),
        (year, place) => {
          const qsYear = buildSearchQueryParams({
            scope: 'records',
            given: 'Alden',
            eventYear: year,
            exactYear: true,
            limit: 5,
          });
          expect(qsYear.get('q.anyDate.exact')).toBe('on');
          expect(qsYear.get('m.queryRequireDefault')).toBe('on');
          expect(qsYear.has('q.givenName.exact')).toBe(false);

          const qsPlace = buildSearchQueryParams({
            scope: 'records',
            given: 'Alden',
            place,
            exactPlace: true,
            limit: 5,
          });
          expect(qsPlace.get('q.anyPlace.exact')).toBe('on');
          expect(qsPlace.get('m.queryRequireDefault')).toBe('on');
          expect(qsPlace.has('q.givenName.exact')).toBe(false);
        }
      ),
      { numRuns: 50 }
    );

    fc.assert(
      fc.property(fc.stringMatching(/^\d{9}$/), fc.integer({ min: 1, max: 9999 }), (dgs, imgNum) => {
        const padded = String(imgNum).padStart(5, '0');
        const extracted = extractRecordFilmMetadata({
          recordFields: {
            FsUnsupported: JSON.stringify({ FS_IMS_IMAGE_ID: `${dgs}_${padded}` }),
          },
        });
        expect(extracted.digital_film_number).toBe(dgs);
        expect(extracted.image_number).toBe(String(imgNum));
        expect(parseFilmTarget(dgs)).toEqual({ kind: 'dgs', dgsNumber: dgs });
      }),
      { numRuns: 50 }
    );
  });
});

describe('Between-Wave Pass #13: 9-digit DGS padding, HTTP 410 NOT_FOUND, download dgs_number/image_number, and --exact-relatives', () => {
  it('zero-pads 1-9 digit DGS numbers consistently across normalizeDgsNumber, catalog, film, download, and record metadata', async () => {
    expect(normalizeDgsNumber('7')).toBe('000000007');
    expect(normalizeDgsNumber('5810220')).toBe('005810220');
    expect(normalizeDgsNumber(' 8593559 ')).toBe('008593559');
    expect(normalizeDgsNumber('005810220')).toBe('005810220');
    expect(normalizeDgsNumber('1234567890')).toBe('1234567890');
    expect(normalizeDgsNumber('non-numeric')).toBe('non-numeric');

    expect(parseFilmTarget('5810220')).toEqual({ kind: 'dgs', dgsNumber: '005810220' });
    expect(parseFilmTarget('dgs:5810220')).toEqual({ kind: 'dgs', dgsNumber: '005810220' });
    expect(parseFilmTarget('dgs:1234')).toEqual({ kind: 'dgs', dgsNumber: '000001234' });
    expect(parseFilmTarget('https://www.familysearch.org/search/film/5810220')).toEqual({
      kind: 'dgs',
      dgsNumber: '005810220',
    });
    expect(
      parseFilmTarget(
        'https://www.familysearch.org/en/records/images/search-results?imageGroupNumbers=5810220'
      )
    ).toEqual({
      kind: 'dgs',
      dgsNumber: '005810220',
    });

    expect(parseMemoryDownloadTarget('dgs:5157315.742')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005157315.005157315_00742',
      dgsNumber: '005157315',
      frameName: '005157315_00742',
    });
    expect(parseMemoryDownloadTarget('dgs:5157315.00742')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005157315.005157315_00742',
      dgsNumber: '005157315',
      frameName: '005157315_00742',
    });
    expect(parseMemoryDownloadTarget('dgs:5157315.5157315_742')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005157315.005157315_00742',
      dgsNumber: '005157315',
      frameName: '005157315_00742',
    });
    expect(parseMemoryDownloadTarget('dgs:5157315.5157315_00742')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005157315.005157315_00742',
      dgsNumber: '005157315',
      frameName: '005157315_00742',
    });
    expect(parseMemoryDownloadTarget('dgs:005157315.005157315_00742')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005157315.005157315_00742',
      dgsNumber: '005157315',
      frameName: '005157315_00742',
    });
    expect(parseMemoryDownloadTarget('dgs:5157315.5157315_00742_a')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005157315.005157315_00742_a',
      dgsNumber: '005157315',
      frameName: '005157315_00742_a',
    });
    expect(parseMemoryDownloadTarget('dgs:5157315.custom_frame')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005157315.custom_frame',
      dgsNumber: '005157315',
      frameName: 'custom_frame',
    });
    expect(parseMemoryDownloadTarget('dgs:5157315.9999999_00742')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005157315.9999999_00742',
      dgsNumber: '005157315',
      frameName: '9999999_00742',
    });

    expect(
      extractRecordFilmMetadata({
        recordFields: { DigitalFilmNumber: '5157315', ImageNumber: '00742' },
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '005157315',
      image_number: '742',
    });
    expect(
      extractRecordFilmMetadata({
        sourceDescs: [{ about: 'https://www.familysearch.org/das/v2/dgs:5157315' }],
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '005157315',
      image_number: null,
    });

    const filmNode = parseDasFilmNodeResponse(
      { name: '5157315', apid: 'TH-1-2-3-4', childCount: 12 },
      '5157315'
    );
    expect(filmNode.dgs_number).toBe('005157315');
    const parents = parseDasParentsResponse({
      parents: [{ nameSpace: 'dgs', parentApid: 'TH-1-2-3-4', childName: '5157315_00742' }],
    });
    expect(parents).toEqual({
      dgs_number: '005157315',
      film_apid: 'TH-1-2-3-4',
      child_name: '5157315_00742',
      image_number: 742,
    });
    const children = parseDasFilmChildrenResponse(
      { children: [{ apid: 'TH-1-2-3-5', name: '005157315_00742', order: 742 }] },
      '5157315',
      'production'
    );
    expect(children[0]).toMatchObject({
      locator: 'dgs:005157315.005157315_00742',
      viewer_url: 'https://www.familysearch.org/search/film/005157315?i=741',
    });

    const requestedUrls: string[] = [];
    const tmpDir = makeTempDir('kinloom-fs-p13-dgs-');
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    };
    saveSession(browserEnv, {
      schema: 1,
      mode: 'browser',
      env: 'production',
      profile_dir: path.join(tmpDir, 'profile'),
      authenticated_at: '2026-12-05T13:30:00Z',
    });
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const browserHandler = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'persistent',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          requestedUrls.push(url);
          if (url === 'https://www.familysearch.org/das/v2/dgs%3A005157315') {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({ name: '005157315', apid: 'TH-10-20-30-40', childCount: 808 })
              ).toString('base64'),
            };
          }
          if (url === 'https://www.familysearch.org/das/v2/dgs%3A005157315/children?pos=0&count=2') {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  children: [
                    { apid: 'TH-10-20-30-41', name: '005157315_00001', order: 1 },
                    { apid: 'TH-10-20-30-42', name: '005157315_00002', order: 2 },
                  ],
                })
              ).toString('base64'),
            };
          }
          if (url === 'https://www.familysearch.org/das/v2/dgs%3A005157315.005157315_00742') {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  name: '005157315_00742',
                  apid: 'TH-10-20-30-742',
                  link: [
                    {
                      rel: 'stream-image-dist',
                      href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-10-20-30-742/dist.jpg',
                    },
                  ],
                })
              ).toString('base64'),
            };
          }
          if (url === 'https://www.familysearch.org/das/v2/TH-10-20-30-742/dist.jpg?redirect=false') {
            return {
              status: 200,
              url,
              contentType: 'image/jpeg',
              bodyBase64: jpegBytes.toString('base64'),
            };
          }
          return { status: 404, url, contentType: 'text/plain', bodyBase64: '' };
        },
        async close() {},
      }),
    });

    const filmCap = makeTestContext({ env: browserEnv });
    expect(
      (await browserHandler(['film', '5157315', '--start', '1', '--limit', '2', '--json'], filmCap.ctx))
        .exitCode
    ).toBe(0);
    expect(JSON.parse(filmCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      dgs_number: '005157315',
      total_images: 808,
      returned: 2,
    });

    const outShort = path.join(tmpDir, 'short-dgs.jpg');
    const dlShortCap = makeTestContext({ env: browserEnv });
    expect(
      (await browserHandler(['download', 'dgs:5157315.742', '--out', outShort, '--json'], dlShortCap.ctx))
        .exitCode
    ).toBe(0);
    expect(JSON.parse(dlShortCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      ark: null,
      dgs_number: '005157315',
      image_number: 742,
      bytes: jpegBytes.length,
    });
    expect(requestedUrls).toContain('https://www.familysearch.org/das/v2/dgs%3A005157315');
    expect(requestedUrls).toContain('https://www.familysearch.org/das/v2/dgs%3A005157315.005157315_00742');
  });

  it('maps HTTP 410 (Gone) on retired resources to NOT_FOUND across browser, OAuth, and binary download paths', async () => {
    expect(() =>
      assertValidBinaryDownloadResponse({
        status: 410,
        url: 'https://www.familysearch.org/das/v2/TH-1-2-3-4/dist.jpg',
        contentType: 'application/json',
        bytes: Buffer.from('{}'),
      })
    ).toThrow(FamilySearchError);
    try {
      assertValidBinaryDownloadResponse({
        status: 410,
        url: 'https://www.familysearch.org/das/v2/TH-1-2-3-4/dist.jpg',
        contentType: 'application/json',
        bytes: Buffer.from('{}'),
      });
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(FamilySearchError);
      expect((err as FamilySearchError).errorCode).toBe('NOT_FOUND');
      expect((err as FamilySearchError).status).toBe(410);
      expect((err as FamilySearchError).message).toContain('HTTP 410');
    }

    const tmpDir = makeTempDir('kinloom-fs-p13-410-');
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    };
    saveSession(browserEnv, {
      schema: 1,
      mode: 'browser',
      env: 'production',
      profile_dir: path.join(tmpDir, 'profile'),
      authenticated_at: '2026-12-05T13:30:00Z',
    });
    const browser410 = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'persistent',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          return {
            status: 410,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from(JSON.stringify({ error: 'Gone' })).toString('base64'),
          };
        },
        async close() {},
      }),
    });

    const commandsToCheck: readonly (readonly string[])[] = [
      ['record', 'ark:/61903/1:1:RETIRED-410', '--json'],
      ['person', 'KWC1-234', '--json'],
      ['sources', 'KWC1-234', '--json'],
      ['memories', 'KWC1-234', '--json'],
      ['catalog', '--id', '513294', '--json'],
      ['film', '005157315', '--json'],
      ['download', 'ark:/61903/3:1:33SQ-GONE-410', '--out', path.join(tmpDir, 'gone.jpg'), '--json'],
    ];

    for (const argv of commandsToCheck) {
      const cap = makeTestContext({ env: browserEnv });
      const res = await browser410([...argv], cap.ctx);
      expect(res.exitCode, `browser 410 for ${argv.join(' ')}`).toBe(1);
      const parsed = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        status: number;
        message: string;
        requires_interactive_human: boolean;
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.error_code).toBe('NOT_FOUND');
      expect(parsed.status).toBe(410);
      expect(parsed.message).toContain('HTTP 410');
      expect(parsed.requires_interactive_human).toBe(false);
    }

    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p13-410-oauth-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-oauth-410-tok',
    };
    for (const argv of commandsToCheck) {
      const cap = makeTestContext({
        env: oauthEnv,
        fetchHandler: () =>
          new Response(JSON.stringify({ error: 'Gone' }), {
            status: 410,
            headers: { 'content-type': 'application/json' },
          }),
      });
      const res = await runFamilySearchCommand([...argv], cap.ctx);
      expect(res.exitCode, `oauth 410 for ${argv.join(' ')}`).toBe(1);
      const parsed = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        status: number;
        message: string;
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.error_code).toBe('NOT_FOUND');
      expect(parsed.status).toBe(410);
      expect(parsed.message).toContain('HTTP 410');
    }
  });

  it('populates dgs_number and image_number on download JSON for 3:1, --offset, dgs:, and APID targets while keeping them null for memories', async () => {
    expect(extractDasFrameIdentityFromName('005157315_00742')).toEqual({
      dgs_number: '005157315',
      image_number: 742,
    });
    expect(extractDasFrameIdentityFromName('5157315_00001')).toEqual({
      dgs_number: '005157315',
      image_number: 1,
    });
    expect(extractDasFrameIdentityFromName('custom_name')).toEqual({
      dgs_number: null,
      image_number: null,
    });
    expect(extractDasFrameIdentityFromName(null)).toEqual({
      dgs_number: null,
      image_number: null,
    });
    expect(
      extractDasFrameIdentityFromNode(
        { name: 'custom_name', order: 12 },
        { dgs_number: '005157315', image_number: null }
      )
    ).toEqual({
      dgs_number: '005157315',
      image_number: 12,
    });
    expect(extractDasFrameIdentityFromNode(null, { dgs_number: '005157315', image_number: 5 })).toEqual({
      dgs_number: '005157315',
      image_number: 5,
    });

    const tmpDir = makeTempDir('kinloom-fs-p13-dl-');
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

    const makeMockPayload = (url: string): { status: number; ct: string; body: Buffer } => {
      if (url.endsWith('/ark:/61903/3:1:33SQ-P13-742')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: Buffer.from(
            JSON.stringify({
              links: {
                next: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-P13-743?cc=1417683' },
                'image-parents': {
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1942-25150-22713-72/parents',
                },
                'image-stream-image-dist': {
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1942-25150-22713-72/dist.jpg',
                },
              },
            })
          ),
        };
      }
      if (url.endsWith('/ark:/61903/3:1:33SQ-P13-743')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: Buffer.from(
            JSON.stringify({
              links: {
                prev: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-P13-742?cc=1417683' },
                'image-parents': {
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1951-25150-22858-71/parents',
                },
                'image-stream-image-dist': {
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1951-25150-22858-71/dist.jpg',
                },
              },
            })
          ),
        };
      }
      if (url.endsWith('/ark:/61903/3:1:33SQ-P13-NOLINK')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: Buffer.from(
            JSON.stringify({
              links: {
                'image-stream-image-dist': {
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1942-25150-22713-72/dist.jpg',
                },
              },
            })
          ),
        };
      }
      if (url.endsWith('/das/v2/TH-1942-25150-22713-72/parents')) {
        return {
          status: 200,
          ct: 'application/json',
          body: Buffer.from(
            JSON.stringify({
              parents: [
                { nameSpace: 'dgs', parentApid: 'TH-1951-25150-20342-34', childName: '005157315_00742' },
              ],
            })
          ),
        };
      }
      if (url.endsWith('/das/v2/TH-1951-25150-22858-71/parents')) {
        return {
          status: 200,
          ct: 'application/json',
          body: Buffer.from(
            JSON.stringify({
              parents: [
                { nameSpace: 'dgs', parentApid: 'TH-1951-25150-20342-34', childName: '005157315_00743' },
              ],
            })
          ),
        };
      }
      if (url.endsWith('/das/v2/dgs%3A005157315/children?pos=742&count=1')) {
        return {
          status: 200,
          ct: 'application/json',
          body: Buffer.from(
            JSON.stringify({
              children: [{ apid: 'TH-1951-25150-22858-71', name: '005157315_00743', order: 743 }],
            })
          ),
        };
      }
      if (
        url.endsWith('/das/v2/TH-1951-25150-22858-71') ||
        url.endsWith('/das/v2/dgs%3A005157315.005157315_00743')
      ) {
        return {
          status: 200,
          ct: 'application/json',
          body: Buffer.from(
            JSON.stringify({
              name: '005157315_00743',
              apid: 'TH-1951-25150-22858-71',
              link: [
                {
                  rel: 'stream-image-dist',
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1951-25150-22858-71/dist.jpg',
                },
              ],
            })
          ),
        };
      }
      if (url.includes('/dist.jpg')) {
        return { status: 200, ct: 'image/jpeg', body: jpegBytes };
      }
      if (url.endsWith('/platform/memories/memories/MEM-999')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: Buffer.from(
            JSON.stringify({
              sourceDescriptions: [{ about: 'https://www.familysearch.org/artifactmanager/MEM-999.jpg' }],
            })
          ),
        };
      }
      if (url.endsWith('/artifactmanager/MEM-999.jpg')) {
        return { status: 200, ct: 'image/jpeg', body: jpegBytes };
      }
      return { status: 404, ct: 'text/plain', body: Buffer.from('not found') };
    };

    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    };
    saveSession(browserEnv, {
      schema: 1,
      mode: 'browser',
      env: 'production',
      profile_dir: path.join(tmpDir, 'profile'),
      authenticated_at: '2026-12-05T13:30:00Z',
    });
    const browserCmd = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'persistent',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          const r = makeMockPayload(url);
          return { status: r.status, url, contentType: r.ct, bodyBase64: r.body.toString('base64') };
        },
        async close() {},
      }),
    });

    // Browser: 3:1 direct, 3:1 --offset 1 (direct next_image_ark), 3:1 --offset 1 (DAS fallback), dgs:, APID, memory, and plain text.
    const bDirect = makeTestContext({ env: browserEnv });
    expect(
      (
        await browserCmd(
          ['download', 'ark:/61903/3:1:33SQ-P13-742', '--out', path.join(tmpDir, 'b1.jpg'), '--json'],
          bDirect.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(bDirect.stdout.join('\n'))).toMatchObject({
      ark: 'ark:/61903/3:1:33SQ-P13-742',
      dgs_number: '005157315',
      image_number: 742,
    });

    const bOffsetDirect = makeTestContext({ env: browserEnv });
    expect(
      (
        await browserCmd(
          [
            'download',
            'ark:/61903/3:1:33SQ-P13-742',
            '--offset',
            '1',
            '--out',
            path.join(tmpDir, 'b2.jpg'),
            '--json',
          ],
          bOffsetDirect.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(bOffsetDirect.stdout.join('\n'))).toMatchObject({
      ark: 'ark:/61903/3:1:33SQ-P13-743',
      dgs_number: '005157315',
      image_number: 743,
    });

    const bOffsetFallback = makeTestContext({ env: browserEnv });
    expect(
      (
        await browserCmd(
          [
            'download',
            'ark:/61903/3:1:33SQ-P13-NOLINK',
            '--offset',
            '1',
            '--out',
            path.join(tmpDir, 'b3.jpg'),
            '--json',
          ],
          bOffsetFallback.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(bOffsetFallback.stdout.join('\n'))).toMatchObject({
      ark: null,
      dgs_number: '005157315',
      image_number: 743,
    });

    const bApid = makeTestContext({ env: browserEnv });
    expect(
      (
        await browserCmd(
          ['download', 'TH-1951-25150-22858-71', '--out', path.join(tmpDir, 'b4.jpg'), '--json'],
          bApid.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(bApid.stdout.join('\n'))).toMatchObject({
      ark: null,
      dgs_number: '005157315',
      image_number: 743,
    });

    const bMem = makeTestContext({ env: browserEnv });
    expect(
      (await browserCmd(['download', 'MEM-999', '--out', path.join(tmpDir, 'b5.jpg'), '--json'], bMem.ctx))
        .exitCode
    ).toBe(0);
    expect(JSON.parse(bMem.stdout.join('\n'))).toMatchObject({
      ark: null,
      dgs_number: null,
      image_number: null,
    });

    const bText = makeTestContext({ env: browserEnv });
    expect(
      (
        await browserCmd(
          ['download', 'ark:/61903/3:1:33SQ-P13-742', '--out', path.join(tmpDir, 'b6.jpg')],
          bText.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(bText.stdout.join('\n')).toContain('DGS: 005157315 (image #742)');

    // OAuth: 3:1 direct, 3:1 --offset 1, dgs: shorthand, APID, and memory.
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p13-dl-oauth-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p13-oauth-tok',
    };
    const oauthFetch = (url: string): Response => {
      const r = makeMockPayload(url);
      return new Response(new Uint8Array(r.body), { status: r.status, headers: { 'content-type': r.ct } });
    };

    const oOffset = makeTestContext({ env: oauthEnv, fetchHandler: oauthFetch });
    expect(
      (
        await runFamilySearchCommand(
          [
            'download',
            'ark:/61903/3:1:33SQ-P13-742',
            '--offset',
            '1',
            '--out',
            path.join(tmpDir, 'o1.jpg'),
            '--json',
          ],
          oOffset.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(oOffset.stdout.join('\n'))).toMatchObject({
      ark: 'ark:/61903/3:1:33SQ-P13-743',
      dgs_number: '005157315',
      image_number: 743,
      transport: 'oauth',
    });

    const oDgs = makeTestContext({ env: oauthEnv, fetchHandler: oauthFetch });
    expect(
      (
        await runFamilySearchCommand(
          ['download', 'dgs:5157315.743', '--out', path.join(tmpDir, 'o2.jpg'), '--json'],
          oDgs.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(oDgs.stdout.join('\n'))).toMatchObject({
      ark: null,
      dgs_number: '005157315',
      image_number: 743,
      transport: 'oauth',
    });

    const oMem = makeTestContext({ env: oauthEnv, fetchHandler: oauthFetch });
    expect(
      (
        await runFamilySearchCommand(
          ['download', 'MEM-999', '--out', path.join(tmpDir, 'o3.jpg'), '--json'],
          oMem.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(oMem.stdout.join('\n'))).toMatchObject({
      ark: null,
      dgs_number: null,
      image_number: null,
      transport: 'oauth',
    });
  });

  it('supports --exact-relatives on search without touching q.givenName.exact across query builders, CLI, help, and guide', async () => {
    const params = {
      scope: 'records' as const,
      given: 'Alden',
      surname: 'Mercer',
      fatherGiven: 'Thomas',
      fatherSurname: 'Mercer',
      motherGiven: 'Clara',
      motherSurname: 'Vance',
      spouseGiven: 'Elena',
      spouseSurname: 'Reed',
      exactSurname: true,
      exactRelatives: true,
      collection: '1417683',
      limit: 5,
    };

    const qs = buildSearchQueryParams(params);
    expect(qs.get('q.givenName')).toBe('Alden');
    expect(qs.has('q.givenName.exact')).toBe(false);
    expect(qs.get('q.surname.exact')).toBe('on');
    expect(qs.get('q.fatherGivenName.exact')).toBe('on');
    expect(qs.get('q.fatherSurname.exact')).toBe('on');
    expect(qs.get('q.motherGivenName.exact')).toBe('on');
    expect(qs.get('q.motherSurname.exact')).toBe('on');
    expect(qs.get('q.spouseGivenName.exact')).toBe('on');
    expect(qs.get('q.spouseSurname.exact')).toBe('on');
    expect(qs.get('m.queryRequireDefault')).toBe('on');

    const onlyRelativesQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Alden',
      surname: 'Mercer',
      motherGiven: 'Clara',
      exactRelatives: true,
      limit: 5,
    });
    expect(onlyRelativesQs.has('q.givenName.exact')).toBe(false);
    expect(onlyRelativesQs.has('q.surname.exact')).toBe(false);
    expect(onlyRelativesQs.get('q.motherGivenName.exact')).toBe('on');
    expect(onlyRelativesQs.has('q.fatherGivenName.exact')).toBe(false);
    expect(onlyRelativesQs.get('m.queryRequireDefault')).toBe('on');

    const webUrl = new URL(buildSearchWebUrl('production', params));
    expect(webUrl.searchParams.has('q.givenName.exact')).toBe(false);
    expect(webUrl.searchParams.get('q.fatherGivenName.exact')).toBe('on');
    expect(webUrl.searchParams.get('q.motherGivenName.exact')).toBe('on');
    expect(webUrl.searchParams.get('q.spouseGivenName.exact')).toBe('on');
    expect(webUrl.searchParams.get('m.queryRequireDefault')).toBe('on');

    const gedcomxQuery = buildGedcomXSearchQuery(params);
    expect(gedcomxQuery).toContain('surnameExact:on');
    expect(gedcomxQuery).toContain('relativesExact:on');
    expect(gedcomxQuery).not.toContain(' exact:on');

    const badFlagCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p13-sug-') },
    });
    expect(
      (await runFamilySearchCommand(['search', '--relatives-exact', '--json'], badFlagCap.ctx)).exitCode
    ).toBe(2);
    expect(JSON.parse(badFlagCap.stdout.join('\n')).message).toContain('--exact-relatives');

    const capturedUrls: string[] = [];
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p13-rel-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p13-rel-tok',
    };
    const searchCap = makeTestContext({
      env: oauthEnv,
      fetchHandler: (url) => {
        capturedUrls.push(url);
        return new Response(JSON.stringify({ total: 0, entries: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const searchRes = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--given',
        'Alden',
        '--surname',
        'Mercer',
        '--mother-given-name',
        'Clara',
        '--father-given',
        'Thomas',
        '--exact-relatives',
        '--limit',
        '3',
        '--json',
      ],
      searchCap.ctx
    );
    expect(searchRes.exitCode, searchCap.stderr.join('\n')).toBe(0);
    const reqUrl = new URL(capturedUrls[0] ?? 'https://example.invalid');
    expect(reqUrl.searchParams.get('q.motherGivenName')).toBe('Clara');
    expect(reqUrl.searchParams.get('q.motherGivenName.exact')).toBe('on');
    expect(reqUrl.searchParams.get('q.fatherGivenName')).toBe('Thomas');
    expect(reqUrl.searchParams.get('q.fatherGivenName.exact')).toBe('on');
    expect(reqUrl.searchParams.get('m.queryRequireDefault')).toBe('on');
    expect(reqUrl.searchParams.has('q.givenName.exact')).toBe(false);
    expect(reqUrl.searchParams.has('q.surname.exact')).toBe(false);

    const helpCap = makeTestContext({ env: oauthEnv });
    expect((await runFamilySearchCommand(['search', '--help'], helpCap.ctx)).exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('--exact-relatives');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--exact-relatives');
  });

  it('satisfies Pass #13 property-based invariants for normalizeDgsNumber and --exact-relatives', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^\d{1,9}$/), (rawDigits) => {
        const normalized = normalizeDgsNumber(rawDigits);
        expect(normalized).toMatch(/^\d{9}$/);
        expect(normalized.endsWith(rawDigits)).toBe(true);
        expect(normalizeDgsNumber(normalized)).toBe(normalized);
      }),
      { numRuns: 50 }
    );

    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Za-z]{2,12}$/),
        fc.stringMatching(/^[A-Za-z]{2,12}$/),
        fc.stringMatching(/^[A-Za-z]{2,12}$/),
        (given, surname, fatherGiven) => {
          const qs = buildSearchQueryParams({
            scope: 'records',
            given,
            surname,
            fatherGiven,
            exactRelatives: true,
            limit: 5,
          });
          expect(qs.get('q.fatherGivenName.exact')).toBe('on');
          expect(qs.get('m.queryRequireDefault')).toBe('on');
          expect(qs.has('q.givenName.exact')).toBe(false);
          expect(qs.has('q.surname.exact')).toBe(false);
        }
      ),
      { numRuns: 50 }
    );
  });
});

describe('Between-Wave Pass #14: dossier.person id consistency, catalog --subject alias, and search exact-flag docs', () => {
  it('exposes consistent id and pid on person and dossier.person across GEDCOM X and service normalizers', async () => {
    const gedcomxPerson = normalizePersonResponse(PERSON_DECEASED_FIXTURE, 'KWC1-234', 'production', 'oauth');
    expect(gedcomxPerson.id).toBe('KWC1-234');
    expect(gedcomxPerson.pid).toBe('KWC1-234');

    const servicePerson = normalizeServicePersonResponse(
      {
        data: {
          person: {
            id: 'KWC1-234',
            name: 'Alden Mercer',
            gender: 'Male',
            living: false,
            lifespan: '1850-1920',
          },
        },
      },
      'KWC1-234',
      'production',
      'browser'
    );
    expect(servicePerson.id).toBe('KWC1-234');
    expect(servicePerson.pid).toBe('KWC1-234');

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p14-dossier-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p14-token',
    };
    const fetchHandler = (url: string): Response => {
      if (url.includes('/platform/tree/persons/KWC1-234/sources')) {
        return new Response(JSON.stringify({ sourceDescriptions: [] }), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        });
      }
      if (url.includes('/platform/tree/persons/KWC1-234/memories')) {
        return new Response(null, { status: 204 });
      }
      if (url.includes('/platform/tree/ancestry')) {
        return new Response(JSON.stringify({ persons: [PERSON_DECEASED_FIXTURE.persons[0]] }), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        });
      }
      if (url.includes('/platform/tree/persons/KWC1-234')) {
        return new Response(JSON.stringify(PERSON_DECEASED_FIXTURE), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const dossierCap = makeTestContext({ env, fetchHandler });
    const dossierRes = await runFamilySearchCommand(['dossier', 'KWC1-234', '--json'], dossierCap.ctx);
    expect(dossierRes.exitCode, dossierCap.stderr.join('\n')).toBe(0);
    const dossierJson = JSON.parse(dossierCap.stdout.join('\n')) as {
      readonly pid: string;
      readonly person: { readonly id: string; readonly pid: string; readonly name: string } | null;
    };
    expect(dossierJson.pid).toBe('KWC1-234');
    expect(dossierJson.person).toMatchObject({
      id: 'KWC1-234',
      pid: 'KWC1-234',
    });
  });

  it('supports --subject as a Catalog v2 +subject filter and documents it in help and guide', async () => {
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p14-catalog-'),
    };
    const capturedUrls: string[] = [];
    const fetchHandler = (url: string): Response => {
      capturedUrls.push(url);
      return new Response(JSON.stringify(CATALOG_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const subjectCap = makeTestContext({ env, fetchHandler });
    const subjectRes = await runFamilySearchCommand(
      ['catalog', '--subject', 'Vital records', '--place', 'Springfield, Illinois', '--json'],
      subjectCap.ctx
    );
    expect(subjectRes.exitCode, subjectCap.stderr.join('\n')).toBe(0);
    expect(capturedUrls).toHaveLength(1);
    const catalogUrl = new URL(capturedUrls[0] ?? 'https://example.invalid');
    expect(catalogUrl.searchParams.get('query')).toBe(
      '+place:"Springfield, Illinois" +subject:"Vital records"'
    );
    expect(JSON.parse(subjectCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'catalog',
      returned: 1,
    });

    const helpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['catalog', '--help'], helpCap.ctx)).exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('--subject');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--subject');

    const emptyCap = makeTestContext({ env });
    const emptyRes = await runFamilySearchCommand(['catalog', '--json'], emptyCap.ctx);
    expect(emptyRes.exitCode).toBe(2);
    expect(emptyCap.stdout.join('\n')).toContain('--subject');
  });

  it('documents --exact-place indexed locality sensitivity and --given-name middle-initial behavior in help and guide', async () => {
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p14-search-docs-'),
    };
    const helpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['search', '--help'], helpCap.ctx)).exitCode).toBe(0);
    const helpOut = helpCap.stdout.join('\n');
    expect(helpOut).toContain('exact indexed locality string');
    expect(helpOut).toContain('single-letter middle initials');
    expect(FAMILYSEARCH_GUIDE.body).toContain('exact indexed locality string');
    expect(FAMILYSEARCH_GUIDE.body).toContain('single-letter middle initials');
  });
});

describe('Between-Wave Pass #15 fixes (catalog filtering, download MIME guard, record event fields)', () => {
  it('builds structured catalog query= clauses for multi-word keywords, quoted phrases, empty queries, and escaped quotes', () => {
    expect(
      buildCatalogSearchQuery({
        place: 'United States, Illinois, Sangamon',
        query: 'Probate records',
        wiki: false,
        limit: 10,
      })
    ).toBe('+place:"United States, Illinois, Sangamon" +keywords:"Probate" +keywords:"records"');

    expect(
      buildCatalogSearchQuery({
        place: 'United States, Illinois, Sangamon',
        query: '"Vital records" index',
        wiki: false,
        limit: 10,
      })
    ).toBe('+place:"United States, Illinois, Sangamon" +keywords:"Vital records" +keywords:"index"');

    expect(
      buildCatalogSearchQuery({
        query: '""   ',
        wiki: false,
        limit: 10,
      })
    ).toBe('');

    const emptyUrl = new URL(buildCatalogRequestUrl({ wiki: false, limit: 5 }, 'production'));
    expect(emptyUrl.searchParams.has('query')).toBe(false);
    expect(emptyUrl.searchParams.get('count')).toBe('5');
  });

  it('detects MIME vs file extension mismatches on download in JSON and plain-text outputs', async () => {
    expect(checkDownloadExtensionMismatch('application/pdf', '/tmp/memory.jpg')).toEqual({
      extension_mismatch: true,
      suggested_extension: '.pdf',
    });
    expect(checkDownloadExtensionMismatch('image/png; charset=binary', 'C:\\scans\\doc.JPG')).toEqual({
      extension_mismatch: true,
      suggested_extension: '.png',
    });
    expect(checkDownloadExtensionMismatch('image/jpeg', '/tmp/photo.jpeg')).toEqual({
      extension_mismatch: false,
      suggested_extension: null,
    });
    expect(checkDownloadExtensionMismatch('application/pdf', '/tmp/record.PDF')).toEqual({
      extension_mismatch: false,
      suggested_extension: null,
    });
    expect(checkDownloadExtensionMismatch('application/octet-stream', '/tmp/raw.jpg')).toEqual({
      extension_mismatch: false,
      suggested_extension: null,
    });
    expect(checkDownloadExtensionMismatch('application/pdf', '/tmp/noext')).toEqual({
      extension_mismatch: true,
      suggested_extension: '.pdf',
    });
    expect(checkDownloadExtensionMismatch('application/pdf', '/tmp/.hidden')).toEqual({
      extension_mismatch: true,
      suggested_extension: '.pdf',
    });
    expect(checkDownloadExtensionMismatch('constructor', '/tmp/foo.jpg')).toEqual({
      extension_mismatch: false,
      suggested_extension: null,
    });

    const tmpDir = makeTempDir('kinloom-fs-p15-dl-');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };
    saveSession(env, {
      schema: 1,
      mode: 'oauth',
      env: 'production',
      client_id: 'client-p15',
      access_token: 'tok-p15-dl',
      token_type: 'Bearer',
      obtained_at: '2026-01-01T00:00:00Z',
      expires_at: '2099-01-01T00:00:00Z',
    });

    const pdfBytes = Buffer.from('%PDF-1.4 synthetic pdf bytes');
    const fetchHandler = (url: string): Response => {
      if (url.includes('/platform/memories/memories/555111')) {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              {
                id: '555111',
                about: 'https://sg30p0.familysearchcdn.org/service/memories/555111.pdf',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('555111.pdf')) {
        return new Response(pdfBytes, {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const jsonOutPath = path.join(tmpDir, 'wrong-ext.jpg');
    const jsonCap = makeTestContext({ env, fetchHandler });
    const jsonRes = await runFamilySearchCommand(
      ['download', '555111', '--out', jsonOutPath, '--json'],
      jsonCap.ctx
    );
    expect(jsonRes.exitCode, jsonCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(jsonCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      content_type: 'application/pdf',
      extension_mismatch: true,
      suggested_extension: '.pdf',
    });

    const textOutPath = path.join(tmpDir, 'wrong-ext-plain.jpg');
    const textCap = makeTestContext({ env, fetchHandler });
    const textRes = await runFamilySearchCommand(['download', '555111', '--out', textOutPath], textCap.ctx);
    expect(textRes.exitCode, textCap.stderr.join('\n')).toBe(0);
    const plainOut = textCap.stdout.join('\n');
    expect(plainOut).toContain(
      "Warning: content type 'application/pdf' does not match output extension '.jpg'"
    );
    expect(plainOut).toContain('suggested extension: .pdf');

    const matchingOutPath = path.join(tmpDir, 'right-ext.pdf');
    const matchCap = makeTestContext({ env, fetchHandler });
    const matchRes = await runFamilySearchCommand(
      ['download', '555111', '--out', matchingOutPath],
      matchCap.ctx
    );
    expect(matchRes.exitCode, matchCap.stderr.join('\n')).toBe(0);
    expect(matchCap.stdout.join('\n')).not.toContain('Warning: content type');
  });

  it('exposes top-level event_type, event_date, and event_place on record matching search --scope records', async () => {
    const censusRec = normalizeRecordResponse(
      {
        description: '#sd_p_1',
        sourceDescriptions: [
          {
            id: 'sd_col',
            resourceType: 'http://gedcomx.org/Collection',
            titles: [{ value: 'United States Census, 1880' }],
            coverage: [{ temporal: { original: '1880-1880' }, spatial: { original: 'United States' } }],
          },
          {
            id: 'sd_p_1',
            about: '#p_1',
            titles: [{ value: 'John Smith, United States Census, 1880' }],
          },
        ],
        persons: [
          {
            id: 'p_1',
            principal: true,
            names: [{ nameForms: [{ fullText: 'John Smith' }] }],
            facts: [
              {
                type: 'http://gedcomx.org/Birth',
                date: { original: '1845' },
                place: { original: 'Illinois' },
              },
              {
                type: 'http://gedcomx.org/Census',
                date: { original: '1880' },
                place: { original: 'Springfield, Sangamon, Illinois, United States' },
              },
            ],
          },
        ],
      },
      'ark:/61903/1:1:MXSYN-1880',
      'https://www.familysearch.org/ark:/61903/1:1:MXSYN-1880',
      'browser',
      2026
    );
    expect(censusRec.event_type).toBe('Census');
    expect(censusRec.event_date).toBe('1880');
    expect(censusRec.event_place).toBe('Springfield, Sangamon, Illinois, United States');

    // Relationship Marriage fact takes precedence over vital-only Birth fact and ignores collection-level coverage.
    const marriageRec = normalizeRecordResponse(
      {
        description: '#sd_p_1',
        sourceDescriptions: [
          {
            id: 'sd_col',
            resourceType: 'http://gedcomx.org/Collection',
            coverage: [{ temporal: { original: '1800-1950' }, spatial: { original: 'Illinois' } }],
          },
          {
            id: 'sd_rec',
            resourceType: 'http://gedcomx.org/Record',
            coverage: [
              {
                recordType: 'http://gedcomx.org/Marriage',
                temporal: { original: '1892' },
                spatial: { original: 'Illinois' },
              },
            ],
          },
        ],
        persons: [
          {
            id: 'p_1',
            principal: true,
            names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
            facts: [{ type: 'http://gedcomx.org/Birth', date: { original: '1868' } }],
          },
          {
            id: 'p_2',
            names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }],
          },
        ],
        relationships: [
          {
            type: 'http://gedcomx.org/Couple',
            person1: { resourceId: 'p_1' },
            person2: { resourceId: 'p_2' },
            facts: [
              {
                type: 'http://gedcomx.org/Marriage',
                date: { original: '14 Jun 1892' },
                place: { original: 'Springfield, Sangamon, Illinois' },
              },
            ],
          },
        ],
      },
      'ark:/61903/1:1:MXSYN-1892',
      'https://www.familysearch.org/ark:/61903/1:1:MXSYN-1892',
      'oauth',
      2026
    );
    expect(marriageRec.event_type).toBe('Marriage');
    expect(marriageRec.event_date).toBe('14 Jun 1892');
    expect(marriageRec.event_place).toBe('Springfield, Sangamon, Illinois');

    // Fallback to record_fields when neither facts nor coverage carry the event, and fill missing place/date when types match.
    expect(
      extractRecordPrimaryEvent({
        principal: null,
        queriedPerson: null,
        relationshipFacts: [],
        sourceDescs: [],
        recordFields: {
          EVENT_TYPE: 'Death',
          EVENT_DATE: '12 Mar 1914',
          EVENT_PLACE: 'Springfield, Illinois',
        },
      })
    ).toEqual({
      event_type: 'Death',
      event_date: '12 Mar 1914',
      event_place: 'Springfield, Illinois',
    });

    expect(
      extractRecordPrimaryEvent({
        principal: {
          id: 'p_1',
          ark: null,
          name: 'Sidney Jones',
          role: 'principal',
          gender: null,
          age: null,
          birth_date: null,
          facts: [{ type: 'Death', date: '12 Mar 1914', place: null, value: null }],
          indexed_fields: {},
        },
        queriedPerson: null,
        relationshipFacts: [],
        sourceDescs: [],
        recordFields: {
          EVENT_TYPE: 'Death',
          EVENT_PLACE: 'Springfield, Sangamon, Illinois',
        },
      })
    ).toEqual({
      event_type: 'Death',
      event_date: '12 Mar 1914',
      event_place: 'Springfield, Sangamon, Illinois',
    });

    // Queried person facts are used when principal has no facts; plain-text record output includes Event: line.
    const tmpDir = makeTempDir('kinloom-fs-p15-rec-');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };
    saveSession(env, {
      schema: 1,
      mode: 'oauth',
      env: 'production',
      client_id: 'client-p15',
      access_token: 'tok-p15-rec',
      token_type: 'Bearer',
      obtained_at: '2026-01-01T00:00:00Z',
      expires_at: '2099-01-01T00:00:00Z',
    });
    const recCap = makeTestContext({
      env,
      fetchHandler: () =>
        new Response(
          JSON.stringify({
            description: '#sd_p_2',
            sourceDescriptions: [{ id: 'sd_p_2', about: '#p_2', titles: [{ value: 'Record Title' }] }],
            persons: [
              { id: 'p_1', principal: true, names: [{ nameForms: [{ fullText: 'Head Person' }] }] },
              {
                id: 'p_2',
                names: [{ nameForms: [{ fullText: 'Queried Person' }] }],
                facts: [
                  {
                    type: 'http://gedcomx.org/Census',
                    date: { original: '1900' },
                    place: { original: 'Springfield, Illinois' },
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
    });
    const recRes = await runFamilySearchCommand(['record', 'ark:/61903/1:1:MXSYN-1900'], recCap.ctx);
    expect(recRes.exitCode, recCap.stderr.join('\n')).toBe(0);
    expect(recCap.stdout.join('\n')).toContain('Event: Census | 1900 | Springfield, Illinois');
  });
});

describe('Between-Wave Pass #16: colon dgs locators, bare 3:1/3:2 ARKs, local INVALID_ARGUMENT rejection, and film IMAGE_RESTRICTED', () => {
  it('accepts colon dgs locators and bare 3:1/3:2 ARKs in download and film, and rejects malformed prefixed targets locally with INVALID_ARGUMENT', async () => {
    // 1. Colon-delimited dgs:<DGS>:<FRAME> normalizes identically to dot syntax
    expect(parseMemoryDownloadTarget('dgs:004220975:2229')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:004220975.004220975_02229',
      dgsNumber: '004220975',
      frameName: '004220975_02229',
    });
    expect(parseMemoryDownloadTarget('dgs:005810090:1')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005810090.005810090_00001',
      dgsNumber: '005810090',
      frameName: '005810090_00001',
    });
    expect(parseMemoryDownloadTarget('dgs:5157315:742')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005157315.005157315_00742',
      dgsNumber: '005157315',
      frameName: '005157315_00742',
    });
    expect(parseMemoryDownloadTarget('dgs:5157315:5157315_742')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005157315.005157315_00742',
      dgsNumber: '005157315',
      frameName: '005157315_00742',
    });

    // 2. Bare 3:1:<ID> and 3:2:<ID> normalize to canonical ark:/61903/... targets
    expect(parseMemoryDownloadTarget('3:1:33SQ-TEST-001')).toEqual({
      kind: 'record_image_ark',
      ark: 'ark:/61903/3:1:33SQ-TEST-001',
      imageId: '3:1:33SQ-TEST-001',
    });
    expect(parseMemoryDownloadTarget('3:2:MEM-SYNTH-001')).toEqual({
      kind: 'memory_ark',
      ark: 'ark:/61903/3:2:MEM-SYNTH-001',
    });
    expect(parseFilmTarget('3:1:33SQ-TEST-001')).toEqual({
      kind: 'image_ark',
      ark: 'ark:/61903/3:1:33SQ-TEST-001',
      imageId: '3:1:33SQ-TEST-001',
    });

    // 3. Malformed dgs:, ark:, 3:1:, and 3:2: targets throw INVALID_ARGUMENT locally
    const badDownloadTargets = [
      'dgs:005157315',
      'dgs:005157315:',
      'dgs:005157315.',
      'dgs:abc:1',
      'dgs:005157315:1:2',
      'dgs:005157315..742',
      'dgs:005157315:a..b',
      'ark:bad',
      'ark:/61903/3:1:',
      'ark:/61903/3:1:bad..id',
      '3:1:',
      '3:1:bad/id',
      '3:1:bad..id',
      '3:2:',
    ];
    for (const bad of badDownloadTargets) {
      let caught: unknown;
      try {
        parseMemoryDownloadTarget(bad);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(FamilySearchError);
      const fsErr = caught as FamilySearchError;
      expect(fsErr.errorCode).toBe('INVALID_ARGUMENT');
      expect(fsErr.exitCode).toBe(2);
      expect(fsErr.message).toContain('dgs:005157315.742');
      expect(fsErr.message).toContain('dgs:005157315:742');
      expect(fsErr.message).toContain('ark:/61903/3:1:...');
    }

    const badFilmTargets = [
      'dgs:005157315:742',
      'dgs:bad',
      'ark:bad',
      'ark:/61903/3:1:bad..id',
      'ark:/61903/1:1:ABCD-1234',
      '3:1:',
      '3:1:bad..id',
      '3:2:MEM-SYNTH-001',
    ];
    for (const bad of badFilmTargets) {
      let caught: unknown;
      try {
        parseFilmTarget(bad);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(FamilySearchError);
      const fsErr = caught as FamilySearchError;
      expect(fsErr.errorCode).toBe('INVALID_ARGUMENT');
      expect(fsErr.exitCode).toBe(2);
    }

    // 4. End-to-end CLI rejects malformed targets with 0 network/browser calls and no file write
    const tmpDir = makeTempDir('kinloom-fs-p16-targets-');
    const outPath = path.join(tmpDir, 'should-not-exist.jpg');
    let factoryCalls = 0;
    const fetchedUrls: string[] = [];
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p16-local',
    };
    const handler = createFamilySearchCommand({
      browserFactory: async () => {
        factoryCalls += 1;
        throw new Error('browserFactory should not run for malformed targets');
      },
    });
    for (const argv of [
      ['download', 'dgs:005157315', '--out', outPath, '--json'],
      ['download', 'ark:bad', '--out', outPath, '--json'],
      ['download', '3:1:', '--out', outPath, '--json'],
      ['film', 'dgs:005157315:742', '--json'],
      ['film', '3:2:MEM-SYNTH-001', '--json'],
    ]) {
      const cap = makeTestContext({
        env,
        fetchHandler: (url) => {
          fetchedUrls.push(url);
          return new Response('{}', { status: 200 });
        },
      });
      const res = await handler(argv, cap.ctx);
      expect(res.exitCode).toBe(2);
      expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
        ok: false,
        error_code: 'INVALID_ARGUMENT',
      });
    }
    expect(factoryCalls).toBe(0);
    expect(fetchedUrls).toEqual([]);
    expect(fs.existsSync(outPath)).toBe(false);

    // 5. End-to-end OAuth download routes colon dgs: and bare 3:1: to DAS / record-image endpoints, never /platform/memories/memories/
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const routedUrls: string[] = [];
    const colonOut = path.join(tmpDir, 'colon-dgs.jpg');
    const colonCap = makeTestContext({
      env,
      fetchHandler: (url) => {
        routedUrls.push(url);
        if (url.endsWith('/das/v2/dgs%3A005157315.005157315_00742')) {
          return new Response(
            JSON.stringify({
              apid: 'TH-1961-44606-12211-48',
              name: '005157315_00742',
              order: 742,
              links: {
                'image-stream-image-dist': {
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1961-44606-12211-48/dist.jpg',
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.includes('/TH-1961-44606-12211-48/dist.jpg')) {
          return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    const colonRes = await runFamilySearchCommand(
      ['download', 'dgs:5157315:742', '--out', colonOut, '--json'],
      colonCap.ctx
    );
    expect(colonRes.exitCode, colonCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(colonCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      dgs_number: '005157315',
      image_number: 742,
    });
    expect(routedUrls.some((u) => u.includes('/platform/memories/memories/'))).toBe(false);

    const bareArkOut = path.join(tmpDir, 'bare-3-1.jpg');
    const bareArkUrls: string[] = [];
    const bareArkCap = makeTestContext({
      env,
      fetchHandler: (url) => {
        bareArkUrls.push(url);
        if (url.endsWith('/ark:/61903/3:1:33SQ-TEST-001')) {
          return new Response(
            JSON.stringify({
              rights: [
                'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
              ],
              links: {
                'image-stream-image-dist': {
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1961-44606-12211-48/dist.jpg',
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
          );
        }
        if (url.includes('/das/v2/TH-1961-44606-12211-48/parents')) {
          return new Response(
            JSON.stringify({
              parents: [{ parentApid: 'TH-1-2-3-0', nameSpace: 'dgs', childName: '005157315_00742' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.includes('/TH-1961-44606-12211-48/dist.jpg')) {
          return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    const bareArkRes = await runFamilySearchCommand(
      ['download', '3:1:33SQ-TEST-001', '--out', bareArkOut, '--json'],
      bareArkCap.ctx
    );
    expect(bareArkRes.exitCode, bareArkCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(bareArkCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      ark: 'ark:/61903/3:1:33SQ-TEST-001',
      dgs_number: '005157315',
      image_number: 742,
    });
    expect(bareArkUrls.some((u) => u.includes('/platform/memories/memories/'))).toBe(false);
  });

  it('classifies restricted 3:1 ARKs without a DAS APID as IMAGE_RESTRICTED in film across both browser and OAuth transports, and updates help and guide', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p16-film-restricted-');
    const mkMetaResponse = (url: string): { status: number; ct: string; body: string } => {
      if (url.endsWith('/ark:/61903/3:1:33SQ-LOCKED-001')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({
            sourceDescriptions: [
              {
                rights: [
                  'http://familysearch.org/accessControl?restricted=true&allowDownload=false&authorized=false',
                ],
              },
            ],
            links: {},
          }),
        };
      }
      if (url.endsWith('/ark:/61903/3:1:33SQ-NO-APID-002')) {
        return {
          status: 200,
          ct: 'application/x-gedcomx-v1+json',
          body: JSON.stringify({ links: {} }),
        };
      }
      return { status: 404, ct: 'application/json', body: JSON.stringify({ error: 'Not Found' }) };
    };

    // Browser transport: restricted 3:1 (with bare 3:1 input) -> IMAGE_RESTRICTED; unrestricted missing APID -> IMAGE_UNAVAILABLE
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };
    const browserHandler = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          const r = mkMetaResponse(url);
          return {
            status: r.status,
            url,
            contentType: r.ct,
            bodyBase64: Buffer.from(r.body).toString('base64'),
          };
        },
        async close() {},
      }),
    });

    const brRestrictedCap = makeTestContext({ env: browserEnv });
    const brRestrictedRes = await browserHandler(
      ['film', '3:1:33SQ-LOCKED-001', '--mode', 'browser', '--json'],
      brRestrictedCap.ctx
    );
    expect(brRestrictedRes.exitCode).toBe(1);
    expect(JSON.parse(brRestrictedCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'IMAGE_RESTRICTED',
    });

    const brUnavailCap = makeTestContext({ env: browserEnv });
    const brUnavailRes = await browserHandler(
      ['film', '3:1:33SQ-NO-APID-002', '--mode', 'browser', '--json'],
      brUnavailCap.ctx
    );
    expect(brUnavailRes.exitCode).toBe(1);
    expect(JSON.parse(brUnavailCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'IMAGE_UNAVAILABLE',
    });

    // OAuth transport: restricted 3:1 -> IMAGE_RESTRICTED; unrestricted missing APID -> IMAGE_UNAVAILABLE
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p16-film',
    };
    const oauthFetch = (url: string) => {
      const r = mkMetaResponse(url);
      return new Response(r.body, { status: r.status, headers: { 'content-type': r.ct } });
    };

    const oaRestrictedCap = makeTestContext({ env: oauthEnv, fetchHandler: oauthFetch });
    const oaRestrictedRes = await runFamilySearchCommand(
      ['film', '3:1:33SQ-LOCKED-001', '--mode', 'oauth', '--json'],
      oaRestrictedCap.ctx
    );
    expect(oaRestrictedRes.exitCode).toBe(1);
    expect(JSON.parse(oaRestrictedCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'IMAGE_RESTRICTED',
    });

    const oaUnavailCap = makeTestContext({ env: oauthEnv, fetchHandler: oauthFetch });
    const oaUnavailRes = await runFamilySearchCommand(
      ['film', 'ark:/61903/3:1:33SQ-NO-APID-002', '--mode', 'oauth', '--json'],
      oaUnavailCap.ctx
    );
    expect(oaUnavailRes.exitCode).toBe(1);
    expect(JSON.parse(oaUnavailCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'IMAGE_UNAVAILABLE',
    });

    // Help and embedded guide checks
    const dlHelpCap = makeTestContext({ env: oauthEnv });
    expect((await runFamilySearchCommand(['download', '--help'], dlHelpCap.ctx)).exitCode).toBe(0);
    const dlHelp = dlHelpCap.stdout.join('\n');
    expect(dlHelp).toContain('dgs:<DGS>.<FRAME>');
    expect(dlHelp).toContain('dgs:<DGS>:<FRAME>');
    expect(dlHelp).toContain('bare 3:1:*');

    const filmHelpCap = makeTestContext({ env: oauthEnv });
    expect((await runFamilySearchCommand(['film', '--help'], filmHelpCap.ctx)).exitCode).toBe(0);
    const filmHelp = filmHelpCap.stdout.join('\n');
    expect(filmHelp).toContain('dgs:<DGS>.<FRAME>');
    expect(filmHelp).toContain('dgs:<DGS>:<FRAME>');
    expect(filmHelp).toContain('bare 3:1:...');
    expect(filmHelp).toContain('IMAGE_RESTRICTED');

    expect(FAMILYSEARCH_GUIDE.body).toContain('dgs:<DGS>:<FRAME>');
    expect(FAMILYSEARCH_GUIDE.body).toContain('bare `3:1:...`');
    expect(FAMILYSEARCH_GUIDE.body).toContain('off by 1-2 frames');
    expect(FAMILYSEARCH_GUIDE.body).toContain('city-cataloged municipal holdings');
  });
});

describe('Between-Wave Pass #17: film 403 IMAGE_RESTRICTED, merged-PID dossier redirect, cold tree-data 401 warmup, sources URL parity, and DAS ARK surfacing', () => {
  it('classifies HTTP 403 on film/DAS endpoints as IMAGE_RESTRICTED (not SESSION_EXPIRED) while preserving 401 as SESSION_EXPIRED in both transports', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p17-film-403-');

    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    const mkBrowserHandler = (responder: (url: string) => { status: number; ct: string; body: string }) =>
      createFamilySearchCommand({
        browserFactory: async () => ({
          kind: 'cdp',
          cdpUrl: 'http://127.0.0.1:9222',
          async goto(url) {
            return { url, html: '<html><body>Signed in</body></html>' };
          },
          async currentState() {
            return {
              url: 'https://www.familysearch.org/tree/overview',
              html: '<html><body>Signed in</body></html>',
            };
          },
          async fetchInContext(url) {
            const r = responder(url);
            return {
              status: r.status,
              url,
              contentType: r.ct,
              bodyBase64: Buffer.from(r.body).toString('base64'),
            };
          },
          async close() {},
        }),
      });

    // Browser: HTTP 403 on /das/v2/dgs:<DGS>/children -> IMAGE_RESTRICTED (requires_interactive_human: false)
    const children403Handler = mkBrowserHandler((url) => {
      if (url.endsWith('/das/v2/dgs%3A001122334')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({ name: '001122334', apid: 'TH-1-2-3-4', childCount: 50 }),
        };
      }
      if (url.includes('/das/v2/dgs%3A001122334/children')) {
        return { status: 403, ct: 'application/json', body: JSON.stringify({ error: 'Forbidden' }) };
      }
      return { status: 404, ct: 'application/json', body: '{}' };
    });

    const br403Cap = makeTestContext({ env: browserEnv });
    const br403Res = await children403Handler(
      ['film', '001122334', '--mode', 'browser', '--json'],
      br403Cap.ctx
    );
    expect(br403Res.exitCode).toBe(1);
    expect(JSON.parse(br403Cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'IMAGE_RESTRICTED',
      requires_interactive_human: false,
    });

    // Browser: HTTP 403 on /das/v2/dgs:<DGS> node -> IMAGE_RESTRICTED
    const node403Handler = mkBrowserHandler(() => ({
      status: 403,
      ct: 'application/json',
      body: JSON.stringify({ error: 'Restricted' }),
    }));
    const brNode403Cap = makeTestContext({ env: browserEnv });
    const brNode403Res = await node403Handler(
      ['film', '001122334', '--mode', 'browser', '--json'],
      brNode403Cap.ctx
    );
    expect(brNode403Res.exitCode).toBe(1);
    expect(JSON.parse(brNode403Cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'IMAGE_RESTRICTED',
      requires_interactive_human: false,
    });

    // Browser: HTTP 401 on /das/v2/dgs:<DGS> -> still SESSION_EXPIRED (requires_interactive_human: true)
    const node401Handler = mkBrowserHandler(() => ({
      status: 401,
      ct: 'application/json',
      body: JSON.stringify({ error: 'Unauthorized' }),
    }));
    const br401Cap = makeTestContext({ env: browserEnv });
    const br401Res = await node401Handler(['film', '001122334', '--mode', 'browser', '--json'], br401Cap.ctx);
    expect(br401Res.exitCode).toBe(1);
    expect(JSON.parse(br401Cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
    });

    // OAuth: HTTP 403 on /das/v2/dgs:<DGS>/children -> IMAGE_RESTRICTED; HTTP 401 -> SESSION_EXPIRED
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p17-film',
    };
    const oa403Cap = makeTestContext({
      env: oauthEnv,
      fetchHandler: (url) => {
        if (url.endsWith('/das/v2/dgs%3A001122334')) {
          return new Response(JSON.stringify({ name: '001122334', apid: 'TH-1-2-3-4', childCount: 10 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const oa403Res = await runFamilySearchCommand(
      ['film', '001122334', '--mode', 'oauth', '--json'],
      oa403Cap.ctx
    );
    expect(oa403Res.exitCode).toBe(1);
    expect(JSON.parse(oa403Cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'IMAGE_RESTRICTED',
      requires_interactive_human: false,
    });

    const oa401Cap = makeTestContext({
      env: oauthEnv,
      fetchHandler: () =>
        new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const oa401Res = await runFamilySearchCommand(
      ['film', '001122334', '--mode', 'oauth', '--json'],
      oa401Cap.ctx
    );
    expect(oa401Res.exitCode).toBe(1);
    expect(JSON.parse(oa401Cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
    });
  });

  it('resolves merged/forwarded FamilySearch Tree PIDs once in dossier/person and preserves genuine 404 as NOT_FOUND', async () => {
    expect(
      extractForwardedPersonPid({
        requestedPid: 'AAAA-111',
        forwardedIdHeader: 'BBBB-222',
      })
    ).toBe('BBBB-222');
    expect(
      extractForwardedPersonPid({
        requestedPid: 'AAAA-111',
        locationHeader: 'https://www.familysearch.org/platform/tree/persons/CCCC-333',
      })
    ).toBe('CCCC-333');
    expect(
      extractForwardedPersonPid({
        requestedPid: 'AAAA-111',
        payload: { persons: [{ id: 'DDDD-444' }] },
      })
    ).toBe('DDDD-444');
    expect(
      extractForwardedPersonPid({
        requestedPid: 'AAAA-111',
        payload: { persons: [{ id: 'AAAA-111' }, { id: 'SPSP-999' }] },
      })
    ).toBeNull();
    expect(
      extractForwardedPersonPid({
        requestedPid: 'AAAA-111',
        forwardedIdHeader: 'AAAA-111',
      })
    ).toBeNull();

    const tmpDir = makeTempDir('kinloom-fs-p17-redirect-');
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    const seenBrowserUrls: string[] = [];
    const mergedBrowserHandler = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          seenBrowserUrls.push(url);
          if (url.endsWith('/platform/tree/persons/AAAA-111?relatives=true')) {
            return {
              status: 401,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{}').toString('base64'),
            };
          }
          if (url.endsWith('/service/tree/tree-data/v8/person/AAAA-111/all')) {
            return {
              status: 404,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{}').toString('base64'),
            };
          }
          if (url.endsWith('/platform/tree/persons/AAAA-111')) {
            return {
              status: 301,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{}').toString('base64'),
              xEntityForwardedId: 'BBBB-222',
              location: 'https://www.familysearch.org/platform/tree/persons/BBBB-222',
            };
          }
          if (url.endsWith('/service/tree/tree-data/v8/person/BBBB-222/all')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  id: 'BBBB-222',
                  name: 'Arthur Alder',
                  living: false,
                  lifeSpan: '1870-1940',
                })
              ).toString('base64'),
            };
          }
          if (url.endsWith('/platform/tree/persons/BBBB-222/sources')) {
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  sourceDescriptions: [
                    {
                      id: 'SD-1',
                      about: 'https://www.familysearch.org/ark:/61903/1:1:SYNTH-1001',
                      titles: [{ value: '1900 Census' }],
                    },
                  ],
                })
              ).toString('base64'),
            };
          }
          if (url.includes('/platform/tree/ancestry?person=BBBB-222')) {
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  persons: [
                    {
                      id: 'BBBB-222',
                      living: false,
                      display: { name: 'Arthur Alder', ascendancyNumber: '1' },
                    },
                  ],
                })
              ).toString('base64'),
            };
          }
          if (url.endsWith('/platform/tree/persons/BBBB-222/memories')) {
            return { status: 204, url, contentType: 'application/json', bodyBase64: '' };
          }
          return {
            status: 404,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from('{}').toString('base64'),
          };
        },
        async close() {},
      }),
    });

    const mergedCap = makeTestContext({ env: browserEnv });
    const mergedRes = await mergedBrowserHandler(
      ['dossier', 'AAAA-111', '--mode', 'browser', '--json'],
      mergedCap.ctx
    );
    expect(mergedRes.exitCode, mergedCap.stderr.join('\n')).toBe(0);
    const mergedJson = JSON.parse(mergedCap.stdout.join('\n')) as Record<string, unknown>;
    expect(mergedJson).toMatchObject({
      ok: true,
      pid: 'BBBB-222',
      requested_pid: 'AAAA-111',
      redirected_from: 'AAAA-111',
      person: { pid: 'BBBB-222', id: 'BBBB-222', name: 'Arthur Alder', redirected_from: 'AAAA-111' },
      warnings: [],
    });
    expect(
      seenBrowserUrls.filter((u) => u.endsWith('/service/tree/tree-data/v8/person/BBBB-222/all'))
    ).toHaveLength(1);

    const textCap = makeTestContext({ env: browserEnv });
    const textRes = await mergedBrowserHandler(['dossier', 'AAAA-111', '--mode', 'browser'], textCap.ctx);
    expect(textRes.exitCode).toBe(0);
    expect(textCap.stdout.join('\n')).toContain(
      'Dossier for BBBB-222 (redirected from AAAA-111): Arthur Alder'
    );

    // Genuine 404 on browser transport still returns NOT_FOUND
    const missingBrowserHandler = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          if (url.includes('/platform/tree/persons/')) {
            return {
              status: 401,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{}').toString('base64'),
            };
          }
          return {
            status: 404,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from('{}').toString('base64'),
          };
        },
        async close() {},
      }),
    });
    const missingCap = makeTestContext({ env: browserEnv });
    const missingRes = await missingBrowserHandler(
      ['person', 'ZZZZ-404', '--mode', 'browser', '--json'],
      missingCap.ctx
    );
    expect(missingRes.exitCode).toBe(1);
    expect(JSON.parse(missingCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'NOT_FOUND',
    });

    // OAuth transport: 410 with X-Entity-Forwarded-Id resolves once; genuine 404 returns NOT_FOUND
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p17-redirect',
    };
    const oaRedirectCap = makeTestContext({
      env: oauthEnv,
      fetchHandler: (url) => {
        if (url.endsWith('/platform/tree/persons/AAAA-111?relatives=true')) {
          return new Response('{}', {
            status: 410,
            headers: { 'content-type': 'application/json', 'x-entity-forwarded-id': 'BBBB-222' },
          });
        }
        if (url.endsWith('/platform/tree/persons/BBBB-222?relatives=true')) {
          return new Response(
            JSON.stringify({
              persons: [
                { id: 'BBBB-222', living: false, display: { name: 'Arthur Alder', lifespan: '1870-1940' } },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
          );
        }
        return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
      },
    });
    const oaRedirectRes = await runFamilySearchCommand(
      ['person', 'AAAA-111', '--mode', 'oauth', '--json'],
      oaRedirectCap.ctx
    );
    expect(oaRedirectRes.exitCode, oaRedirectCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(oaRedirectCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'BBBB-222',
      requested_pid: 'AAAA-111',
      redirected_from: 'AAAA-111',
    });

    const oaMissingCap = makeTestContext({
      env: oauthEnv,
      fetchHandler: () =>
        new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } }),
    });
    const oaMissingRes = await runFamilySearchCommand(
      ['person', 'ZZZZ-404', '--mode', 'oauth', '--json'],
      oaMissingCap.ctx
    );
    expect(oaMissingRes.exitCode).toBe(1);
    expect(JSON.parse(oaMissingCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'NOT_FOUND',
    });
  });

  it('recovers from a single cold tree-data HTTP 401 via bounded current-user warmup and fails immediately on a genuinely expired session', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p17-warmup-');
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    let personTreeDataCalls = 0;
    let probeCalls = 0;
    const warmupHandler = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          if (url.includes('/platform/tree/persons/COLD-111')) {
            return {
              status: 401,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{}').toString('base64'),
            };
          }
          if (url.endsWith('/service/tree/tree-data/current-user')) {
            probeCalls += 1;
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(JSON.stringify({ id: 'usr-1', contactName: 'steward' })).toString(
                'base64'
              ),
            };
          }
          if (url.endsWith('/service/tree/tree-data/v8/person/COLD-111/all')) {
            personTreeDataCalls += 1;
            if (personTreeDataCalls === 1) {
              return {
                status: 401,
                url,
                contentType: 'application/json',
                bodyBase64: Buffer.from('{}').toString('base64'),
              };
            }
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({ id: 'COLD-111', name: 'Sidney Jones', living: false })
              ).toString('base64'),
            };
          }
          return { status: 204, url, contentType: 'application/json', bodyBase64: '' };
        },
        async close() {},
      }),
    });

    const warmCap = makeTestContext({ env: browserEnv });
    const warmRes = await warmupHandler(['person', 'COLD-111', '--mode', 'browser', '--json'], warmCap.ctx);
    expect(warmRes.exitCode, warmCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(warmCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'COLD-111',
      name: 'Sidney Jones',
    });
    expect(probeCalls).toBe(1);
    expect(personTreeDataCalls).toBe(2);

    let expiredTreeDataCalls = 0;
    let expiredProbeCalls = 0;
    const expiredHandler = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          if (url.endsWith('/service/tree/tree-data/current-user')) {
            expiredProbeCalls += 1;
            return {
              status: 401,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{}').toString('base64'),
            };
          }
          if (url.endsWith('/service/tree/tree-data/v8/person/REAL-401/all')) {
            expiredTreeDataCalls += 1;
            return {
              status: 401,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{}').toString('base64'),
            };
          }
          return {
            status: 401,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from('{}').toString('base64'),
          };
        },
        async close() {},
      }),
    });

    const expiredCap = makeTestContext({ env: browserEnv });
    const expiredRes = await expiredHandler(
      ['person', 'REAL-401', '--mode', 'browser', '--json'],
      expiredCap.ctx
    );
    expect(expiredRes.exitCode).toBe(1);
    expect(JSON.parse(expiredCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
    });
    expect(expiredProbeCalls).toBe(1);
    expect(expiredTreeDataCalls).toBe(1);
  });

  it('extracts canonical source URLs consistently across links, resource, identifiers, nested sourceDescription, and citation text, and surfaces DAS frame ARKs', async () => {
    const gedcomRes = normalizeSourcesResponse(
      {
        persons: [
          {
            id: 'AAAA-111',
            sources: [
              {
                descriptionId: 'SD-REF-LINK',
                links: { record: { href: 'https://www.familysearch.org/ark:/61903/1:1:REFL-1001' } },
                attribution: { modified: 1700000000000 },
              },
            ],
          },
        ],
        sourceDescriptions: [
          {
            id: 'SD-REF-LINK',
            titles: [{ value: 'Source Linked Via Ref' }],
            links: {
              description: { href: 'https://api.familysearch.org/platform/sources/descriptions/SD-REF-LINK' },
            },
          },
          {
            id: 'SD-IDENT',
            titles: [{ value: 'Source Via Persistent Identifier' }],
            identifiers: {
              'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:IDEN-2002'],
            },
          },
          {
            id: 'SD-RESOURCE',
            titles: [{ value: 'Source Via Resource Field' }],
            resource: 'https://www.familysearch.org/ark:/61903/1:1:RSRC-3003',
          },
          {
            id: 'SD-CIT-URL',
            titles: [{ value: 'Source Via Citation URL' }],
            citations: [
              {
                value:
                  '"United States Census, 1910", FamilySearch (https://www.familysearch.org/ark:/61903/1:1:CITE-4004 : Tue Oct 07 2025).',
              },
            ],
          },
          {
            id: 'SD-UNLOCATED',
            titles: [{ value: 'Unlocated Oral Note' }],
            links: {
              description: {
                href: 'https://api.familysearch.org/platform/sources/descriptions/SD-UNLOCATED',
              },
            },
          },
        ],
      },
      'AAAA-111',
      20,
      'production',
      'oauth'
    );

    expect(gedcomRes.sources.map((s) => [s.id, s.url, s.ark])).toEqual([
      ['SD-REF-LINK', 'https://www.familysearch.org/ark:/61903/1:1:REFL-1001', 'ark:/61903/1:1:REFL-1001'],
      ['SD-IDENT', 'https://www.familysearch.org/ark:/61903/1:1:IDEN-2002', 'ark:/61903/1:1:IDEN-2002'],
      ['SD-RESOURCE', 'https://www.familysearch.org/ark:/61903/1:1:RSRC-3003', 'ark:/61903/1:1:RSRC-3003'],
      ['SD-CIT-URL', 'https://www.familysearch.org/ark:/61903/1:1:CITE-4004', 'ark:/61903/1:1:CITE-4004'],
      ['SD-UNLOCATED', null, null],
    ]);
    expect(gedcomRes.sources[0]?.modified).toBe(new Date(1700000000000).toISOString());

    const serviceRes = normalizeServiceSourcesResponse(
      {
        sourceReferences: [
          {
            id: 'SVC-NESTED',
            sourceDescription: {
              about: 'https://www.familysearch.org/ark:/61903/1:1:NEST-5005',
              titles: [{ value: 'Nested Source Description' }],
              citations: [{ value: 'County Marriage Book 3' }],
              notes: [{ text: 'Verified copy' }],
            },
          },
          {
            id: 'SVC-LINK',
            title: 'Service Source Link',
            links: { record: { href: 'https://www.familysearch.org/ark:/61903/1:1:SVCL-6006' } },
          },
        ],
      },
      'AAAA-111',
      20,
      'production',
      'browser'
    );
    expect(serviceRes.sources.map((s) => [s.id, s.title, s.url, s.ark])).toEqual([
      [
        'SVC-NESTED',
        'Nested Source Description',
        'https://www.familysearch.org/ark:/61903/1:1:NEST-5005',
        'ark:/61903/1:1:NEST-5005',
      ],
      [
        'SVC-LINK',
        'Service Source Link',
        'https://www.familysearch.org/ark:/61903/1:1:SVCL-6006',
        'ark:/61903/1:1:SVCL-6006',
      ],
    ]);

    expect(
      extractDasNodeArk({
        links: { image: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-DAS-777' } },
      })
    ).toBe('ark:/61903/3:1:33SQ-DAS-777');
    const dasFrames = parseDasFilmChildrenResponse(
      {
        children: [
          {
            apid: 'TH-1-2-3-7',
            name: '001122334_00007',
            order: 7,
            ark: 'ark:/61903/3:1:33SQ-DAS-777',
          },
          {
            apid: 'TH-1-2-3-8',
            name: '001122334_00008',
            order: 8,
          },
        ],
      },
      '001122334',
      'production'
    );
    expect(dasFrames[0]).toMatchObject({
      ark: 'ark:/61903/3:1:33SQ-DAS-777',
      viewer_url: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-DAS-777',
    });
    expect(dasFrames[1]).toMatchObject({
      ark: null,
      viewer_url: 'https://www.familysearch.org/search/film/001122334?i=7',
    });

    // OAuth download dgs:<DGS>:<FRAME> surfaces ark when DAS node exposes one
    const tmpDir = makeTempDir('kinloom-fs-p17-das-ark-');
    const outPath = path.join(tmpDir, 'frame7.jpg');
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const dlCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p17-das',
      },
      fetchHandler: (url) => {
        if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00007')) {
          return new Response(
            JSON.stringify({
              apid: 'TH-1-2-3-7',
              name: '001122334_00007',
              order: 7,
              ark: 'ark:/61903/3:1:33SQ-DAS-777',
              links: {
                'image-stream-image-dist': {
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1-2-3-7/dist.jpg',
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.includes('/TH-1-2-3-7/dist.jpg')) {
          return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    const dlRes = await runFamilySearchCommand(
      ['download', 'dgs:001122334:7', '--out', outPath, '--mode', 'oauth', '--json'],
      dlCap.ctx
    );
    expect(dlRes.exitCode, dlCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(dlCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      ark: 'ark:/61903/3:1:33SQ-DAS-777',
      dgs_number: '001122334',
      image_number: 7,
      viewer_url: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-DAS-777',
    });
  });

  it('defaults dossier sources limit to 100, supports --sources-limit, and warns on sources or memories truncation', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p18-dossier-trunc-');
    const authEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p18-dossier',
    };
    const makeSourcesPayload = (count: number) => ({
      persons: [
        {
          id: 'AAAA-111',
          sources: Array.from({ length: count }, (_, idx) => ({
            id: `sr-${idx + 1}`,
            description: `#sd-${idx + 1}`,
          })),
        },
      ],
      sourceDescriptions: Array.from({ length: count }, (_, idx) => ({
        id: `sd-${idx + 1}`,
        about: `https://www.familysearch.org/ark:/61903/1:1:SYNTH-${String(idx + 1).padStart(4, '0')}`,
        titles: [{ value: `Synthetic Record ${idx + 1}` }],
      })),
    });
    const makeMemoriesPayload = (count: number) => ({
      sourceDescriptions: Array.from({ length: count }, (_, idx) => ({
        id: `mem-${idx + 1}`,
        about: `https://www.familysearch.org/memories/memory/${1000 + idx}`,
        mediaType: 'image/jpeg',
        titles: [{ value: `Synthetic Portrait ${idx + 1}` }],
      })),
    });
    const personPayload = {
      persons: [
        {
          id: 'AAAA-111',
          living: false,
          display: { name: 'Arthur Alder', lifespan: '1850-1920' },
        },
      ],
    };
    const ancestryPayload = {
      persons: [
        {
          id: 'AAAA-111',
          living: false,
          display: { name: 'Arthur Alder', ascendancyNumber: '1', lifespan: '1850-1920' },
        },
      ],
    };

    const makeJsonRes = (body: unknown, status = 200): Response =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    const fetchHandler = async (url: string): Promise<Response> => {
      if (url.includes('/platform/tree/persons/AAAA-111/sources')) {
        return makeJsonRes(makeSourcesPayload(25));
      }
      if (url.includes('/platform/tree/persons/AAAA-111/memories')) {
        return makeJsonRes(makeMemoriesPayload(5));
      }
      if (url.includes('/platform/tree/ancestry')) {
        return makeJsonRes(ancestryPayload);
      }
      if (url.includes('/platform/tree/persons/AAAA-111')) {
        return makeJsonRes(personPayload);
      }
      return makeJsonRes({}, 404);
    };

    // Default dossier returns all 25 sources (default limit is 100, not 20) with no truncation warning.
    const defaultCap = makeTestContext({ env: authEnv, fetchHandler });
    const defaultRes = await runFamilySearchCommand(['dossier', 'AAAA-111', '--json'], defaultCap.ctx);
    expect(defaultRes.exitCode, defaultCap.stderr.join('\n')).toBe(0);
    const defaultJson = JSON.parse(defaultCap.stdout.join('\n')) as {
      readonly sources: { readonly total: number; readonly truncated: boolean; readonly sources: unknown[] };
      readonly memories: {
        readonly total: number;
        readonly truncated: boolean;
        readonly memories: unknown[];
      };
      readonly warnings: readonly unknown[];
    };
    expect(defaultJson.sources.total).toBe(25);
    expect(defaultJson.sources.sources).toHaveLength(25);
    expect(defaultJson.sources.truncated).toBe(false);
    expect(defaultJson.memories.total).toBe(5);
    expect(defaultJson.memories.truncated).toBe(false);
    expect(defaultJson.warnings).toEqual([]);

    // --sources-limit alias and --memory-limit trigger explicit TRUNCATED warnings in JSON and plain text.
    const truncCap = makeTestContext({ env: authEnv, fetchHandler });
    const truncRes = await runFamilySearchCommand(
      ['dossier', 'AAAA-111', '--sources-limit', '10', '--memory-limit', '2', '--json'],
      truncCap.ctx
    );
    expect(truncRes.exitCode, truncCap.stderr.join('\n')).toBe(0);
    const truncJson = JSON.parse(truncCap.stdout.join('\n')) as {
      readonly sources: { readonly total: number; readonly truncated: boolean; readonly sources: unknown[] };
      readonly memories: {
        readonly total: number;
        readonly truncated: boolean;
        readonly memories: unknown[];
      };
      readonly warnings: ReadonlyArray<{
        readonly section: string;
        readonly error_code: string;
        readonly message: string;
      }>;
    };
    expect(truncJson.sources.sources).toHaveLength(10);
    expect(truncJson.sources.truncated).toBe(true);
    expect(truncJson.memories.memories).toHaveLength(2);
    expect(truncJson.memories.truncated).toBe(true);
    expect(truncJson.warnings).toEqual([
      {
        section: 'sources',
        error_code: 'TRUNCATED',
        message:
          "Sources list truncated at 10 of 25 items; run 'kinloom familysearch sources AAAA-111 --limit 25' to fetch all.",
      },
      {
        section: 'memories',
        error_code: 'TRUNCATED',
        message:
          "Memories list truncated at 2 of 5 items; run 'kinloom familysearch memories AAAA-111 --limit 5' to fetch all.",
      },
    ]);

    const truncTextCap = makeTestContext({ env: authEnv, fetchHandler });
    const truncTextRes = await runFamilySearchCommand(
      ['dossier', 'AAAA-111', '--sources-limit', '10', '--memory-limit', '2'],
      truncTextCap.ctx
    );
    expect(truncTextRes.exitCode, truncTextCap.stderr.join('\n')).toBe(0);
    const truncText = truncTextCap.stdout.join('\n');
    expect(truncText).toContain('Warning [sources]: Sources list truncated at 10 of 25 items');
    expect(truncText).toContain('Warning [memories]: Memories list truncated at 2 of 5 items');
  });

  it('supports search --dgs via q.filmNumber + q.filmNumber.require=on and rejects conflicting --film-number + --dgs', async () => {
    expect(normalizeSearchDgs(undefined)).toBeUndefined();
    expect(normalizeSearchDgs('   ')).toBeUndefined();
    expect(normalizeSearchDgs('1122334')).toBe('001122334');
    expect(normalizeSearchDgs('dgs:001122334')).toBe('001122334');
    expect(() => normalizeSearchDgs('not-a-dgs')).toThrow(/Invalid --dgs value/);

    expect(resolveSearchFilmFilters({})).toEqual({
      filmNumber: undefined,
      requireFilm: false,
      warnings: [],
    });

    expect(resolveSearchFilmFilters({ filmNumber: '001122334' })).toEqual({
      filmNumber: '001122334',
      requireFilm: true,
      warnings: [],
    });

    expect(resolveSearchFilmFilters({ dgs: '1122334' })).toEqual({
      filmNumber: '001122334',
      requireFilm: true,
      warnings: [],
    });

    expect(resolveSearchFilmFilters({ filmNumber: '1122334', dgs: '001122334' })).toEqual({
      filmNumber: '001122334',
      requireFilm: true,
      warnings: [],
    });

    expect(() => resolveSearchFilmFilters({ filmNumber: '001122334', dgs: '2233445' })).toThrow(
      /Conflicting film filters/
    );

    const dgsQs = buildSearchQueryParams({ scope: 'records', dgs: '1122334', limit: 5 });
    expect(dgsQs.get('q.filmNumber')).toBe('001122334');
    expect(dgsQs.get('q.filmNumber.require')).toBe('on');
    expect(dgsQs.has('q.digitalFilmNumber')).toBe(false);
    expect(buildSearchWebUrl('production', { scope: 'records', dgs: '1122334', limit: 5 })).toContain(
      'q.filmNumber=001122334&q.filmNumber.require=on'
    );
    expect(buildGedcomXSearchQuery({ scope: 'records', dgs: '1122334', limit: 5 })).toContain(
      'filmNumber:"001122334"'
    );
    const treeFilmQs = buildSearchQueryParams({ scope: 'tree', filmNumber: '1412345', limit: 5 });
    expect(treeFilmQs.get('q.filmNumber')).toBe('1412345');
    expect(treeFilmQs.has('q.filmNumber.require')).toBe(false);
    expect(buildSearchWebUrl('production', { scope: 'tree', filmNumber: '1412345', limit: 5 })).not.toContain(
      'q.filmNumber.require'
    );

    const tmpDir = makeTempDir('kinloom-fs-p19-search-dgs-');
    const authEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p19-dgs',
    };
    const seenUrls: string[] = [];
    const fetchHandler = async (url: string): Promise<Response> => {
      seenUrls.push(url);
      return new Response(JSON.stringify({ results: 0, entries: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const dgsCap = makeTestContext({ env: authEnv, fetchHandler });
    const dgsRes = await runFamilySearchCommand(
      ['search', '--scope', 'records', '--dgs', '1122334', '--json'],
      dgsCap.ctx
    );
    expect(dgsRes.exitCode, dgsCap.stderr.join('\n')).toBe(0);
    const dgsReqUrl = new URL(seenUrls[0]!);
    expect(dgsReqUrl.searchParams.get('q.filmNumber')).toBe('001122334');
    expect(dgsReqUrl.searchParams.get('q.filmNumber.require')).toBe('on');
    expect(dgsReqUrl.searchParams.has('q.digitalFilmNumber')).toBe(false);
    expect(JSON.parse(dgsCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      warnings: [],
    });

    const filmCap = makeTestContext({ env: authEnv, fetchHandler });
    const filmRes = await runFamilySearchCommand(
      ['search', '--scope', 'records', '--film-number', '001122334', '--json'],
      filmCap.ctx
    );
    expect(filmRes.exitCode, filmCap.stderr.join('\n')).toBe(0);
    const filmReqUrl = new URL(seenUrls[1]!);
    expect(filmReqUrl.searchParams.get('q.filmNumber')).toBe('001122334');
    expect(filmReqUrl.searchParams.get('q.filmNumber.require')).toBe('on');
    expect(filmReqUrl.searchParams.has('q.digitalFilmNumber')).toBe(false);

    const conflictCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    const conflictRes = await runFamilySearchCommand(
      ['search', '--scope', 'records', '--film-number', '1412345', '--dgs', '001122334', '--json'],
      conflictCap.ctx
    );
    expect(conflictRes.exitCode).toBe(2);
    expect(JSON.parse(conflictCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const badDgsCap = makeTestContext({ env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir } });
    const badDgsRes = await runFamilySearchCommand(['search', '--dgs', 'ABC', '--json'], badDgsCap.ctx);
    expect(badDgsRes.exitCode).toBe(2);
    expect(JSON.parse(badDgsCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });
  });

  it('extracts DAS 3:1 ARKs across imageArk, pal, array identifiers, and nested metadata, and emits frame-targeted viewer_url when ARK is absent', async () => {
    expect(buildFilmFrameViewerUrl('production', '1122334', 1)).toBe(
      'https://www.familysearch.org/search/film/001122334?i=0'
    );
    expect(buildFilmFrameViewerUrl('production', '001122334', 8)).toBe(
      'https://www.familysearch.org/search/film/001122334?i=7'
    );
    expect(buildFilmFrameViewerUrl('production', '001122334', 0)).toBe(
      'https://www.familysearch.org/search/film/001122334?i=0'
    );

    expect(extractDasNodeArk(null)).toBeNull();
    expect(extractDasNodeArk({ imageArk: '3:1:33SQ-SYNTH-IMG1' })).toBe('ark:/61903/3:1:33SQ-SYNTH-IMG1');
    expect(extractDasNodeArk({ pal: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-PAL1' })).toBe(
      'ark:/61903/3:1:33SQ-SYNTH-PAL1'
    );
    expect(
      extractDasNodeArk({
        about: 'https://www.familysearch.org/ark:/61903/1:1:NON-IMG-1',
        identifiers: ['3:1:33SQ-SYNTH-ARR1'],
      })
    ).toBe('ark:/61903/3:1:33SQ-SYNTH-ARR1');
    expect(
      extractDasNodeArk({
        identifiers: [
          { type: 'persistent', value: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-OBJ1' },
        ],
      })
    ).toBe('ark:/61903/3:1:33SQ-SYNTH-OBJ1');
    expect(
      extractDasNodeArk({
        identifiers: { persistent: ['ark:/61903/3:1:33SQ-SYNTH-MAP1'] },
      })
    ).toBe('ark:/61903/3:1:33SQ-SYNTH-MAP1');
    expect(
      extractDasNodeArk({
        metadata: { properties: { image_ark: '3:1:33SQ-SYNTH-NEST1' } },
      })
    ).toBe('ark:/61903/3:1:33SQ-SYNTH-NEST1');
    expect(
      extractDasNodeArk({
        link: [{ rel: 'alternate', href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-LNK1' }],
      })
    ).toBe('ark:/61903/3:1:33SQ-SYNTH-LNK1');
    expect(
      extractDasNodeArk({
        sourceDescriptions: [
          {
            about: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-SD1',
          },
        ],
      })
    ).toBe('ark:/61903/3:1:33SQ-SYNTH-SD1');
    expect(
      extractDasNodeArk({
        about: 'https://www.familysearch.org/ark:/61903/1:2:ONLY-RECORD-ARK',
      })
    ).toBe('ark:/61903/1:2:ONLY-RECORD-ARK');
    expect(extractDasNodeArk({ apid: 'TH-1-2-3-9', name: '001122334_00009', order: 9 })).toBeNull();

    // assembleFilmResult upgrades frame-targeted fallback viewer_url to 3:1 ARK URL when waypoint navigation provides an ARK.
    const noArkFrames = parseDasFilmChildrenResponse(
      {
        children: [
          { apid: 'TH-1-2-3-1', name: '001122334_00001', order: 1 },
          { apid: 'TH-1-2-3-2', name: '001122334_00002', order: 2 },
        ],
      },
      '001122334',
      'production'
    );
    expect(noArkFrames[0]?.viewer_url).toBe('https://www.familysearch.org/search/film/001122334?i=0');
    expect(noArkFrames[1]?.viewer_url).toBe('https://www.familysearch.org/search/film/001122334?i=1');
    const enrichedFilm = assembleFilmResult({
      dgsNumber: '001122334',
      filmApid: 'TH-1-2-3-0',
      totalImages: 10,
      start: 1,
      limit: 2,
      fetchedFrames: noArkFrames,
      currentImageNumber: 1,
      currentImageArk: 'ark:/61903/3:1:33SQ-SYNTH-F1',
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: 0,
      waypointImageCount: 10,
      env: 'production',
      transport: 'oauth',
    });
    expect(enrichedFilm.frames[0]).toMatchObject({
      ark: 'ark:/61903/3:1:33SQ-SYNTH-F1',
      viewer_url: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-F1',
    });
    expect(enrichedFilm.frames[1]).toMatchObject({
      ark: null,
      viewer_url: 'https://www.familysearch.org/search/film/001122334?i=1',
    });

    // End-to-end download dgs:<DGS>.<FRAME> with ARK-absent DAS node keeps ark: null and emits frame-targeted viewer_url.
    const tmpDir = makeTempDir('kinloom-fs-p18-das-viewer-');
    const outNoArk = path.join(tmpDir, 'frame8.jpg');
    const outPalArk = path.join(tmpDir, 'frame9.jpg');
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const dlFetchHandler = async (url: string): Promise<Response> => {
      if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00008')) {
        return new Response(
          JSON.stringify({
            apid: 'TH-1-2-3-8',
            name: '001122334_00008',
            order: 8,
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1-2-3-8/dist.jpg',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00009')) {
        return new Response(
          JSON.stringify({
            apid: 'TH-1-2-3-9',
            name: '001122334_00009',
            order: 9,
            metadata: { pal: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-F9' },
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1-2-3-9/dist.jpg',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/dist.jpg')) {
        return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }
      return new Response('Not Found', { status: 404 });
    };
    const dlEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p18-dl',
    };

    const noArkCap = makeTestContext({ env: dlEnv, fetchHandler: dlFetchHandler });
    const noArkRes = await runFamilySearchCommand(
      ['download', 'dgs:001122334.8', '--out', outNoArk, '--mode', 'oauth', '--json'],
      noArkCap.ctx
    );
    expect(noArkRes.exitCode, noArkCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(noArkCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      ark: null,
      dgs_number: '001122334',
      image_number: 8,
      viewer_url: 'https://www.familysearch.org/search/film/001122334?i=7',
    });

    const palArkCap = makeTestContext({ env: dlEnv, fetchHandler: dlFetchHandler });
    const palArkRes = await runFamilySearchCommand(
      ['download', 'dgs:001122334.9', '--out', outPalArk, '--mode', 'oauth', '--json'],
      palArkCap.ctx
    );
    expect(palArkRes.exitCode, palArkCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(palArkCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      ark: 'ark:/61903/3:1:33SQ-SYNTH-F9',
      dgs_number: '001122334',
      image_number: 9,
      viewer_url: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-F9',
    });
  });

  it('strips memory: prefix on download targets, rejects malformed memory: locally, and supports --output alias', async () => {
    expect(parseMemoryDownloadTarget('memory:12345678')).toEqual({
      kind: 'memory_id',
      memoryId: '12345678',
    });
    expect(parseMemoryDownloadTarget('MEMORY:12345678')).toEqual({
      kind: 'memory_id',
      memoryId: '12345678',
    });
    for (const bad of ['memory:', 'memory:   ', 'memory:../secret', 'memory:123/456', 'memory:123:456']) {
      let caught: unknown;
      try {
        parseMemoryDownloadTarget(bad);
      } catch (err: unknown) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(FamilySearchError);
      expect((caught as FamilySearchError).errorCode).toBe('INVALID_ARGUMENT');
      expect((caught as FamilySearchError).exitCode).toBe(2);
    }

    const tmpDir = makeTempDir('kinloom-fs-p19-dl-');
    const authEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p19-dl',
    };
    const seenUrls: string[] = [];
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const fetchHandler = async (url: string): Promise<Response> => {
      seenUrls.push(url);
      if (url.endsWith('/platform/memories/memories/12345678')) {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              {
                about: 'https://sg30p0.familysearchcdn.org/service/memories/12345678.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://sg30p0.familysearchcdn.org/service/memories/12345678.jpg') {
        return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }
      return new Response('Bad Request', { status: 400 });
    };

    const memOutPath = path.join(tmpDir, 'mem-prefix.jpg');
    const memCap = makeTestContext({ env: authEnv, fetchHandler });
    const memRes = await runFamilySearchCommand(
      ['download', 'memory:12345678', '--output', memOutPath, '--mode', 'oauth', '--json'],
      memCap.ctx
    );
    expect(memRes.exitCode, memCap.stderr.join('\n')).toBe(0);
    expect(seenUrls[0]).toBe('https://api.familysearch.org/platform/memories/memories/12345678');
    expect(fs.readFileSync(memOutPath)).toEqual(jpegBytes);
    expect(JSON.parse(memCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      output_path: memOutPath,
      bytes: jpegBytes.length,
    });

    const samePath = path.join(tmpDir, 'same-both.jpg');
    const sameCap = makeTestContext({ env: authEnv, fetchHandler });
    const sameRes = await runFamilySearchCommand(
      ['download', '12345678', '--out', samePath, '--output', samePath, '--mode', 'oauth', '--json'],
      sameCap.ctx
    );
    expect(sameRes.exitCode, sameCap.stderr.join('\n')).toBe(0);
    expect(fs.readFileSync(samePath)).toEqual(jpegBytes);

    let unexpectedNetworkCalls = 0;
    const failFetch = async (): Promise<Response> => {
      unexpectedNetworkCalls += 1;
      return new Response('Should not run', { status: 500 });
    };

    const badMemCap = makeTestContext({ env: authEnv, fetchHandler: failFetch });
    const badMemRes = await runFamilySearchCommand(
      ['download', 'memory:', '--out', path.join(tmpDir, 'never.jpg'), '--json'],
      badMemCap.ctx
    );
    expect(badMemRes.exitCode).toBe(2);
    expect(JSON.parse(badMemCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const conflictOutCap = makeTestContext({ env: authEnv, fetchHandler: failFetch });
    const conflictOutRes = await runFamilySearchCommand(
      [
        'download',
        '12345678',
        '--out',
        path.join(tmpDir, 'a.jpg'),
        '--output',
        path.join(tmpDir, 'b.jpg'),
        '--json',
      ],
      conflictOutCap.ctx
    );
    expect(conflictOutRes.exitCode).toBe(2);
    expect(JSON.parse(conflictOutCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const missingOutCap = makeTestContext({ env: authEnv, fetchHandler: failFetch });
    const missingOutRes = await runFamilySearchCommand(['download', '12345678', '--json'], missingOutCap.ctx);
    expect(missingOutRes.exitCode).toBe(2);
    expect(JSON.parse(missingOutCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    expect(unexpectedNetworkCalls).toBe(0);
  });

  it('extracts collection_id from FS_COLLECTION_ID fields, meta, and identifiers on records search hits and renders it in text output', async () => {
    const payload = {
      results: 6,
      entries: [
        {
          id: 'AAAA-111',
          content: {
            gedcomx: {
              persons: [
                {
                  id: 'p1',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
                  fields: [
                    {
                      type: 'http://familysearch.org/types/fields/FS_COLLECTION_ID',
                      values: [{ text: '1110001' }],
                    },
                  ],
                },
              ],
              sourceDescriptions: [
                {
                  id: 'sd_1',
                  resourceType: 'http://gedcomx.org/Collection',
                  titles: [{ value: 'Synthetic Census Collection' }],
                },
              ],
            },
          },
        },
        {
          id: 'AAAA-222',
          meta: { FS_COLLECTION_ID: '2220002' },
          content: {
            gedcomx: {
              persons: [{ id: 'p2', principal: true, names: [{ nameForms: [{ fullText: 'Zhang Wei' }] }] }],
              sourceDescriptions: [],
            },
          },
        },
        {
          id: 'AAAA-333',
          identifiers: {
            'http://gedcomx.org/Primary': ['https://www.familysearch.org/collection/3330003'],
          },
          content: {
            gedcomx: {
              persons: [{ id: 'p3', principal: true, names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }] }],
              sourceDescriptions: [],
            },
          },
        },
        {
          id: 'AAAA-444',
          content: {
            gedcomx: {
              persons: [{ id: 'p4', principal: true, names: [{ nameForms: [{ fullText: 'Morgan Lee' }] }] }],
              sourceDescriptions: [
                {
                  id: 'sd_4',
                  meta: { collectionId: 4440004 },
                  titles: [{ value: 'Synthetic Vital Collection' }],
                },
              ],
            },
          },
        },
        {
          id: 'AAAA-555',
          content: {
            gedcomx: {
              persons: [
                {
                  id: 'p5',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'Jordan Patel' }] }],
                  fields: [
                    {
                      type: 'http://familysearch.org/types/fields/Other',
                      values: [{ labelId: 'FS_COLLECTION_ID', text: '5550005' }],
                    },
                  ],
                },
              ],
              sourceDescriptions: [],
            },
          },
        },
        {
          id: 'AAAA-666',
          content: {
            gedcomx: {
              persons: [{ id: 'p6', principal: true, names: [{ nameForms: [{ fullText: 'Taylor Kim' }] }] }],
              sourceDescriptions: [
                {
                  id: 'sd_6',
                  resourceType: 'http://gedcomx.org/Collection',
                  titles: [{ value: 'Unnumbered Collection' }],
                },
              ],
            },
          },
        },
      ],
    };

    const normalized = normalizeSearchResponse(
      payload,
      { scope: 'records', surname: 'Jones', limit: 10 },
      'production',
      'browser'
    );
    expect(normalized.hits.map((h) => h.collection_id)).toEqual([
      '1110001',
      '2220002',
      '3330003',
      '4440004',
      '5550005',
      null,
    ]);

    const tmpDir = makeTempDir('kinloom-fs-p19-colid-');
    const authEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p19-colid',
    };
    const textCap = makeTestContext({
      env: authEnv,
      fetchHandler: async () =>
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const textRes = await runFamilySearchCommand(
      ['search', '--scope', 'records', '--surname', 'Jones'],
      textCap.ctx
    );
    expect(textRes.exitCode, textCap.stderr.join('\n')).toBe(0);
    const outText = textCap.stdout.join('\n');
    expect(outText).toContain('Synthetic Census Collection [col:1110001]');
    expect(outText).toContain('col:2220002');
    expect(outText).toContain('Unnumbered Collection');
  });

  it('Pass #20: scrubs NUMIDENT:<SSN> in record_fields.ExtId and embedded SSNs across record, search, and sources while preserving DGS/film metadata', () => {
    expect(scrubSsnText('')).toBe('');
    expect(scrubSsnText('NUMIDENT:123456789')).toBe('[REDACTED]');
    expect(scrubSsnText('NUMIDENT: 123-45-6789')).toBe('[REDACTED]');
    expect(scrubSsnText('Ref 123-45-6789 on roll 001122334')).toBe('Ref [REDACTED] on roll 001122334');
    expect(scrubSsnText('APID TH-123-45-6789-01 stays intact')).toBe('APID TH-123-45-6789-01 stays intact');

    const numidentPayload = {
      description: '#sd_p1',
      sourceDescriptions: [
        {
          id: 'sd_p1',
          about: '#p1',
          titles: [{ value: 'Sidney Jones (NUMIDENT:123456789), "United States, NUMIDENT"' }],
          citations: [{ value: '"United States, NUMIDENT", Entry for Sidney Jones, 123-45-6789.' }],
          identifiers: {
            'http://gedcomx.org/Persistent': [
              'https://www.familysearch.org/ark:/61903/1:1:AAAA-111',
              'NUMIDENT:123456789',
            ],
            'http://familysearch.org/v1/External': '123-45-6789',
          },
        },
        {
          id: 'sd_r1',
          resourceType: 'http://gedcomx.org/Record',
          about: 'https://www.familysearch.org/ark:/61903/1:2:BBBB-222',
          fields: [
            {
              type: 'http://familysearch.org/types/fields/DigitalFilmNbr',
              values: [{ labelId: 'FS_DIGITAL_FILM_NBR', text: '001122334' }],
            },
            {
              type: 'http://familysearch.org/types/fields/ExtId',
              values: [{ labelId: 'EXT_ID', text: 'NUMIDENT:123456789' }],
            },
          ],
        },
      ],
      persons: [
        {
          id: 'p1',
          principal: true,
          names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
          facts: [
            {
              type: 'http://gedcomx.org/SocialSecurityNumber',
              value: '123-45-6789',
            },
            {
              type: 'http://gedcomx.org/Other',
              value: 'NUMIDENT:123456789',
            },
            {
              type: 'http://gedcomx.org/Residence',
              date: { original: '1965' },
              place: { original: 'Springfield, Illinois' },
              value: 'NUMIDENT:123456789',
            },
            {
              type: 'http://gedcomx.org/Occupation',
              value: 'Clerk ref 123-45-6789',
            },
          ],
          fields: [
            {
              type: 'http://familysearch.org/types/fields/ExternalId',
              values: [{ text: 'prefix NUMIDENT: 123-45-6789' }],
            },
            {
              type: 'http://familysearch.org/types/fields/SafeExtId',
              values: [{ labelId: 'ExtId', text: 'CERT-1940-0012' }],
            },
            {
              type: 'http://familysearch.org/types/fields/Notes',
              values: [{ text: 'Filed under NUMIDENT:123456789; ref 123-45-6789' }],
            },
          ],
        },
      ],
      fields: [
        {
          type: 'http://familysearch.org/types/fields/ExtId',
          values: [{ labelId: 'EXT_ID', text: 'NUMIDENT:123456789' }],
        },
        {
          type: 'http://familysearch.org/types/fields/ExternalId',
          values: [{ text: 'ref 123-45-6789' }],
        },
        {
          type: 'http://familysearch.org/types/fields/DualSecret',
          values: [
            { type: 'http://gedcomx.org/Original', text: 'NUMIDENT:123456789' },
            { type: 'http://gedcomx.org/Original', text: '123-45-6789' },
          ],
        },
        {
          type: 'http://familysearch.org/types/fields/FilmNbr',
          values: [{ labelId: 'FS_FILM_NBR', text: '1254078' }],
        },
        {
          type: 'http://familysearch.org/types/fields/ImageNbr',
          values: [{ labelId: 'FS_IMAGE_NBR', text: '00042' }],
        },
        {
          type: 'http://familysearch.org/types/fields/ExtData',
          values: [
            {
              text: JSON.stringify({
                ExtId: 'NUMIDENT:123456789',
                PR_EXT_ID: 'tag 123-45-6789',
                MEMO: 'Claim NUMIDENT:123456789 approved',
                PR_CERT_NO: 'CERT-99',
              }),
            },
          ],
        },
      ],
    };

    const rec = normalizeRecordResponse(
      numidentPayload,
      'ark:/61903/1:1:AAAA-111',
      'https://www.familysearch.org/ark:/61903/1:1:AAAA-111',
      'browser',
      2026
    );
    const serializedRecord = JSON.stringify(rec);
    expect(serializedRecord).not.toContain('123456789');
    expect(serializedRecord).not.toContain('123-45-6789');
    expect('ExtId' in rec.record_fields).toBe(false);
    expect('ExternalId' in rec.record_fields).toBe(false);
    expect('DualSecret' in rec.record_fields).toBe(false);
    expect('PR_EXT_ID' in rec.record_fields).toBe(false);
    expect(rec.record_fields['MEMO']).toBe('Claim [REDACTED] approved');
    expect(rec.record_fields['PR_CERT_NO']).toBe('CERT-99');
    expect(rec.title).toBe('Sidney Jones ([REDACTED]), "United States, NUMIDENT"');
    expect(rec.citation).toBe('"United States, NUMIDENT", Entry for Sidney Jones, [REDACTED].');
    expect(rec.digital_film_number).toBe('001122334');
    expect(rec.fhl_film_number).toBe('1254078');
    expect(rec.image_number).toBe('42');
    expect(rec.ark).toBe('ark:/61903/1:1:AAAA-111');
    expect(rec.record_ark).toBe('ark:/61903/1:2:BBBB-222');
    expect(rec.principal?.indexed_fields['ExternalId']).toBeUndefined();
    expect(rec.principal?.indexed_fields['SafeExtId']).toBe('CERT-1940-0012');
    expect(rec.principal?.indexed_fields['Notes']).toBe('Filed under [REDACTED]; ref [REDACTED]');
    expect(rec.principal?.facts).toEqual([
      { type: 'Residence', date: '1965', place: 'Springfield, Illinois', value: null },
      { type: 'Occupation', date: null, place: null, value: 'Clerk ref [REDACTED]' },
    ]);

    const searchRes = normalizeSearchResponse(
      {
        results: 1,
        entries: [
          {
            id: 'AAAA-111',
            title: 'Sidney Jones NUMIDENT:123456789',
            content: {
              gedcomx: {
                persons: [
                  { id: 'p1', principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] },
                ],
                sourceDescriptions: [
                  {
                    id: 'sd_1',
                    titles: [{ value: 'NUMIDENT Entry 123-45-6789' }],
                    citations: [{ value: 'Claim NUMIDENT:123456789 (123-45-6789)' }],
                  },
                ],
              },
            },
          },
        ],
      },
      { scope: 'records', surname: 'Jones', limit: 5 },
      'production',
      'browser'
    );
    expect(JSON.stringify(searchRes)).not.toContain('123456789');
    expect(JSON.stringify(searchRes)).not.toContain('123-45-6789');
    expect(searchRes.hits[0]?.title).toBe('Sidney Jones [REDACTED]');
    expect(searchRes.hits[0]?.citation).toBe('Claim [REDACTED] ([REDACTED])');

    const sourcesRes = normalizeSourcesResponse(
      {
        sourceDescriptions: [
          {
            id: 'src-1',
            titles: [{ value: 'NUMIDENT:123456789 record' }],
            citations: [{ value: 'Social Security 123-45-6789' }],
            notes: [{ text: 'Extracted from NUMIDENT:123456789' }],
          },
        ],
      },
      'AAAA-111',
      10,
      'production',
      'oauth'
    );
    expect(JSON.stringify(sourcesRes)).not.toContain('123456789');
    expect(JSON.stringify(sourcesRes)).not.toContain('123-45-6789');
    expect(sourcesRes.sources[0]?.title).toBe('[REDACTED] record');
    expect(sourcesRes.sources[0]?.citation).toBe('Social Security [REDACTED]');
    expect(sourcesRes.sources[0]?.notes).toEqual(['Extracted from [REDACTED]']);

    const serviceSourcesRes = normalizeServiceSourcesResponse(
      {
        sources: [
          {
            id: 'svc-1',
            title: 'NUMIDENT:123456789 service source',
            citation: 'Ref 123-45-6789',
            notes: ['Note NUMIDENT:123456789'],
          },
        ],
      },
      'AAAA-111',
      10,
      'production',
      'browser'
    );
    expect(JSON.stringify(serviceSourcesRes)).not.toContain('123456789');
    expect(JSON.stringify(serviceSourcesRes)).not.toContain('123-45-6789');
    expect(serviceSourcesRes.sources[0]?.title).toBe('[REDACTED] service source');
    expect(serviceSourcesRes.sources[0]?.citation).toBe('Ref [REDACTED]');
    expect(serviceSourcesRes.sources[0]?.notes).toEqual(['Note [REDACTED]']);
  });

  it('Pass #20: supports batch positional PIDs on person while preserving single-PID backwards compatibility', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p20-person-batch-');
    const authEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p20-person',
    };
    const mkPersonPayload = (pid: string, name: string) => ({
      persons: [
        {
          id: pid,
          living: false,
          display: { name, gender: 'Unknown', lifespan: '1880-1950' },
          names: [{ nameForms: [{ fullText: name }] }],
        },
      ],
    });
    const fetchHandler = async (url: string): Promise<Response> => {
      if (url.includes('/platform/tree/persons/AAAA-111')) {
        return new Response(JSON.stringify(mkPersonPayload('AAAA-111', 'Sidney Jones')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/platform/tree/persons/BBBB-222')) {
        return new Response(JSON.stringify(mkPersonPayload('BBBB-222', 'Zhang Wei')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/platform/tree/persons/CCCC-333')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.includes('/platform/tree/persons/DDDD-444')) {
        return new Response('<html><title>Pardon Our Interruption</title><body>Incapsula</body></html>', {
          status: 403,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url.includes('/platform/tree/persons/EEEE-555')) {
        throw new Error('synthetic socket reset');
      }
      return new Response('Not Found', { status: 404 });
    };

    // 1. Single PID preserves exact single-object JSON shape (no batch wrapper).
    const singleCap = makeTestContext({ env: authEnv, fetchHandler });
    const singleRes = await runFamilySearchCommand(['person', 'AAAA-111', '--json'], singleCap.ctx);
    expect(singleRes.exitCode, singleCap.stderr.join('\n')).toBe(0);
    const singleJson = JSON.parse(singleCap.stdout.join('\n')) as Record<string, unknown>;
    expect(singleJson).toMatchObject({
      ok: true,
      id: 'AAAA-111',
      pid: 'AAAA-111',
      name: 'Sidney Jones',
      living: false,
    });
    expect('batch' in singleJson).toBe(false);

    // 2. Multi-PID batch success (2 PIDs).
    const batchOkCap = makeTestContext({ env: authEnv, fetchHandler });
    const batchOkRes = await runFamilySearchCommand(
      ['person', 'AAAA-111', 'BBBB-222', '--json'],
      batchOkCap.ctx
    );
    expect(batchOkRes.exitCode, batchOkCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(batchOkCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      batch: true,
      requested: 2,
      succeeded: 2,
      failed: 0,
      results: [
        { target: 'AAAA-111', pid: 'AAAA-111', ok: true, result: { pid: 'AAAA-111', name: 'Sidney Jones' } },
        { target: 'BBBB-222', pid: 'BBBB-222', ok: true, result: { pid: 'BBBB-222', name: 'Zhang Wei' } },
      ],
    });

    // 3. Partial failure with default --continue-on-error (JSON + plain text) and UNKNOWN_ERROR handling.
    const partialCap = makeTestContext({ env: authEnv, fetchHandler });
    const partialRes = await runFamilySearchCommand(
      ['person', 'AAAA-111', 'CCCC-333', 'EEEE-555', '--json'],
      partialCap.ctx
    );
    expect(partialRes.exitCode).toBe(0);
    expect(JSON.parse(partialCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      batch: true,
      requested: 3,
      succeeded: 1,
      failed: 2,
      results: [
        { target: 'AAAA-111', pid: 'AAAA-111', ok: true, result: { pid: 'AAAA-111', name: 'Sidney Jones' } },
        { target: 'CCCC-333', pid: 'CCCC-333', ok: false, error_code: 'NOT_FOUND' },
        { target: 'EEEE-555', pid: 'EEEE-555', ok: false, error_code: 'UNKNOWN_ERROR' },
      ],
    });

    const partialTextCap = makeTestContext({ env: authEnv, fetchHandler });
    const partialTextRes = await runFamilySearchCommand(
      ['person', 'AAAA-111', 'CCCC-333'],
      partialTextCap.ctx
    );
    expect(partialTextRes.exitCode).toBe(0);
    const partialText = partialTextCap.stdout.join('\n');
    expect(partialText).toContain('Person batch: 1/2 succeeded (1 failed)');
    expect(partialText).toContain('Sidney Jones [AAAA-111]');
    expect(partialText).toContain('Person CCCC-333: ERROR [NOT_FOUND]');

    // 4. All-failed batch exits 1 with ok: false.
    const allFailCap = makeTestContext({ env: authEnv, fetchHandler });
    const allFailRes = await runFamilySearchCommand(
      ['person', 'CCCC-333', 'FFFF-666', '--json'],
      allFailCap.ctx
    );
    expect(allFailRes.exitCode).toBe(1);
    expect(JSON.parse(allFailCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      batch: true,
      requested: 2,
      succeeded: 0,
      failed: 2,
    });

    // 5. --no-continue-on-error fails fast and fatal ANTI_BOT_CHALLENGE aborts batch.
    const failFastCap = makeTestContext({ env: authEnv, fetchHandler });
    const failFastRes = await runFamilySearchCommand(
      ['person', 'CCCC-333', 'AAAA-111', '--no-continue-on-error', '--json'],
      failFastCap.ctx
    );
    expect(failFastRes.exitCode).toBe(1);
    expect(JSON.parse(failFastCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'NOT_FOUND',
    });

    const fatalCap = makeTestContext({ env: authEnv, fetchHandler });
    const fatalRes = await runFamilySearchCommand(
      ['person', 'AAAA-111', 'DDDD-444', 'BBBB-222', '--json'],
      fatalCap.ctx
    );
    expect(fatalRes.exitCode).toBe(1);
    expect(JSON.parse(fatalCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'ANTI_BOT_CHALLENGE',
    });

    // 6. Browser transport batch reuses one warm session across multiple PIDs.
    let browserLaunchCount = 0;
    const browserFactory: HeadedBrowserFactory = async () => {
      browserLaunchCount += 1;
      return {
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html>ok</html>' };
        },
        async currentState() {
          return { url: 'https://www.familysearch.org/tree/', html: '<html>ok</html>' };
        },
        async fetchInContext(url) {
          const payload = url.includes('AAAA-111')
            ? mkPersonPayload('AAAA-111', 'Sidney Jones')
            : mkPersonPayload('BBBB-222', 'Zhang Wei');
          return {
            status: 200,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from(JSON.stringify(payload), 'utf8').toString('base64'),
          };
        },
        async close() {},
      };
    };
    const browserHandler = createFamilySearchCommand({ browserFactory });
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p20-person-br-'),
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    };
    const browserCap = makeTestContext({ env: browserEnv });
    const browserRes = await browserHandler(
      ['person', 'AAAA-111', 'BBBB-222', '--mode', 'browser', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      browserCap.ctx
    );
    expect(browserRes.exitCode, browserCap.stderr.join('\n')).toBe(0);
    expect(browserLaunchCount).toBe(1);

    // 7. Rejects >50 PIDs locally with zero network calls and documents batch mode in help/guide.
    let networkCalls = 0;
    const tooManyCap = makeTestContext({
      env: authEnv,
      fetchHandler: async () => {
        networkCalls += 1;
        return new Response('Should not run', { status: 500 });
      },
    });
    const fiftyOnePids = Array.from(
      { length: FAMILYSEARCH_MAX_BATCH_SIZE + 1 },
      (_, idx) => `AAAA-${String(100 + idx)}`
    );
    const tooManyRes = await runFamilySearchCommand(['person', ...fiftyOnePids, '--json'], tooManyCap.ctx);
    expect(tooManyRes.exitCode).toBe(2);
    expect(JSON.parse(tooManyCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });
    expect(networkCalls).toBe(0);

    const helpCap = makeTestContext({ env: authEnv });
    expect((await runFamilySearchCommand(['person', '--help'], helpCap.ctx)).exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('[PID2 ...]');
    expect(helpCap.stdout.join('\n')).toContain('Batch mode (2..50 args)');
    expect(FAMILYSEARCH_GUIDE.body).toContain('kinloom familysearch person KWC1-234 M2AB-345 --json');
  });

  it('Pass #20: resolves download dgs:<DGS> --image <N> shortcut and rejects invalid/conflicting/non-DGS --image locally', async () => {
    expect(resolveDownloadTargetWithImage('dgs:001122334', 5)).toEqual({
      target: 'dgs:001122334:5',
      parsed: {
        kind: 'das_frame_locator',
        locator: 'dgs:001122334.001122334_00005',
        dgsNumber: '001122334',
        frameName: '001122334_00005',
      },
    });
    expect(resolveDownloadTargetWithImage('dgs:1122334', 12).target).toBe('dgs:001122334:12');

    for (const [rawTarget, img] of [
      ['dgs:001122334', 0],
      ['dgs:001122334', -2],
      ['dgs:001122334', 1.5],
      ['dgs:001122334:5', 6],
      ['dgs:001122334.5', 6],
      ['dgs:notdigits', 5],
      ['12345678', 5],
      ['memory:12345678', 5],
      ['ark:/61903/3:1:33SQ-SYNTH-001', 5],
      ['TH-1-2-3-4', 5],
    ] as const) {
      let caught: unknown;
      try {
        resolveDownloadTargetWithImage(rawTarget, img);
      } catch (err: unknown) {
        caught = err;
      }
      expect(caught, `${rawTarget} --image ${img}`).toBeInstanceOf(FamilySearchError);
      expect((caught as FamilySearchError).errorCode).toBe('INVALID_ARGUMENT');
      expect((caught as FamilySearchError).exitCode).toBe(2);
    }

    const tmpDir = makeTempDir('kinloom-fs-p20-dl-img-');
    const authEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p20-dl-img',
    };
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
    const seenUrls: string[] = [];
    const dlFetchHandler = async (url: string): Promise<Response> => {
      seenUrls.push(url);
      if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00008')) {
        return new Response(
          JSON.stringify({
            apid: 'TH-1-2-3-8',
            name: '001122334_00008',
            order: 8,
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1-2-3-8/dist.jpg',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/dist.jpg')) {
        return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }
      return new Response('Not Found', { status: 404 });
    };

    const outPath = path.join(tmpDir, 'frame8.jpg');
    const okCap = makeTestContext({ env: authEnv, fetchHandler: dlFetchHandler });
    const okRes = await runFamilySearchCommand(
      ['download', 'dgs:001122334', '--image', '8', '--out', outPath, '--mode', 'oauth', '--json'],
      okCap.ctx
    );
    expect(okRes.exitCode, okCap.stderr.join('\n')).toBe(0);
    expect(seenUrls[0]).toContain('/das/v2/dgs%3A001122334.001122334_00008');
    expect(fs.readFileSync(outPath)).toEqual(jpegBytes);
    expect(JSON.parse(okCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      dgs_number: '001122334',
      image_number: 8,
      viewer_url: 'https://www.familysearch.org/search/film/001122334?i=7',
    });

    let unexpectedNetworkCalls = 0;
    const failFetch = async (): Promise<Response> => {
      unexpectedNetworkCalls += 1;
      return new Response('Should not run', { status: 500 });
    };
    const invalidCliInvocations: readonly (readonly string[])[] = [
      ['download', 'dgs:001122334', '--image', '0', '--out', path.join(tmpDir, 'bad0.jpg'), '--json'],
      ['download', 'dgs:001122334', '--image', '-1', '--out', path.join(tmpDir, 'badneg.jpg'), '--json'],
      ['download', 'dgs:001122334', '--image', 'abc', '--out', path.join(tmpDir, 'badnan.jpg'), '--json'],
      ['download', 'dgs:001122334:5', '--image', '6', '--out', path.join(tmpDir, 'dup.jpg'), '--json'],
      ['download', '12345678', '--image', '5', '--out', path.join(tmpDir, 'mem.jpg'), '--json'],
      [
        'download',
        'ark:/61903/3:1:33SQ-SYNTH-001',
        '--image',
        '5',
        '--out',
        path.join(tmpDir, 'ark.jpg'),
        '--json',
      ],
      [
        'download',
        'dgs:001122334',
        '--image',
        '5',
        '--offset',
        '1',
        '--out',
        path.join(tmpDir, 'off.jpg'),
        '--json',
      ],
    ];
    for (const argv of invalidCliInvocations) {
      const cap = makeTestContext({ env: authEnv, fetchHandler: failFetch });
      const res = await runFamilySearchCommand([...argv], cap.ctx);
      expect(res.exitCode, argv.join(' ')).toBe(2);
      expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
        ok: false,
        error_code: 'INVALID_ARGUMENT',
      });
    }
    expect(unexpectedNetworkCalls).toBe(0);

    const badFlagCap = makeTestContext({ env: authEnv, fetchHandler: failFetch });
    const badFlagRes = await runFamilySearchCommand(
      ['download', 'dgs:001122334', '--frame', '5', '--out', path.join(tmpDir, 'f.jpg'), '--json'],
      badFlagCap.ctx
    );
    expect(badFlagRes.exitCode).toBe(2);
    expect(JSON.parse(badFlagCap.stdout.join('\n')).message).toContain('--image');
    expect(FAMILYSEARCH_GUIDE.body).toContain('download dgs:007621645 --image 143');
  });

  it('Pass #20: requires q.anyDate on records --event-year and downgrades NUMIDENT parent .exact=on to .require=on with warning', () => {
    // 1. --event-year on records sends q.anyDate.require=on even without --exact-year; --exact-year adds q.anyDate.exact=on.
    const fuzzyEventQs = buildSearchQueryParams({
      scope: 'records',
      surname: 'Jones',
      collection: '2333694',
      eventYear: '1959',
      limit: 5,
    });
    expect(fuzzyEventQs.get('q.anyDate.from')).toBe('1959');
    expect(fuzzyEventQs.get('q.anyDate.to')).toBe('1959');
    expect(fuzzyEventQs.get('q.anyDate.require')).toBe('on');
    expect(fuzzyEventQs.has('q.anyDate.exact')).toBe(false);

    const exactEventQs = buildSearchQueryParams({
      scope: 'records',
      surname: 'Jones',
      collection: '2333694',
      eventYear: '1959',
      exactYear: true,
      limit: 5,
    });
    expect(exactEventQs.get('q.anyDate.require')).toBe('on');
    expect(exactEventQs.get('q.anyDate.exact')).toBe('on');
    expect(exactEventQs.get('m.queryRequireDefault')).toBe('on');

    const treeEventQs = buildSearchQueryParams({
      scope: 'tree',
      surname: 'Jones',
      eventYear: '1959',
      limit: 5,
    });
    expect(treeEventQs.has('q.anyDate.require')).toBe(false);

    // 2. NUMIDENT (5000016) + --exact-relatives with parent filters downgrades parent .exact=on -> .require=on while preserving spouse/surname .exact=on.
    const numidentMotherOnlyParams = {
      scope: 'records' as const,
      collection: '5000016',
      motherSurname: 'Jones',
      fatherGiven: 'Alden',
      spouseSurname: 'Vance',
      exactRelatives: true,
      limit: 5,
    };
    const numidentQs = buildSearchQueryParams(numidentMotherOnlyParams);
    expect(numidentQs.get('q.motherSurname')).toBe('Jones');
    expect(numidentQs.has('q.motherSurname.exact')).toBe(false);
    expect(numidentQs.get('q.motherSurname.require')).toBe('on');
    expect(numidentQs.get('q.fatherGivenName')).toBe('Alden');
    expect(numidentQs.has('q.fatherGivenName.exact')).toBe(false);
    expect(numidentQs.get('q.fatherGivenName.require')).toBe('on');
    expect(numidentQs.get('q.spouseSurname.exact')).toBe('on');
    expect(numidentQs.get('m.queryRequireDefault')).toBe('on');

    const numidentWebUrl = new URL(buildSearchWebUrl('production', numidentMotherOnlyParams));
    expect(numidentWebUrl.searchParams.has('q.motherSurname.exact')).toBe(false);
    expect(numidentWebUrl.searchParams.get('q.motherSurname.require')).toBe('on');
    expect(numidentWebUrl.searchParams.get('q.spouseSurname.exact')).toBe('on');

    const numidentNormalized = normalizeSearchResponse(
      { results: 0, entries: [] },
      numidentMotherOnlyParams,
      'production',
      'browser'
    );
    expect(numidentNormalized.warnings).toHaveLength(1);
    expect(numidentNormalized.warnings[0]).toContain('5000016');
    expect(numidentNormalized.warnings[0]).toContain('.require=on');

    // 3. Non-NUMIDENT collection with --mother-surname --exact-relatives (no principal name) preserves q.motherSurname.exact=on and emits no warning.
    const censusParams = {
      scope: 'records' as const,
      collection: '2000219',
      motherSurname: 'Jones',
      exactRelatives: true,
      limit: 5,
    };
    const censusQs = buildSearchQueryParams(censusParams);
    expect(censusQs.get('q.motherSurname.exact')).toBe('on');
    expect(censusQs.has('q.motherSurname.require')).toBe(false);
    expect(censusQs.get('m.queryRequireDefault')).toBe('on');
    expect(
      normalizeSearchResponse({ results: 0, entries: [] }, censusParams, 'production', 'browser').warnings
    ).toEqual([]);
  });

  it('Pass #21: scrubs phone-number PII fields from record_fields, indexed_fields, ExtData, and facts while preserving film/image/event metadata', () => {
    const publicRecordsPayload = {
      description: '#sd_p1',
      sourceDescriptions: [
        {
          id: 'sd_p1',
          about: '#p1',
          titles: [{ value: 'Sidney Jones, "United States, Public Records, 1970-2009"' }],
          identifiers: {
            'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:AAAA-111'],
          },
        },
        {
          id: 'sd_r1',
          resourceType: 'http://gedcomx.org/Record',
          about: 'https://www.familysearch.org/ark:/61903/1:2:BBBB-222',
          fields: [
            {
              type: 'http://familysearch.org/types/fields/DigitalFilmNbr',
              values: [{ labelId: 'FS_DIGITAL_FILM_NBR', text: '001122334' }],
            },
            {
              type: 'http://familysearch.org/types/fields/SourcePhoneNbr',
              values: [{ labelId: 'SOURCE_PHONE_NBR', text: '555-0199' }],
            },
            {
              type: 'http://familysearch.org/types/fields/TelephoneNumber',
              values: [{ text: '(555) 555-0100' }],
            },
          ],
        },
      ],
      persons: [
        {
          id: 'p1',
          principal: true,
          names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
          facts: [
            {
              type: 'http://gedcomx.org/Residence',
              date: { original: '01 Jan 1985' },
              place: { original: 'Springfield, Illinois, United States' },
            },
            {
              type: 'http://gedcomx.org/Phone',
              value: '555-0199',
            },
            {
              type: 'http://familysearch.org/v1/SourcePhoneNbr',
              value: '(555) 555-0100',
            },
          ],
          fields: [
            {
              type: 'http://familysearch.org/types/fields/Phone',
              values: [{ text: '555-0199' }],
            },
            {
              type: 'http://familysearch.org/types/fields/PhoneNumber',
              values: [{ text: '(555) 555-0100' }],
            },
            {
              type: 'http://familysearch.org/types/fields/PhoneNbr',
              values: [{ text: '555-0142' }],
            },
            {
              type: 'http://familysearch.org/types/fields/MobilePhone',
              values: [{ text: '555-0188' }],
            },
            {
              type: 'http://familysearch.org/types/fields/HomePhone',
              values: [{ text: '555-0177' }],
            },
            {
              type: 'http://familysearch.org/types/fields/GuardianPhone',
              values: [{ text: '555-0166' }],
            },
            {
              type: 'http://gedcomx.org/Field',
              values: [{ labelId: 'SOURCE_PHONE_NBR', text: '555-0155' }],
            },
            {
              type: 'http://familysearch.org/types/fields/PhoneticName',
              values: [{ text: 'J520' }],
            },
            {
              type: 'http://familysearch.org/types/fields/HouseholdId',
              values: [{ text: '404' }],
            },
          ],
        },
      ],
      fields: [
        {
          type: 'http://familysearch.org/types/fields/SourcePhoneNbr',
          values: [{ labelId: 'SOURCE_PHONE_NBR', text: '555-0199' }],
        },
        {
          type: 'http://familysearch.org/types/fields/Telephone',
          values: [{ text: '(555) 555-0100' }],
        },
        {
          type: 'http://familysearch.org/types/fields/SourceTelNbr',
          values: [{ text: '555-0123' }],
        },
        {
          type: 'http://familysearch.org/types/fields/FilmNbr',
          values: [{ labelId: 'FS_FILM_NBR', text: '1254078' }],
        },
        {
          type: 'http://familysearch.org/types/fields/ImageNbr',
          values: [{ labelId: 'FS_IMAGE_NBR', text: '00042' }],
        },
        {
          type: 'http://familysearch.org/types/fields/HouseholdId',
          values: [{ text: '404' }],
        },
        {
          type: 'http://familysearch.org/types/fields/ExtData',
          values: [
            {
              text: JSON.stringify({
                SourcePhoneNbr: '555-0199',
                HomePhone: '(555) 555-0100',
                PR_PHONE_ORIG: '555-0111',
                PR_CERT_NO: 'PUB-42',
              }),
            },
          ],
        },
      ],
    };

    const rec = normalizeRecordResponse(
      publicRecordsPayload,
      'ark:/61903/1:1:AAAA-111',
      'https://www.familysearch.org/ark:/61903/1:1:AAAA-111',
      'browser',
      2026
    );
    const serialized = JSON.stringify(rec);
    for (const phoneVal of [
      '555-0199',
      '(555) 555-0100',
      '555-0142',
      '555-0188',
      '555-0177',
      '555-0166',
      '555-0155',
      '555-0123',
      '555-0111',
    ]) {
      expect(serialized).not.toContain(phoneVal);
    }
    expect('SourcePhoneNbr' in rec.record_fields).toBe(false);
    expect('Telephone' in rec.record_fields).toBe(false);
    expect('TelephoneNumber' in rec.record_fields).toBe(false);
    expect('SourceTelNbr' in rec.record_fields).toBe(false);
    expect('HomePhone' in rec.record_fields).toBe(false);
    expect('PR_PHONE_ORIG' in rec.record_fields).toBe(false);
    expect(rec.record_fields['HouseholdId']).toBe('404');
    expect(rec.record_fields['PR_CERT_NO']).toBe('PUB-42');
    expect(rec.fhl_film_number).toBe('1254078');
    expect(rec.digital_film_number).toBe('001122334');
    expect(rec.image_number).toBe('42');
    expect(rec.ark).toBe('ark:/61903/1:1:AAAA-111');
    expect(rec.record_ark).toBe('ark:/61903/1:2:BBBB-222');
    expect(rec.event_type).toBe('Residence');
    expect(rec.event_date).toBe('01 Jan 1985');
    expect(rec.principal?.facts).toEqual([
      {
        type: 'Residence',
        date: '01 Jan 1985',
        place: 'Springfield, Illinois, United States',
        value: null,
      },
    ]);
    expect(rec.principal?.indexed_fields).toEqual({
      PhoneticName: 'J520',
      HouseholdId: '404',
    });
  });

  it('Pass #21: populates persons[].age and persons[].birth_date from GEDCOM X display, facts, qualifiers, and persona fields', () => {
    const payload = {
      description: '#sd_p1',
      sourceDescriptions: [
        {
          id: 'sd_p1',
          about: '#p1',
          titles: [{ value: 'Household of Sidney Jones, "Synthetic Census, 1900"' }],
        },
      ],
      fields: [
        {
          type: 'http://familysearch.org/types/fields/ExtData',
          values: [
            {
              text: JSON.stringify({
                PR_AGE: '51',
                PR_BIR_YEAR_EST: '1849',
              }),
            },
          ],
        },
      ],
      persons: [
        // 1. Principal falls back to root record_fields (ExtData PR_AGE + PR_BIR_YEAR_EST).
        {
          id: 'p1',
          principal: true,
          names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
        },
        // 2. Display age + year-only display birthDate upgraded by detailed Birth fact.
        {
          id: 'p2',
          names: [{ nameForms: [{ fullText: 'Clara Jones' }] }],
          display: { age: '46', birthDate: '1854' },
          facts: [
            {
              type: 'http://gedcomx.org/Birth',
              date: { original: '12 Mar 1854' },
              place: { original: 'Ohio' },
            },
          ],
        },
        // 3. Detailed display birthDate + http://gedcomx.org/Age fact (value).
        {
          id: 'p3',
          names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }],
          display: { birthDate: '14 Jun 1878' },
          facts: [
            { type: 'http://gedcomx.org/Age', value: '22y' },
            { type: 'http://gedcomx.org/Birth', date: { original: '1878' } },
          ],
        },
        // 4. Fact qualifier http://gedcomx.org/Age + Birth fact Date inside rawFact.fields (ignoring non-Date Place field).
        {
          id: 'p4',
          names: [{ nameForms: [{ fullText: 'Zhang Wei' }] }],
          facts: [
            {
              type: 'http://gedcomx.org/Census',
              date: { original: '1900' },
              qualifiers: [
                { name: 'http://gedcomx.org/Other', value: 'ignored' },
                { name: 'http://gedcomx.org/Age', value: '29' },
              ],
            },
            {
              type: 'http://gedcomx.org/Birth',
              fields: [
                { type: 'http://gedcomx.org/Place', values: [{ text: 'Illinois' }] },
                { type: 'http://gedcomx.org/Date', values: [{ text: '05 May 1871' }] },
              ],
            },
          ],
        },
        // 5. Persona fields with labelId-only PR_AGE_ORIG and priority PR_BIR_DATE over PR_BIR_YEAR_EST.
        {
          id: 'p5',
          names: [{ nameForms: [{ fullText: 'Morgan Lee' }] }],
          fields: [
            {
              type: 'http://familysearch.org/types/fields/CustomAgeCarrier',
              values: [{ labelId: 'PR_AGE_ORIG', text: '19' }],
            },
            {
              type: 'http://familysearch.org/types/fields/PR_BIR_YEAR_EST',
              values: [{ text: '1881' }],
            },
            {
              type: 'http://familysearch.org/types/fields/PR_BIR_DATE',
              values: [{ text: '02 Feb 1881' }],
            },
          ],
        },
        // 6. Fact-level Age field + Birth fact carrying PR_BIR_YEAR_EST inside rawFact.fields (no Date field).
        {
          id: 'p6',
          names: [{ nameForms: [{ fullText: 'Pat Taylor' }] }],
          facts: [
            {
              type: 'http://gedcomx.org/Marriage',
              fields: [{ type: 'http://gedcomx.org/Age', values: [{ text: '24' }] }],
            },
            {
              type: 'http://gedcomx.org/Birth',
              fields: [
                { type: 'http://gedcomx.org/Place', values: [{ text: 'Indiana' }] },
                { type: 'http://familysearch.org/types/fields/PR_BIR_YEAR_EST', values: [{ text: '1876' }] },
              ],
            },
          ],
        },
        // 7. Age fact with date fallback (no value) + non-principal with no birth info does NOT inherit principal record_fields.
        {
          id: 'p7',
          names: [{ nameForms: [{ fullText: 'Robin Casey' }] }],
          facts: [{ type: 'http://gedcomx.org/Age', date: { original: '11' } }],
        },
        // 8. Non-principal with zero age/birth info gets null/null (never inherits principal's record_fields).
        {
          id: 'p8',
          names: [{ nameForms: [{ fullText: 'Jordan Quinn' }] }],
          fields: [{ type: 'http://familysearch.org/types/fields/EmptyAge', values: [{ text: '   ' }] }],
        },
      ],
    };

    const rec = normalizeRecordResponse(
      payload,
      'ark:/61903/1:1:AAAA-111',
      'https://www.familysearch.org/ark:/61903/1:1:AAAA-111',
      'browser',
      2026
    );
    expect(rec.principal?.age).toBe('51');
    expect(rec.principal?.birth_date).toBe('1849');
    expect(rec.queried_person?.age).toBe('51');
    expect(rec.queried_person?.birth_date).toBe('1849');
    expect(rec.persons.map((p) => [p.id, p.age, p.birth_date])).toEqual([
      ['p1', '51', '1849'],
      ['p2', '46', '12 Mar 1854'],
      ['p3', '22y', '14 Jun 1878'],
      ['p4', '29', '05 May 1871'],
      ['p5', '19', '02 Feb 1881'],
      ['p6', '24', '1876'],
      ['p7', '11', null],
      ['p8', null, null],
    ]);
  });

  it('Pass #21: supports catalog --keyword alias, rejects conflicting --query + --keyword locally, and clarifies search/catalog/person schemas in help and guide', async () => {
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p21-catalog-'),
    };
    const capturedUrls: string[] = [];
    const fetchHandler = (url: string): Response => {
      capturedUrls.push(url);
      return new Response(JSON.stringify(CATALOG_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    // 1. --keyword works as an alias for --query on catalog.
    const kwCap = makeTestContext({ env, fetchHandler });
    const kwRes = await runFamilySearchCommand(
      ['catalog', '--keyword', 'Probate records', '--place', 'Springfield, Illinois', '--json'],
      kwCap.ctx
    );
    expect(kwRes.exitCode, kwCap.stderr.join('\n')).toBe(0);
    expect(capturedUrls).toHaveLength(1);
    const kwUrl = new URL(capturedUrls[0] ?? 'https://example.invalid');
    expect(kwUrl.searchParams.get('query')).toBe(
      '+place:"Springfield, Illinois" +keywords:"Probate" +keywords:"records"'
    );
    expect(JSON.parse(kwCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'catalog',
      items: [expect.objectContaining({ id: '456789' })],
    });

    // 2. Matching --query and --keyword succeed.
    const sameCap = makeTestContext({ env, fetchHandler });
    const sameRes = await runFamilySearchCommand(
      ['catalog', '--query', 'Probate records', '--keyword', 'Probate records', '--json'],
      sameCap.ctx
    );
    expect(sameRes.exitCode, sameCap.stderr.join('\n')).toBe(0);
    expect(capturedUrls).toHaveLength(2);

    // 3. Conflicting --query + --keyword (or empty --query + --keyword) fail locally with exit 2 and zero network calls.
    let unexpectedCalls = 0;
    const failFetch = async (): Promise<Response> => {
      unexpectedCalls += 1;
      return new Response('Should not run', { status: 500 });
    };
    for (const argv of [
      ['catalog', '--query', 'Vital records', '--keyword', 'Probate', '--json'],
      ['catalog', '--query', '', '--keyword', 'Probate', '--json'],
    ] as const) {
      const conflictCap = makeTestContext({ env, fetchHandler: failFetch });
      const conflictRes = await runFamilySearchCommand([...argv], conflictCap.ctx);
      expect(conflictRes.exitCode, argv.join(' ')).toBe(2);
      expect(JSON.parse(conflictCap.stdout.join('\n'))).toMatchObject({
        ok: false,
        error_code: 'INVALID_ARGUMENT',
      });
      expect(conflictCap.stdout.join('\n')).toContain('Conflicting catalog queries');
    }
    expect(unexpectedCalls).toBe(0);

    // 4. Typo --keywords suggests --keyword on catalog; empty catalog mentions --keyword.
    const typoCap = makeTestContext({ env, fetchHandler: failFetch });
    const typoRes = await runFamilySearchCommand(['catalog', '--keywords', 'Probate', '--json'], typoCap.ctx);
    expect(typoRes.exitCode).toBe(2);
    expect(JSON.parse(typoCap.stdout.join('\n')).message).toContain('--keyword');

    const emptyCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['catalog', '--json'], emptyCap.ctx)).exitCode).toBe(2);
    expect(emptyCap.stdout.join('\n')).toContain('--keyword');

    // 5. --help and guide clarify hits[] (search), items[] (catalog), results[i].result (batch person), and record persons[].age/birth_date.
    const catalogHelpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['catalog', '--help'], catalogHelpCap.ctx)).exitCode).toBe(0);
    const catalogHelp = catalogHelpCap.stdout.join('\n');
    expect(catalogHelp).toContain('--keyword');
    expect(catalogHelp).toContain('items[]');
    expect(catalogHelp).toContain('hits[]');

    const searchHelpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['search', '--help'], searchHelpCap.ctx)).exitCode).toBe(0);
    const searchHelp = searchHelpCap.stdout.join('\n');
    expect(searchHelp).toContain('hits[]');
    expect(searchHelp).toContain('items[]');

    const personHelpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['person', '--help'], personHelpCap.ctx)).exitCode).toBe(0);
    const personHelp = personHelpCap.stdout.join('\n');
    expect(personHelp).toContain('top-level person fields');
    expect(personHelp).toContain('results[i].result');

    const recordHelpCap = makeTestContext({ env });
    expect((await runFamilySearchCommand(['record', '--help'], recordHelpCap.ctx)).exitCode).toBe(0);
    const recordHelp = recordHelpCap.stdout.join('\n');
    expect(recordHelp).toContain('age, birth_date');

    expect(FAMILYSEARCH_GUIDE.body).toContain('--keyword');
    expect(FAMILYSEARCH_GUIDE.body).toContain('top-level `hits[]`');
    expect(FAMILYSEARCH_GUIDE.body).toContain('top-level `items[]`');
    expect(FAMILYSEARCH_GUIDE.body).toContain('results[i].result');
    expect(FAMILYSEARCH_GUIDE.body).toContain('SourcePhoneNbr');
    expect(FAMILYSEARCH_GUIDE.body).toContain('`age` and `birth_date`');
  });

  it('Pass #22: serializes concurrent Playwright page operations, recovers transient 0-byte/CDP contention, and leaves zero partial file on terminal download failure', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p22-');
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);

    let activePageOps = 0;
    let maxPageConcurrency = 0;
    const callOrder: string[] = [];
    const trackPageOp = async <T>(label: string, work: () => Promise<T>): Promise<T> => {
      activePageOps += 1;
      if (activePageOps > maxPageConcurrency) {
        maxPageConcurrency = activePageOps;
      }
      callOrder.push(`start:${label}`);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return await work();
      } finally {
        callOrder.push(`end:${label}`);
        activePageOps -= 1;
      }
    };

    const mockPlaywright: PlaywrightHeadedModule = {
      chromium: {
        launchPersistentContext: async () => {
          throw new Error('not expected');
        },
        connectOverCDP: async () => ({
          contexts: () => [
            {
              pages: () => [
                {
                  goto: async () => trackPageOp('goto', async () => undefined),
                  url: () => 'https://www.familysearch.org/tree/overview',
                  content: async () => trackPageOp('content', async () => '<html>OK</html>'),
                  evaluate: async <R, A>(_fn: (arg: A) => Promise<R> | R, arg: A) =>
                    trackPageOp('eval', async () => {
                      const req = arg as { readonly url: string };
                      return {
                        status: 200,
                        url: req.url,
                        contentType: 'application/json',
                        bodyBase64: Buffer.from(JSON.stringify({ url: req.url })).toString('base64'),
                      } as R;
                    }),
                  close: async () => {},
                },
              ],
              newPage: async () => {
                throw new Error('not expected');
              },
              close: async () => {},
            },
          ],
          newContext: async () => {
            throw new Error('not expected');
          },
          close: async () => {},
        }),
      },
    };

    const handle = await defaultHeadedBrowserFactory({
      env,
      profileDir: path.join(tmpDir, 'profile'),
      cdpUrl: 'http://127.0.0.1:9222',
      webOrigin: 'https://www.familysearch.org',
      timeoutMs: 5_000,
      loadPlaywright: async () => mockPlaywright,
    });

    const [st, f1, f2] = await Promise.all([
      handle.currentState(),
      handle.fetchInContext('https://www.familysearch.org/das/v2/TH-1-2-3-1', 'application/json', 5_000),
      handle.fetchInContext('https://www.familysearch.org/das/v2/TH-1-2-3-2', 'application/json', 5_000),
    ]);
    await handle.close();

    expect(st.url).toBe('https://www.familysearch.org/tree/overview');
    expect(f1.status).toBe(200);
    expect(f2.status).toBe(200);
    expect(maxPageConcurrency).toBe(1);
    expect(callOrder).toEqual([
      'start:content',
      'end:content',
      'start:eval',
      'end:eval',
      'start:eval',
      'end:eval',
    ]);

    // Persistent 0-byte download exhausts transient retries, exits non-zero, writes stderr, and leaves no file.
    let zeroByteDistAttempts = 0;
    const zeroByteFactory: HeadedBrowserFactory = async ({ cdpUrl }) => ({
      kind: 'cdp',
      cdpUrl,
      async currentState() {
        return {
          url: 'https://www.familysearch.org/tree/overview',
          html: '<html><title>FamilySearch Tree</title></html>',
        };
      },
      async goto(url) {
        return { url, html: '<html><title>FamilySearch Tree</title></html>' };
      },
      async fetchInContext(url) {
        if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00009')) {
          return {
            status: 200,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from(
              JSON.stringify({
                apid: 'TH-1-2-3-9',
                name: '001122334_00009',
                order: 9,
                links: {
                  'image-stream-image-dist': {
                    href: 'https://www.familysearch.org/das/v2/TH-1-2-3-9/dist.jpg',
                  },
                },
              })
            ).toString('base64'),
          };
        }
        if (url.includes('/TH-1-2-3-9/dist.jpg')) {
          zeroByteDistAttempts += 1;
          return { status: 200, url, contentType: 'image/jpeg', bodyBase64: '' };
        }
        if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00010')) {
          return {
            status: 200,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from(
              JSON.stringify({
                apid: 'TH-1-2-3-10',
                name: '001122334_00010',
                order: 10,
                links: {
                  'image-stream-image-dist': {
                    href: 'https://www.familysearch.org/das/v2/TH-1-2-3-10/dist.jpg',
                  },
                },
              })
            ).toString('base64'),
          };
        }
        if (url.includes('/TH-1-2-3-10/dist.jpg')) {
          return {
            status: 200,
            url,
            contentType: 'image/jpeg',
            bodyBase64: jpegBytes.toString('base64'),
          };
        }
        return { status: 404, url, contentType: 'application/json', bodyBase64: '' };
      },
      async close() {},
    });

    const browserHandler = createFamilySearchCommand({
      browserFactory: zeroByteFactory,
      random: () => 0.25,
    });
    const zeroOut = path.join(tmpDir, 'zero-byte.jpg');
    const zeroCap = makeTestContext({ env });
    const zeroRes = await browserHandler(
      ['download', 'dgs:001122334', '--image', '9', '--out', zeroOut, '--cdp-url', 'http://127.0.0.1:9222'],
      zeroCap.ctx
    );
    expect(zeroRes.exitCode).toBe(1);
    expect(zeroByteDistAttempts).toBe(3);
    expect(zeroCap.stderr.join('\n')).toContain('Error [TRANSPORT_ERROR]:');
    expect(zeroCap.stderr.join('\n')).toContain('empty 0-byte body');
    expect(fs.existsSync(zeroOut)).toBe(false);

    const okOut = path.join(tmpDir, 'frame10.jpg');
    const okCap = makeTestContext({ env });
    const okRes = await browserHandler(
      [
        'download',
        'dgs:001122334',
        '--image',
        '10',
        '--out',
        okOut,
        '--cdp-url',
        'http://127.0.0.1:9222',
        '--json',
      ],
      okCap.ctx
    );
    expect(okRes.exitCode, okCap.stderr.join('\n')).toBe(0);
    expect(fs.readFileSync(okOut)).toEqual(jpegBytes);
    expect(JSON.parse(okCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      dgs_number: '001122334',
      image_number: 10,
      viewer_url: 'https://www.familysearch.org/search/film/001122334?i=9',
    });
  });
});

describe('Between-Wave Pass #23: catalog --id available_online, film failure classification, and dossier JSON docs', () => {
  it('populates available_online accurately for online, restricted-online, microfilm-only, and unknown catalog film entries', () => {
    // Online digitized DGS films without item-level available_online flag (Wave 22 regression)
    const digitizedNoTopFlag = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 998877,
          display_title: 'Synthetic County Deed Books, 1850-1890',
          film_note: [
            {
              digital_film_no: '001122334',
              filmno: '998801',
              text: 'Deed books A-C',
              digital_film_rights: '',
            },
            {
              digitalFilmNumber: '001122335',
              filmNumber: '998802',
              text: 'Deed books D-F',
              icon: 'camera',
            },
          ],
        },
      },
      '998877',
      'production',
      'browser'
    );
    expect(digitizedNoTopFlag.available_online).toBe(true);
    expect(digitizedNoTopFlag.films.map((film) => film.available_online)).toEqual([true, true]);

    // Restricted-online films (FamilySearch Center / affiliate library / camera-key) remain available_online: true with rights preserved
    const restrictedOnline = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 998878,
          display_title: 'Synthetic County Probate Packets',
          film_note: [
            {
              digital_film_no: '001122336',
              filmno: '998803',
              digital_film_rights: 'FHC',
              text: 'Packets 1-200',
            },
            {
              dgs_number: '001122337',
              film_number: '998804',
              digitalFilmRights: 'AFFILIATE',
              icon: 'camera-key',
              text: 'Packets 201-400',
            },
          ],
        },
      },
      '998878',
      'production',
      'oauth'
    );
    expect(restrictedOnline.available_online).toBe(true);
    expect(restrictedOnline.films).toEqual([
      expect.objectContaining({
        dgs_number: '001122336',
        digital_film_rights: 'FHC',
        available_online: true,
      }),
      expect.objectContaining({
        dgs_number: '001122337',
        digital_film_rights: 'AFFILIATE',
        available_online: true,
      }),
    ]);

    // Microfilm-only entries (no DGS, reel icon, offline rights, or explicit available_online: false) resolve to false
    const microfilmOnly = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 998879,
          display_title: 'Synthetic County Undigitized Tax Lists',
          film_note: [
            { filmno: '998805', text: 'Tax list 1840-1850' },
            { filmno: '998806', icon: 'microfilm-reel', text: 'Tax list 1851-1860' },
            {
              digital_film_no: '001122338',
              filmno: '998807',
              digital_film_rights: 'MICROFILM_ONLY',
              text: 'Vault master only',
            },
            {
              digital_film_no: '001122339',
              filmno: '998808',
              available_online: false,
              text: 'Offline reel',
            },
          ],
        },
      },
      '998879',
      'production',
      'public'
    );
    expect(microfilmOnly.available_online).toBe(false);
    expect(microfilmOnly.films.map((film) => film.available_online)).toEqual([false, false, false, false]);

    // Mixed item: boolean online flag, explicit film online overriding item available_online: 'N', and microfilm-only sibling
    const mixedItem = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 998880,
          display_title: 'Synthetic Mixed County Register',
          available_online: 'N',
          film_note: [
            { digital_film_no: '001122340', filmno: '998809', online: true, text: 'Online digitized volume' },
            { digital_film_no: '001122341', filmno: '998810', text: 'Inherits item offline status' },
            { filmno: '998811', text: 'Microfilm only' },
          ],
        },
      },
      '998880',
      'production',
      'browser'
    );
    expect(mixedItem.available_online).toBe(true);
    expect(mixedItem.films.map((film) => film.available_online)).toEqual([true, null, false]);

    // Top-level boolean available_online: true with mixed digitized + microfilm-only film entries + note-only entry
    const topBoolItem = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 998881,
          display_title: 'Synthetic Boolean Flag Register',
          availableOnline: true,
          film_note: [
            { digital_film_no: '001122342', filmno: '998812', availability: 'unrecognized-token' },
            { filmno: '998813', icon: 'unrecognized-icon' },
            { volume: 'Vol. 1', text: 'Online index note only' },
          ],
        },
      },
      '998881',
      'production',
      'public'
    );
    expect(topBoolItem.available_online).toBe(true);
    expect(topBoolItem.films.map((film) => film.available_online)).toEqual([true, false, true]);

    // Top-level film_nos without film_note -> false; truly unknown item (no DGS, no film, no flags) -> null
    const filmNosOnly = normalizeCatalogItemResponse(
      { source: { titleno: 998882, display_title: 'Microfilm Only Stub', film_nos: ['998814'] } },
      '998882',
      'production',
      'public'
    );
    expect(filmNosOnly.available_online).toBe(false);

    const unknownItem = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 998883,
          display_title: 'Synthetic Manuscript Note Only',
          film_note: [{ volume: 'Vol. 1', text: 'Manuscript folder' }],
        },
      },
      '998883',
      'production',
      'public'
    );
    expect(unknownItem.available_online).toBeNull();
    expect(unknownItem.films[0]?.available_online).toBeNull();
  });

  it('classifies film HTTP 403 / accessControl as IMAGE_RESTRICTED, HTTP 404/410 / out-of-range as NOT_FOUND, and 0-frame / empty DAS payloads as IMAGE_UNAVAILABLE across both transports', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p23-film-errors-');

    // Direct unit checks on extractAccessControlRestriction and DAS film assertions
    expect(extractAccessControlRestriction(null, 'DGS film 001122334')).toBeNull();
    expect(
      extractAccessControlRestriction({ accessControl: { authorized: false } }, 'DGS film 001122334')
    ).toContain('FamilySearch Center');
    expect(
      extractAccessControlRestriction({ accessControl: { allowDownload: false } }, 'DGS film 001122334')
    ).toContain('allowDownload=false');
    expect(
      extractAccessControlRestriction({ accessControl: { restricted: true } }, 'DGS film 001122334')
    ).toContain('restricted=true');
    expect(
      extractAccessControlRestriction(
        { accessControl: { restricted: true, authorized: true } },
        'DGS film 001122334'
      )
    ).toBeNull();

    expect(() =>
      assertDasFilmNodeAccessible({ accessControl: { authorized: false } }, '001122334')
    ).toThrowError(FamilySearchError);
    expect(() =>
      assertDasFilmFramesAvailable({
        dgsNumber: '001122334',
        totalImages: 5,
        start: 10,
        fetchedFrames: [],
        childrenData: { children: [] },
      })
    ).toThrow(/exceeds total images/);

    const mkScenarioResponder = (url: string): { status: number; ct: string; body: string } => {
      // 403 restricted reel
      if (url.includes('dgs%3A001122403')) {
        return { status: 403, ct: 'application/json', body: JSON.stringify({ error: 'Forbidden' }) };
      }
      // 200 accessControl restricted node
      if (url.endsWith('/das/v2/dgs%3A001122401')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({
            name: '001122401',
            apid: 'TH-1-2-3-401',
            childCount: 0,
            rights: ['http://familysearch.org/accessControl?restricted=true&authorized=false'],
          }),
        };
      }
      // 200 accessControl restricted children
      if (url.endsWith('/das/v2/dgs%3A001122402')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({ name: '001122402', apid: 'TH-1-2-3-402', childCount: 12 }),
        };
      }
      if (url.includes('/das/v2/dgs%3A001122402/children')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({ accessControl: { authorized: false }, children: [] }),
        };
      }
      // 404 not found / not digitized online
      if (url.includes('dgs%3A001122404')) {
        return { status: 404, ct: 'application/json', body: JSON.stringify({ error: 'Not Found' }) };
      }
      // 410 gone / retired
      if (url.includes('dgs%3A001122410')) {
        return { status: 410, ct: 'application/json', body: JSON.stringify({ error: 'Gone' }) };
      }
      // 200 zero-image reel (childCount: 0, children: [])
      if (url.endsWith('/das/v2/dgs%3A001122200')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({ name: '001122200', apid: 'TH-1-2-3-200', childCount: 0 }),
        };
      }
      if (url.includes('/das/v2/dgs%3A001122200/children')) {
        return { status: 200, ct: 'application/json', body: JSON.stringify({ children: [] }) };
      }
      // 200 reported images > 0, but children: [] at start=1 -> IMAGE_UNAVAILABLE; at start=50 -> NOT_FOUND
      if (url.endsWith('/das/v2/dgs%3A001122201')) {
        return {
          status: 200,
          ct: 'application/json',
          body: JSON.stringify({ name: '001122201', apid: 'TH-1-2-3-201', childCount: 25 }),
        };
      }
      if (url.includes('/das/v2/dgs%3A001122201/children')) {
        return { status: 200, ct: 'application/json', body: JSON.stringify({ children: [] }) };
      }
      // 204 / empty DAS payload -> IMAGE_UNAVAILABLE
      if (url.includes('dgs%3A001122204')) {
        return { status: 204, ct: 'application/json', body: '' };
      }
      return { status: 404, ct: 'application/json', body: '{}' };
    };

    const runFilmScenarios = async (
      invoke: (args: string[]) => Promise<{ exitCode: number; json: Record<string, unknown> }>
    ) => {
      // HTTP 403 -> IMAGE_RESTRICTED
      const res403 = await invoke(['film', '001122403', '--json']);
      expect(res403.exitCode).toBe(1);
      expect(res403.json).toMatchObject({
        ok: false,
        error_code: 'IMAGE_RESTRICTED',
        requires_interactive_human: false,
        status: 403,
      });
      expect(String(res403.json['message'])).toContain('FamilySearch Center');

      // HTTP 200 accessControl on node -> IMAGE_RESTRICTED
      const resNodeAcl = await invoke(['film', '001122401', '--json']);
      expect(resNodeAcl.exitCode).toBe(1);
      expect(resNodeAcl.json).toMatchObject({
        ok: false,
        error_code: 'IMAGE_RESTRICTED',
        requires_interactive_human: false,
      });
      expect(String(resNodeAcl.json['message'])).toContain('authorized=false');

      // HTTP 200 accessControl on children -> IMAGE_RESTRICTED
      const resChildAcl = await invoke(['film', '001122402', '--json']);
      expect(resChildAcl.exitCode).toBe(1);
      expect(resChildAcl.json).toMatchObject({
        ok: false,
        error_code: 'IMAGE_RESTRICTED',
        requires_interactive_human: false,
      });

      // HTTP 404 -> NOT_FOUND
      const res404 = await invoke(['film', '001122404', '--json']);
      expect(res404.exitCode).toBe(1);
      expect(res404.json).toMatchObject({
        ok: false,
        error_code: 'NOT_FOUND',
        requires_interactive_human: false,
        status: 404,
      });
      expect(String(res404.json['message'])).toContain('not digitized online');

      // HTTP 410 -> NOT_FOUND
      const res410 = await invoke(['film', '001122410', '--json']);
      expect(res410.exitCode).toBe(1);
      expect(res410.json).toMatchObject({
        ok: false,
        error_code: 'NOT_FOUND',
        requires_interactive_human: false,
        status: 410,
      });
      expect(String(res410.json['message'])).toContain('retired or no longer available online');

      // HTTP 200 with 0 images / 0 children -> IMAGE_UNAVAILABLE
      const resZero = await invoke(['film', '001122200', '--json']);
      expect(resZero.exitCode).toBe(1);
      expect(resZero.json).toMatchObject({
        ok: false,
        error_code: 'IMAGE_UNAVAILABLE',
        requires_interactive_human: false,
      });
      expect(String(resZero.json['message'])).toContain('0 digitized frames');

      // HTTP 200 with childCount > 0 but 0 children at start=1 -> IMAGE_UNAVAILABLE
      const resEmptySlice = await invoke(['film', '001122201', '--start', '1', '--json']);
      expect(resEmptySlice.exitCode).toBe(1);
      expect(resEmptySlice.json).toMatchObject({
        ok: false,
        error_code: 'IMAGE_UNAVAILABLE',
        requires_interactive_human: false,
      });
      expect(String(resEmptySlice.json['message'])).toContain('reported 25 image(s)');

      // HTTP 200 with --start beyond total_images -> NOT_FOUND
      const resOutOfRange = await invoke(['film', '001122201', '--start', '50', '--json']);
      expect(resOutOfRange.exitCode).toBe(1);
      expect(resOutOfRange.json).toMatchObject({
        ok: false,
        error_code: 'NOT_FOUND',
        requires_interactive_human: false,
      });
      expect(String(resOutOfRange.json['message'])).toContain('exceeds total images (25)');

      // HTTP 204 empty DAS payload -> IMAGE_UNAVAILABLE
      const res204 = await invoke(['film', '001122204', '--json']);
      expect(res204.exitCode).toBe(1);
      expect(res204.json).toMatchObject({
        ok: false,
        error_code: 'IMAGE_UNAVAILABLE',
        requires_interactive_human: false,
      });
    };

    // Browser transport
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };
    const browserCmd = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          const r = mkScenarioResponder(url);
          return {
            status: r.status,
            url,
            contentType: r.ct,
            bodyBase64: Buffer.from(r.body).toString('base64'),
          };
        },
        async close() {},
      }),
    });
    await runFilmScenarios(async (args) => {
      const cap = makeTestContext({ env: browserEnv });
      const res = await browserCmd([...args, '--mode', 'browser'], cap.ctx);
      return { exitCode: res.exitCode, json: JSON.parse(cap.stdout.join('\n')) as Record<string, unknown> };
    });

    // OAuth transport
    const oauthEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p23-film',
    };
    await runFilmScenarios(async (args) => {
      const cap = makeTestContext({
        env: oauthEnv,
        fetchHandler: (url) => {
          const r = mkScenarioResponder(url);
          return new Response(r.status === 204 ? null : r.body, {
            status: r.status,
            headers: { 'content-type': r.ct },
          });
        },
      });
      const res = await runFamilySearchCommand([...args, '--mode', 'oauth'], cap.ctx);
      return { exitCode: res.exitCode, json: JSON.parse(cap.stdout.join('\n')) as Record<string, unknown> };
    });
  });

  it('documents dossier --json nested response keys in --help and the embedded FamilySearch guide', async () => {
    const dossierHelpCap = makeTestContext({});
    const dossierHelpRes = await runFamilySearchCommand(['dossier', '--help'], dossierHelpCap.ctx);
    expect(dossierHelpRes.exitCode).toBe(0);
    const dossierHelpOut = dossierHelpCap.stdout.join('\n');
    for (const token of [
      'person',
      'parents[]',
      'spouses[]',
      'children[]',
      'sources.sources[]',
      'memories.memories[]',
      'warnings[]',
    ]) {
      expect(dossierHelpOut).toContain(token);
      expect(FAMILYSEARCH_GUIDE.body).toContain(token);
    }

    const filmHelpCap = makeTestContext({});
    const filmHelpRes = await runFamilySearchCommand(['film', '--help'], filmHelpCap.ctx);
    expect(filmHelpRes.exitCode).toBe(0);
    const filmHelpOut = filmHelpCap.stdout.join('\n');
    for (const code of ['IMAGE_RESTRICTED', 'NOT_FOUND', 'IMAGE_UNAVAILABLE']) {
      expect(filmHelpOut).toContain(code);
      expect(FAMILYSEARCH_GUIDE.body).toContain(code);
    }
  });
});

describe('Between-Wave Pass #24: catalog search available_online, plural keyword warnings, and film frame restrictions', () => {
  it('exposes available_online on catalog search items across searchHits, fallback entries, wiki mode, and CLI output', async () => {
    const searchPayload = {
      totalHits: 10,
      searchHits: [
        {
          metadataHit: {
            score: 10,
            metadata: {
              identifier: { value: 'koha:998801' },
              title: 'Synthetic County Deed Index',
              availableOnline: true,
            },
          },
        },
        {
          metadataHit: {
            score: 9,
            online: false,
            metadata: {
              identifier: { value: 'koha:998802' },
              title: 'Synthetic County Microfilm Ledger',
            },
          },
        },
        {
          availability: 'ONLINE_RESTRICTED',
          metadataHit: {
            score: 8,
            metadata: {
              identifier: { value: 'koha:998803' },
              title: 'Synthetic County Affiliate Register',
            },
          },
        },
        {
          metadataHit: {
            score: 7,
            metadata: {
              identifier: { value: 'koha:998804' },
              title: 'Synthetic County Mixed Icons',
              icons: ['microfilm', 'camera'],
            },
          },
        },
        {
          metadataHit: {
            score: 6,
            metadata: {
              identifier: { value: 'koha:998805' },
              title: 'Synthetic County Offline Icons',
              icons: [{ type: 'microfilm-reel' }, 42, { name: '' }],
            },
          },
        },
        {
          metadataHit: {
            score: 5,
            metadata: {
              identifier: { value: 'koha:998806' },
              title: 'Synthetic County Named Icon Object',
              icons: [{ name: 'camera-key' }],
            },
          },
        },
        {
          metadataHit: {
            score: 4,
            metadata: {
              identifier: { value: 'koha:998807' },
              title: 'Synthetic County Value Icon Object',
              icons: [{ value: 'globe' }],
            },
          },
        },
        {
          metadataHit: {
            score: 3,
            metadata: {
              identifier: { value: 'koha:998808' },
              title: 'Synthetic County Digital Films Only',
              digitalFilmNumbers: ['001122334'],
            },
          },
        },
        {
          metadataHit: {
            score: 2,
            metadata: {
              identifier: { value: 'koha:998809' },
              title: 'Synthetic County Film Numbers Only',
              filmNumbers: ['998810'],
            },
          },
        },
        {
          metadataHit: {
            score: 1,
            metadata: {
              identifier: { value: 'koha:998810' },
              title: 'Synthetic County Unknown Availability',
            },
          },
        },
      ],
    };

    const result = normalizeCatalogResponse(
      searchPayload,
      { place: 'Synthetic County', wiki: false, limit: 20 },
      'production',
      'public'
    );
    expect(result.warnings).toEqual([]);
    expect(result.items.map((item) => [item.id, item.available_online])).toEqual([
      ['998801', true],
      ['998802', false],
      ['998803', true],
      ['998804', true],
      ['998805', false],
      ['998806', true],
      ['998807', true],
      ['998808', true],
      ['998809', false],
      ['998810', null],
    ]);

    const fallbackResult = normalizeCatalogResponse(
      {
        total: 3,
        entries: [
          { id: '998821', title: 'Synthetic Online Entry', availableOnline: true },
          { id: '998822', title: 'Synthetic Offline Entry', availability: 'microfilm_only' },
          { id: '998823', title: 'Synthetic Unknown Entry' },
        ],
      },
      { place: 'Synthetic County', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(fallbackResult.items.map((item) => item.available_online)).toEqual([true, false, null]);
    expect(fallbackResult.warnings).toEqual([]);

    const wikiResult = normalizeCatalogResponse(
      {
        query: {
          searchinfo: { totalhits: 1 },
          search: [{ pageid: 101, title: 'Synthetic County Genealogy', snippet: 'Records guide' }],
        },
      },
      { query: 'will', wiki: true, limit: 5 },
      'production',
      'public'
    );
    expect(wikiResult.items[0]?.available_online).toBeNull();
    expect(wikiResult.warnings).toEqual([]);

    const tmpDir = makeTempDir('kinloom-fs-p24-catalog-online-');
    const jsonCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
      fetchHandler: () =>
        new Response(JSON.stringify(searchPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const jsonRes = await runFamilySearchCommand(
      ['catalog', '--place', 'Synthetic County', '--json'],
      jsonCap.ctx
    );
    expect(jsonRes.exitCode).toBe(0);
    const parsedJson = JSON.parse(jsonCap.stdout.join('\n')) as {
      readonly items: readonly { readonly id: string; readonly available_online: boolean | null }[];
      readonly warnings: readonly string[];
    };
    expect(parsedJson.items[0]).toMatchObject({ id: '998801', available_online: true });
    expect(parsedJson.items[1]).toMatchObject({ id: '998802', available_online: false });
    expect(parsedJson.items[9]).toMatchObject({ id: '998810', available_online: null });
    expect(parsedJson.warnings).toEqual([]);

    const textCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
      fetchHandler: () =>
        new Response(JSON.stringify(searchPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const textRes = await runFamilySearchCommand(['catalog', '--place', 'Synthetic County'], textCap.ctx);
    expect(textRes.exitCode).toBe(0);
    const textOut = textCap.stdout.join('\n');
    expect(textOut).toContain('[998801] Synthetic County Deed Index | online');
    expect(textOut).toContain('[998802] Synthetic County Microfilm Ledger | offline');
  });

  it('emits an actionable plural-stemming warning on 0-hit singular catalog keyword searches without extra network calls', async () => {
    expect(suggestPluralCatalogKeyword('will')).toBe('wills');
    expect(suggestPluralCatalogKeyword('deed')).toBe('deeds');
    expect(suggestPluralCatalogKeyword('birth')).toBe('births');
    expect(suggestPluralCatalogKeyword('marriage')).toBe('marriages');
    expect(suggestPluralCatalogKeyword('death')).toBe('deaths');
    expect(suggestPluralCatalogKeyword('obituary')).toBe('obituaries');
    expect(suggestPluralCatalogKeyword('Probate Will')).toBe('Probate wills');
    expect(suggestPluralCatalogKeyword('wills')).toBeNull();
    expect(suggestPluralCatalogKeyword('obituaries')).toBeNull();
    expect(suggestPluralCatalogKeyword('census')).toBeNull();
    expect(suggestPluralCatalogKeyword(undefined)).toBeNull();
    expect(suggestPluralCatalogKeyword('   ')).toBeNull();

    const emptyV2 = { totalHits: 0, searchHits: [] };
    const singularWill = normalizeCatalogResponse(
      emptyV2,
      { query: 'will', place: 'Synthetic County', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(singularWill.warnings).toEqual([
      'Catalog v2 does not stem singular keywords; retry with --keyword "wills".',
    ]);

    const singularObituary = normalizeCatalogResponse(
      emptyV2,
      { query: 'obituary', place: 'Synthetic County', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(singularObituary.warnings).toEqual([
      'Catalog v2 does not stem singular keywords; retry with --keyword "obituaries".',
    ]);

    const singularBirth = normalizeCatalogResponse(
      emptyV2,
      { query: 'birth', place: 'Synthetic County', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(singularBirth.warnings).toEqual([
      'Catalog v2 does not stem singular keywords; retry with --keyword "births".',
    ]);

    const alreadyPlural = normalizeCatalogResponse(
      emptyV2,
      { query: 'wills', place: 'Synthetic County', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(alreadyPlural.warnings).toEqual([]);

    const nonEmptyHits = normalizeCatalogResponse(
      {
        totalHits: 1,
        searchHits: [
          {
            metadataHit: {
              score: 5,
              metadata: {
                identifier: { value: 'koha:998830' },
                title: 'Synthetic County Will Book',
              },
            },
          },
        ],
      },
      { query: 'will', place: 'Synthetic County', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(nonEmptyHits.warnings).toEqual([]);

    const emptyFallback = normalizeCatalogResponse(
      { entries: [] },
      { query: 'deed', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(emptyFallback.warnings).toEqual([
      'Catalog v2 does not stem singular keywords; retry with --keyword "deeds".',
    ]);

    const emptyWiki = normalizeCatalogResponse(
      { query: { searchinfo: { totalhits: 0 }, search: [] } },
      { query: 'will', wiki: true, limit: 10 },
      'production',
      'public'
    );
    expect(emptyWiki.warnings).toEqual([]);

    const tmpDir = makeTempDir('kinloom-fs-p24-catalog-plural-');
    let fetchCount = 0;
    const jsonCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
      fetchHandler: () => {
        fetchCount += 1;
        return new Response(JSON.stringify(emptyV2), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const jsonRes = await runFamilySearchCommand(
      ['catalog', '--place', 'Synthetic County', '--keyword', 'will', '--json'],
      jsonCap.ctx
    );
    expect(jsonRes.exitCode).toBe(0);
    expect(fetchCount).toBe(1);
    const jsonBody = JSON.parse(jsonCap.stdout.join('\n')) as {
      readonly items: readonly unknown[];
      readonly warnings: readonly string[];
    };
    expect(jsonBody.items).toEqual([]);
    expect(jsonBody.warnings).toEqual([
      'Catalog v2 does not stem singular keywords; retry with --keyword "wills".',
    ]);

    const textCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
      fetchHandler: () =>
        new Response(JSON.stringify(emptyV2), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const textRes = await runFamilySearchCommand(
      ['catalog', '--place', 'Synthetic County', '--keyword', 'obituary'],
      textCap.ctx
    );
    expect(textRes.exitCode).toBe(0);
    expect(textCap.stdout.join('\n')).toContain(
      'Warning: Catalog v2 does not stem singular keywords; retry with --keyword "obituaries".'
    );
  });

  it('surfaces frame-level restriction signals on HTTP 200 DAS film manifests across unit helpers, transports, help, and guide', async () => {
    const mixedChildren = parseDasFilmChildrenResponse(
      {
        children: [
          {
            name: '001122334_00001',
            apid: 'TH-1-2-3-101',
            order: 1,
            accessControl: { authorized: false },
          },
          {
            name: '001122334_00002',
            apid: 'TH-1-2-3-102',
            order: 2,
            authorized: false,
          },
          {
            name: '001122334_00003',
            apid: 'TH-1-2-3-103',
            order: 3,
            allowDownload: false,
          },
          {
            name: '001122334_00004',
            apid: 'TH-1-2-3-104',
            order: 4,
            restricted: true,
          },
          {
            name: '001122334_00005',
            apid: 'TH-1-2-3-105',
            order: 5,
            rights: ['http://familysearch.org/accessControl?restricted=true&authorized=false'],
          },
          {
            name: '001122334_00006',
            apid: 'TH-1-2-3-106',
            order: 6,
            rights: ['http://familysearch.org/accessControl?authorized=true&allowDownload=true'],
          },
          {
            name: '001122334_00007',
            apid: 'TH-1-2-3-107',
            order: 7,
            accessControl: { restricted: false },
          },
          {
            name: '001122334_00008',
            apid: 'TH-1-2-3-108',
            order: 8,
            authorized: true,
          },
          {
            name: '001122334_00009',
            apid: 'TH-1-2-3-109',
            order: 9,
          },
        ],
      },
      '001122334',
      'production'
    );
    expect(mixedChildren.map((frame) => frame.restricted)).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      null,
    ]);

    const restrictedFilm = assembleFilmResult({
      dgsNumber: '001122334',
      filmApid: 'TH-1-2-3-100',
      totalImages: 9,
      start: 1,
      limit: 9,
      fetchedFrames: mixedChildren,
      currentImageNumber: null,
      currentImageArk: null,
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: null,
      waypointImageCount: null,
      env: 'production',
      transport: 'oauth',
    });
    expect(restrictedFilm.restricted).toBe(true);
    expect(restrictedFilm.warnings).toEqual([
      'DAS manifest is readable, but 5 of 9 returned frame(s) report restricted access. Raw DGS frame downloads may fail with IMAGE_RESTRICTED (HTTP 403) and require a FamilySearch Center, affiliate library, or partner authorization.',
    ]);

    const openFilm = assembleFilmResult({
      dgsNumber: '001122334',
      filmApid: 'TH-1-2-3-100',
      totalImages: 3,
      start: 6,
      limit: 3,
      fetchedFrames: mixedChildren.slice(5, 8),
      currentImageNumber: null,
      currentImageArk: null,
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: null,
      waypointImageCount: null,
      env: 'production',
      transport: 'oauth',
    });
    expect(openFilm.restricted).toBe(false);
    expect(openFilm.warnings).toEqual([]);

    const readableNoFlagsFilm = assembleFilmResult({
      dgsNumber: '001122334',
      filmApid: 'TH-1-2-3-100',
      totalImages: 1,
      start: 9,
      limit: 1,
      fetchedFrames: mixedChildren.slice(8, 9),
      currentImageNumber: null,
      currentImageArk: null,
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: null,
      waypointImageCount: null,
      env: 'production',
      transport: 'oauth',
    });
    expect(readableNoFlagsFilm.restricted).toBe(false);
    expect(readableNoFlagsFilm.warnings).toEqual([]);

    const emptyUnknownFilm = assembleFilmResult({
      dgsNumber: '001122334',
      filmApid: 'TH-1-2-3-100',
      totalImages: 0,
      start: 1,
      limit: 1,
      fetchedFrames: [],
      currentImageNumber: null,
      currentImageArk: null,
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: null,
      waypointImageCount: null,
      env: 'production',
      transport: 'oauth',
    });
    expect(emptyUnknownFilm.restricted).toBeNull();
    expect(emptyUnknownFilm.warnings).toEqual([]);

    const tmpDir = makeTempDir('kinloom-fs-p24-film-restricted-');
    const mkManifestResponder = (url: string): { status: number; body: string } => {
      if (url.endsWith('/das/v2/dgs%3A001122334')) {
        return {
          status: 200,
          body: JSON.stringify({ name: '001122334', apid: 'TH-1-2-3-200', childCount: 2 }),
        };
      }
      if (url.includes('/das/v2/dgs%3A001122334/children')) {
        return {
          status: 200,
          body: JSON.stringify({
            children: [
              {
                name: '001122334_00001',
                apid: 'TH-1-2-3-201',
                order: 1,
                accessControl: { authorized: false },
              },
              {
                name: '001122334_00002',
                apid: 'TH-1-2-3-202',
                order: 2,
                restricted: false,
              },
            ],
          }),
        };
      }
      return { status: 404, body: '{}' };
    };

    const oauthJsonCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p24-film',
      },
      fetchHandler: (url) => {
        const r = mkManifestResponder(url);
        return new Response(r.body, {
          status: r.status,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const oauthJsonRes = await runFamilySearchCommand(
      ['film', '001122334', '--mode', 'oauth', '--json'],
      oauthJsonCap.ctx
    );
    expect(oauthJsonRes.exitCode).toBe(0);
    const oauthFilm = JSON.parse(oauthJsonCap.stdout.join('\n')) as {
      readonly ok: boolean;
      readonly restricted: boolean | null;
      readonly warnings: readonly string[];
      readonly frames: readonly { readonly restricted: boolean | null }[];
    };
    expect(oauthFilm.ok).toBe(true);
    expect(oauthFilm.restricted).toBe(true);
    expect(oauthFilm.frames.map((frame) => frame.restricted)).toEqual([true, false]);
    expect(oauthFilm.warnings[0]).toContain('IMAGE_RESTRICTED');

    const browserCmd = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          const r = mkManifestResponder(url);
          return {
            status: r.status,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from(r.body).toString('base64'),
          };
        },
        async close() {},
      }),
    });
    const browserTextCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
        KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
      },
    });
    const browserTextRes = await browserCmd(['film', '001122334', '--mode', 'browser'], browserTextCap.ctx);
    expect(browserTextRes.exitCode).toBe(0);
    const browserText = browserTextCap.stdout.join('\n');
    expect(browserText).toContain('Warning: DAS manifest is readable');
    expect(browserText).toContain('[restricted]');

    const catalogHelpCap = makeTestContext({});
    const catalogHelpRes = await runFamilySearchCommand(['catalog', '--help'], catalogHelpCap.ctx);
    expect(catalogHelpRes.exitCode).toBe(0);
    const catalogHelpOut = catalogHelpCap.stdout.join('\n');
    expect(catalogHelpOut).toContain('available_online');
    expect(catalogHelpOut).toContain('UNREST');
    expect(catalogHelpOut).toContain('warnings');

    const filmHelpCap = makeTestContext({});
    const filmHelpRes = await runFamilySearchCommand(['film', '--help'], filmHelpCap.ctx);
    expect(filmHelpRes.exitCode).toBe(0);
    const filmHelpOut = filmHelpCap.stdout.join('\n');
    expect(filmHelpOut).toContain('UNREST');
    expect(filmHelpOut).toContain('restricted');
    expect(filmHelpOut).toContain('warnings');

    expect(FAMILYSEARCH_GUIDE.body).toContain('UNREST');
    expect(FAMILYSEARCH_GUIDE.body).toContain('Catalog v2 does not stem singular keywords');
    expect(FAMILYSEARCH_GUIDE.body).toContain('restricted: true');
  });
});

describe('Between-Wave Pass #25: search --event-type, catalog repository availability, DAS film hints, and DGS download ark behavior', () => {
  it('validates and maps --event-type with --event-year and --birth-year cleanly across domain helpers and transports', async () => {
    expect(normalizeSearchEventType(undefined)).toBeUndefined();
    expect(normalizeSearchEventType('   ')).toBeUndefined();
    expect(normalizeSearchEventType('Marriage')).toBe('Marriage');
    expect(normalizeSearchEventType('birth')).toBe('Birth');
    expect(normalizeSearchEventType('0')).toBe('Birth');
    expect(normalizeSearchEventType('1')).toBe('Marriage');
    expect(normalizeSearchEventType('2')).toBe('Death');
    expect(normalizeSearchEventType('3')).toBe('Census');
    expect(normalizeSearchEventType('4')).toBe('Migration');
    expect(normalizeSearchEventType('5')).toBe('Military');
    expect(normalizeSearchEventType('6')).toBe('Probate');
    expect(normalizeSearchEventType('7')).toBe('Other');
    expect(normalizeSearchEventType('immigration')).toBe('Migration');
    expect(normalizeSearchEventType('obituary')).toBe('Death');
    expect(normalizeSearchEventType('baptism')).toBe('Birth');
    expect(normalizeSearchEventType('wills')).toBe('Probate');
    expect(normalizeSearchEventType('land')).toBe('Other');
    expect(() => normalizeSearchEventType('Spaceship')).toThrowError(FamilySearchError);

    const marriageQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Marriage',
      eventYear: '1842',
      limit: 5,
    });
    expect(marriageQs.get('f.recordType')).toBe('Marriage');
    expect(marriageQs.get('q.marriageLikeDate.from')).toBe('1842');
    expect(marriageQs.get('q.marriageLikeDate.to')).toBe('1842');
    expect(marriageQs.get('q.marriageLikeDate.require')).toBe('on');
    expect(marriageQs.get('q.anyDate.from')).toBeNull();
    expect(
      buildGedcomXSearchQuery({
        scope: 'records',
        given: 'Sidney',
        surname: 'Jones',
        eventType: 'Marriage',
        eventYear: '1842',
        limit: 5,
      })
    ).toBe(
      'givenName:"Sidney" surname:"Jones" recordType:"Marriage" marriageLikeDate.from:+1842 marriageLikeDate.to:+1842'
    );
    const marriageWeb = new URL(
      buildSearchWebUrl('production', {
        scope: 'records',
        given: 'Sidney',
        surname: 'Jones',
        eventType: 'Marriage',
        eventYear: '1842',
        exactYear: true,
        limit: 5,
      })
    );
    expect(marriageWeb.searchParams.get('f.recordType')).toBe('Marriage');
    expect(marriageWeb.searchParams.get('q.marriageLikeDate.from')).toBe('1842');
    expect(marriageWeb.searchParams.get('q.marriageLikeDate.exact')).toBe('on');

    const birthWithBirthYear = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Birth',
      birthYear: '1809',
      limit: 5,
    });
    expect(birthWithBirthYear.get('f.recordType')).toBe('Birth');
    expect(birthWithBirthYear.get('q.birthLikeDate.from')).toBe('1809');
    expect(birthWithBirthYear.get('q.birthLikeDate.to')).toBe('1809');

    const birthWithEventYear = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Birth',
      eventYear: '1809',
      limit: 5,
    });
    expect(birthWithEventYear.get('f.recordType')).toBe('Birth');
    expect(birthWithEventYear.get('q.birthLikeDate.from')).toBe('1809');
    expect(birthWithEventYear.get('q.birthLikeDate.require')).toBe('on');

    const birthWithBothYears = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Birth',
      birthYear: '1809',
      eventYear: '1810',
      limit: 5,
    });
    expect(birthWithBothYears.get('q.birthLikeDate.from')).toBe('1809');
    expect(birthWithBothYears.get('q.anyDate.from')).toBe('1810');

    const deathWithEventYear = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Death',
      eventYear: '1865',
      limit: 5,
    });
    expect(deathWithEventYear.get('f.recordType')).toBe('Death');
    expect(deathWithEventYear.get('q.deathLikeDate.from')).toBe('1865');
    expect(deathWithEventYear.get('q.deathLikeDate.require')).toBe('on');

    const censusWithEventYear = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Census',
      eventYear: '1860',
      limit: 5,
    });
    expect(censusWithEventYear.get('f.recordType')).toBe('Census');
    expect(censusWithEventYear.get('q.residenceLikeDate.from')).toBe('1860');
    expect(censusWithEventYear.get('q.residenceLikeDate.to')).toBe('1860');
    expect(censusWithEventYear.get('q.residenceLikeDate.require')).toBe('on');
    expect(censusWithEventYear.get('q.anyDate.from')).toBeNull();

    const probateWithEventYear = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Probate',
      eventYear: '1860',
      limit: 5,
    });
    expect(probateWithEventYear.get('f.recordType')).toBe('Probate');
    expect(probateWithEventYear.get('q.anyDate.from')).toBe('1860');
    expect(probateWithEventYear.get('q.anyDate.require')).toBe('on');

    expect(() =>
      assertValidRecordsSearchParams({
        scope: 'tree',
        given: 'Sidney',
        eventType: 'Marriage',
        limit: 5,
      })
    ).toThrowError(/only supported on '--scope records'/);

    const tmpDir = makeTempDir('kinloom-fs-p25-event-type-');
    const requestedUrls: string[] = [];
    const sampleSearchBody = JSON.stringify({
      results: 7,
      entries: [
        {
          id: 'SYNT-MAR1',
          score: 4.5,
          title: 'Entry for Sidney Jones, "Synthetic County Marriages"',
          content: {
            gedcomx: {
              persons: [
                {
                  id: 'p1',
                  principal: true,
                  names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
                  facts: [{ type: 'http://gedcomx.org/Marriage', date: { original: '1842' } }],
                },
              ],
              sourceDescriptions: [
                {
                  titles: [{ value: 'Entry for Sidney Jones, "Synthetic County Marriages"' }],
                  coverage: [{ recordType: 'http://gedcomx.org/Marriage' }],
                },
              ],
            },
          },
        },
      ],
    });

    const oauthCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-synth-p25-token',
      },
      fetchHandler: (url) => {
        requestedUrls.push(url);
        return new Response(sampleSearchBody, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const oauthRes = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--given',
        'Sidney',
        '--surname',
        'Jones',
        '--event-type',
        'Marriage',
        '--event-year',
        '1842',
        '--mode',
        'oauth',
        '--json',
      ],
      oauthCap.ctx
    );
    expect(oauthRes.exitCode).toBe(0);
    const parsedOauth = JSON.parse(oauthCap.stdout.join('\n')) as {
      readonly total: number;
      readonly hits: readonly { readonly id: string }[];
    };
    expect(parsedOauth.total).toBe(7);
    expect(parsedOauth.hits[0]?.id).toBe('SYNT-MAR1');
    const oauthParsedUrl = new URL(requestedUrls[0] ?? '');
    expect(oauthParsedUrl.searchParams.get('f.recordType')).toBe('Marriage');
    expect(oauthParsedUrl.searchParams.get('q.marriageLikeDate.from')).toBe('1842');
    expect(oauthParsedUrl.searchParams.get('q.marriageLikeDate.require')).toBe('on');

    const browserUrls: string[] = [];
    const browserCmd = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return { url: 'https://www.familysearch.org/en/', html: '<html><body>Signed in</body></html>' };
        },
        async fetchInContext(url) {
          browserUrls.push(url);
          return {
            status: 200,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from(sampleSearchBody).toString('base64'),
          };
        },
        async close() {},
      }),
    });
    const browserCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
        KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
      },
    });
    const browserRes = await browserCmd(
      [
        'search',
        '--scope',
        'records',
        '--given',
        'Sidney',
        '--surname',
        'Jones',
        '--record-type',
        'Birth',
        '--birth-year',
        '1809',
        '--mode',
        'browser',
        '--json',
      ],
      browserCap.ctx
    );
    expect(browserRes.exitCode).toBe(0);
    const parsedBrowserUrl = new URL(browserUrls[0] ?? '');
    expect(parsedBrowserUrl.searchParams.get('f.recordType')).toBe('Birth');
    expect(parsedBrowserUrl.searchParams.get('q.birthLikeDate.from')).toBe('1809');

    const treeFailCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
    });
    const treeFailRes = await runFamilySearchCommand(
      ['search', '--scope', 'tree', '--given', 'Sidney', '--event-type', 'Marriage', '--json'],
      treeFailCap.ctx
    );
    expect(treeFailRes.exitCode).toBe(2);
    expect(JSON.parse(treeFailCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const searchHelpCap = makeTestContext({});
    const searchHelpRes = await runFamilySearchCommand(['search', '--help'], searchHelpCap.ctx);
    expect(searchHelpRes.exitCode).toBe(0);
    expect(searchHelpCap.stdout.join('\n')).toContain('--event-type');
  });

  it('resolves catalog search available_online booleans from repositoryCalls Online vs physical repositories', () => {
    const searchPayload = {
      totalHits: 5,
      searchHits: [
        {
          metadataHit: {
            score: 1,
            metadata: {
              identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:2853792' },
              title: [{ value: 'Synthetic Tax List Online', lang: 'en-US' }],
              repositoryCalls: [
                { title: 'Granite Mountain Record Vault' },
                { title: 'FamilySearch Library' },
                { title: 'Online' },
              ],
            },
          },
        },
        {
          metadataHit: {
            score: 0.99,
            metadata: {
              identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:1474866' },
              title: [{ value: 'Synthetic Book Print Only', lang: 'en-US' }],
              repositoryCalls: [
                { title: 'FamilySearch Library' },
                { title: 'HSB (Headquarters Storage Building)' },
              ],
            },
          },
        },
        {
          metadataHit: {
            score: 0.98,
            metadata: {
              identifier: { value: 'koha:998901' },
              title: 'Synthetic Digital Library Entry',
              repositoryCalls: [{ title: 'Digital Library' }],
            },
          },
        },
        {
          metadataHit: {
            score: 0.97,
            metadata: {
              identifier: { value: 'koha:998902' },
              title: 'Synthetic Explicit Offline Beats Online Repo',
              availableOnline: false,
              repositoryCalls: [{ title: 'Online' }],
            },
          },
        },
        {
          metadataHit: {
            score: 0.96,
            metadata: {
              identifier: { value: 'koha:998903' },
              title: 'Synthetic Empty Repositories',
            },
          },
        },
      ],
    };

    const parsed = normalizeCatalogResponse(
      searchPayload,
      { place: 'Synthetic County, Illinois', wiki: false, limit: 10 },
      'production',
      'browser'
    );
    expect(parsed.items.map((item) => [item.id, item.available_online])).toEqual([
      ['2853792', true],
      ['1474866', false],
      ['998901', true],
      ['998902', false],
      ['998903', null],
    ]);

    const fallback = normalizeCatalogResponse(
      {
        total: 2,
        entries: [
          { id: '998911', title: 'Fallback Online', repositoryCalls: [{ title: 'Online' }] },
          {
            id: '998912',
            title: 'Fallback Library Only',
            repositoryCalls: [{ title: 'FamilySearch Library' }],
          },
        ],
      },
      { place: 'Synthetic County', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(fallback.items.map((item) => item.available_online)).toEqual([true, false]);

    const detailFromRepo = normalizeCatalogItemResponse(
      {
        source: {
          titleno: '998921',
          display_title: 'Synthetic Detail Repo Fallback',
          copy: [{ location: 'Online' }],
        },
      },
      '998921',
      'production',
      'public'
    );
    expect(detailFromRepo.available_online).toBe(true);
  });

  it('classifies non-standard DAS error payloads and emits actionable hints on film errors while documenting DGS download ark: null with zero extra requests', async () => {
    expect(classifyDasErrorPayload('CdsPrmAnyone:ThemisPrmAnyone', 'DGS film 001122334')).toBeNull();
    expect(classifyDasErrorPayload('   ', 'DGS film 001122334')).toBeNull();

    const affiliate = classifyDasErrorPayload(
      'CdsPrmAnyone:ThemisPrmAffiliate:ThemisPrmFhlc',
      'DGS film 001122334'
    );
    expect(affiliate).toMatchObject({
      errorCode: 'IMAGE_RESTRICTED',
      status: 403,
    });
    expect(affiliate?.message).toContain('affiliate library or FamilySearch Center');
    expect(affiliate?.hint).toContain('ThemisPrmAffiliate/ThemisPrmFhlc');
    expect(affiliate?.hint).toContain('--dgs 001122334');

    const affiliateOnly = classifyDasErrorPayload({ permission: 'ThemisPrmAffiliate' }, 'DGS film 001122334');
    expect(affiliateOnly?.message).toContain('FamilySearch affiliate library');
    const fhcOnly = classifyDasErrorPayload({ permissions: 'ThemisPrmFhlc' }, 'DGS film 001122334');
    expect(fhcOnly?.message).toContain('FamilySearch Center');
    const noAccess = classifyDasErrorPayload({ permission: 'ThemisPrmNoAccess' }, 'DGS film 001122334');
    expect(noAccess?.errorCode).toBe('IMAGE_RESTRICTED');

    const forbiddenBody = classifyDasErrorPayload(
      { error: 'Forbidden', message: 'Access to artifact denied', status: 403 },
      'DGS film 001122334'
    );
    expect(forbiddenBody).toMatchObject({
      errorCode: 'IMAGE_RESTRICTED',
      status: 403,
    });
    expect(forbiddenBody?.hint).toContain('available_online: true');

    const notFoundBody = classifyDasErrorPayload(
      { error: 'Not Found', message: 'No such artifact', status: 404 },
      'DGS film 001122334'
    );
    expect(notFoundBody).toMatchObject({
      errorCode: 'NOT_FOUND',
      status: 404,
    });
    expect(notFoundBody?.hint).toContain('catalog --id');

    const goneBody = classifyDasErrorPayload(
      { status: 410, message: 'Artifact retired' },
      'DGS film 001122334'
    );
    expect(goneBody).toMatchObject({
      errorCode: 'NOT_FOUND',
      status: 410,
    });

    const backendErrorBody = classifyDasErrorPayload(
      { status: 500, error: 'INTERNAL_ERROR', message: 'DAS storage backend error' },
      'DGS film 001122334'
    );
    expect(backendErrorBody).toMatchObject({
      errorCode: 'IMAGE_UNAVAILABLE',
      status: 500,
    });
    expect(backendErrorBody?.hint).toContain('001122334');

    expect(buildDasFilmErrorHint('IMAGE_RESTRICTED', 'TH-1-2-3-4')).toContain('viewer URL');
    expect(buildDasFilmErrorHint('IMAGE_UNAVAILABLE', 'TH-1-2-3-4')).toContain('catalog --id');
    expect(buildDasFilmErrorHint('NOT_FOUND', '001122334', 'exceeds total images (5)')).toContain('--start');

    expect(() => assertDasFilmNodeAccessible({}, '001122334')).toThrowError(FamilySearchError);
    expect(resolveDasNodeDownload({}, 'dgs:001122334.001122334_00001')).toMatchObject({
      status: 'unavailable',
    });
    expect(
      resolveDasNodeDownload(
        { status: 403, error: 'Forbidden', message: 'Access to artifact denied' },
        'dgs:001122334.001122334_00001'
      )
    ).toMatchObject({
      status: 'restricted',
    });
    expect(
      resolveDasNodeDownload({ status: 500, error: 'DAS_ERROR' }, 'dgs:001122334.001122334_00001')
    ).toMatchObject({
      status: 'unavailable',
    });

    const tmpDir = makeTempDir('kinloom-fs-p25-film-dgs-');
    const seenBrowserUrls: string[] = [];
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    const browserCmd = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return { url: 'https://www.familysearch.org/en/', html: '<html><body>Signed in</body></html>' };
        },
        async fetchInContext(url) {
          seenBrowserUrls.push(url);
          if (url.endsWith('/das/v2/dgs%3A001122403')) {
            return {
              status: 403,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({ error: 'Forbidden', message: 'Access to artifact denied', status: 403 })
              ).toString('base64'),
            };
          }
          if (url.endsWith('/das/v2/dgs%3A001122503')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({ permission: 'CdsPrmAnyone:ThemisPrmAffiliate:ThemisPrmFhlc' })
              ).toString('base64'),
            };
          }
          if (url.endsWith('/das/v2/dgs%3A001122500')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(JSON.stringify({})).toString('base64'),
            };
          }
          if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00005')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  name: '001122334_00005',
                  apid: 'TH-1951-99999-11111-5',
                  childCount: 0,
                  link: [
                    {
                      href: 'https://www.familysearch.org/das/v2/TH-1951-99999-11111-5/dist.jpg',
                      rel: 'stream-image-dist',
                      type: 'image/jpeg',
                    },
                  ],
                })
              ).toString('base64'),
            };
          }
          if (url.includes('/das/v2/TH-1951-99999-11111-5/dist.jpg')) {
            return {
              status: 200,
              url,
              contentType: 'image/jpeg',
              bodyBase64: jpegBytes.toString('base64'),
            };
          }
          return {
            status: 404,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from('{}').toString('base64'),
          };
        },
        async close() {},
      }),
    });

    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };

    const restrictedCap = makeTestContext({ env: browserEnv });
    const restrictedRes = await browserCmd(
      ['film', '001122403', '--mode', 'browser', '--json'],
      restrictedCap.ctx
    );
    expect(restrictedRes.exitCode).toBe(1);
    const restrictedJson = JSON.parse(restrictedCap.stdout.join('\n')) as {
      readonly ok: boolean;
      readonly error_code: string;
      readonly hint?: string;
    };
    expect(restrictedJson.ok).toBe(false);
    expect(restrictedJson.error_code).toBe('IMAGE_RESTRICTED');
    expect(restrictedJson.hint).toContain('available_online: true');

    const textErrCap = makeTestContext({ env: browserEnv });
    const textErrRes = await browserCmd(['film', '001122503', '--mode', 'browser'], textErrCap.ctx);
    expect(textErrRes.exitCode).toBe(1);
    expect(textErrCap.stderr.join('\n')).toContain('Error [IMAGE_RESTRICTED]:');
    expect(textErrCap.stderr.join('\n')).toContain('Hint:');

    const emptyCap = makeTestContext({ env: browserEnv });
    const emptyRes = await browserCmd(['film', '001122500', '--mode', 'browser', '--json'], emptyCap.ctx);
    expect(emptyRes.exitCode).toBe(1);
    const emptyJson = JSON.parse(emptyCap.stdout.join('\n')) as {
      readonly error_code: string;
      readonly hint?: string;
    };
    expect(emptyJson.error_code).toBe('IMAGE_UNAVAILABLE');
    expect(emptyJson.hint).toContain('001122500');

    seenBrowserUrls.length = 0;
    const outPath = path.join(tmpDir, 'frame-5.jpg');
    const dlCap = makeTestContext({ env: browserEnv });
    const dlRes = await browserCmd(
      ['download', 'dgs:001122334', '--image', '5', '--out', outPath, '--mode', 'browser', '--json'],
      dlCap.ctx
    );
    expect(dlRes.exitCode).toBe(0);
    expect(JSON.parse(dlCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      ark: null,
      dgs_number: '001122334',
      image_number: 5,
      viewer_url: 'https://www.familysearch.org/search/film/001122334?i=4',
    });
    expect(seenBrowserUrls).toEqual([
      'https://www.familysearch.org/das/v2/dgs%3A001122334.001122334_00005',
      'https://www.familysearch.org/das/v2/TH-1951-99999-11111-5/dist.jpg?redirect=false',
    ]);

    const dlHelpCap = makeTestContext({});
    const dlHelpRes = await runFamilySearchCommand(['download', '--help'], dlHelpCap.ctx);
    expect(dlHelpRes.exitCode).toBe(0);
    expect(dlHelpCap.stdout.join('\n')).toContain('omits a 3:1:* ARK');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--event-type');
    expect(FAMILYSEARCH_GUIDE.body).toContain('ThemisPrmAffiliate');
    expect(FAMILYSEARCH_GUIDE.body).toContain('frame metadata omits');
  });
});

describe('Between-Wave Pass #26 fixes (bare record IDs, record dgs_number/film_number, download missing extension, catalog --subject, DGS relative warning)', () => {
  it('accepts bare short record IDs in parseRecordTarget, single/batch record CLI, and OAuth/browser transports while rejecting malformed IDs', async () => {
    expect(parseRecordTarget('abcd-123')).toEqual({
      ark: 'ark:/61903/1:1:ABCD-123',
      canonicalUrl: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-123',
    });
    expect(parseRecordTarget('  6fsn-25cp  ', 'beta')).toEqual({
      ark: 'ark:/61903/1:1:6FSN-25CP',
      canonicalUrl: 'https://beta.familysearch.org/ark:/61903/1:1:6FSN-25CP',
    });
    expect(parseRecordTarget('ark:/61903/1:1:ABCD-1234').ark).toBe('ark:/61903/1:1:ABCD-1234');
    expect(parseRecordTarget('ark:/61903/1:2:MHKR-TDY').ark).toBe('ark:/61903/1:2:MHKR-TDY');
    expect(parseRecordTarget('https://www.familysearch.org/ark:/61903/1:1:ABCD-1234').ark).toBe(
      'ark:/61903/1:1:ABCD-1234'
    );

    for (const badId of ['bad-ark', 'ABCD-12', 'ABCD-12345', 'ABC-1234', 'ABCD_1234', '']) {
      let caught: unknown;
      try {
        parseRecordTarget(badId);
      } catch (err: unknown) {
        caught = err;
      }
      expect(caught, badId).toBeInstanceOf(FamilySearchError);
      expect((caught as FamilySearchError).errorCode, badId).toBe('INVALID_IDENTIFIER');
    }

    let caught31: unknown;
    try {
      parseRecordTarget('ark:/61903/3:1:33S7-9YBT-XL7');
    } catch (err: unknown) {
      caught31 = err;
    }
    expect(caught31).toBeInstanceOf(FamilySearchError);
    expect((caught31 as FamilySearchError).errorCode).toBe('INVALID_ARGUMENT');

    const tmpDir = makeTempDir('kinloom-fs-p26-bare-rec-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'syn-token-p26',
    };
    const requestedUrls: string[] = [];
    const fetchHandler = (url: string): Response => {
      requestedUrls.push(url);
      const id = url.split('/').pop() ?? 'ABCD-123';
      return new Response(
        JSON.stringify({
          description: '#sd_p_1',
          fields: [
            {
              type: 'http://familysearch.org/types/fields/DigitalFilmNbr',
              values: [{ labelId: 'FS_DIGITAL_FILM_NBR', text: '5165796' }],
            },
            {
              type: 'http://familysearch.org/types/fields/ImageNbr',
              values: [{ labelId: 'FS_IMAGE_NBR', text: '00142' }],
            },
          ],
          persons: [
            {
              id: 'p_1',
              principal: true,
              names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
              fields: [
                {
                  type: 'http://familysearch.org/types/fields/FilmNbr',
                  values: [{ labelId: 'FS_FILM_NBR', text: '803226' }],
                },
              ],
            },
          ],
          sourceDescriptions: [
            {
              id: 'sd_p_1',
              resourceType: 'http://gedcomx.org/Person',
              about: '#p_1',
              identifiers: {
                'http://gedcomx.org/Persistent': [`https://www.familysearch.org/ark:/61903/1:1:${id}`],
              },
              titles: [{ value: 'Alden Mercer, "United States, Census, 1860"' }],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
      );
    };

    const singleCap = makeTestContext({ env, fetchHandler });
    const singleRes = await runFamilySearchCommand(
      ['record', 'abcd-123', '--mode', 'oauth', '--json'],
      singleCap.ctx
    );
    expect(singleRes.exitCode, singleCap.stderr.join('\n')).toBe(0);
    expect(requestedUrls).toEqual(['https://api.familysearch.org/platform/records/personas/ABCD-123']);
    expect(JSON.parse(singleCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      ark: 'ark:/61903/1:1:ABCD-123',
      dgs_number: '005165796',
      film_number: '803226',
      digital_film_number: '005165796',
      fhl_film_number: '803226',
      image_number: '142',
    });

    const batchCap = makeTestContext({ env, fetchHandler });
    const batchRes = await runFamilySearchCommand(
      ['record', '6fsn-25cp', 'not-valid-id', '--mode', 'oauth', '--json'],
      batchCap.ctx
    );
    expect(batchRes.exitCode, batchCap.stderr.join('\n')).toBe(0);
    const batchJson = JSON.parse(batchCap.stdout.join('\n')) as {
      readonly ok: boolean;
      readonly succeeded: number;
      readonly failed: number;
      readonly results: readonly {
        readonly target: string;
        readonly ok: boolean;
        readonly error_code?: string;
      }[];
    };
    expect(batchJson.ok).toBe(true);
    expect(batchJson.succeeded).toBe(1);
    expect(batchJson.failed).toBe(1);
    expect(batchJson.results[0]?.target).toBe('ark:/61903/1:1:6FSN-25CP');
    expect(batchJson.results[1]).toMatchObject({
      target: 'not-valid-id',
      ok: false,
      error_code: 'INVALID_IDENTIFIER',
    });

    const oauthTransport = createOAuthTransport({
      env: 'production',
      accessToken: 'syn-token-p26',
      ctx: makeTestContext({ env, fetchHandler }).ctx,
    });
    const oauthRec = await oauthTransport.getRecord('abcd-123');
    expect(oauthRec.ark).toBe('ark:/61903/1:1:ABCD-123');
    expect(oauthRec.dgs_number).toBe('005165796');
    expect(oauthRec.film_number).toBe('803226');

    const browserUrls: string[] = [];
    const browserTransport = createBrowserTransport({
      env: 'production',
      cdpUrl: 'http://127.0.0.1:9222',
      ctx: makeTestContext({
        env: { ...env, KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1' },
      }).ctx,
      overrides: {
        browserFactory: async () => ({
          kind: 'cdp',
          cdpUrl: 'http://127.0.0.1:9222',
          async goto(url: string) {
            return { url, html: '<html><body>Signed in</body></html>' };
          },
          async currentState() {
            return { url: 'https://www.familysearch.org/en/', html: '<html><body>Signed in</body></html>' };
          },
          async fetchInContext(url: string) {
            browserUrls.push(url);
            const resp = fetchHandler(url);
            const body = await resp.text();
            return {
              status: 200,
              url,
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(body).toString('base64'),
            };
          },
          async close() {},
        }),
      },
    });
    const browserRec = await browserTransport.getRecord('6fsn-25cp');
    expect(browserRec.ark).toBe('ark:/61903/1:1:6FSN-25CP');
    expect(browserUrls).toEqual(['https://www.familysearch.org/platform/records/personas/6FSN-25CP']);

    const helpCap = makeTestContext({});
    expect((await runFamilySearchCommand(['record', '--help'], helpCap.ctx)).exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('Bare short record IDs');
    expect(helpCap.stdout.join('\n')).toContain('dgs_number, film_number');
  });

  it('extracts dgs_number and film_number on record from persona fields, FS_IMAGE_ID blobs, and non-collection sourceDescriptions', () => {
    const rawPersonaHeavy = {
      description: '#sd_p_2',
      persons: [
        {
          id: 'p_other',
          principal: false,
          names: [{ nameForms: [{ fullText: 'Other Household Member' }] }],
          fields: [
            {
              type: 'http://familysearch.org/types/fields/FilmNbr',
              values: [{ labelId: 'FS_FILM_NBR', text: '999999' }],
            },
          ],
        },
        {
          id: 'p_principal',
          principal: true,
          names: [{ nameForms: [{ fullText: 'Alden Mercer' }] }],
          fields: [
            {
              type: 'http://familysearch.org/types/fields/FilmNbr',
              values: [{ labelId: 'FS_FILM_NBR', text: '803226' }],
            },
            {
              type: 'http://familysearch.org/types/fields/FsUnsupported',
              values: [
                {
                  labelId: 'FS_UNSUPPORTED',
                  text: '{"FS_IMAGE_ID":"005165796_00142","FS_FOLDER_IMAGE_SEQ":"142"}',
                },
              ],
            },
          ],
        },
      ],
      sourceDescriptions: [
        {
          id: 'sd_p_2',
          resourceType: 'http://gedcomx.org/Person',
          about: '#p_principal',
          titles: [{ value: 'Alden Mercer, "United States, Census, 1860"' }],
        },
      ],
    };

    const rec = normalizeRecordResponse(
      rawPersonaHeavy,
      'ark:/61903/1:1:ABCD-123',
      'https://www.familysearch.org/ark:/61903/1:1:ABCD-123',
      'browser',
      2026
    );
    expect(rec.dgs_number).toBe('005165796');
    expect(rec.digital_film_number).toBe('005165796');
    expect(rec.film_number).toBe('803226');
    expect(rec.fhl_film_number).toBe('803226');
    expect(rec.image_number).toBe('142');

    const fromPersonSourceDescAndFields = extractRecordFilmMetadata({
      sourceDescs: [
        {
          id: 'sd_col_1',
          resourceType: 'http://gedcomx.org/Collection',
          fields: [
            {
              type: 'http://familysearch.org/types/fields/FilmNbr',
              values: [{ labelId: 'FS_FILM_NBR', text: '000000' }],
            },
          ],
        },
        {
          id: 'sd_p_1',
          resourceType: 'http://gedcomx.org/Person',
          fields: [
            {
              type: 'http://familysearch.org/types/fields/DigitalFolderNumber',
              values: [{ labelId: 'FS_DIGITAL_FOLDER_NUMBER', text: '4263705' }],
            },
          ],
        },
      ],
      personFields: [{ 'GS Film Number': '000545766', FS_FOLDER_IMAGE_SEQ: '00631' }],
    });
    expect(fromPersonSourceDescAndFields).toEqual({
      fhl_film_number: '000545766',
      digital_film_number: '004263705',
      image_number: '631',
    });
  });

  it('flags missing file extensions on download --out without altering the written path and emits an actionable warning', async () => {
    expect(checkDownloadExtensionMismatch('image/jpeg', '/var/scans/census-page')).toEqual({
      extension_mismatch: true,
      suggested_extension: '.jpg',
    });
    expect(checkDownloadExtensionMismatch('image/png', '/var/scans/portrait.')).toEqual({
      extension_mismatch: true,
      suggested_extension: '.png',
    });
    expect(checkDownloadExtensionMismatch('image/tiff', '/var/scans/deed')).toEqual({
      extension_mismatch: true,
      suggested_extension: '.tif',
    });
    expect(checkDownloadExtensionMismatch('image/webp', '/var/scans/photo')).toEqual({
      extension_mismatch: true,
      suggested_extension: '.webp',
    });
    expect(checkDownloadExtensionMismatch('application/octet-stream', '/var/scans/rawblob')).toEqual({
      extension_mismatch: false,
      suggested_extension: null,
    });

    const tmpDir = makeTempDir('kinloom-fs-p26-dl-noext-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'syn-token-dl-p26',
    };
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const fetchHandler = (url: string): Response => {
      if (url.includes('/platform/memories/memories/777888')) {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              {
                id: '777888',
                about: 'https://www.familysearch.org/photos/artifacts/777888',
                mediaType: 'image/jpeg',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      return new Response(fakeJpeg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    };

    const noExtOut = path.join(tmpDir, 'census-page-noext');
    const jsonCap = makeTestContext({ env, fetchHandler });
    const jsonRes = await runFamilySearchCommand(
      ['download', '777888', '--out', noExtOut, '--mode', 'oauth', '--json'],
      jsonCap.ctx
    );
    expect(jsonRes.exitCode, jsonCap.stderr.join('\n')).toBe(0);
    expect(fs.readFileSync(noExtOut)).toEqual(fakeJpeg);
    const jsonOut = JSON.parse(jsonCap.stdout.join('\n')) as {
      readonly ok: boolean;
      readonly output_path: string;
      readonly content_type: string;
      readonly extension_mismatch: boolean;
      readonly suggested_extension: string | null;
      readonly warning?: string;
    };
    expect(jsonOut).toMatchObject({
      ok: true,
      output_path: noExtOut,
      content_type: 'image/jpeg',
      extension_mismatch: true,
      suggested_extension: '.jpg',
    });
    expect(jsonOut.warning).toContain('has no file extension');
    expect(jsonOut.warning).toContain('.jpg');

    const noExtPlainOut = path.join(tmpDir, 'census-page-plain');
    const plainCap = makeTestContext({ env, fetchHandler });
    const plainRes = await runFamilySearchCommand(
      ['download', '777888', '--out', noExtPlainOut, '--mode', 'oauth'],
      plainCap.ctx
    );
    expect(plainRes.exitCode, plainCap.stderr.join('\n')).toBe(0);
    expect(fs.readFileSync(noExtPlainOut)).toEqual(fakeJpeg);
    expect(plainCap.stdout.join('\n')).toContain('Warning: output path');
    expect(plainCap.stdout.join('\n')).toContain('suggested extension: .jpg');
  });

  it('wires catalog --subject to Catalog v2 +subject:"..." and supports combining --subject with --place and --keyword', async () => {
    expect(
      buildCatalogSearchQuery({
        place: 'Sangamon, Illinois',
        subject: 'Land and property',
        wiki: false,
        limit: 10,
      })
    ).toBe('+place:"Sangamon, Illinois" +subject:"Land and property"');

    expect(
      buildCatalogSearchQuery({
        place: 'Sangamon, Illinois',
        subject: 'Land and property',
        query: 'deeds',
        wiki: false,
        limit: 10,
      })
    ).toBe('+place:"Sangamon, Illinois" +subject:"Land and property" +keywords:"deeds"');

    const webUrl = new URL(
      buildCatalogWebUrl('production', {
        place: 'Sangamon, Illinois',
        subject: 'Land and property',
        wiki: false,
        limit: 10,
      })
    );
    expect(webUrl.searchParams.get('place')).toBe('Sangamon, Illinois');
    expect(webUrl.searchParams.get('subject')).toBe('Land and property');

    const wikiUrl = new URL(
      buildCatalogRequestUrl(
        {
          place: 'Sangamon, Illinois',
          subject: 'Probate records',
          wiki: true,
          limit: 5,
        },
        'production'
      )
    );
    expect(wikiUrl.searchParams.get('srsearch')).toBe('Probate records Sangamon, Illinois');

    const wikiWebUrl = new URL(
      buildCatalogWebUrl('production', {
        place: 'Sangamon, Illinois',
        subject: 'Probate records',
        wiki: true,
        limit: 5,
      })
    );
    expect(wikiWebUrl.searchParams.get('search')).toBe('Probate records Sangamon, Illinois');

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p26-catalog-subject-'),
    };
    const capturedUrls: string[] = [];
    const fetchHandler = (url: string): Response => {
      capturedUrls.push(url);
      return new Response(JSON.stringify(CATALOG_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const combinedCap = makeTestContext({ env, fetchHandler });
    const combinedRes = await runFamilySearchCommand(
      [
        'catalog',
        '--place',
        'Sangamon, Illinois',
        '--subject',
        'Land and property',
        '--keyword',
        'deeds',
        '--json',
      ],
      combinedCap.ctx
    );
    expect(combinedRes.exitCode, combinedCap.stderr.join('\n')).toBe(0);
    expect(new URL(capturedUrls[0] ?? 'https://example.invalid').searchParams.get('query')).toBe(
      '+place:"Sangamon, Illinois" +subject:"Land and property" +keywords:"deeds"'
    );
    expect(JSON.parse(combinedCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'catalog',
      query_summary: 'deeds | Land and property | Sangamon, Illinois',
    });

    const subjectOnlyCap = makeTestContext({ env, fetchHandler });
    const subjectOnlyRes = await runFamilySearchCommand(
      ['catalog', '--subject', 'Probate records', '--json'],
      subjectOnlyCap.ctx
    );
    expect(subjectOnlyRes.exitCode, subjectOnlyCap.stderr.join('\n')).toBe(0);
    expect(new URL(capturedUrls[1] ?? 'https://example.invalid').searchParams.get('query')).toBe(
      '+subject:"Probate records"'
    );
  });

  it('emits an --exact-relatives warning when search --scope records combines --dgs or --film-number with relative filters without --exact-relatives', () => {
    const emptyRecordsPayload = { results: 0, entries: [] };

    const dgsWithFather = normalizeSearchResponse(
      emptyRecordsPayload,
      {
        scope: 'records',
        dgs: '005165796',
        fatherGiven: 'Thomas',
        limit: 10,
      },
      'production',
      'browser'
    );
    expect(dgsWithFather.warnings).toHaveLength(1);
    expect(dgsWithFather.warnings[0]).toContain('--exact-relatives');
    expect(dgsWithFather.warnings[0]).toContain('ranks rather than hard-filters');

    const filmWithSpouse = normalizeSearchResponse(
      emptyRecordsPayload,
      {
        scope: 'records',
        filmNumber: '803226',
        spouseSurname: 'Mercer',
        limit: 10,
      },
      'production',
      'browser'
    );
    expect(filmWithSpouse.warnings).toHaveLength(1);
    expect(filmWithSpouse.warnings[0]).toContain('--exact-relatives');

    const dgsWithExactRelatives = normalizeSearchResponse(
      emptyRecordsPayload,
      {
        scope: 'records',
        dgs: '005165796',
        motherGiven: 'Sarah',
        exactRelatives: true,
        limit: 10,
      },
      'production',
      'browser'
    );
    expect(dgsWithExactRelatives.warnings).toEqual([]);

    const dgsWithExact = normalizeSearchResponse(
      emptyRecordsPayload,
      {
        scope: 'records',
        dgs: '005165796',
        spouseGiven: 'Clara',
        exact: true,
        limit: 10,
      },
      'production',
      'browser'
    );
    expect(dgsWithExact.warnings).toEqual([]);

    const dgsWithoutRelatives = normalizeSearchResponse(
      emptyRecordsPayload,
      {
        scope: 'records',
        dgs: '005165796',
        surname: 'Mercer',
        limit: 10,
      },
      'production',
      'browser'
    );
    expect(dgsWithoutRelatives.warnings).toEqual([]);

    const relativesWithoutFilm = normalizeSearchResponse(
      emptyRecordsPayload,
      {
        scope: 'records',
        fatherSurname: 'Mercer',
        limit: 10,
      },
      'production',
      'browser'
    );
    expect(relativesWithoutFilm.warnings).toEqual([]);

    const treeScopeWithRelatives = normalizeSearchResponse(
      emptyRecordsPayload,
      {
        scope: 'tree',
        filmNumber: '803226',
        fatherGiven: 'Thomas',
        limit: 10,
      },
      'production',
      'browser'
    );
    expect(treeScopeWithRelatives.warnings).toEqual([]);
  });
});

describe('Between-Wave Pass #27 fixes (Census q.residenceLikeDate, catalog --title, leading article warning)', () => {
  it('scopes --event-type Census + --event-year to q.residenceLikeDate across API, GEDCOM X, web URL, and CLI dispatch', async () => {
    const censusQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Census',
      eventYear: '1860',
      exactYear: true,
      limit: 10,
    });
    expect(censusQs.get('f.recordType')).toBe('Census');
    expect(censusQs.get('q.residenceLikeDate.from')).toBe('1860');
    expect(censusQs.get('q.residenceLikeDate.to')).toBe('1860');
    expect(censusQs.get('q.residenceLikeDate.exact')).toBe('on');
    expect(censusQs.get('q.residenceLikeDate.require')).toBe('on');
    expect(censusQs.get('q.anyDate.from')).toBeNull();

    expect(
      buildGedcomXSearchQuery({
        scope: 'records',
        given: 'Sidney',
        surname: 'Jones',
        eventType: 'Census',
        eventYear: '1860',
        limit: 10,
      })
    ).toBe(
      'givenName:"Sidney" surname:"Jones" recordType:"Census" residenceLikeDate.from:+1860 residenceLikeDate.to:+1860'
    );

    const censusWeb = new URL(
      buildSearchWebUrl('production', {
        scope: 'records',
        given: 'Sidney',
        surname: 'Jones',
        eventType: 'Census',
        eventYear: '1860',
        exactYear: true,
        limit: 10,
      })
    );
    expect(censusWeb.searchParams.get('f.recordType')).toBe('Census');
    expect(censusWeb.searchParams.get('q.residenceLikeDate.from')).toBe('1860');
    expect(censusWeb.searchParams.get('q.residenceLikeDate.to')).toBe('1860');
    expect(censusWeb.searchParams.get('q.residenceLikeDate.exact')).toBe('on');
    expect(censusWeb.searchParams.get('q.anyDate.from')).toBeNull();

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p27-census-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p27-census-test',
    };
    const capturedUrls: string[] = [];
    const fetchHandler = (url: string): Response => {
      capturedUrls.push(url);
      return new Response(JSON.stringify({ results: 0, entries: [] }), {
        status: 200,
        headers: { 'content-type': 'application/x-gedcomx-atom+json' },
      });
    };

    const searchCap = makeTestContext({ env, fetchHandler });
    const searchRes = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--given',
        'Sidney',
        '--surname',
        'Jones',
        '--event-type',
        'Census',
        '--event-year',
        '1860',
        '--exact-year',
        '--json',
      ],
      searchCap.ctx
    );
    expect(searchRes.exitCode, searchCap.stderr.join('\n')).toBe(0);
    const requestedUrl = new URL(capturedUrls[0] ?? 'https://example.invalid');
    expect(requestedUrl.searchParams.get('f.recordType')).toBe('Census');
    expect(requestedUrl.searchParams.get('q.residenceLikeDate.from')).toBe('1860');
    expect(requestedUrl.searchParams.get('q.residenceLikeDate.to')).toBe('1860');
    expect(requestedUrl.searchParams.get('q.residenceLikeDate.exact')).toBe('on');
    expect(requestedUrl.searchParams.get('q.anyDate.from')).toBeNull();

    const helpCap = makeTestContext({ env });
    const helpRes = await runFamilySearchCommand(['search', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('q.residenceLikeDate');
    expect(FAMILYSEARCH_GUIDE.body).toContain('q.residenceLikeDate');
  });

  it('wires catalog --title to Catalog v2 +title:"..." and documents it in help and guide', async () => {
    expect(
      buildCatalogSearchQuery({
        place: 'Sangamon, Illinois',
        title: 'History',
        wiki: false,
        limit: 10,
      })
    ).toBe('+place:"Sangamon, Illinois" +title:"History"');

    expect(
      buildCatalogSearchQuery({
        place: 'Sangamon, Illinois',
        title: 'The History',
        subject: 'Cemeteries',
        query: 'index',
        wiki: false,
        limit: 10,
      })
    ).toBe('+place:"Sangamon, Illinois" +title:"The History" +subject:"Cemeteries" +keywords:"index"');

    const webUrl = new URL(
      buildCatalogWebUrl('production', {
        place: 'Sangamon, Illinois',
        title: 'History',
        wiki: false,
        limit: 10,
      })
    );
    expect(webUrl.searchParams.get('place')).toBe('Sangamon, Illinois');
    expect(webUrl.searchParams.get('title')).toBe('History');

    const wikiUrl = new URL(
      buildCatalogRequestUrl(
        {
          place: 'Sangamon, Illinois',
          title: 'History',
          wiki: true,
          limit: 5,
        },
        'production'
      )
    );
    expect(wikiUrl.searchParams.get('srsearch')).toBe('History Sangamon, Illinois');

    const wikiWebUrl = new URL(
      buildCatalogWebUrl('production', {
        place: 'Sangamon, Illinois',
        title: 'History',
        wiki: true,
        limit: 5,
      })
    );
    expect(wikiWebUrl.searchParams.get('search')).toBe('History Sangamon, Illinois');

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p27-catalog-title-'),
    };
    const capturedUrls: string[] = [];
    const fetchHandler = (url: string): Response => {
      capturedUrls.push(url);
      return new Response(JSON.stringify(CATALOG_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const titleCap = makeTestContext({ env, fetchHandler });
    const titleRes = await runFamilySearchCommand(
      ['catalog', '--place', 'Sangamon, Illinois', '--title', 'History', '--json'],
      titleCap.ctx
    );
    expect(titleRes.exitCode, titleCap.stderr.join('\n')).toBe(0);
    expect(new URL(capturedUrls[0] ?? 'https://example.invalid').searchParams.get('query')).toBe(
      '+place:"Sangamon, Illinois" +title:"History"'
    );
    expect(JSON.parse(titleCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'catalog',
      query_summary: 'History | Sangamon, Illinois',
    });

    const titleOnlyCap = makeTestContext({ env, fetchHandler });
    const titleOnlyRes = await runFamilySearchCommand(
      ['catalog', '--title', 'History of Sangamon County', '--json'],
      titleOnlyCap.ctx
    );
    expect(titleOnlyRes.exitCode, titleOnlyCap.stderr.join('\n')).toBe(0);
    expect(new URL(capturedUrls[1] ?? 'https://example.invalid').searchParams.get('query')).toBe(
      '+title:"History of Sangamon County"'
    );

    const helpCap = makeTestContext({ env });
    const helpRes = await runFamilySearchCommand(['catalog', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('--title');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--title');

    const emptyCap = makeTestContext({ env });
    const emptyRes = await runFamilySearchCommand(['catalog', '--json'], emptyCap.ctx);
    expect(emptyRes.exitCode).toBe(2);
    expect(emptyCap.stdout.join('\n')).toContain('--title');
  });

  it('emits a leading English article retry hint in warnings[] when 0-hit catalog --query starts with The, A, or An', () => {
    expect(stripLeadingCatalogArticle('The Banner')).toBe('Banner');
    expect(stripLeadingCatalogArticle('A History of Sangamon County')).toBe('History of Sangamon County');
    expect(stripLeadingCatalogArticle('An Index of Cemeteries')).toBe('Index of Cemeteries');
    expect(stripLeadingCatalogArticle('the chronicle')).toBe('chronicle');
    expect(stripLeadingCatalogArticle('The')).toBeNull();
    expect(stripLeadingCatalogArticle('History')).toBeNull();
    expect(stripLeadingCatalogArticle(undefined)).toBeNull();
    expect(stripLeadingCatalogArticle('   ')).toBeNull();

    const zeroHitThe = normalizeCatalogResponse(
      { totalHits: 0, searchHits: [] },
      { place: 'Sangamon, Illinois', query: 'The Banner', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(zeroHitThe.warnings).toEqual([
      'Catalog v2 tokenizes leading English articles in --query as required keywords; retry with --query "Banner" or --title "The Banner".',
    ]);

    const zeroHitBoth = normalizeCatalogResponse(
      { totalHits: 0, searchHits: [] },
      { place: 'Sangamon, Illinois', query: 'A Will', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(zeroHitBoth.warnings).toHaveLength(2);
    expect(zeroHitBoth.warnings[0]).toContain('--query "Will"');
    expect(zeroHitBoth.warnings[0]).toContain('--title "A Will"');
    expect(zeroHitBoth.warnings[1]).toContain('--keyword "wills"');

    const nonZeroHitThe = normalizeCatalogResponse(
      CATALOG_FIXTURE,
      { place: 'Sangamon, Illinois', query: 'The Banner', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(nonZeroHitThe.warnings).toEqual([]);

    const wikiZeroHit = normalizeCatalogResponse(
      { query: { searchinfo: { totalhits: 0 }, search: [] } },
      { query: 'The Banner', wiki: true, limit: 10 },
      'production',
      'public'
    );
    expect(wikiZeroHit.warnings).toEqual([]);
  });

  it('reports explicit restricted: false only on explicit unrestricted DAS permission metadata while keeping templates-only manifests null and restricted frames flagged', async () => {
    const templatesOnlyNode = parseDasFilmNodeResponse(
      {
        name: '001122555',
        apid: 'TH-1951-25166-11905-68',
        childCount: 829,
        streamCount: 5,
        templates: [
          {
            name: 'das-image',
            template: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/{id}/{image}',
          },
        ],
      },
      '001122555'
    );
    expect(templatesOnlyNode).toEqual({
      dgs_number: '001122555',
      film_apid: 'TH-1951-25166-11905-68',
      total_images: 829,
      restricted: null,
    });

    const streamLinkOnlyNode = parseDasFilmNodeResponse(
      {
        name: '001122556',
        apid: 'TH-1951-25166-11905-69',
        childCount: 12,
        link: [
          {
            href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1951-25166-11905-69/001122556_thumbs_128.zip',
            rel: 'stream-zip-001122556_thumbs_128',
            type: 'application/octet-stream',
          },
        ],
      },
      '001122556'
    );
    expect(streamLinkOnlyNode.restricted).toBeNull();

    const openPermissionNode = parseDasFilmNodeResponse(
      {
        name: '001122557',
        apid: 'TH-1951-25166-11905-70',
        childCount: 4,
        permission: 'CdsPrmAnyone:ThemisPrmAnyone',
      },
      '001122557'
    );
    expect(openPermissionNode.restricted).toBe(false);

    const restrictedPermissionNode = parseDasFilmNodeResponse(
      {
        name: '001122558',
        apid: 'TH-1951-25166-11905-71',
        childCount: 4,
        permission: 'CdsPrmAnyone:ThemisPrmAffiliate:ThemisPrmFhlc',
      },
      '001122558'
    );
    expect(restrictedPermissionNode.restricted).toBe(true);

    const inheritedOpenFrames = parseDasFilmChildrenResponse(
      {
        children: [
          { name: '001122557_00001', apid: 'TH-1-2-3-501', order: 1 },
          { name: '001122557_00002', apid: 'TH-1-2-3-502', order: 2 },
        ],
      },
      '001122557',
      'production',
      { parentRestricted: openPermissionNode.restricted }
    );
    expect(inheritedOpenFrames.map((frame) => frame.restricted)).toEqual([false, false]);

    const mixedUnderOpenParent = parseDasFilmChildrenResponse(
      {
        children: [
          { name: '001122555_00001', apid: 'TH-1-2-3-501', order: 1 },
          { name: '001122555_00002', apid: 'TH-1-2-3-502', order: 2, permission: 'ThemisPrmAffiliate' },
          { name: '001122555_00003', apid: 'TH-1-2-3-503', order: 3, authorized: false },
        ],
      },
      '001122555',
      'production',
      { parentRestricted: false }
    );
    expect(mixedUnderOpenParent.map((frame) => frame.restricted)).toEqual([false, true, true]);

    const mixedAssembled = assembleFilmResult({
      dgsNumber: '001122555',
      filmApid: 'TH-1951-25166-11905-68',
      totalImages: 3,
      start: 1,
      limit: 3,
      fetchedFrames: mixedUnderOpenParent,
      filmRestricted: false,
      currentImageNumber: null,
      currentImageArk: null,
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: null,
      waypointImageCount: null,
      env: 'production',
      transport: 'oauth',
    });
    expect(mixedAssembled.restricted).toBe(true);
    expect(mixedAssembled.warnings).toHaveLength(1);

    const openEmptyFallback = assembleFilmResult({
      dgsNumber: '001122555',
      filmApid: 'TH-1951-25166-11905-68',
      totalImages: 1,
      start: 1,
      limit: 1,
      fetchedFrames: [
        {
          image_number: 1,
          name: '001122555_00001',
          apid: 'TH-1-2-3-501',
          locator: 'dgs:001122555.001122555_00001',
          ark: null,
          viewer_url: 'https://www.familysearch.org/search/film/001122555?i=0',
          restricted: null,
        },
      ],
      filmRestricted: false,
      currentImageNumber: null,
      currentImageArk: null,
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: null,
      waypointImageCount: null,
      env: 'production',
      transport: 'oauth',
    });
    expect(openEmptyFallback.restricted).toBe(false);

    const tmpDir = makeTempDir('kinloom-fs-p28-open-film-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p28-open-film-token',
    };
    const fetchHandler = async (url: string): Promise<Response> => {
      if (url.endsWith('/das/v2/dgs%3A001122555')) {
        return new Response(
          JSON.stringify({
            name: '001122555',
            apid: 'TH-1951-25166-11905-68',
            childCount: 2,
            streamCount: 5,
            templates: [
              {
                name: 'das-image',
                template:
                  'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/{id}/{image}',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/das/v2/dgs%3A001122555/children')) {
        return new Response(
          JSON.stringify({
            position: '2',
            children: [
              {
                apid: 'TH-1-2-3-501',
                locator: 'dgs:001122555.001122555_00001',
                name: '001122555_00001',
                order: 1,
              },
              {
                apid: 'TH-1-2-3-502',
                locator: 'dgs:001122555.001122555_00002',
                name: '001122555_00002',
                order: 2,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const oauthCap = makeTestContext({ env, fetchHandler });
    const oauthRes = await runFamilySearchCommand(
      ['film', '001122555', '--limit', '2', '--mode', 'oauth', '--json'],
      oauthCap.ctx
    );
    expect(oauthRes.exitCode, oauthCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(oauthCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      dgs_number: '001122555',
      restricted: false,
      warnings: [],
      frames: [
        { image_number: 1, restricted: null },
        { image_number: 2, restricted: null },
      ],
    });
  });

  it('scopes --event-place and --exact-place to event-specific place fields with .require=on when paired with --event-type on records search', async () => {
    const marriageQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Marriage',
      eventYear: '1842',
      eventPlace: 'Illinois',
      limit: 5,
    });
    expect(marriageQs.get('f.recordType')).toBe('Marriage');
    expect(marriageQs.get('q.marriageLikePlace')).toBe('Illinois');
    expect(marriageQs.get('q.marriageLikePlace.require')).toBe('on');
    expect(marriageQs.get('q.marriageLikePlace.exact')).toBeNull();
    expect(marriageQs.get('q.anyPlace')).toBeNull();

    const marriageExactQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Marriage',
      eventYear: '1842',
      eventPlace: 'Illinois',
      exactPlace: true,
      limit: 5,
    });
    expect(marriageExactQs.get('q.marriageLikePlace')).toBe('Illinois');
    expect(marriageExactQs.get('q.marriageLikePlace.require')).toBe('on');
    expect(marriageExactQs.get('q.marriageLikePlace.exact')).toBe('on');
    expect(marriageExactQs.get('m.queryRequireDefault')).toBe('on');
    expect(marriageExactQs.get('q.anyPlace')).toBeNull();

    expect(
      buildGedcomXSearchQuery({
        scope: 'records',
        given: 'Sidney',
        surname: 'Jones',
        eventType: 'Marriage',
        eventYear: '1842',
        eventPlace: 'Illinois',
        exactPlace: true,
        limit: 5,
      })
    ).toBe(
      'givenName:"Sidney" surname:"Jones" marriageLikePlace:"Illinois" recordType:"Marriage" marriageLikeDate.from:+1842 marriageLikeDate.to:+1842 placeExact:on'
    );

    const marriageWeb = new URL(
      buildSearchWebUrl('production', {
        scope: 'records',
        given: 'Sidney',
        surname: 'Jones',
        eventType: 'Marriage',
        eventYear: '1842',
        eventPlace: 'Illinois',
        exactPlace: true,
        limit: 5,
      })
    );
    expect(marriageWeb.searchParams.get('q.marriageLikePlace')).toBe('Illinois');
    expect(marriageWeb.searchParams.get('q.marriageLikePlace.require')).toBe('on');
    expect(marriageWeb.searchParams.get('q.marriageLikePlace.exact')).toBe('on');
    expect(marriageWeb.searchParams.get('q.anyPlace')).toBeNull();

    const censusQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Census',
      eventYear: '1860',
      eventPlace: 'Springfield, Illinois',
      limit: 5,
    });
    expect(censusQs.get('q.residenceLikePlace')).toBe('Springfield, Illinois');
    expect(censusQs.get('q.residenceLikePlace.require')).toBe('on');
    expect(censusQs.get('q.anyPlace')).toBeNull();

    const censusBothPlaces = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Census',
      residencePlace: 'Sangamon, Illinois',
      eventPlace: 'Kentucky',
      limit: 5,
    });
    expect(censusBothPlaces.get('q.residenceLikePlace')).toBe('Sangamon, Illinois');
    expect(censusBothPlaces.get('q.anyPlace')).toBe('Kentucky');
    expect(censusBothPlaces.get('q.anyPlace.require')).toBe('on');

    const birthQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Birth',
      eventPlace: 'Kentucky',
      limit: 5,
    });
    expect(birthQs.get('q.birthLikePlace')).toBe('Kentucky');
    expect(birthQs.get('q.birthLikePlace.require')).toBe('on');
    expect(birthQs.get('q.anyPlace')).toBeNull();

    const birthBothPlaces = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Birth',
      birthPlace: 'Hardin, Kentucky',
      eventPlace: 'Illinois',
      limit: 5,
    });
    expect(birthBothPlaces.get('q.birthLikePlace')).toBe('Hardin, Kentucky');
    expect(birthBothPlaces.get('q.anyPlace')).toBe('Illinois');

    const deathQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Death',
      eventPlace: 'District of Columbia',
      exactPlace: true,
      limit: 5,
    });
    expect(deathQs.get('q.deathLikePlace')).toBe('District of Columbia');
    expect(deathQs.get('q.deathLikePlace.require')).toBe('on');
    expect(deathQs.get('q.deathLikePlace.exact')).toBe('on');

    const deathBothPlaces = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Death',
      deathPlace: 'Springfield, Illinois',
      eventPlace: 'Illinois',
      limit: 5,
    });
    expect(deathBothPlaces.get('q.deathLikePlace')).toBe('Springfield, Illinois');
    expect(deathBothPlaces.get('q.anyPlace')).toBe('Illinois');

    const treeQs = buildSearchQueryParams({
      scope: 'tree',
      given: 'Sidney',
      surname: 'Jones',
      eventPlace: 'Illinois',
      limit: 5,
    });
    expect(treeQs.get('q.anyPlace')).toBe('Illinois');
    expect(treeQs.get('q.anyPlace.require')).toBeNull();

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p28-event-place-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p28-event-place-token',
    };
    const seenUrls: string[] = [];
    const fetchHandler = async (url: string): Promise<Response> => {
      seenUrls.push(url);
      return new Response(JSON.stringify({ results: 0, entries: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const cliCap = makeTestContext({ env, fetchHandler });
    const cliRes = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--given',
        'Sidney',
        '--surname',
        'Jones',
        '--event-type',
        'Marriage',
        '--event-year',
        '1842',
        '--event-place',
        'Illinois',
        '--exact-place',
        '--mode',
        'oauth',
        '--json',
      ],
      cliCap.ctx
    );
    expect(cliRes.exitCode, cliCap.stderr.join('\n')).toBe(0);
    const parsedReq = new URL(seenUrls[0] ?? 'https://example.invalid');
    expect(parsedReq.searchParams.get('q.marriageLikePlace')).toBe('Illinois');
    expect(parsedReq.searchParams.get('q.marriageLikePlace.require')).toBe('on');
    expect(parsedReq.searchParams.get('q.marriageLikePlace.exact')).toBe('on');
    expect(parsedReq.searchParams.get('q.anyPlace')).toBeNull();

    const helpCap = makeTestContext({ env });
    const helpRes = await runFamilySearchCommand(['search', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('q.marriageLikePlace');
    expect(FAMILYSEARCH_GUIDE.body).toContain('q.marriageLikePlace');
  });
});

describe('Between-Wave Pass #29: catalog --offset, search returned & date .require=on, catalog --id online_urls/available_online, and film restricted tightening', () => {
  it('supports --offset pagination on catalog and --wiki across URL builders, normalization, CLI transports, and help/guide', async () => {
    const catPage1Url = new URL(
      buildCatalogRequestUrl(
        { place: 'Synthetic County, Illinois', wiki: false, offset: 0, limit: 5 },
        'production'
      )
    );
    expect(catPage1Url.searchParams.get('count')).toBe('5');
    expect(catPage1Url.searchParams.get('offset')).toBeNull();

    const catPage2Url = new URL(
      buildCatalogRequestUrl(
        {
          place: 'Synthetic County, Illinois',
          subject: 'Land and property',
          wiki: false,
          offset: 25,
          limit: 10,
        },
        'production'
      )
    );
    expect(catPage2Url.searchParams.get('count')).toBe('10');
    expect(catPage2Url.searchParams.get('offset')).toBe('25');

    const catWebUrl = new URL(
      buildCatalogWebUrl('production', {
        place: 'Synthetic County, Illinois',
        wiki: false,
        offset: 25,
        limit: 10,
      })
    );
    expect(catWebUrl.searchParams.get('offset')).toBe('25');

    const wikiPage1Url = new URL(
      buildCatalogRequestUrl({ query: 'Illinois', wiki: true, offset: 0, limit: 5 }, 'production')
    );
    expect(wikiPage1Url.searchParams.get('sroffset')).toBeNull();

    const wikiPage2Url = new URL(
      buildCatalogRequestUrl({ query: 'Illinois', wiki: true, offset: 15, limit: 5 }, 'production')
    );
    expect(wikiPage2Url.searchParams.get('sroffset')).toBe('15');
    expect(wikiPage2Url.searchParams.get('srlimit')).toBe('5');

    const normalizedCat = normalizeCatalogResponse(
      {
        totalHits: 45,
        searchHits: [
          {
            metadataHit: {
              score: 100,
              metadata: {
                identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:991026' },
                title: [{ value: 'Synthetic County Deeds, Vol. 26' }],
                repositoryCalls: [{ title: 'Online' }],
              },
            },
          },
        ],
      },
      { place: 'Synthetic County, Illinois', wiki: false, offset: 25, limit: 5 },
      'production',
      'public'
    );
    expect(normalizedCat.total).toBe(45);
    expect(normalizedCat.offset).toBe(25);
    expect(normalizedCat.returned).toBe(1);

    const normalizedFallback = normalizeCatalogResponse(
      {
        total: 30,
        entries: [{ id: 'koha:991011', title: 'Synthetic Fallback Entry' }],
      },
      { place: 'Synthetic County, Illinois', wiki: false, offset: 10, limit: 5 },
      'production',
      'public'
    );
    expect(normalizedFallback.offset).toBe(10);
    expect(normalizedFallback.returned).toBe(1);

    const normalizedWiki = normalizeCatalogResponse(
      {
        query: {
          searchinfo: { totalhits: 18 },
          search: [{ pageid: 4001, title: 'Synthetic County Genealogy', snippet: 'Records guide' }],
        },
      },
      { query: 'Synthetic County', wiki: true, offset: 5, limit: 5 },
      'production',
      'public'
    );
    expect(normalizedWiki.offset).toBe(5);
    expect(normalizedWiki.returned).toBe(1);

    const seenUrls: string[] = [];
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p29-cat-offset-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p29-cat-offset-token',
    };
    const fetchHandler = async (url: string): Promise<Response> => {
      seenUrls.push(url);
      return new Response(
        JSON.stringify({
          totalHits: 45,
          searchHits: [
            {
              metadataHit: {
                score: 101,
                metadata: {
                  identifier: {
                    value: 'https://www.familysearch.org/service/search/catalog/item/koha:991026',
                  },
                  title: [{ value: 'Synthetic County Probate Index' }],
                  repositoryCalls: [{ title: 'Online' }],
                },
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const jsonCap = makeTestContext({ env, fetchHandler });
    const jsonRes = await runFamilySearchCommand(
      [
        'catalog',
        '--place',
        'Synthetic County, Illinois',
        '--limit',
        '5',
        '--offset',
        '25',
        '--mode',
        'oauth',
        '--json',
      ],
      jsonCap.ctx
    );
    expect(jsonRes.exitCode, jsonCap.stderr.join('\n')).toBe(0);
    const parsedJson = JSON.parse(jsonCap.stdout.join('\n')) as {
      readonly total: number;
      readonly offset: number;
      readonly returned: number;
    };
    expect(parsedJson).toMatchObject({ total: 45, offset: 25, returned: 1 });
    expect(new URL(seenUrls[0] ?? 'https://example.invalid').searchParams.get('offset')).toBe('25');

    const textCap = makeTestContext({ env, fetchHandler });
    const textRes = await runFamilySearchCommand(
      [
        'catalog',
        '--place',
        'Synthetic County, Illinois',
        '--limit',
        '5',
        '--offset',
        '25',
        '--mode',
        'oauth',
      ],
      textCap.ctx
    );
    expect(textRes.exitCode).toBe(0);
    expect(textCap.stdout.join('\n')).toContain('offset 25');

    const invalidComboCap = makeTestContext({ env });
    const invalidComboRes = await runFamilySearchCommand(
      ['catalog', '--id', '513294', '--offset', '5', '--json'],
      invalidComboCap.ctx
    );
    expect(invalidComboRes.exitCode).toBe(2);
    expect(JSON.parse(invalidComboCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const helpCap = makeTestContext({ env });
    const helpRes = await runFamilySearchCommand(['catalog', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('--offset');
    expect(helpCap.stdout.join('\n')).toContain('online_urls');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--offset <N>');
  });

  it('emits returned count on search results and aligns q.birthLikeDate.require=on and q.deathLikeDate.require=on on records search', async () => {
    const birthRecordsQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Birth',
      birthYear: '1809',
      limit: 10,
    });
    expect(birthRecordsQs.get('q.birthLikeDate.from')).toBe('1809');
    expect(birthRecordsQs.get('q.birthLikeDate.to')).toBe('1809');
    expect(birthRecordsQs.get('q.birthLikeDate.require')).toBe('on');
    expect(birthRecordsQs.get('q.birthLikeDate.exact')).toBeNull();

    const deathRecordsQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Death',
      deathYear: '1865',
      exactYear: true,
      limit: 10,
    });
    expect(deathRecordsQs.get('q.deathLikeDate.from')).toBe('1865');
    expect(deathRecordsQs.get('q.deathLikeDate.to')).toBe('1865');
    expect(deathRecordsQs.get('q.deathLikeDate.require')).toBe('on');
    expect(deathRecordsQs.get('q.deathLikeDate.exact')).toBe('on');

    const recordsWeb = new URL(
      buildSearchWebUrl('production', {
        scope: 'records',
        given: 'Sidney',
        surname: 'Jones',
        birthYear: '1809',
        deathYear: '1865',
        limit: 10,
      })
    );
    expect(recordsWeb.searchParams.get('q.birthLikeDate.require')).toBe('on');
    expect(recordsWeb.searchParams.get('q.deathLikeDate.require')).toBe('on');

    const treeQs = buildSearchQueryParams({
      scope: 'tree',
      given: 'Sidney',
      surname: 'Jones',
      birthYear: '1809',
      deathYear: '1865',
      limit: 10,
    });
    expect(treeQs.get('q.birthLikeDate.require')).toBeNull();
    expect(treeQs.get('q.deathLikeDate.require')).toBeNull();

    const recordsResult = normalizeSearchResponse(
      {
        results: 42,
        entries: [
          {
            id: 'ABCD-1234',
            title: 'Sidney Jones',
            content: {
              gedcomx: {
                persons: [{ id: 'p1', principal: true, display: { name: 'Sidney Jones' } }],
              },
            },
          },
        ],
      },
      { scope: 'records', given: 'Sidney', surname: 'Jones', birthYear: '1809', limit: 10 },
      'production',
      'browser'
    );
    expect(recordsResult.total).toBe(42);
    expect(recordsResult.returned).toBe(1);
    expect(recordsResult.hits).toHaveLength(1);

    const emptyTreeResult = normalizeSearchResponse(
      { results: 0, entries: [] },
      { scope: 'tree', given: 'Sidney', surname: 'Jones', limit: 10 },
      'production',
      'oauth'
    );
    expect(emptyTreeResult.total).toBe(0);
    expect(emptyTreeResult.returned).toBe(0);

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p29-search-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p29-search-token',
    };
    const seenUrls: string[] = [];
    const cliCap = makeTestContext({
      env,
      fetchHandler: async (url: string) => {
        seenUrls.push(url);
        return new Response(
          JSON.stringify({
            results: 12,
            entries: [
              {
                id: 'WXYZ-9012',
                title: 'Sidney Jones',
                content: {
                  gedcomx: {
                    persons: [{ id: 'p1', principal: true, display: { name: 'Sidney Jones' } }],
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    const cliRes = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--given',
        'Sidney',
        '--surname',
        'Jones',
        '--event-type',
        'Birth',
        '--birth-year',
        '1809',
        '--mode',
        'oauth',
        '--json',
      ],
      cliCap.ctx
    );
    expect(cliRes.exitCode, cliCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(cliCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      total: 12,
      returned: 1,
    });
    const sentUrl = new URL(seenUrls[0] ?? 'https://example.invalid');
    expect(sentUrl.searchParams.get('q.birthLikeDate.require')).toBe('on');

    const helpCap = makeTestContext({ env });
    const helpRes = await runFamilySearchCommand(['search', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('q.birthLikeDate.require=on');
    expect(helpCap.stdout.join('\n')).toContain('total, returned, hits:');
  });

  it('extracts online_urls from catalog --id digital book notes and prevents false available_online: false on DGS film notes', async () => {
    expect(
      extractCatalogOnlineUrls({
        note: [
          {
            type: 'RSLINK',
            note_link: {
              text: '<strong><font color="red"><a href="http://www.familysearch.org/library/books/idurl/1/227151"Target="_blank">To view a digital version of this item click here.</a></font></strong>',
            },
            text: '<strong><font color="red"><a href="http://www.familysearch.org/library/books/idurl/1/227151"Target="_blank">To view a digital version of this item click here.</a></font></strong>',
          },
          {
            type: 'SUMM',
            text: 'Also mirrored at https://archive.example.com/books/100?a=1&amp;b=2.',
          },
          {
            type: 'SUMM',
            text: '<a href="javascript:alert(1)">ignore</a> and <a href="not-a-url">ignore</a>',
          },
        ],
        links: {
          external: { href: 'https://hathi.example.org/item/42' },
          deep: { a: { b: { c: 'https://ignored-depth.example.org/x' } } },
        },
        digitalUrls: ['https://www.familysearch.org/library/books/idurl/1/227151'],
      })
    ).toEqual([
      'https://www.familysearch.org/library/books/idurl/1/227151',
      'https://hathi.example.org/item/42',
      'https://archive.example.com/books/100?a=1&b=2',
    ]);

    expect(
      resolveFilmNoteOnlineAvailability({
        filmExplicit: false,
        itemExplicitAvailableOnline: true,
        dgsNumber: '001122334',
        filmNumber: '998801',
      })
    ).toBe(false);
    expect(
      resolveFilmNoteOnlineAvailability({
        filmExplicit: null,
        itemExplicitAvailableOnline: false,
        dgsNumber: '001122334',
        filmNumber: '998801',
      })
    ).toBeNull();
    expect(
      resolveFilmNoteOnlineAvailability({
        filmExplicit: null,
        itemExplicitAvailableOnline: null,
        dgsNumber: '001122334',
        filmNumber: '998801',
      })
    ).toBe(true);
    expect(
      resolveFilmNoteOnlineAvailability({
        filmExplicit: null,
        itemExplicitAvailableOnline: true,
        dgsNumber: null,
        filmNumber: '998801',
      })
    ).toBe(false);

    const digitalBook = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 2086558,
          display_title: 'Synthetic County Local History, 1871',
          available_online: 'Y',
          note: {
            type: 'RSLINK',
            note_link: {
              text: '<strong><a href="http://www.familysearch.org/library/books/idurl/1/227151"Target="_blank">View digital</a></strong>',
            },
            text: '<strong><a href="http://www.familysearch.org/library/books/idurl/1/227151"Target="_blank">View digital</a></strong>',
          },
        },
      },
      '2086558',
      'production',
      'browser'
    );
    expect(digitalBook.available_online).toBe(true);
    expect(digitalBook.films).toEqual([]);
    expect(digitalBook.online_urls).toEqual(['https://www.familysearch.org/library/books/idurl/1/227151']);

    const urlOnlyNoFlag = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 2086559,
          display_title: 'Synthetic Digital Pamphlet',
          note: {
            text: '<a href="https://www.familysearch.org/library/books/idurl/1/999001">Digital copy</a>',
          },
        },
      },
      '2086559',
      'production',
      'public'
    );
    expect(urlOnlyNoFlag.available_online).toBe(true);
    expect(urlOnlyNoFlag.online_urls).toEqual(['https://www.familysearch.org/library/books/idurl/1/999001']);

    const conflictingOfflineBook = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 2086560,
          display_title: 'Synthetic Conflicting Flag Digital Book',
          available_online: 'N',
          note: {
            text: '<a href="https://www.familysearch.org/library/books/idurl/1/999002">Digital copy</a>',
          },
        },
      },
      '2086560',
      'production',
      'public'
    );
    expect(conflictingOfflineBook.available_online).toBeNull();

    const conflictingDgsOfflineFlag = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 533302,
          display_title: 'Synthetic County Land Records',
          available_online: 'N',
          film_note: [
            {
              digital_film_no: '7820458',
              filmno: '1543598',
              digital_film_rights: '',
              text: 'Books B & C',
              copy_location: 'Granite Mountain Record Vault',
            },
          ],
        },
      },
      '533302',
      'production',
      'browser'
    );
    expect(conflictingDgsOfflineFlag.available_online).toBeNull();
    expect(conflictingDgsOfflineFlag.films[0]?.available_online).toBeNull();

    const explicitOfflineDgs = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 533303,
          display_title: 'Synthetic Vault Only Microfilm',
          available_online: 'N',
          film_note: [
            {
              digital_film_no: '7820459',
              filmno: '1543599',
              digital_film_rights: 'MICROFILM_ONLY',
              text: 'Vault master only',
            },
          ],
        },
      },
      '533303',
      'production',
      'browser'
    );
    expect(explicitOfflineDgs.available_online).toBe(false);
    expect(explicitOfflineDgs.films[0]?.available_online).toBe(false);

    const textCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p29-cat-id-text-') },
      fetchHandler: async () =>
        new Response(
          JSON.stringify({
            source: {
              titleno: 2086558,
              display_title: 'Synthetic County Local History',
              available_online: 'Y',
              note: {
                note_link: {
                  text: '<a href="http://www.familysearch.org/library/books/idurl/1/227151"Target="_blank">View digital</a>',
                },
                text: '<a href="http://www.familysearch.org/library/books/idurl/1/227151"Target="_blank">View digital</a>',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
    });
    const textRes = await runFamilySearchCommand(['catalog', '--id', '2086558'], textCap.ctx);
    expect(textRes.exitCode).toBe(0);
    expect(textCap.stdout.join('\n')).toContain(
      'Online URLs: https://www.familysearch.org/library/books/idurl/1/227151'
    );
  });

  it('never infers restricted: false from DAS templates alone and accepts explicit permission arrays and authorized flags', async () => {
    const arrayOpen = parseDasFilmNodeResponse(
      {
        name: '001122601',
        apid: 'TH-1-2-3-601',
        childCount: 5,
        permissions: ['CdsPrmAnyone', 'ThemisPrmAnyone'],
      },
      '001122601'
    );
    expect(arrayOpen.restricted).toBe(false);

    const arrayRestricted = parseDasFilmNodeResponse(
      {
        name: '001122602',
        apid: 'TH-1-2-3-602',
        childCount: 5,
        permissions: ['ThemisPrmAffiliate', 'ThemisPrmFhlc'],
      },
      '001122602'
    );
    expect(arrayRestricted.restricted).toBe(true);

    const authorizedOpen = parseDasFilmNodeResponse(
      {
        name: '001122603',
        apid: 'TH-1-2-3-603',
        childCount: 5,
        accessControl: { authorized: true },
      },
      '001122603'
    );
    expect(authorizedOpen.restricted).toBe(false);

    const templatesAndStreamsOnly = parseDasFilmNodeResponse(
      {
        name: '001122604',
        apid: 'TH-1-2-3-604',
        childCount: 5,
        templates: [
          {
            name: 'das-image',
            template: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/{id}/{image}',
          },
        ],
        link: [
          {
            href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1-2-3-604/001122604_thumbs_128.zip',
            rel: 'stream-zip-001122604_thumbs_128',
          },
        ],
      },
      '001122604'
    );
    expect(templatesAndStreamsOnly.restricted).toBeNull();

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p29-film-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p29-film-token',
    };
    const openFilmCap = makeTestContext({
      env,
      fetchHandler: async (url: string) => {
        if (url.endsWith('/das/v2/dgs%3A001122601')) {
          return new Response(
            JSON.stringify({
              name: '001122601',
              apid: 'TH-1-2-3-601',
              childCount: 1,
              permission: 'CdsPrmAnyone:ThemisPrmAnyone',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            position: '1',
            children: [
              {
                apid: 'TH-1-2-3-6010',
                locator: 'dgs:001122601.001122601_00001',
                name: '001122601_00001',
                order: 1,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    const openFilmRes = await runFamilySearchCommand(
      ['film', '001122601', '--limit', '1', '--mode', 'oauth', '--json'],
      openFilmCap.ctx
    );
    expect(openFilmRes.exitCode, openFilmCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(openFilmCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      dgs_number: '001122601',
      restricted: false,
      frames: [{ image_number: 1, restricted: false }],
    });

    const filmHelpCap = makeTestContext({ env });
    const filmHelpRes = await runFamilySearchCommand(['film', '--help'], filmHelpCap.ctx);
    expect(filmHelpRes.exitCode).toBe(0);
    expect(filmHelpCap.stdout.join('\n')).toContain(
      'templates or stream links exist without explicit authorization'
    );
  });
});

describe('Between-Wave Pass #30: compound DGS normalization, catalog --film-number/--dgs, --event-place/--event-year, and catalog --title plural hints', () => {
  it('normalizes compound waypoint-qualified DGS strings across record, film, download, and search while rejecting garbage', async () => {
    expect(normalizeDgsNumber('005165796_002_M9SC-D2K')).toBe('005165796');
    expect(normalizeDgsNumber('5165796_002_M9SC-D2K')).toBe('005165796');
    expect(normalizeDgsNumber('1005165796_002_M9SC-D2K')).toBe('1005165796');
    expect(normalizeDgsNumber('005165796_M9SC-D2K')).toBe('005165796');
    expect(normalizeDgsNumber('non-numeric')).toBe('non-numeric');
    expect(normalizeDgsNumber('123_abc')).toBe('123_abc');
    expect(normalizeDgsNumber('005165796_')).toBe('005165796_');
    expect(normalizeDgsNumber('005165796__M9SC-D2K')).toBe('005165796__M9SC-D2K');

    expect(
      extractRecordFilmMetadata({
        recordFields: { DigitalFilmNbr: '005165796_002_M9SC-D2K', FilmNbr: '803226' },
      })
    ).toEqual({
      fhl_film_number: '803226',
      digital_film_number: '005165796',
      image_number: null,
    });

    expect(
      extractRecordFilmMetadata({
        recordFields: { FsImsImageId: '005165796_002_M9SC-D2K' },
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '005165796',
      image_number: null,
    });

    expect(
      extractRecordFilmMetadata({
        sourceDescs: [{ about: 'https://www.familysearch.org/das/v2/dgs:005165796_002_M9SC-D2K' }],
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '005165796',
      image_number: null,
    });

    const recordRes = normalizeRecordResponse(
      {
        sourceDescriptions: [
          {
            id: 'sd_rec',
            resourceType: 'http://gedcomx.org/Record',
            titles: [{ value: 'Synthetic Record With Compound DGS' }],
            fields: [
              {
                type: 'http://familysearch.org/types/fields/DigitalFilmNbr',
                values: [{ text: '005165796_002_M9SC-D2K' }],
              },
            ],
          },
        ],
        persons: [{ id: 'p_1', principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] }],
      },
      'ark:/61903/1:1:SYNTH-3001',
      'https://www.familysearch.org/ark:/61903/1:1:SYNTH-3001',
      'oauth',
      2026
    );
    expect(recordRes.dgs_number).toBe('005165796');
    expect(recordRes.digital_film_number).toBe('005165796');

    expect(parseFilmTarget('005165796_002_M9SC-D2K')).toEqual({ kind: 'dgs', dgsNumber: '005165796' });
    expect(parseFilmTarget('5165796_002_M9SC-D2K')).toEqual({ kind: 'dgs', dgsNumber: '005165796' });
    expect(parseFilmTarget('1005165796_002_M9SC-D2K')).toEqual({ kind: 'dgs', dgsNumber: '1005165796' });
    expect(parseFilmTarget('dgs:005165796_002_M9SC-D2K')).toEqual({ kind: 'dgs', dgsNumber: '005165796' });
    expect(parseFilmTarget('https://www.familysearch.org/search/film/005165796_002_M9SC-D2K')).toEqual({
      kind: 'dgs',
      dgsNumber: '005165796',
    });
    expect(
      parseFilmTarget(
        'https://www.familysearch.org/en/records/images/search-results?imageGroupNumbers=005165796_002_M9SC-D2K'
      )
    ).toEqual({ kind: 'dgs', dgsNumber: '005165796' });
    for (const badFilm of [
      '123_abc',
      '005165796_',
      '005165796__M9SC-D2K',
      '005165796_002_M9SC-D2K.142',
      'dgs:005165796_002_M9SC-D2K:142',
      'dgs:abc_123',
    ]) {
      expect(() => parseFilmTarget(badFilm)).toThrow(FamilySearchError);
    }

    expect(resolveDownloadTargetWithImage('dgs:005165796_002_M9SC-D2K', 142)).toEqual({
      target: 'dgs:005165796:142',
      parsed: {
        kind: 'das_frame_locator',
        locator: 'dgs:005165796.005165796_00142',
        dgsNumber: '005165796',
        frameName: '005165796_00142',
      },
    });
    expect(parseMemoryDownloadTarget('dgs:005165796_002_M9SC-D2K:142')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005165796.005165796_00142',
      dgsNumber: '005165796',
      frameName: '005165796_00142',
    });
    expect(parseMemoryDownloadTarget('dgs:5165796_002_M9SC-D2K.142')).toEqual({
      kind: 'das_frame_locator',
      locator: 'dgs:005165796.005165796_00142',
      dgsNumber: '005165796',
      frameName: '005165796_00142',
    });
    expect(() => parseMemoryDownloadTarget('dgs:005165796_002_M9SC-D2K')).toThrow(FamilySearchError);
    expect(() => resolveDownloadTargetWithImage('dgs:005165796_002_M9SC-D2K:142', 142)).toThrow(
      /already specifies a film frame/
    );
    expect(() => resolveDownloadTargetWithImage('dgs:123_abc', 1)).toThrow(FamilySearchError);

    expect(normalizeSearchDgs('005165796_002_M9SC-D2K')).toBe('005165796');
    expect(normalizeSearchDgs('dgs:5165796_002_M9SC-D2K')).toBe('005165796');
    expect(normalizeSearchDgs('1005165796_002_M9SC-D2K')).toBe('1005165796');
    for (const badDgs of ['123_abc', '005165796_', '005165796__bad', 'abc_M9SC-D2K']) {
      expect(() => normalizeSearchDgs(badDgs)).toThrow(/Invalid --dgs value/);
    }
    expect(resolveSearchFilmFilters({ filmNumber: '005165796_002_M9SC-D2K', dgs: '005165796' })).toEqual({
      filmNumber: '005165796',
      requireFilm: true,
      warnings: [],
    });
    expect(resolveSearchFilmFilters({ filmNumber: '005165796_002_M9SC-D2K' })).toEqual({
      filmNumber: '005165796',
      requireFilm: true,
      warnings: [],
    });

    expect(buildDasFilmErrorHint('IMAGE_RESTRICTED', 'dgs:005165796_002_M9SC-D2K')).toContain(
      '--dgs 005165796'
    );

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p30-dgs-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p30-dgs-token',
    };
    const requestedUrls: string[] = [];
    const filmCap = makeTestContext({
      env,
      fetchHandler: async (url: string) => {
        requestedUrls.push(url);
        if (url.endsWith('/das/v2/dgs%3A005165796')) {
          return new Response(
            JSON.stringify({
              name: '005165796',
              apid: 'TH-1-2-3-796',
              childCount: 1,
              permission: 'ThemisPrmAnyone',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            position: '1',
            children: [
              {
                apid: 'TH-1-2-3-7960',
                locator: 'dgs:005165796.005165796_00001',
                name: '005165796_00001',
                order: 1,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    const filmRes = await runFamilySearchCommand(
      ['film', '005165796_002_M9SC-D2K', '--limit', '1', '--mode', 'oauth', '--json'],
      filmCap.ctx
    );
    expect(filmRes.exitCode, filmCap.stderr.join('\n')).toBe(0);
    expect(requestedUrls[0]).toBe('https://www.familysearch.org/das/v2/dgs%3A005165796');
    expect(JSON.parse(filmCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      dgs_number: '005165796',
      total_images: 1,
    });
  });

  it('supports catalog --film-number and --dgs reverse lookup via +film_number in Catalog v2', async () => {
    expect(normalizeCatalogFilmNumber(undefined)).toBeUndefined();
    expect(normalizeCatalogFilmNumber('   ')).toBeUndefined();
    expect(normalizeCatalogFilmNumber('803226')).toBe('803226');
    expect(normalizeCatalogFilmNumber('film:803226')).toBe('803226');
    expect(normalizeCatalogFilmNumber('fhl:803226')).toBe('803226');
    expect(normalizeCatalogFilmNumber('dgs:5165796')).toBe('005165796');
    expect(normalizeCatalogFilmNumber('005165796_002_M9SC-D2K')).toBe('005165796');
    expect(() => normalizeCatalogFilmNumber('not-a-film')).toThrow(/Invalid --film-number value/);

    expect(resolveCatalogFilmNumbers({})).toEqual([]);
    expect(resolveCatalogFilmNumbers({ filmNumber: '803226' })).toEqual(['803226']);
    expect(resolveCatalogFilmNumbers({ dgs: '5165796_002_M9SC-D2K' })).toEqual(['005165796']);
    expect(resolveCatalogFilmNumbers({ filmNumber: '803226', dgs: '005165796' })).toEqual([
      '803226',
      '005165796',
    ]);
    expect(resolveCatalogFilmNumbers({ filmNumber: '5165796', dgs: '005165796' })).toEqual(['005165796']);

    expect(buildCatalogSearchQuery({ filmNumber: '803226', wiki: false, limit: 10 })).toBe(
      '+film_number:"803226"'
    );
    expect(buildCatalogSearchQuery({ dgs: '005165796_002_M9SC-D2K', wiki: false, limit: 10 })).toBe(
      '+film_number:"005165796"'
    );
    expect(
      buildCatalogSearchQuery({
        place: 'Illinois',
        filmNumber: '803226',
        dgs: '005165796',
        wiki: false,
        limit: 10,
      })
    ).toBe('+place:"Illinois" +film_number:"803226" +film_number:"005165796"');

    const reqUrl = new URL(
      buildCatalogRequestUrl({ filmNumber: '803226', wiki: false, limit: 5 }, 'production')
    );
    expect(reqUrl.pathname).toBe('/service/search/catalog/v2/search');
    expect(reqUrl.searchParams.get('query')).toBe('+film_number:"803226"');
    expect(reqUrl.searchParams.get('count')).toBe('5');

    const webUrl = new URL(
      buildCatalogWebUrl('production', { filmNumber: '803226', dgs: '005165796', wiki: false, limit: 5 })
    );
    expect(webUrl.searchParams.getAll('film_number')).toEqual(['803226', '005165796']);

    const wikiFallbackUrl = new URL(
      buildCatalogRequestUrl({ filmNumber: '803226', wiki: true, limit: 5 }, 'production')
    );
    expect(wikiFallbackUrl.searchParams.get('srsearch')).toBe('803226');
    expect(buildCatalogWebUrl('production', { filmNumber: '803226', wiki: true, limit: 5 })).toContain(
      'search=803226'
    );

    const normalized = normalizeCatalogResponse(
      {
        totalHits: 2,
        searchHits: [
          {
            metadataHit: {
              score: 99,
              metadata: {
                identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:704761' },
                title: [{ value: 'Illinois, 1860 federal census : population schedules' }],
              },
            },
          },
          {
            metadataHit: {
              score: 0,
              metadata: {
                identifier: { value: 'koha:999999' },
                title: [{ value: 'Zero-score fallback noise' }],
              },
            },
          },
        ],
      },
      { filmNumber: '803226', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(normalized.query_summary).toBe('803226');
    expect(normalized.total).toBe(1);
    expect(normalized.items).toHaveLength(1);
    expect(normalized.items[0]?.id).toBe('704761');

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p30-catalog-film-'),
    };
    const seenUrls: string[] = [];
    const catalogFilmCap = makeTestContext({
      env,
      fetchHandler: async (url: string) => {
        seenUrls.push(url);
        return new Response(
          JSON.stringify({
            totalHits: 1,
            searchHits: [
              {
                metadataHit: {
                  score: 88,
                  metadata: {
                    identifier: { value: 'koha:704761' },
                    title: [{ value: 'Illinois, 1860 federal census : population schedules' }],
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    const fhlRes = await runFamilySearchCommand(
      ['catalog', '--film-number', '803226', '--limit', '5', '--json'],
      catalogFilmCap.ctx
    );
    expect(fhlRes.exitCode, catalogFilmCap.stderr.join('\n')).toBe(0);
    expect(new URL(seenUrls[0] as string).searchParams.get('query')).toBe('+film_number:"803226"');
    expect(JSON.parse(catalogFilmCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'catalog',
      query_summary: '803226',
      total: 1,
      items: [{ id: '704761' }],
    });

    const dgsCap = makeTestContext({
      env,
      fetchHandler: async (url: string) => {
        seenUrls.push(url);
        return new Response(
          JSON.stringify({
            totalHits: 1,
            searchHits: [
              {
                metadataHit: {
                  score: 88,
                  metadata: {
                    identifier: { value: 'koha:704761' },
                    title: [{ value: 'Illinois, 1860 federal census : population schedules' }],
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    const dgsRes = await runFamilySearchCommand(
      ['catalog', '--dgs', '005165796_002_M9SC-D2K', '--limit', '5', '--json'],
      dgsCap.ctx
    );
    expect(dgsRes.exitCode, dgsCap.stderr.join('\n')).toBe(0);
    expect(new URL(seenUrls[1] as string).searchParams.get('query')).toBe('+film_number:"005165796"');

    const badIdComboCap = makeTestContext({ env });
    const badIdComboRes = await runFamilySearchCommand(
      ['catalog', '--id', '704761', '--film-number', '803226', '--json'],
      badIdComboCap.ctx
    );
    expect(badIdComboRes.exitCode).toBe(2);
    expect(JSON.parse(badIdComboCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const badWikiComboCap = makeTestContext({ env });
    const badWikiComboRes = await runFamilySearchCommand(
      ['catalog', '--wiki', '--dgs', '005165796', '--json'],
      badWikiComboCap.ctx
    );
    expect(badWikiComboRes.exitCode).toBe(2);
    expect(JSON.parse(badWikiComboCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const helpCap = makeTestContext({ env });
    const helpRes = await runFamilySearchCommand(['catalog', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    const helpOut = helpCap.stdout.join('\n');
    expect(helpOut).toContain('--film-number');
    expect(helpOut).toContain('--dgs');
    expect(helpOut).toContain('+film_number:');
    expect(FAMILYSEARCH_GUIDE.body).toContain('catalog --film-number 803226');
    expect(FAMILYSEARCH_GUIDE.body).toContain('catalog --dgs 005165796');
  });

  it('supports --event-place alias alongside bare --event-year with q.anyDate.require=on on records search', async () => {
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p30-search-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p30-search-token',
    };
    let capturedUrl = '';
    const searchCap = makeTestContext({
      env,
      fetchHandler: async (url: string) => {
        capturedUrl = url;
        return new Response(JSON.stringify({ results: 0, entries: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const res = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--given',
        'Abraham',
        '--surname',
        'Lincoln',
        '--event-place',
        'Sangamon, Illinois',
        '--event-year',
        '1860',
        '--mode',
        'oauth',
        '--json',
      ],
      searchCap.ctx
    );
    expect(res.exitCode, searchCap.stderr.join('\n')).toBe(0);
    const reqUrl = new URL(capturedUrl);
    expect(reqUrl.searchParams.get('q.anyPlace')).toBe('Sangamon, Illinois');
    expect(reqUrl.searchParams.get('q.anyPlace.require')).toBe('on');
    expect(reqUrl.searchParams.get('q.anyDate.from')).toBe('1860');
    expect(reqUrl.searchParams.get('q.anyDate.to')).toBe('1860');
    expect(reqUrl.searchParams.get('q.anyDate.require')).toBe('on');
    expect(reqUrl.searchParams.get('q.anyDate.exact')).toBeNull();
    const body = JSON.parse(searchCap.stdout.join('\n')) as { readonly web_url: string };
    expect(body.web_url).toContain('q.anyPlace=Sangamon%2C+Illinois');
    expect(body.web_url).toContain('q.anyDate.require=on');

    const helpCap = makeTestContext({ env });
    const helpRes = await runFamilySearchCommand(['search', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('fuzzy multi-year window');
    expect(FAMILYSEARCH_GUIDE.body).toContain('fuzzy multi-year window');
  });

  it('emits pluralization and subject hints in warnings[] for zero-hit catalog --title searches', async () => {
    const emptyV2 = { totalHits: 0, searchHits: [] };

    const willTitle = normalizeCatalogResponse(
      emptyV2,
      { place: 'Sangamon, Illinois', title: 'Will', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(willTitle.warnings).toEqual([
      'Catalog v2 does not stem singular title words; retry with --title "wills" or --subject "Probate".',
    ]);

    const deedTitle = normalizeCatalogResponse(
      emptyV2,
      { place: 'Sangamon, Illinois', title: 'Deed', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(deedTitle.warnings).toEqual([
      'Catalog v2 does not stem singular title words; retry with --title "deeds" or --subject "Land and property".',
    ]);

    const willWithSubject = normalizeCatalogResponse(
      emptyV2,
      { place: 'Sangamon, Illinois', title: 'Will', subject: 'Probate', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(willWithSubject.warnings).toEqual([
      'Catalog v2 does not stem singular title words; retry with --title "wills".',
    ]);

    const directoryTitle = normalizeCatalogResponse(
      emptyV2,
      { place: 'Sangamon, Illinois', title: 'Directory', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(directoryTitle.warnings).toEqual([
      'Catalog v2 does not stem singular title words; retry with --title "directories".',
    ]);

    const pluralTitle = normalizeCatalogResponse(
      emptyV2,
      { place: 'Sangamon, Illinois', title: 'Wills', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(pluralTitle.warnings).toEqual([]);

    const nonZeroTitle = normalizeCatalogResponse(
      {
        totalHits: 1,
        searchHits: [
          {
            metadataHit: {
              score: 10,
              metadata: {
                identifier: { value: 'koha:100778' },
                title: [{ value: 'Sangamon County Will Records' }],
              },
            },
          },
        ],
      },
      { place: 'Sangamon, Illinois', title: 'Will', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(nonZeroTitle.warnings).toEqual([]);

    const wikiTitle = normalizeCatalogResponse(
      { query: { searchinfo: { totalhits: 0 }, search: [] } },
      { place: 'Sangamon, Illinois', title: 'Will', wiki: true, limit: 10 },
      'production',
      'public'
    );
    expect(wikiTitle.warnings).toEqual([]);

    const bothQueryAndTitle = normalizeCatalogResponse(
      emptyV2,
      { place: 'Sangamon, Illinois', query: 'deed', title: 'Will', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(bothQueryAndTitle.warnings).toEqual([
      'Catalog v2 does not stem singular keywords; retry with --keyword "deeds".',
      'Catalog v2 does not stem singular title words; retry with --title "wills" or --subject "Probate".',
    ]);

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p30-title-plural-'),
    };
    const cliCap = makeTestContext({
      env,
      fetchHandler: async () =>
        new Response(JSON.stringify(emptyV2), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const cliRes = await runFamilySearchCommand(
      ['catalog', '--place', 'Sangamon, Illinois', '--title', 'Will', '--json'],
      cliCap.ctx
    );
    expect(cliRes.exitCode, cliCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(cliCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      total: 0,
      warnings: [
        'Catalog v2 does not stem singular title words; retry with --title "wills" or --subject "Probate".',
      ],
    });
  });
});

describe('Between-Wave Pass #31 fixes (FS_IMAGE_NBR precedence, raw event_type aliases, Migration/Military q.otherLikeDate)', () => {
  it('prioritizes FS_IMAGE_NBR and IMS image IDs over diverging ImageNbr, PageNumber, and FS_FOLDER_IMAGE_SEQ fields', () => {
    const rawPayload = {
      description: '#sd_p1',
      sourceDescriptions: [
        {
          id: 'sd_p1',
          about: '#p1',
          titles: [{ value: 'Sidney Jones, "United States, Census, 1900"' }],
          citations: [{ value: '"United States, Census, 1900", FamilySearch.' }],
        },
        {
          id: 'sd_r1',
          resourceType: 'http://gedcomx.org/Record',
          about: 'https://www.familysearch.org/ark:/61903/1:2:SYN-P31',
          fields: [
            {
              type: 'http://familysearch.org/types/fields/DigitalFilmNbr',
              values: [{ labelId: 'FS_DIGITAL_FILM_NBR', text: '005157315' }],
            },
            {
              type: 'http://familysearch.org/types/fields/ImageNbr',
              values: [{ labelId: 'ImageNbr', text: '332' }],
            },
            {
              type: 'http://familysearch.org/types/fields/PageNumber',
              values: [{ labelId: 'PageNumber', text: '332' }],
            },
          ],
        },
      ],
      persons: [
        {
          id: 'p1',
          principal: true,
          names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
          facts: [{ type: 'http://gedcomx.org/Census', date: { original: '1900' } }],
        },
      ],
      fields: [
        {
          type: 'http://familysearch.org/types/fields/ImageNbr',
          values: [{ labelId: 'ImageNbr', text: '332' }],
        },
        {
          type: 'http://familysearch.org/types/fields/FsUnsupported',
          values: [
            {
              labelId: 'FS_UNSUPPORTED',
              text: '{"FS_FOLDER_IMAGE_SEQ":"332","FS_IMAGE_NBR":"00832","FS_IMS_IMAGE_ID":"005157315_00832"}',
            },
          ],
        },
      ],
    };

    const rec = normalizeRecordResponse(
      rawPayload,
      'ark:/61903/1:1:SYN-P31',
      'https://www.familysearch.org/ark:/61903/1:1:SYN-P31',
      'browser',
      2026
    );
    expect(rec.digital_film_number).toBe('005157315');
    expect(rec.image_number).toBe('832');

    // Path-style FS_IMAGE_ID and FS_EASY_IMAGE_ID beat a diverging fallback ImageNbr when FS_IMAGE_NBR is absent.
    expect(
      extractRecordFilmMetadata({
        recordFields: {
          ImageNbr: '332',
          PageNumber: '332',
          FsUnsupported: '{"FS_IMAGE_ID":"/005157315/005157315_00832.jpg"}',
        },
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '005157315',
      image_number: '832',
    });

    expect(
      extractRecordFilmMetadata({
        recordFields: {
          ImageNbr: '332',
          FsUnsupported: '{"FS_EASY_IMAGE_ID":"005157315_00832"}',
        },
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '005157315',
      image_number: '832',
    });

    // Blank FS_IMAGE_NBR preserves fallback ImageNbr rather than wiping it out.
    expect(
      extractRecordFilmMetadata({
        recordFields: {
          ImageNbr: '00332',
          FsUnsupported: '{"FS_IMAGE_NBR":"   "}',
        },
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: null,
      image_number: '332',
    });
  });

  it('aliases raw FamilySearch event_type strings and scopes Migration/Military --event-year to q.otherLikeDate', async () => {
    expect(normalizeSearchEventType('MilitaryDraftRegistration')).toBe('Military');
    expect(normalizeSearchEventType('MilitaryInduction')).toBe('Military');
    expect(normalizeSearchEventType('MilitaryService')).toBe('Military');
    expect(normalizeSearchEventType('MilitaryDischarge')).toBe('Military');
    expect(normalizeSearchEventType('military_draft_registration')).toBe('Military');
    expect(normalizeSearchEventType('military-service')).toBe('Military');
    expect(normalizeSearchEventType('Immigration')).toBe('Migration');
    expect(normalizeSearchEventType('Emigration')).toBe('Migration');
    expect(normalizeSearchEventType('Naturalization')).toBe('Migration');
    expect(normalizeSearchEventType('PassportApplication')).toBe('Migration');
    expect(normalizeSearchEventType('BorderCrossing')).toBe('Migration');
    expect(normalizeSearchEventType('Burial')).toBe('Death');
    expect(normalizeSearchEventType('Cremation')).toBe('Death');
    expect(normalizeSearchEventType('Christening')).toBe('Birth');
    expect(normalizeSearchEventType('Baptism')).toBe('Birth');
    expect(normalizeSearchEventType('MarriageLicense')).toBe('Marriage');
    expect(() => normalizeSearchEventType('NotAnEvent')).toThrowError(FamilySearchError);

    const migrationQs = buildSearchQueryParams({
      scope: 'records',
      given: 'Sidney',
      surname: 'Jones',
      eventType: 'Immigration',
      eventYear: '1890',
      exactYear: true,
      limit: 15,
    });
    expect(migrationQs.get('f.recordType')).toBe('Migration');
    expect(migrationQs.get('q.otherLikeDate.from')).toBe('1890');
    expect(migrationQs.get('q.otherLikeDate.to')).toBe('1890');
    expect(migrationQs.get('q.otherLikeDate.exact')).toBe('on');
    expect(migrationQs.get('q.otherLikeDate.require')).toBe('on');
    expect(migrationQs.get('m.queryRequireDefault')).toBe('on');
    expect(migrationQs.get('q.anyDate.from')).toBeNull();

    expect(
      buildGedcomXSearchQuery({
        scope: 'records',
        given: 'Sidney',
        surname: 'Jones',
        eventType: 'Immigration',
        eventYear: '1890',
        exactYear: true,
        limit: 15,
      })
    ).toBe(
      'givenName:"Sidney" surname:"Jones" recordType:"Migration" otherLikeDate.from:+1890 otherLikeDate.to:+1890 yearExact:on'
    );

    const migrationWeb = new URL(
      buildSearchWebUrl('production', {
        scope: 'records',
        given: 'Sidney',
        surname: 'Jones',
        eventType: 'Immigration',
        eventYear: '1890',
        exactYear: true,
        limit: 15,
      })
    );
    expect(migrationWeb.searchParams.get('f.recordType')).toBe('Migration');
    expect(migrationWeb.searchParams.get('q.otherLikeDate.from')).toBe('1890');
    expect(migrationWeb.searchParams.get('q.otherLikeDate.to')).toBe('1890');
    expect(migrationWeb.searchParams.get('q.otherLikeDate.exact')).toBe('on');
    expect(migrationWeb.searchParams.get('q.anyDate.from')).toBeNull();

    // End-to-end CLI dispatch with raw FamilySearch event_type MilitaryDraftRegistration
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p31-event-type-'),
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok-p31-event-type-test',
    };
    const requestedUrls: string[] = [];
    const cliCap = makeTestContext({
      env,
      fetchHandler: async (input) => {
        requestedUrls.push(String(input));
        return new Response(JSON.stringify({ results: 0, entries: [] }), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-atom+json' },
        });
      },
    });
    const cliRes = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--given',
        'Sidney',
        '--surname',
        'Jones',
        '--event-type',
        'MilitaryDraftRegistration',
        '--event-year',
        '1918',
        '--exact-year',
        '--mode',
        'oauth',
        '--json',
      ],
      cliCap.ctx
    );
    expect(cliRes.exitCode, cliCap.stderr.join('\n')).toBe(0);
    const reqUrl = new URL(requestedUrls[0] ?? '');
    expect(reqUrl.searchParams.get('f.recordType')).toBe('Military');
    expect(reqUrl.searchParams.get('q.otherLikeDate.from')).toBe('1918');
    expect(reqUrl.searchParams.get('q.otherLikeDate.to')).toBe('1918');
    expect(reqUrl.searchParams.get('q.otherLikeDate.exact')).toBe('on');
    expect(reqUrl.searchParams.get('q.otherLikeDate.require')).toBe('on');
    expect(reqUrl.searchParams.get('m.queryRequireDefault')).toBe('on');
    expect(reqUrl.searchParams.get('q.anyDate.from')).toBeNull();

    const helpCap = makeTestContext({ env });
    await runFamilySearchCommand(['search', '--help'], helpCap.ctx);
    expect(helpCap.stdout.join('\n')).toContain('q.otherLikeDate');
    expect(helpCap.stdout.join('\n')).toContain('MilitaryDraftRegistration');
    expect(FAMILYSEARCH_GUIDE.body).toContain('q.otherLikeDate');
    expect(FAMILYSEARCH_GUIDE.body).toContain('MilitaryDraftRegistration');
  });
});

describe('Between-Wave Pass #32: catalog online_urls note extraction and record DGS metadata keys', () => {
  it('extracts deduplicated online_urls from string notes, HTML anchors, entity-encoded links, and copy/summary metadata alongside RSLINK', () => {
    const urls = extractCatalogOnlineUrls({
      summary: 'Digitized copy available at https://archive.example.com/details/county-history-1880.',
      notes: [
        'To view this book online <a href="https://www.familysearch.org/library/books/idurl/1/123456">click here</a>.',
        'Encoded anchor: &lt;a href=&quot;https://digital.example.org/items/789?page=1&amp;view=full&quot;&gt;Read&lt;/a&gt;',
        'Unquoted link: <a href=https://catalog.example.org/volumes/42>Volume 42</a>',
        'Plain mirror at https://archive.example.com/details/county-history-1880 and http://www.familysearch.org/library/books/idurl/1/123456.',
      ],
      note: [
        {
          type: 'RSLINK',
          note_link: {
            text: '<a href="http://www.familysearch.org/library/books/idurl/1/123456">Online copy</a>',
          },
          text: 'Online copy',
        },
        {
          type: 'GEN',
          text: 'Companion index',
          link: 'https://index.example.org/county/1880',
        },
      ],
      copy: [
        {
          copy_location: 'Online',
          note: 'Access online via <a href="https://library.example.org/open/123456">Library Portal</a>',
        },
      ],
    });

    expect(urls).toEqual([
      'https://archive.example.com/details/county-history-1880',
      'https://www.familysearch.org/library/books/idurl/1/123456',
      'https://index.example.org/county/1880',
      'https://digital.example.org/items/789?page=1&view=full',
      'https://catalog.example.org/volumes/42',
      'https://library.example.org/open/123456',
    ]);

    const detail = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 123456,
          display_title: 'Synthetic Online-Only County Directory, 1890',
          available_online: 'Y',
          notes: [
            'Online edition: <a href="https://archive.example.com/items/123456">click here</a>.',
            'Mirror: https://mirror.example.org/dir/1890.',
          ],
        },
      },
      '123456',
      'production',
      'public'
    );
    expect(detail.available_online).toBe(true);
    expect(detail.films).toEqual([]);
    expect(detail.online_urls).toEqual([
      'https://archive.example.com/items/123456',
      'https://mirror.example.org/dir/1890',
    ]);
    expect(detail.notes).toEqual([
      'Online edition: click here.',
      'Mirror: https://mirror.example.org/dir/1890.',
    ]);
  });

  it('extracts DGS numbers from extended FamilySearch metadata keys, typed sourceDescriptions identifiers, links, and explicit citation labels without guessing from FHL film numbers', () => {
    expect(
      extractRecordFilmMetadata({
        recordFields: {
          FS_FILM_NBR: '123456',
          FS_IMAGE_GROUP_NBR: '1234567',
        },
      })
    ).toEqual({
      fhl_film_number: '123456',
      digital_film_number: '001234567',
      image_number: null,
    });

    expect(
      extractRecordFilmMetadata({
        recordFields: {
          FS_DIGITAL_FILM_NO: '001234568',
        },
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '001234568',
      image_number: null,
    });

    expect(
      extractRecordFilmMetadata({
        recordFields: {
          FS_DGS_NBR: '4123456',
        },
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '004123456',
      image_number: null,
    });

    expect(
      extractRecordFilmMetadata({
        sourceDescs: [
          {
            id: 'sd_rec',
            identifiers: {
              'http://familysearch.org/v1/DigitalFolderNumber': ['4123457'],
            },
          },
        ],
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '004123457',
      image_number: null,
    });

    expect(
      extractRecordFilmMetadata({
        sourceDescs: [
          {
            id: 'sd_img',
            about: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-G123-456',
            links: {
              'image-set': {
                href: 'https://www.familysearch.org/search/film/004123458',
              },
            },
          },
        ],
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '004123458',
      image_number: null,
    });

    expect(
      extractRecordFilmMetadata({
        sourceDescs: [
          {
            id: 'sd_cit',
            citations: [
              {
                value:
                  'Synthetic County Births, 1850-1900, FHL microfilm 123456; digital folder number 004123459; image number 00042.',
              },
            ],
          },
        ],
      })
    ).toEqual({
      fhl_film_number: null,
      digital_film_number: '004123459',
      image_number: null,
    });

    // Vital records carrying only an FHL film number and image ARK (with no DGS field, URI, or citation label) keep dgs_number null.
    const fhlOnlyRecord = normalizeRecordResponse(
      {
        persons: [{ id: 'p_1', principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] }],
        sourceDescriptions: [
          {
            id: 'sd_rec',
            resourceType: 'http://gedcomx.org/Record',
            citations: [{ value: 'Synthetic County Births, FHL microfilm 123456, p. 18.' }],
            fields: [{ type: 'FS_FILM_NBR', values: [{ text: '123456' }] }],
          },
          {
            id: 'sd_img',
            resourceType: 'http://gedcomx.org/DigitalArtifact',
            about: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-G123-999',
          },
        ],
      },
      'ark:/61903/1:1:XXXX-XXX',
      'https://www.familysearch.org/ark:/61903/1:1:XXXX-XXX',
      'browser',
      2026
    );
    expect(fhlOnlyRecord.film_number).toBe('123456');
    expect(fhlOnlyRecord.image_ark).toBe('ark:/61903/3:1:33SQ-G123-999');
    expect(fhlOnlyRecord.dgs_number).toBeNull();
  });
});

describe('Between-Wave Pass #33: waypoint-local record.image_number poka-yoke guidance', () => {
  it('emits image_number_note when record exposes image_ark, image_number, and dgs_number, and omits it when any of the three is absent', () => {
    const withAllThree = normalizeRecordResponse(
      {
        persons: [{ id: 'p_1', principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] }],
        sourceDescriptions: [
          {
            id: 'sd_rec',
            resourceType: 'http://gedcomx.org/Record',
            fields: [
              { type: 'FS_DIGITAL_FILM_NBR', values: [{ text: '004123456' }] },
              { type: 'FS_IMAGE_NBR', values: [{ text: '00042' }] },
            ],
          },
          {
            id: 'sd_img',
            resourceType: 'http://gedcomx.org/DigitalArtifact',
            about: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-G123-456',
          },
        ],
      },
      'ark:/61903/1:1:SYNTH-3301',
      'https://www.familysearch.org/ark:/61903/1:1:SYNTH-3301',
      'browser',
      2026
    );
    expect(withAllThree.dgs_number).toBe('004123456');
    expect(withAllThree.digital_film_number).toBe('004123456');
    expect(withAllThree.image_number).toBe('42');
    expect(withAllThree.image_ark).toBe('ark:/61903/3:1:33SQ-G123-456');
    expect(withAllThree.image_number_note).toBe(
      'image_number (42) may be waypoint-local on multi-item reels rather than a reel-global DGS frame index; use `kinloom familysearch download ark:/61903/3:1:33SQ-G123-456 [--offset N]` for exact frame targeting.'
    );

    const missingImageArk = normalizeRecordResponse(
      {
        persons: [{ id: 'p_1', principal: true, names: [{ nameForms: [{ fullText: 'Zhang Wei' }] }] }],
        sourceDescriptions: [
          {
            id: 'sd_rec',
            resourceType: 'http://gedcomx.org/Record',
            fields: [
              { type: 'FS_DIGITAL_FILM_NBR', values: [{ text: '004123456' }] },
              { type: 'FS_IMAGE_NBR', values: [{ text: '00042' }] },
            ],
          },
        ],
      },
      'ark:/61903/1:1:SYNTH-3302',
      'https://www.familysearch.org/ark:/61903/1:1:SYNTH-3302',
      'browser',
      2026
    );
    expect(missingImageArk.image_ark).toBeNull();
    expect(missingImageArk.image_number_note).toBeUndefined();

    const missingImageNumber = normalizeRecordResponse(
      {
        persons: [{ id: 'p_1', principal: true, names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }] }],
        sourceDescriptions: [
          {
            id: 'sd_rec',
            resourceType: 'http://gedcomx.org/Record',
            fields: [{ type: 'FS_DIGITAL_FILM_NBR', values: [{ text: '004123456' }] }],
          },
          {
            id: 'sd_img',
            resourceType: 'http://gedcomx.org/DigitalArtifact',
            about: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-G123-456',
          },
        ],
      },
      'ark:/61903/1:1:SYNTH-3303',
      'https://www.familysearch.org/ark:/61903/1:1:SYNTH-3303',
      'browser',
      2026
    );
    expect(missingImageNumber.image_number).toBeNull();
    expect(missingImageNumber.image_number_note).toBeUndefined();

    const missingDgsNumber = normalizeRecordResponse(
      {
        persons: [{ id: 'p_1', principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] }],
        sourceDescriptions: [
          {
            id: 'sd_rec',
            resourceType: 'http://gedcomx.org/Record',
            fields: [{ type: 'FS_IMAGE_NBR', values: [{ text: '00042' }] }],
          },
          {
            id: 'sd_img',
            resourceType: 'http://gedcomx.org/DigitalArtifact',
            about: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-G123-456',
          },
        ],
      },
      'ark:/61903/1:1:SYNTH-3304',
      'https://www.familysearch.org/ark:/61903/1:1:SYNTH-3304',
      'browser',
      2026
    );
    expect(missingDgsNumber.dgs_number).toBeNull();
    expect(missingDgsNumber.image_number_note).toBeUndefined();
  });

  it('surfaces image_number_note in record CLI plain-text and JSON output, --help, and FAMILYSEARCH_GUIDE', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-fs-pass33-'));
    try {
      const recordPayload = {
        persons: [{ id: 'p_1', principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] }],
        sourceDescriptions: [
          {
            id: 'sd_rec',
            resourceType: 'http://gedcomx.org/Record',
            titles: [{ value: 'Synthetic County Births, 1890' }],
            fields: [
              { type: 'FS_DIGITAL_FILM_NBR', values: [{ text: '004123456' }] },
              { type: 'FS_IMAGE_NBR', values: [{ text: '00042' }] },
            ],
          },
          {
            id: 'sd_img',
            resourceType: 'http://gedcomx.org/DigitalArtifact',
            about: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-G123-456',
          },
        ],
      };

      const env = {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs_synth_pass33_token',
      };
      const fetchHandler = () =>
        new Response(JSON.stringify(recordPayload), {
          status: 200,
          headers: { 'content-type': 'application/x-gedcomx-v1+json' },
        });

      const textCap = makeTestContext({ env, fetchHandler });
      const textOutcome = await runFamilySearchCommand(['record', 'ark:/61903/1:1:SYNTH-3305'], textCap.ctx);
      expect(textOutcome.exitCode, textCap.stderr.join('\n')).toBe(0);
      expect(textCap.stdout.join('\n')).toContain('Image note: image_number (42) may be waypoint-local');

      const jsonCap = makeTestContext({ env, fetchHandler });
      const jsonOutcome = await runFamilySearchCommand(
        ['record', 'ark:/61903/1:1:SYNTH-3305', '--json'],
        jsonCap.ctx
      );
      expect(jsonOutcome.exitCode, jsonCap.stderr.join('\n')).toBe(0);
      const parsedJson = JSON.parse(jsonCap.stdout.join('\n')) as ReturnType<typeof normalizeRecordResponse>;
      expect(parsedJson.image_number).toBe('42');
      expect(parsedJson.dgs_number).toBe('004123456');
      expect(parsedJson.image_ark).toBe('ark:/61903/3:1:33SQ-G123-456');
      expect(parsedJson.image_number_note).toContain('waypoint-local');
      expect(parsedJson.image_number_note).toContain('download ark:/61903/3:1:33SQ-G123-456 [--offset N]');

      const helpCap = makeTestContext({ env });
      const helpOutcome = await runFamilySearchCommand(['record', '--help'], helpCap.ctx);
      expect(helpOutcome.exitCode).toBe(0);
      expect(helpCap.stdout.join('\n')).toContain('image_number_note?');
      expect(FAMILYSEARCH_GUIDE.body).toContain('image_number_note');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Between-Wave Pass #34: status --verify 404 fallback classification and CLI ergonomics', () => {
  it('classifies retired current-user 404 fallbacks as SESSION_EXPIRED and verifies active sessions via live current-user fallbacks', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pass34-status-verify-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    };

    // 1. Signed-out browser: /platform/users/current returns 401 and all fallback endpoints return 404.
    // Must report SESSION_EXPIRED (401), never NOT_FOUND (404).
    const seenExpiredUrls: string[] = [];
    const expiredHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://www.familysearch.org/tree/overview',
        fetchOverride: (url) => {
          seenExpiredUrls.push(url);
          if (url.endsWith('/platform/users/current')) {
            return {
              status: 401,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from('{"error":"unauthorized"}').toString('base64'),
            };
          }
          return {
            status: 404,
            url,
            contentType: 'text/plain',
            bodyBase64: Buffer.from('Not Found').toString('base64'),
          };
        },
      }),
    });
    const expiredCap = makeTestContext({ env });
    const expiredRes = await expiredHandler(
      ['status', '--mode', 'browser', '--cdp-url', 'http://127.0.0.1:9222', '--verify', '--json'],
      expiredCap.ctx
    );
    expect(expiredRes.exitCode).toBe(1);
    expect(JSON.parse(expiredCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
      status: 401,
    });
    expect(seenExpiredUrls).toEqual([
      'https://www.familysearch.org/platform/users/current',
      'https://www.familysearch.org/service/tree/tf/current-user',
      'https://www.familysearch.org/service/tree/tree-data/v8/current-user',
      'https://www.familysearch.org/service/tree/tree-data/current-user',
      'https://www.familysearch.org/platform/tree/current-person',
    ]);

    // 2. Signed-in browser: /platform/users/current returns 401, /service/tree/tf/current-user returns 200.
    const tfHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://www.familysearch.org/tree/overview',
        fetchOverride: (url) => {
          if (url.endsWith('/platform/users/current')) {
            return { status: 401, url, contentType: 'application/json', bodyBase64: '' };
          }
          if (url.endsWith('/service/tree/tf/current-user')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({ cisId: 'cis.user.77', displayName: 'Alex Garcia', personId: 'kwc1-234' })
              ).toString('base64'),
            };
          }
          return { status: 404, url, contentType: 'text/plain', bodyBase64: '' };
        },
      }),
    });
    const tfCap = makeTestContext({ env });
    const tfRes = await tfHandler(
      ['status', '--mode', 'browser', '--cdp-url', 'http://127.0.0.1:9222', '--verify', '--json'],
      tfCap.ctx
    );
    expect(tfRes.exitCode, tfCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(tfCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      verified: true,
      mode: 'browser',
      user: { id: 'cis.user.77', contact_name: 'Alex Garcia', person_id: 'KWC1-234' },
    });

    // 3. Signed-in browser falling back to /platform/tree/current-person GedcomX persons[] payload.
    const currentPersonHandler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://www.familysearch.org/tree/overview',
        fetchOverride: (url) => {
          if (url.endsWith('/platform/users/current')) {
            return { status: 401, url, contentType: 'application/json', bodyBase64: '' };
          }
          if (url.endsWith('/platform/tree/current-person')) {
            return {
              status: 200,
              url: 'https://www.familysearch.org/platform/tree/persons/KWC1-234',
              contentType: 'application/x-gedcomx-v1+json',
              bodyBase64: Buffer.from(
                JSON.stringify({ persons: [{ id: 'KWC1-234', display: { name: 'Zhang Wei' } }] })
              ).toString('base64'),
            };
          }
          return { status: 404, url, contentType: 'text/plain', bodyBase64: '' };
        },
      }),
    });
    const cpCap = makeTestContext({ env });
    const cpRes = await currentPersonHandler(
      ['status', '--mode', 'browser', '--cdp-url', 'http://127.0.0.1:9222', '--verify', '--json'],
      cpCap.ctx
    );
    expect(cpRes.exitCode, cpCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(cpCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      verified: true,
      user: { contact_name: 'Zhang Wei', person_id: 'KWC1-234' },
    });

    // 4. Signed-out 200 payload ({ authenticated: false }) reports SESSION_EXPIRED.
    const signedOut200Handler = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        landingUrl: 'https://www.familysearch.org/tree/overview',
        fetchOverride: (url) => {
          if (url.endsWith('/platform/users/current')) {
            return { status: 401, url, contentType: 'application/json', bodyBase64: '' };
          }
          if (url.endsWith('/service/tree/tf/current-user')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(JSON.stringify({ authenticated: false })).toString('base64'),
            };
          }
          return { status: 404, url, contentType: 'text/plain', bodyBase64: '' };
        },
      }),
    });
    const soCap = makeTestContext({ env });
    const soRes = await signedOut200Handler(
      ['status', '--mode', 'browser', '--cdp-url', 'http://127.0.0.1:9222', '--verify', '--json'],
      soCap.ctx
    );
    expect(soRes.exitCode).toBe(1);
    expect(JSON.parse(soCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
      requires_interactive_human: true,
    });
  });

  it('supports Wave 34 ergonomics: catalog <numeric-id> positional, download --dgs <DGS>, and search unknown-flag fail-fast', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pass34-ergonomics-');
    const authEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'tok_pass34',
    };

    // 1. catalog <numeric-id> positional routes directly to catalog item detail (/item/<ID>),
    // while pairing a numeric token with search filters (e.g. --place) stays in catalog search mode.
    const catalogUrls: string[] = [];
    const catalogFetch = async (url: string): Promise<Response> => {
      catalogUrls.push(url);
      if (url.includes('/service/search/catalog/item/513294')) {
        return new Response(
          JSON.stringify({
            id: 'koha:513294',
            title: 'Synthetic County Deed Records, 1850-1890',
            author: 'County Recorder',
            filmNotes: [{ digitalFilmNumber: '005165796', text: 'Deeds v. 1-3' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/service/search/catalog/v2/search')) {
        return new Response(
          JSON.stringify({
            total: 1,
            hits: [
              {
                id: 'koha:513294',
                title: 'Synthetic County 1880 Tax List',
                place: 'Springfield, Illinois',
                score: 1.0,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const bareIdCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
      fetchHandler: catalogFetch,
    });
    const bareIdRes = await runFamilySearchCommand(['catalog', '513294', '--json'], bareIdCap.ctx);
    expect(bareIdRes.exitCode, bareIdCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(bareIdCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'catalog_item',
      id: '513294',
      title: 'Synthetic County Deed Records, 1850-1890',
      dgs_numbers: ['005165796'],
    });
    expect(catalogUrls[0]).toContain('/service/search/catalog/item/513294');

    const withPlaceCap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
      fetchHandler: catalogFetch,
    });
    const withPlaceRes = await runFamilySearchCommand(
      ['catalog', '1880', '--place', 'Springfield, Illinois', '--json'],
      withPlaceCap.ctx
    );
    expect(withPlaceRes.exitCode, withPlaceCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(withPlaceCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      mode: 'catalog',
      total: 1,
    });
    expect(catalogUrls[1]).toContain('/service/search/catalog/v2/search');

    // 2. download --dgs <DGS> alias normalizes compound waypoint-qualified DGS and short DGS identically to dgs:<DGS>.
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const downloadFetch = async (url: string): Promise<Response> => {
      if (url.includes('005165796.005165796_00142')) {
        return new Response(
          JSON.stringify({
            apid: 'TH-900-1000-2000-142',
            name: '005165796_00142',
            order: 142,
            link: [
              {
                rel: 'stream-image-dist',
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-900-1000-2000-142/dist.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('005165796.005165796_00005')) {
        return new Response(
          JSON.stringify({
            apid: 'TH-900-1000-2000-005',
            name: '005165796_00005',
            order: 5,
            link: [
              {
                rel: 'stream-image-dist',
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-900-1000-2000-005/dist.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/dist.jpg')) {
        return new Response(jpegBytes, {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const compoundOut = path.join(tmpDir, 'compound-142.jpg');
    const compoundCap = makeTestContext({ env: authEnv, fetchHandler: downloadFetch });
    const compoundRes = await runFamilySearchCommand(
      ['download', '--dgs', '005165796_002_M9SC-D2K', '--image', '142', '--out', compoundOut, '--json'],
      compoundCap.ctx
    );
    expect(compoundRes.exitCode, compoundCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(compoundCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      output_path: compoundOut,
      dgs_number: '005165796',
      image_number: 142,
      bytes: jpegBytes.length,
    });
    expect(fs.readFileSync(compoundOut)).toEqual(jpegBytes);

    const shortOut = path.join(tmpDir, 'short-5.jpg');
    const shortCap = makeTestContext({ env: authEnv, fetchHandler: downloadFetch });
    const shortRes = await runFamilySearchCommand(
      ['download', '--dgs', '5165796', '--image', '5', '--out', shortOut, '--json'],
      shortCap.ctx
    );
    expect(shortRes.exitCode, shortCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(shortCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      dgs_number: '005165796',
      image_number: 5,
    });

    // Conflicting positional + --dgs and missing both fail fast with INVALID_ARGUMENT.
    const conflictCap = makeTestContext({ env: authEnv });
    const conflictRes = await runFamilySearchCommand(
      ['download', 'dgs:005165796', '--dgs', '005165796', '--image', '5', '--out', shortOut, '--json'],
      conflictCap.ctx
    );
    expect(conflictRes.exitCode).toBe(2);
    expect(JSON.parse(conflictCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const missingTargetCap = makeTestContext({ env: authEnv });
    const missingTargetRes = await runFamilySearchCommand(
      ['download', '--out', shortOut, '--json'],
      missingTargetCap.ctx
    );
    expect(missingTargetRes.exitCode).toBe(2);
    expect(JSON.parse(missingTargetCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    // 3. search unknown flags (--collection-id, --collection_id, or after --) fail fast with INVALID_ARGUMENT
    // and structured hint without issuing any HTTP request.
    let searchFetchCalls = 0;
    const neverCalledFetch = async (): Promise<Response> => {
      searchFetchCalls += 1;
      return new Response('{}', { status: 200 });
    };
    const unknownSearchCases: readonly { readonly argv: readonly string[]; readonly expectedFlag: string }[] =
      [
        {
          argv: ['search', '--scope', 'records', '--surname', 'Jones', '--collection-id', '123456', '--json'],
          expectedFlag: '--collection',
        },
        {
          argv: ['search', '--scope', 'records', '--surname', 'Jones', '--collection_id', '123456', '--json'],
          expectedFlag: '--collection',
        },
        {
          argv: [
            'search',
            '--scope',
            'records',
            '--surname',
            'Jones',
            '--',
            '--collection-id',
            '123456',
            '--json',
          ],
          expectedFlag: '--collection',
        },
      ];
    for (const c of unknownSearchCases) {
      const cap = makeTestContext({ env: authEnv, fetchHandler: neverCalledFetch });
      const res = await runFamilySearchCommand([...c.argv], cap.ctx);
      expect(res.exitCode).toBe(2);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        message: string;
        hint?: string;
      };
      expect(payload.ok).toBe(false);
      expect(payload.error_code).toBe('INVALID_ARGUMENT');
      expect(payload.message).toContain(`Did you mean ${c.expectedFlag}?`);
      expect(payload.hint).toContain(c.expectedFlag);
    }
    expect(searchFetchCalls).toBe(0);
  });
});

describe('Between-Wave Pass #35: catalog author/inclusive_dates extraction and broad event-year + relatives hint', () => {
  it('extracts author and inclusive_dates across Catalog v2 searchHits, fallback entries, and wiki mode', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pass35-cat-');
    const catalogPayload = {
      totalHits: 5,
      searchHits: [
        {
          metadataHit: {
            score: 12.5,
            metadata: {
              identifier: { value: 'https://www.familysearch.org/service/search/catalog/item/koha:700101' },
              title: [{ value: 'Synthetic County Probate Index', lang: 'en-US' }],
              author: [{ display_text: 'Sidney Jones' }, { fullname: 'Alex Garcia' }],
              coverage: [
                {
                  spatial: { original: 'Springfield, Illinois' },
                  temporal: { original: '1850-1916' },
                },
              ],
            },
          },
        },
        {
          metadataHit: {
            score: 10.2,
            metadata: {
              identifier: { value: 'koha:700102' },
              title: [{ value: 'Synthetic Parish Register', lang: 'en-US' }],
              contributors: [{ names: [{ value: 'Zhang Wei', lang: 'en-US' }] }],
              coverage: [{ temporal: { formal: '+1820/+1895' } }],
            },
          },
        },
        {
          metadataHit: {
            score: 9.1,
            metadata: {
              identifier: { value: 'koha:700103' },
              title: 'Synthetic Deed Book',
              attribution: { contributor: { givenName: 'Jordan', surname: 'Taylor' } },
              coverage: [{ temporal: { from: '1840', to: '1888' } }],
            },
          },
        },
        {
          metadataHit: {
            score: 8.4,
            authorName: 'Morgan Lee',
            metadata: {
              identifier: { value: 'koha:700104' },
              title: 'Synthetic Microfilm Roll',
              film_note: [
                {
                  digital_film_no: '005165796',
                  inclusive_dates: '1870-1905',
                },
              ],
            },
          },
        },
        {
          metadataHit: {
            score: 7.0,
            metadata: {
              identifier: { value: 'koha:700105' },
              title: 'Synthetic Undated Ledger',
              coverage: [{ spatial: { original: 'Riverdale, Ohio' }, temporal: {} }],
            },
          },
        },
      ],
    };

    const parsed = normalizeCatalogResponse(
      catalogPayload,
      { place: 'Springfield, Illinois', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(parsed.items.map((item) => [item.id, item.author, item.inclusive_dates])).toEqual([
      ['700101', 'Sidney Jones; Alex Garcia', '1850-1916'],
      ['700102', 'Zhang Wei', '1820-1895'],
      ['700103', 'Jordan Taylor', '1840-1888'],
      ['700104', 'Morgan Lee', '1870-1905'],
      ['700105', null, null],
    ]);

    const fallback = normalizeCatalogResponse(
      {
        total: 1,
        entries: [
          {
            id: '700201',
            title: 'Fallback Tax Roll',
            authorDisplay: 'Casey Brooks',
            inclusiveDates: '1861-1875',
          },
        ],
      },
      { query: 'Tax', wiki: false, limit: 5 },
      'production',
      'public'
    );
    expect(fallback.items[0]?.author).toBe('Casey Brooks');
    expect(fallback.items[0]?.inclusive_dates).toBe('1861-1875');

    const wiki = normalizeCatalogResponse(
      {
        query: {
          searchinfo: { totalhits: 1 },
          search: [{ pageid: 42, title: 'Synthetic County, Illinois Genealogy', snippet: 'Records guide' }],
        },
      },
      { query: 'Synthetic County', wiki: true, limit: 5 },
      'production',
      'public'
    );
    expect(wiki.items[0]?.inclusive_dates).toBeNull();

    // CLI text output renders extracted inclusive_dates alongside place and author.
    const cap = makeTestContext({
      env: { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir },
      fetchHandler: () =>
        new Response(JSON.stringify(catalogPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const res = await runFamilySearchCommand(['catalog', '--place', 'Springfield, Illinois'], cap.ctx);
    expect(res.exitCode, cap.stderr.join('\n')).toBe(0);
    const out = cap.stdout.join('\n');
    expect(out).toContain('1850-1916');
    expect(out).toContain('Sidney Jones; Alex Garcia');
  });

  it('keeps q.anyDate.require=on and emits an --exact-year hint when records search combines --event-year and relative filters with >100 hits', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pass35-search-');
    const authEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-token',
    };

    const broadParams = {
      scope: 'records' as const,
      surname: 'Jones',
      eventYear: '1880',
      spouseGiven: 'Alex',
      limit: 10,
    };
    const qs = buildSearchQueryParams(broadParams);
    expect(qs.get('q.anyDate.from')).toBe('1880');
    expect(qs.get('q.anyDate.to')).toBe('1880');
    expect(qs.get('q.anyDate.require')).toBe('on');
    expect(qs.has('q.anyDate.exact')).toBe(false);
    expect(qs.get('q.spouseGivenName')).toBe('Alex');

    const broadRes = normalizeSearchResponse(
      { results: 250, entries: [] },
      broadParams,
      'production',
      'oauth'
    );
    expect(broadRes.hint).toContain('--exact-year');
    expect(broadRes.warnings).toContain(broadRes.hint);

    // Also triggers for --father-given and --mother-given when total > 100.
    for (const rel of [{ fatherGiven: 'Sidney' }, { motherGiven: 'Zhang' }] as const) {
      const res = normalizeSearchResponse(
        { results: 101, entries: [] },
        { scope: 'records', surname: 'Jones', eventYear: '1880', ...rel, limit: 10 },
        'production',
        'oauth'
      );
      expect(res.hint).toContain('--exact-year');
    }

    // Does NOT trigger when total <= 100, when --exact-year or --exact is set, without relatives, or on tree scope.
    const smallRes = normalizeSearchResponse(
      { results: 100, entries: [] },
      broadParams,
      'production',
      'oauth'
    );
    expect(smallRes.hint).toBeUndefined();
    expect(smallRes.warnings).toEqual([]);

    const exactYearRes = normalizeSearchResponse(
      { results: 500, entries: [] },
      { ...broadParams, exactYear: true },
      'production',
      'oauth'
    );
    expect(exactYearRes.hint).toBeUndefined();
    expect(exactYearRes.warnings).toEqual([]);

    const exactAllRes = normalizeSearchResponse(
      { results: 500, entries: [] },
      { ...broadParams, exact: true },
      'production',
      'oauth'
    );
    expect(exactAllRes.hint).toBeUndefined();
    expect(exactAllRes.warnings).toEqual([]);

    const noRelativeRes = normalizeSearchResponse(
      { results: 500, entries: [] },
      { scope: 'records', surname: 'Jones', eventYear: '1880', limit: 10 },
      'production',
      'oauth'
    );
    expect(noRelativeRes.hint).toBeUndefined();
    expect(noRelativeRes.warnings).toEqual([]);

    const treeRes = normalizeSearchResponse(
      { results: 500, entries: [] },
      { ...broadParams, scope: 'tree' },
      'production',
      'oauth'
    );
    expect(treeRes.hint).toBeUndefined();
    expect(treeRes.warnings).toEqual([]);

    // End-to-end CLI JSON check.
    let seenUrl = '';
    const cap = makeTestContext({
      env: authEnv,
      fetchHandler: (url) => {
        seenUrl = url;
        return new Response(JSON.stringify({ results: 412, entries: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const cliRes = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--surname',
        'Jones',
        '--event-year',
        '1880',
        '--spouse-given',
        'Alex',
        '--mode',
        'oauth',
        '--json',
      ],
      cap.ctx
    );
    expect(cliRes.exitCode, cap.stderr.join('\n')).toBe(0);
    expect(seenUrl).toContain('q.anyDate.require=on');
    const json = JSON.parse(cap.stdout.join('\n')) as {
      ok: boolean;
      total: number;
      hint?: string;
      warnings: string[];
    };
    expect(json.ok).toBe(true);
    expect(json.total).toBe(412);
    expect(json.hint).toContain('--exact-year');
    expect(json.warnings).toContain(json.hint);
  });
});

describe('Between-Wave Pass #36: catalog title inclusive_dates fallback, broad --place hint, and record relationship facts', () => {
  it('falls back to plausible year ranges in catalog titles while ignoring volume/ID numbers and undated titles', () => {
    const catalogPayload = {
      totalHits: 10,
      searchHits: [
        {
          metadataHit: {
            score: 14.0,
            metadata: {
              identifier: { value: 'koha:800101' },
              title: [{ value: 'Index to wills, 1860-1990', lang: 'en-US' }],
            },
          },
        },
        {
          metadataHit: {
            score: 13.0,
            metadata: {
              identifier: { value: 'koha:800102' },
              title: [{ value: 'Parish registers, 1645\u20131832', lang: 'en-US' }],
            },
          },
        },
        {
          metadataHit: {
            score: 12.0,
            metadata: {
              identifier: { value: 'koha:800103' },
              title: 'County probate dockets, 1840 to 1895',
            },
          },
        },
        {
          metadataHit: {
            score: 11.0,
            metadata: {
              identifier: { value: 'koha:800104' },
              title: 'Tax assessments, ca. 1785-1830',
            },
          },
        },
        {
          metadataHit: {
            score: 10.5,
            metadata: {
              identifier: { value: 'koha:800105' },
              title: 'Burial permits, 1918-1947',
              coverage: [{ temporal: { original: '1915-1950' } }],
            },
          },
        },
        {
          metadataHit: {
            score: 9.0,
            metadata: {
              identifier: { value: 'koha:800106' },
              title: 'Deed books, vol. 1500-1520',
            },
          },
        },
        {
          metadataHit: {
            score: 8.5,
            metadata: {
              identifier: { value: 'koha:800107' },
              title: 'Catalog item no. 1800-1850',
            },
          },
        },
        {
          metadataHit: {
            score: 8.0,
            metadata: {
              identifier: { value: 'koha:800108' },
              title: 'Synthetic records, 1250-1390 and 2105-2150 and 1950-1850',
            },
          },
        },
        {
          metadataHit: {
            score: 7.5,
            metadata: {
              identifier: { value: 'koha:800109' },
              title: '1880 Federal Census Index',
            },
          },
        },
        {
          metadataHit: {
            score: 7.0,
            metadata: {
              identifier: { value: 'koha:800110' },
              title: 'Synthetic General Land Index',
            },
          },
        },
      ],
    };

    const parsed = normalizeCatalogResponse(
      catalogPayload,
      { place: 'Springfield, Illinois', wiki: false, limit: 20 },
      'production',
      'public'
    );
    expect(parsed.items.map((item) => [item.id, item.inclusive_dates])).toEqual([
      ['800101', '1860-1990'],
      ['800102', '1645-1832'],
      ['800103', '1840-1895'],
      ['800104', 'ca. 1785-1830'],
      ['800105', '1915-1950'],
      ['800106', null],
      ['800107', null],
      ['800108', null],
      ['800109', null],
      ['800110', null],
    ]);

    const fallbackEntries = normalizeCatalogResponse(
      {
        total: 1,
        entries: [{ id: '800201', title: 'Marriage licenses, 1872\u20131910' }],
      },
      { place: 'Springfield, Illinois', wiki: false, limit: 5 },
      'production',
      'public'
    );
    expect(fallbackEntries.items[0]?.inclusive_dates).toBe('1872-1910');
  });

  it('emits an --exact-place hint on broad records searches with --place without --exact-place while preserving higher-priority hints', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pass36-place-');
    const authEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-token',
    };

    const broadPlaceParams = {
      scope: 'records' as const,
      surname: 'Jones',
      place: 'Sangamon, Illinois',
      eventType: 'Birth',
      eventYear: '1880',
      exactYear: true,
      limit: 10,
    };
    const broadPlaceRes = normalizeSearchResponse(
      { results: 240, entries: [] },
      broadPlaceParams,
      'production',
      'oauth'
    );
    expect(broadPlaceRes.hint).toContain('--exact-place');
    expect(broadPlaceRes.hint).toContain('--collection <ID>');
    expect(broadPlaceRes.warnings).toContain(broadPlaceRes.hint);

    // Also works with --event-place alias when total > 100.
    const eventPlaceRes = normalizeSearchResponse(
      { results: 101, entries: [] },
      { scope: 'records', surname: 'Jones', eventPlace: 'Springfield, Illinois', limit: 10 },
      'production',
      'oauth'
    );
    expect(eventPlaceRes.hint).toContain('--exact-place');
    expect(eventPlaceRes.warnings).toContain(eventPlaceRes.hint);

    // Higher-priority --exact-year hint takes precedence when both conditions hold.
    const priorityRes = normalizeSearchResponse(
      { results: 300, entries: [] },
      {
        scope: 'records',
        surname: 'Jones',
        place: 'Sangamon, Illinois',
        eventYear: '1880',
        spouseGiven: 'Alex',
        limit: 10,
      },
      'production',
      'oauth'
    );
    expect(priorityRes.hint).toContain('--exact-year');
    expect(priorityRes.warnings).toContain(priorityRes.hint);

    // Does NOT trigger when total <= 100, when --exact-place or --exact is set, without place, or on tree scope.
    expect(
      normalizeSearchResponse({ results: 100, entries: [] }, broadPlaceParams, 'production', 'oauth').hint
    ).toBeUndefined();
    expect(
      normalizeSearchResponse(
        { results: 400, entries: [] },
        { ...broadPlaceParams, exactPlace: true },
        'production',
        'oauth'
      ).hint
    ).toBeUndefined();
    expect(
      normalizeSearchResponse(
        { results: 400, entries: [] },
        { ...broadPlaceParams, exact: true },
        'production',
        'oauth'
      ).hint
    ).toBeUndefined();
    expect(
      normalizeSearchResponse(
        { results: 400, entries: [] },
        { scope: 'records', surname: 'Jones', eventYear: '1880', exactYear: true, limit: 10 },
        'production',
        'oauth'
      ).hint
    ).toBeUndefined();
    expect(
      normalizeSearchResponse(
        { results: 400, entries: [] },
        { scope: 'tree', surname: 'Jones', place: 'Sangamon, Illinois', limit: 10 },
        'production',
        'oauth'
      ).hint
    ).toBeUndefined();

    // End-to-end CLI JSON check.
    const cap = makeTestContext({
      env: authEnv,
      fetchHandler: () =>
        new Response(JSON.stringify({ results: 315, entries: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const cliRes = await runFamilySearchCommand(
      [
        'search',
        '--scope',
        'records',
        '--surname',
        'Jones',
        '--place',
        'Sangamon, Illinois',
        '--event-type',
        'Birth',
        '--event-year',
        '1880',
        '--exact-year',
        '--mode',
        'oauth',
        '--json',
      ],
      cap.ctx
    );
    expect(cliRes.exitCode, cap.stderr.join('\n')).toBe(0);
    const json = JSON.parse(cap.stdout.join('\n')) as {
      ok: boolean;
      total: number;
      hint?: string;
      warnings: string[];
    };
    expect(json.ok).toBe(true);
    expect(json.total).toBe(315);
    expect(json.hint).toContain('--exact-place');
    expect(json.warnings).toContain(json.hint);
  });

  it('surfaces Couple relationship facts and normalized/event vital facts on participating persons without fabricating missing facts', () => {
    const coupleMarriagePayload = {
      description: '#sd_p1',
      sourceDescriptions: [
        {
          id: 'sd_p1',
          about: '#p1',
          titles: [{ value: 'County Marriages Entry for Sidney Jones and Alex Garcia' }],
        },
      ],
      persons: [
        {
          id: 'p1',
          principal: true,
          identifiers: {
            'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:SYN1-1892'],
          },
          names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
        },
        {
          id: 'p2',
          principal: false,
          identifiers: {
            'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:SYN2-1892'],
          },
          names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }],
        },
        {
          id: 'p3',
          principal: false,
          names: [{ nameForms: [{ fullText: 'Zhang Wei' }] }],
        },
      ],
      relationships: [
        {
          type: 'http://gedcomx.org/Couple',
          person1: { resource: '#p1' },
          person2: { resource: '#p2' },
          facts: [
            {
              type: 'http://gedcomx.org/Marriage',
              date: { normalized: [{ value: '14 Jun 1892' }] },
              place: { normalized: [{ value: 'Springfield, Sangamon, Illinois' }] },
            },
          ],
        },
        {
          type: 'http://gedcomx.org/ParentChild',
          person1: { resource: '#p3' },
          person2: { resource: '#p1' },
          facts: [{ type: 'http://gedcomx.org/BiologicalParent', value: 'Father' }],
        },
      ],
    };

    const marriageRec = normalizeRecordResponse(
      coupleMarriagePayload,
      'ark:/61903/1:1:SYN1-1892',
      'https://www.familysearch.org/ark:/61903/1:1:SYN1-1892',
      'oauth',
      2026
    );
    expect(marriageRec.event_type).toBe('Marriage');
    expect(marriageRec.event_date).toBe('14 Jun 1892');
    expect(marriageRec.event_place).toBe('Springfield, Sangamon, Illinois');
    expect(marriageRec.principal?.facts).toEqual([
      { type: 'Marriage', date: '14 Jun 1892', place: 'Springfield, Sangamon, Illinois', value: null },
    ]);
    expect(marriageRec.queried_person?.facts).toEqual(marriageRec.principal?.facts);
    expect(marriageRec.persons[1]?.facts).toEqual(marriageRec.principal?.facts);
    // Non-couple person does NOT receive Couple marriage facts or ParentChild facts.
    expect(marriageRec.persons[2]?.facts).toEqual([]);
    expect(marriageRec.relationship_facts).toHaveLength(2);

    // Deduplicates when a person already carries the exact same Marriage fact as the Couple relationship.
    const dedupRec = normalizeRecordResponse(
      {
        persons: [
          {
            id: 'p1',
            principal: true,
            names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
            facts: [
              {
                type: 'http://gedcomx.org/Marriage',
                date: { original: '14 Jun 1892' },
                place: { original: 'Springfield, Illinois' },
              },
            ],
          },
          { id: 'p2', names: [{ nameForms: [{ fullText: 'Alex Garcia' }] }] },
        ],
        relationships: [
          {
            type: 'http://gedcomx.org/Couple',
            person1: { resourceId: 'p1' },
            person2: { resourceId: 'p2' },
            facts: [
              {
                type: 'http://gedcomx.org/Marriage',
                date: { original: '14 Jun 1892' },
                place: { original: 'Springfield, Illinois' },
              },
            ],
          },
        ],
      },
      'ark:/61903/1:1:SYND-1892',
      'https://www.familysearch.org/ark:/61903/1:1:SYND-1892',
      'oauth',
      2026
    );
    expect(dedupRec.principal?.facts).toEqual([
      { type: 'Marriage', date: '14 Jun 1892', place: 'Springfield, Illinois', value: null },
    ]);
    expect(dedupRec.persons[1]?.facts).toEqual([
      { type: 'Marriage', date: '14 Jun 1892', place: 'Springfield, Illinois', value: null },
    ]);

    // Extracts root-level GedcomX events[] linked via roles[].person and keeps empty records empty.
    const eventRec = normalizeRecordResponse(
      {
        persons: [{ id: 'p1', principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] }],
        events: [
          {
            type: 'http://gedcomx.org/Birth',
            date: { original: '03 Apr 1875' },
            place: { original: 'Springfield, Illinois' },
            roles: [{ person: { resource: '#p1' }, type: 'http://gedcomx.org/Principal' }],
          },
        ],
      },
      'ark:/61903/1:1:SYNE-1875',
      'https://www.familysearch.org/ark:/61903/1:1:SYNE-1875',
      'oauth',
      2026
    );
    expect(eventRec.principal?.facts).toEqual([
      { type: 'Birth', date: '03 Apr 1875', place: 'Springfield, Illinois', value: null },
    ]);
    expect(eventRec.event_type).toBe('Birth');
    expect(eventRec.event_date).toBe('03 Apr 1875');

    // Never fabricates facts when neither persons, relationships, nor events contain facts.
    const emptyRec = normalizeRecordResponse(
      {
        persons: [{ id: 'p1', principal: true, names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }] }],
      },
      'ark:/61903/1:1:SYNO-0000',
      'https://www.familysearch.org/ark:/61903/1:1:SYNO-0000',
      'oauth',
      2026
    );
    expect(emptyRec.principal?.facts).toEqual([]);
    expect(emptyRec.event_type).toBeNull();
    expect(emptyRec.event_date).toBeNull();
  });
});

describe('Between-Wave Pass #37: film --dgs alias and bridge idle/Allow documentation', () => {
  it('accepts --dgs <DGS> on film, normalizes short and compound waypoint-qualified DGS strings, and rejects conflicting positional + --dgs inputs', async () => {
    const tmpDir = makeTempDir('kinloom-fs-p37-film-dgs-');
    const authEnv: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir };
    saveSession(authEnv, {
      schema: 1,
      mode: 'oauth',
      env: 'production',
      client_id: 'synthetic-app-key',
      access_token: 'synthetic-token',
      token_type: 'Bearer',
      obtained_at: '2026-12-07T00:00:00Z',
    });

    const requestedUrls: string[] = [];
    const filmFetch = async (url: string): Promise<Response> => {
      requestedUrls.push(url);
      if (url.includes('/das/v2/dgs%3A001234567/children')) {
        return new Response(
          JSON.stringify({
            apid: 'TH-900-1000-2000-001',
            children: [
              {
                apid: 'TH-900-1000-2000-101',
                name: '001234567_00001',
                order: 1,
                permission: 'ThemisPrmAnyone',
              },
              {
                apid: 'TH-900-1000-2000-102',
                name: '001234567_00002',
                order: 2,
                permission: 'ThemisPrmAnyone',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/das/v2/dgs%3A001234567')) {
        return new Response(
          JSON.stringify({
            apid: 'TH-900-1000-2000-001',
            name: '001234567',
            permission: 'ThemisPrmAnyone',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/das/v2/dgs%3A005165796/children')) {
        return new Response(
          JSON.stringify({
            apid: 'TH-900-1000-3000-001',
            children: [
              {
                apid: 'TH-900-1000-3000-101',
                name: '005165796_00001',
                order: 1,
                permission: 'ThemisPrmAnyone',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/das/v2/dgs%3A005165796')) {
        return new Response(
          JSON.stringify({
            apid: 'TH-900-1000-3000-001',
            name: '005165796',
            permission: 'ThemisPrmAnyone',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    // 1. Bare 9-digit DGS via --dgs
    const bareCap = makeTestContext({ env: authEnv, fetchHandler: filmFetch });
    const bareRes = await runFamilySearchCommand(
      ['film', '--dgs', '001234567', '--start', '1', '--limit', '2', '--json'],
      bareCap.ctx
    );
    expect(bareRes.exitCode, bareCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(bareCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      dgs_number: '001234567',
      total_images: 2,
      returned: 2,
      frames: [
        { image_number: 1, locator: 'dgs:001234567.001234567_00001' },
        { image_number: 2, locator: 'dgs:001234567.001234567_00002' },
      ],
    });

    // 2. Short DGS via --dgs pads leading zeros identically to positional <DGS>
    const shortCap = makeTestContext({ env: authEnv, fetchHandler: filmFetch });
    const shortRes = await runFamilySearchCommand(
      ['film', '--dgs', '1234567', '--limit', '1', '--json'],
      shortCap.ctx
    );
    expect(shortRes.exitCode, shortCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(shortCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      dgs_number: '001234567',
      returned: 1,
    });

    // 3. Compound waypoint-qualified DGS (and dgs:-prefixed form) normalizes identically via --dgs
    for (const rawDgs of ['005165796_002_M9SC-D2K', 'dgs:005165796_002_M9SC-D2K']) {
      const compCap = makeTestContext({ env: authEnv, fetchHandler: filmFetch });
      const compRes = await runFamilySearchCommand(
        ['film', '--dgs', rawDgs, '--limit', '1', '--json'],
        compCap.ctx
      );
      expect(compRes.exitCode, compCap.stderr.join('\n')).toBe(0);
      expect(JSON.parse(compCap.stdout.join('\n'))).toMatchObject({
        ok: true,
        dgs_number: '005165796',
        total_images: 1,
        returned: 1,
      });
    }

    // 4. Conflicting positional + --dgs, missing target, blank --dgs, and non-DGS --dgs fail fast with exit 2 and zero HTTP calls
    const countBeforeErrors = requestedUrls.length;
    const errorCases: readonly (readonly string[])[] = [
      ['film', '001234567', '--dgs', '001234567', '--json'],
      ['film', '001234567', '--dgs', '005165796', '--json'],
      ['film', '--json'],
      ['film', '--dgs', '   ', '--json'],
      ['film', '--dgs', 'ark:/61903/3:1:33SQ-SYNTH-001', '--json'],
    ];
    for (const argv of errorCases) {
      const errCap = makeTestContext({ env: authEnv, fetchHandler: filmFetch });
      const errRes = await runFamilySearchCommand([...argv], errCap.ctx);
      expect(errRes.exitCode, argv.join(' ')).toBe(2);
      expect(JSON.parse(errCap.stdout.join('\n'))).toMatchObject({
        ok: false,
        error_code: 'INVALID_ARGUMENT',
      });
    }
    expect(requestedUrls.length).toBe(countBeforeErrors);

    // 5. film --help and FAMILYSEARCH_GUIDE document --dgs on film and 4h bridge idle timeout / Chrome-Allow flag
    const helpCap = makeTestContext({ env: authEnv });
    expect((await runFamilySearchCommand(['film', '--help'], helpCap.ctx)).exitCode).toBe(0);
    const filmHelp = helpCap.stdout.join('\n');
    expect(filmHelp).toContain('[<DGS_OR_3_1_ARK_OR_TH_APID> | --dgs <DGS> | --ark <ARK_OR_URL>]');
    expect(filmHelp).toContain('--dgs');

    expect(FAMILYSEARCH_GUIDE.body).toContain('film --dgs 007621645');
    expect(FAMILYSEARCH_GUIDE.body).toContain('4 hours (`14400000` ms)');
    expect(FAMILYSEARCH_GUIDE.body).toContain('`requires_interactive_human: true`');
  });
});

describe('Between-Wave Pass #39: download resolved path and familysearch --version', () => {
  it('includes resolved path alongside output_path in download --out/--output --json output and documents path in help', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pass39-download-');
    const authEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-oauth-token',
    };
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

    const fetchHandler = (url: string): Response => {
      if (url === 'https://api.familysearch.org/platform/memories/memories/44556677') {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              {
                id: '44556677',
                about: 'https://sg30p0.familysearchcdn.org/service/memories/44556677.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://sg30p0.familysearchcdn.org/service/memories/44556677.jpg') {
        return new Response(fakeJpeg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }
      return new Response('Not Found', { status: 404 });
    };

    const relativeCap = makeTestContext({ env: authEnv, cwd: tmpDir, fetchHandler });
    const relativeRes = await runFamilySearchCommand(
      ['download', '44556677', '--out', './scans/synthetic-memory.jpg', '--mode', 'oauth', '--json'],
      relativeCap.ctx
    );
    expect(relativeRes.exitCode, relativeCap.stdout.join('\n') || relativeCap.stderr.join('\n')).toBe(0);
    const expectedResolved = path.join(tmpDir, 'scans', 'synthetic-memory.jpg');
    expect(fs.readFileSync(expectedResolved)).toEqual(fakeJpeg);
    expect(JSON.parse(relativeCap.stdout.join('\n'))).toEqual({
      ok: true,
      source_url: 'https://sg30p0.familysearchcdn.org/service/memories/44556677.jpg',
      path: expectedResolved,
      output_path: expectedResolved,
      bytes: fakeJpeg.length,
      sha256: crypto.createHash('sha256').update(fakeJpeg).digest('hex'),
      content_type: 'image/jpeg',
      extension_mismatch: false,
      suggested_extension: null,
      ark: null,
      dgs_number: null,
      image_number: null,
      viewer_url: null,
      transport: 'oauth',
    });

    const aliasOut = path.join(tmpDir, 'alias-output.jpg');
    const aliasCap = makeTestContext({ env: authEnv, cwd: tmpDir, fetchHandler });
    const aliasRes = await runFamilySearchCommand(
      ['download', 'memory:44556677', '--output', aliasOut, '--mode', 'oauth', '--json'],
      aliasCap.ctx
    );
    expect(aliasRes.exitCode, aliasCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(aliasCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      path: aliasOut,
      output_path: aliasOut,
      bytes: fakeJpeg.length,
    });

    const helpCap = makeTestContext({ env: authEnv });
    expect((await runFamilySearchCommand(['download', '--help'], helpCap.ctx)).exitCode).toBe(0);
    const downloadHelp = helpCap.stdout.join('\n');
    expect(downloadHelp).toContain('resolved path (and output_path)');
    expect(FAMILYSEARCH_GUIDE.body).toContain('returning `path` (and `output_path`)');
  });

  it('prints CLI package version cleanly for familysearch --version and -V with optional --json', async () => {
    const pkgJson = JSON.parse(
      fs.readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')
    ) as { version: string };
    const expectedVersion = pkgJson.version;
    expect(getCliPackageVersion()).toBe(expectedVersion);

    for (const args of [['--version'], ['-V'], ['-v']]) {
      const cap = makeTestContext({});
      const res = await runFamilySearchCommand(args, cap.ctx);
      expect(res.exitCode, cap.stderr.join('\n')).toBe(0);
      expect(cap.stderr).toEqual([]);
      expect(cap.stdout).toEqual([expectedVersion]);
    }

    for (const args of [
      ['--version', '--json'],
      ['-V', '--json'],
      ['-v', '--json'],
      ['--json', '--version'],
      ['--json', '-V'],
    ]) {
      const cap = makeTestContext({});
      const res = await runFamilySearchCommand(args, cap.ctx);
      expect(res.exitCode, cap.stderr.join('\n')).toBe(0);
      expect(cap.stderr).toEqual([]);
      expect(cap.stdout).toEqual([JSON.stringify({ version: expectedVersion })]);
    }

    // End-to-end through runCli matching root `kinloom --version`.
    const tmpDir = makeTempDir('kinloom-fs-pass39-version-');
    const prevTelemetry = process.env['KINLOOM_TELEMETRY_FILE'];
    process.env['KINLOOM_TELEMETRY_FILE'] = path.join(tmpDir, 'calls.jsonl');
    try {
      const plainOut: string[] = [];
      const plainErr: string[] = [];
      const plainCode = await runCli(['familysearch', '--version'], {
        io: { stdout: (l) => plainOut.push(l), stderr: (l) => plainErr.push(l) },
      });
      expect(plainCode).toBe(0);
      expect(plainErr).toEqual([]);
      expect(plainOut).toEqual([expectedVersion]);

      const jsonOut: string[] = [];
      const jsonErr: string[] = [];
      const jsonCode = await runCli(['familysearch', '-V', '--json'], {
        io: { stdout: (l) => jsonOut.push(l), stderr: (l) => jsonErr.push(l) },
      });
      expect(jsonCode).toBe(0);
      expect(jsonErr).toEqual([]);
      expect(jsonOut).toEqual([JSON.stringify({ version: expectedVersion })]);
    } finally {
      if (prevTelemetry === undefined) {
        delete process.env['KINLOOM_TELEMETRY_FILE'];
      } else {
        process.env['KINLOOM_TELEMETRY_FILE'] = prevTelemetry;
      }
    }

    // Unknown extra options alongside --version fail cleanly with exit 2.
    const badPlainCap = makeTestContext({});
    const badPlainRes = await runFamilySearchCommand(['--version', '--bogus'], badPlainCap.ctx);
    expect(badPlainRes.exitCode).toBe(2);
    expect(badPlainCap.stderr.join('\n')).toContain('--bogus');

    const badJsonCap = makeTestContext({});
    const badJsonRes = await runFamilySearchCommand(['--version', '--bogus', '--json'], badJsonCap.ctx);
    expect(badJsonRes.exitCode).toBe(2);
    expect(JSON.parse(badJsonCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });

    const rootHelpCap = makeTestContext({});
    expect((await runFamilySearchCommand(['--help'], rootHelpCap.ctx)).exitCode).toBe(0);
    expect(rootHelpCap.stdout.join('\n')).toContain('--version');
  });
});

describe('Between-Wave Pass #40: search flag hints, catalog truncation hint, and record principal_name', () => {
  it('keeps search --given/--given-name consistent and emits targeted year-range typo hints', async () => {
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass40-search' };
    const seenUrls: string[] = [];
    const fetchHandler = async (url: string): Promise<Response> => {
      seenUrls.push(url);
      return new Response(JSON.stringify({ results: 0, entries: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const helpCap = makeTestContext({ env: authEnv });
    expect((await runFamilySearchCommand(['search', '--help'], helpCap.ctx)).exitCode).toBe(0);
    const searchHelp = helpCap.stdout.join('\n');
    expect(searchHelp).toContain('--given, --given-name <NAME>');
    expect(searchHelp).toContain('--given-name is an alias');
    expect(searchHelp).toContain('[--given|--given-name NAME]');

    const givenCap = makeTestContext({ env: authEnv, fetchHandler });
    const givenRes = await runFamilySearchCommand(
      ['search', '--scope', 'records', '--given', 'Jane', '--surname', 'Doe', '--json'],
      givenCap.ctx
    );
    expect(givenRes.exitCode, givenCap.stderr.join('\n')).toBe(0);

    const aliasCap = makeTestContext({ env: authEnv, fetchHandler });
    const aliasRes = await runFamilySearchCommand(
      ['search', '--scope', 'records', '--given-name', 'Jane', '--surname', 'Doe', '--json'],
      aliasCap.ctx
    );
    expect(aliasRes.exitCode, aliasCap.stderr.join('\n')).toBe(0);
    expect(seenUrls).toHaveLength(2);
    expect(seenUrls[1]).toBe(seenUrls[0]);

    const typoCases: readonly {
      readonly flag: string;
      readonly value: string;
      readonly expectedDidYouMean: string;
      readonly expectedHint: string;
    }[] = [
      {
        flag: '--birth-year-range',
        value: '1880-1890',
        expectedDidYouMean: 'Did you mean --birth-year <YYYY-YYYY>?',
        expectedHint: 'Use --birth-year <YYYY-YYYY> instead of --birth-year-range.',
      },
      {
        flag: '--death-year-range',
        value: '1930-1940',
        expectedDidYouMean: 'Did you mean --death-year <YYYY-YYYY>?',
        expectedHint: 'Use --death-year <YYYY-YYYY> instead of --death-year-range.',
      },
      {
        flag: '--marriage-year-range',
        value: '1900-1910',
        expectedDidYouMean: 'Did you mean --event-type Marriage --event-year <YYYY-YYYY>?',
        expectedHint: 'Use --event-type Marriage --event-year <YYYY-YYYY> instead of --marriage-year-range.',
      },
      {
        flag: '--collection-id',
        value: '1234567',
        expectedDidYouMean: 'Did you mean --collection?',
        expectedHint: 'Use --collection instead of --collection-id.',
      },
    ];

    for (const tc of typoCases) {
      const cap = makeTestContext({ env: authEnv });
      const res = await runFamilySearchCommand(
        ['search', '--surname', 'Doe', tc.flag, tc.value, '--json'],
        cap.ctx
      );
      expect(res.exitCode).toBe(2);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        message: string;
        hint: string;
      };
      expect(payload.ok).toBe(false);
      expect(payload.error_code).toBe('INVALID_ARGUMENT');
      expect(payload.message).toContain(tc.expectedDidYouMean);
      expect(payload.hint).toBe(tc.expectedHint);
    }

    const emptyCap = makeTestContext({ env: authEnv });
    const emptyRes = await runFamilySearchCommand(['search', '--json'], emptyCap.ctx);
    expect(emptyRes.exitCode).toBe(2);
    expect((JSON.parse(emptyCap.stdout.join('\n')) as { message: string }).message).toContain(
      '--given (--given-name)'
    );
  });

  it('emits additive catalog truncation hint in JSON and text only when total exceeds returned items', async () => {
    const buildCatalogHit = (index: number) => ({
      metadataHit: {
        score: 100 - index,
        metadata: {
          identifier: { value: `koha:${900000 + index}` },
          title: `Example County Records Vol ${index + 1}`,
          place: 'Example County, Example State',
        },
      },
    });

    const truncatedFetch = async (): Promise<Response> =>
      new Response(
        JSON.stringify({
          totalHits: 100,
          searchHits: Array.from({ length: 10 }, (_, idx) => buildCatalogHit(idx)),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    const truncJsonCap = makeTestContext({ env: {}, fetchHandler: truncatedFetch });
    const truncJsonRes = await runFamilySearchCommand(
      ['catalog', '--place', 'Example County', '--limit', '10', '--json'],
      truncJsonCap.ctx
    );
    expect(truncJsonRes.exitCode, truncJsonCap.stderr.join('\n')).toBe(0);
    const truncPayload = JSON.parse(truncJsonCap.stdout.join('\n')) as {
      ok: boolean;
      total: number;
      returned: number;
      items: readonly unknown[];
      hint?: string;
    };
    expect(truncPayload.ok).toBe(true);
    expect(truncPayload.total).toBe(100);
    expect(truncPayload.returned).toBe(10);
    expect(truncPayload.items).toHaveLength(10);
    expect(truncPayload.hint).toBe(
      'Showing 10 of 100 catalog matches; pass --offset 10 for the next page, --limit <n>, or --title <term> to narrow results.'
    );

    const truncTextCap = makeTestContext({ env: {}, fetchHandler: truncatedFetch });
    const truncTextRes = await runFamilySearchCommand(
      ['catalog', '--place', 'Example County', '--limit', '10'],
      truncTextCap.ctx
    );
    expect(truncTextRes.exitCode, truncTextCap.stderr.join('\n')).toBe(0);
    expect(truncTextCap.stdout.join('\n')).toContain(
      'Hint: Showing 10 of 100 catalog matches; pass --offset 10 for the next page, --limit <n>, or --title <term> to narrow results.'
    );

    const completeFetch = async (): Promise<Response> =>
      new Response(
        JSON.stringify({
          totalHits: 2,
          searchHits: [buildCatalogHit(0), buildCatalogHit(1)],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    const completeCap = makeTestContext({ env: {}, fetchHandler: completeFetch });
    const completeRes = await runFamilySearchCommand(
      ['catalog', '--place', 'Example County', '--limit', '10', '--json'],
      completeCap.ctx
    );
    expect(completeRes.exitCode, completeCap.stderr.join('\n')).toBe(0);
    const completePayload = JSON.parse(completeCap.stdout.join('\n')) as Record<string, unknown>;
    expect(completePayload['total']).toBe(2);
    expect(completePayload['returned']).toBe(2);
    expect('hint' in completePayload).toBe(false);

    const wikiTruncatedFetch = async (): Promise<Response> =>
      new Response(
        JSON.stringify({
          query: {
            searchinfo: { totalhits: 25 },
            search: [{ pageid: 101, title: 'Example County Genealogy', snippet: 'Records guide.' }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    const wikiCap = makeTestContext({ env: {}, fetchHandler: wikiTruncatedFetch });
    const wikiRes = await runFamilySearchCommand(
      ['catalog', '--wiki', '--query', 'Example County', '--limit', '1', '--json'],
      wikiCap.ctx
    );
    expect(wikiRes.exitCode, wikiCap.stderr.join('\n')).toBe(0);
    const wikiPayload = JSON.parse(wikiCap.stdout.join('\n')) as { hint?: string };
    expect(wikiPayload.hint).toBe(
      'Showing 1 of 25 wiki matches; pass --offset 1 for the next page, --limit <n>, or a more specific --query <term> to narrow results.'
    );
  });

  it('emits top-level principal_name on record --json while preserving persons[]', async () => {
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass40-record' };
    const fetchHandler = async (url: string): Promise<Response> => {
      if (url.includes('TEST-0001')) {
        return new Response(
          JSON.stringify({
            description: '#sd_rec',
            sourceDescriptions: [{ id: 'sd_rec', titles: [{ value: 'Example County Census, 1900' }] }],
            persons: [
              { id: 'p_spouse', display: { name: 'John Roe' } },
              {
                id: 'p_principal',
                principal: true,
                identifiers: {
                  'http://gedcomx.org/Persistent': ['https://www.familysearch.org/ark:/61903/1:1:TEST-0001'],
                },
                display: { name: 'Jane Doe' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('TEST-0002')) {
        return new Response(
          JSON.stringify({
            description: '#sd_rec',
            sourceDescriptions: [{ id: 'sd_rec', titles: [{ value: 'Example County Register, 1895' }] }],
            persons: [{ id: 'p_only', display: { name: 'Alex Roe' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          description: '#sd_rec',
          sourceDescriptions: [{ id: 'sd_rec', titles: [{ value: 'Example County Fragment, 1890' }] }],
          persons: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const explicitCap = makeTestContext({ env: authEnv, fetchHandler });
    const explicitRes = await runFamilySearchCommand(
      ['record', 'ark:/61903/1:1:TEST-0001', '--json'],
      explicitCap.ctx
    );
    expect(explicitRes.exitCode, explicitCap.stderr.join('\n')).toBe(0);
    const explicitJson = JSON.parse(explicitCap.stdout.join('\n')) as {
      principal_name: string | null;
      principal: { name: string; role: string | null } | null;
      persons: readonly { id: string; name: string; role: string | null }[];
    };
    expect(explicitJson.principal_name).toBe('Jane Doe');
    expect(explicitJson.principal?.name).toBe('Jane Doe');
    expect(explicitJson.persons.map((p) => p.name)).toEqual(['John Roe', 'Jane Doe']);

    const fallbackCap = makeTestContext({ env: authEnv, fetchHandler });
    const fallbackRes = await runFamilySearchCommand(
      ['record', 'ark:/61903/1:1:TEST-0002', '--json'],
      fallbackCap.ctx
    );
    expect(fallbackRes.exitCode, fallbackCap.stderr.join('\n')).toBe(0);
    const fallbackJson = JSON.parse(fallbackCap.stdout.join('\n')) as {
      principal_name: string | null;
      persons: readonly { name: string }[];
    };
    expect(fallbackJson.principal_name).toBe('Alex Roe');
    expect(fallbackJson.persons.map((p) => p.name)).toEqual(['Alex Roe']);

    const emptyCap = makeTestContext({ env: authEnv, fetchHandler });
    const emptyRes = await runFamilySearchCommand(
      ['record', 'ark:/61903/1:1:TEST-0003', '--json'],
      emptyCap.ctx
    );
    expect(emptyRes.exitCode, emptyCap.stderr.join('\n')).toBe(0);
    const emptyJson = JSON.parse(emptyCap.stdout.join('\n')) as {
      principal_name: string | null;
      principal: unknown;
      persons: readonly unknown[];
    };
    expect(emptyJson.principal_name).toBeNull();
    expect(emptyJson.principal).toBeNull();
    expect(emptyJson.persons).toEqual([]);

    const recordHelpCap = makeTestContext({ env: authEnv });
    expect((await runFamilySearchCommand(['record', '--help'], recordHelpCap.ctx)).exitCode).toBe(0);
    expect(recordHelpCap.stdout.join('\n')).toContain('principal_name');
  });
});

describe('Between-Wave Pass #41: search year-range hints, film TH- APID resolution, and download --memory', () => {
  it('suggests --event-year <YYYY-YYYY> for --any-year-range, --year-range, and --event-year-range on search', async () => {
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass41-hints' };
    let networkCalls = 0;
    const fetchHandler = async (): Promise<Response> => {
      networkCalls += 1;
      throw new Error('search year-range typo must fail locally before any network call');
    };

    for (const flag of [
      '--any-year-range',
      '--anyyearrange',
      '--year-range',
      '--yearrange',
      '--event-year-range',
    ]) {
      const cap = makeTestContext({ env: authEnv, fetchHandler });
      const res = await runFamilySearchCommand(
        ['search', '--scope', 'records', '--surname', 'Mercer', flag, '1880-1900', '--json'],
        cap.ctx
      );
      expect(res.exitCode).toBe(2);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        message: string;
        hint?: string;
      };
      expect(payload.ok).toBe(false);
      expect(payload.error_code).toBe('INVALID_ARGUMENT');
      expect(payload.message).toContain(`Unknown option '${flag}'.`);
      expect(payload.message).toContain('Did you mean --event-year <YYYY-YYYY>?');
      expect(payload.hint).toBe(`Use --event-year <YYYY-YYYY> instead of ${flag}.`);
    }

    expect(
      suggestFamilySearchOption('--any-year-range', [
        { key: 'eventYear', kind: 'string', flags: ['--event-year'], help: 'Event year' },
      ])
    ).toBe('--event-year');
    expect(
      suggestFamilySearchOption('--year-range', [
        { key: 'eventYear', kind: 'string', flags: ['--event-year'], help: 'Event year' },
      ])
    ).toBe('--event-year');
    expect(
      suggestFamilySearchOption('--event-year-range', [
        { key: 'eventYear', kind: 'string', flags: ['--event-year'], help: 'Event year' },
      ])
    ).toBe('--event-year');
    expect(networkCalls).toBe(0);
  });

  it('parses and resolves film TH- APIDs and rmsId=TH-... URLs across container, frame, parent, and error cases', async () => {
    expect(parseFilmTarget('TH-1000-00001-00001-01')).toEqual({
      kind: 'das_apid',
      apid: 'TH-1000-00001-00001-01',
    });
    expect(parseFilmTarget('th-1000-00001-00001-02')).toEqual({
      kind: 'das_apid',
      apid: 'TH-1000-00001-00001-02',
    });
    expect(
      parseFilmTarget(
        'https://www.familysearch.org/records/images/image-details?rmsId=TH-1000-00001-00001-01&imageIndex=0'
      )
    ).toEqual({
      kind: 'das_apid',
      apid: 'TH-1000-00001-00001-01',
    });
    expect(
      parseFilmTarget(
        'https://www.familysearch.org/en/records/images/image-details?rmsId=th-1000-00001-00001-03'
      )
    ).toEqual({
      kind: 'das_apid',
      apid: 'TH-1000-00001-00001-03',
    });
    expect(parseFilmTarget('https://www.familysearch.org/das/v2/TH-1000-00001-00001-04')).toEqual({
      kind: 'das_apid',
      apid: 'TH-1000-00001-00001-04',
    });
    expect(() =>
      parseFilmTarget('https://www.familysearch.org/records/images/image-details?rmsId=not-valid')
    ).toThrow(FamilySearchError);

    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass41-film' };
    const fetchHandler = async (url: string): Promise<Response> => {
      if (url === 'https://www.familysearch.org/das/v2/TH-1000-00001-00001-01') {
        return new Response(
          JSON.stringify({
            apid: 'TH-1000-00001-00001-01',
            name: '007600999',
            childCount: 3,
            permission: 'ThemisPrmAnyone',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://www.familysearch.org/das/v2/TH-1000-00001-00002-01') {
        return new Response(
          JSON.stringify({
            apid: 'TH-1000-00001-00002-01',
            name: 'RMS-GROUP-01',
            childCount: 2,
            permission: 'ThemisPrmAnyone',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.startsWith('https://www.familysearch.org/das/v2/TH-1000-00001-00002-01/children')) {
        return new Response(
          JSON.stringify({
            children: [
              { apid: 'TH-1000-00001-00002-11', name: 'frame_0001', order: 1 },
              { apid: 'TH-1000-00001-00002-12', name: 'frame_0002', order: 2 },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://www.familysearch.org/das/v2/TH-1000-00001-00003-02') {
        return new Response(
          JSON.stringify({
            apid: 'TH-1000-00001-00003-02',
            name: '007600999_00002',
            order: 2,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://www.familysearch.org/das/v2/TH-1000-00001-00004-02') {
        return new Response(
          JSON.stringify({
            apid: 'TH-1000-00001-00004-02',
            name: 'unindexed_scan',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://www.familysearch.org/das/v2/TH-1000-00001-00004-02/parents') {
        return new Response(
          JSON.stringify({
            parents: [
              {
                parentApid: 'TH-1000-00001-00001-01',
                nameSpace: 'dgs',
                childName: '007600999_00002',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://www.familysearch.org/das/v2/TH-1000-00001-00005-01') {
        return new Response(
          JSON.stringify({
            apid: 'TH-1000-00001-00005-01',
            name: 'orphan_scan',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://www.familysearch.org/das/v2/TH-1000-00001-00005-01/parents') {
        return new Response(JSON.stringify({ parents: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://www.familysearch.org/das/v2/TH-1000-00001-00006-01') {
        return new Response(JSON.stringify({ error: 'not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://www.familysearch.org/das/v2/dgs%3A007600999') {
        return new Response(
          JSON.stringify({
            apid: 'TH-1000-00001-00001-01',
            name: '007600999',
            childCount: 3,
            permission: 'ThemisPrmAnyone',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.startsWith('https://www.familysearch.org/das/v2/dgs%3A007600999/children')) {
        return new Response(
          JSON.stringify({
            children: [
              { apid: 'TH-1000-00001-00003-01', name: '007600999_00001', order: 1 },
              { apid: 'TH-1000-00001-00003-02', name: '007600999_00002', order: 2 },
              { apid: 'TH-1000-00001-00003-03', name: '007600999_00003', order: 3 },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    // 1. Direct film container TH- APID (OAuth)
    const filmContainerCap = makeTestContext({ env: authEnv, fetchHandler });
    const filmContainerRes = await runFamilySearchCommand(
      ['film', 'TH-1000-00001-00001-01', '--json'],
      filmContainerCap.ctx
    );
    expect(filmContainerRes.exitCode, filmContainerCap.stderr.join('\n')).toBe(0);
    const filmContainerJson = JSON.parse(filmContainerCap.stdout.join('\n')) as {
      ok: boolean;
      dgs_number: string | null;
      film_apid: string | null;
      total_images: number;
      restricted: boolean | null;
      frames: readonly { image_number: number; apid: string; locator: string }[];
    };
    expect(filmContainerJson.ok).toBe(true);
    expect(filmContainerJson.dgs_number).toBe('007600999');
    expect(filmContainerJson.film_apid).toBe('TH-1000-00001-00001-01');
    expect(filmContainerJson.total_images).toBe(3);
    expect(filmContainerJson.restricted).toBe(false);
    expect(filmContainerJson.frames.map((f) => f.locator)).toEqual([
      'dgs:007600999.007600999_00001',
      'dgs:007600999.007600999_00002',
      'dgs:007600999.007600999_00003',
    ]);

    // 2. rmsId=TH-... URL on browser transport
    const tmpDir = makeTempDir('kinloom-fs-pass41-browser-');
    const browserEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };
    const browserCmd = createFamilySearchCommand({
      browserFactory: createFakeBrowserFactory({
        fetchOverride: (url) => {
          if (url === 'https://www.familysearch.org/das/v2/TH-1000-00001-00001-01') {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  apid: 'TH-1000-00001-00001-01',
                  name: '007600999',
                  childCount: 3,
                  permission: 'ThemisPrmAnyone',
                })
              ).toString('base64'),
            };
          }
          if (url.startsWith('https://www.familysearch.org/das/v2/dgs%3A007600999/children')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(
                JSON.stringify({
                  children: [
                    { apid: 'TH-1000-00001-00003-01', name: '007600999_00001', order: 1 },
                    { apid: 'TH-1000-00001-00003-02', name: '007600999_00002', order: 2 },
                    { apid: 'TH-1000-00001-00003-03', name: '007600999_00003', order: 3 },
                  ],
                })
              ).toString('base64'),
            };
          }
          return {
            status: 404,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from(JSON.stringify({ error: 'Not Found' })).toString('base64'),
          };
        },
      }),
    });
    const browserCap = makeTestContext({ env: browserEnv });
    const browserRes = await browserCmd(
      [
        'film',
        'https://www.familysearch.org/records/images/image-details?rmsId=TH-1000-00001-00001-01&imageIndex=0',
        '--json',
      ],
      browserCap.ctx
    );
    expect(browserRes.exitCode, browserCap.stdout.join('\n')).toBe(0);
    const browserJson = JSON.parse(browserCap.stdout.join('\n')) as {
      dgs_number: string | null;
      film_apid: string | null;
      total_images: number;
      transport: string;
    };
    expect(browserJson.dgs_number).toBe('007600999');
    expect(browserJson.film_apid).toBe('TH-1000-00001-00001-01');
    expect(browserJson.total_images).toBe(3);
    expect(browserJson.transport).toBe('browser');

    // 3. RMS-only container APID without a DGS number (JSON + plain text)
    const rmsOnlyCap = makeTestContext({ env: authEnv, fetchHandler });
    const rmsOnlyRes = await runFamilySearchCommand(
      ['film', 'TH-1000-00001-00002-01', '--json'],
      rmsOnlyCap.ctx
    );
    expect(rmsOnlyRes.exitCode, rmsOnlyCap.stderr.join('\n')).toBe(0);
    const rmsOnlyJson = JSON.parse(rmsOnlyCap.stdout.join('\n')) as {
      dgs_number: string | null;
      film_apid: string | null;
      total_images: number;
      url: string;
      frames: readonly { locator: string; apid: string; viewer_url: string }[];
    };
    expect(rmsOnlyJson.dgs_number).toBeNull();
    expect(rmsOnlyJson.film_apid).toBe('TH-1000-00001-00002-01');
    expect(rmsOnlyJson.total_images).toBe(2);
    expect(rmsOnlyJson.url).toBe(
      'https://www.familysearch.org/records/images/image-details?rmsId=TH-1000-00001-00002-01'
    );
    expect(rmsOnlyJson.frames.map((f) => f.locator)).toEqual([
      'TH-1000-00001-00002-11',
      'TH-1000-00001-00002-12',
    ]);

    const rmsTextCap = makeTestContext({ env: authEnv, fetchHandler });
    expect((await runFamilySearchCommand(['film', 'TH-1000-00001-00002-01'], rmsTextCap.ctx)).exitCode).toBe(
      0
    );
    expect(rmsTextCap.stdout.join('\n')).toContain('DAS Film TH-1000-00001-00002-01 (2 images');

    // 4. Frame APID with <DGS>_<FRAME> name resolves parent DGS and prev/next frames
    const frameNodeCap = makeTestContext({ env: authEnv, fetchHandler });
    const frameNodeRes = await runFamilySearchCommand(
      ['film', 'TH-1000-00001-00003-02', '--json'],
      frameNodeCap.ctx
    );
    expect(frameNodeRes.exitCode, frameNodeCap.stderr.join('\n')).toBe(0);
    const frameNodeJson = JSON.parse(frameNodeCap.stdout.join('\n')) as {
      dgs_number: string | null;
      current_image_number: number | null;
      prev_frame: { image_number: number } | null;
      next_frame: { image_number: number } | null;
    };
    expect(frameNodeJson.dgs_number).toBe('007600999');
    expect(frameNodeJson.current_image_number).toBe(2);
    expect(frameNodeJson.prev_frame?.image_number).toBe(1);
    expect(frameNodeJson.next_frame?.image_number).toBe(3);

    // 5. Frame APID without DGS name falls back to /das/v2/<APID>/parents
    const parentFallbackCap = makeTestContext({ env: authEnv, fetchHandler });
    const parentFallbackRes = await runFamilySearchCommand(
      ['film', 'TH-1000-00001-00004-02', '--json'],
      parentFallbackCap.ctx
    );
    expect(parentFallbackRes.exitCode, parentFallbackCap.stderr.join('\n')).toBe(0);
    const parentFallbackJson = JSON.parse(parentFallbackCap.stdout.join('\n')) as {
      dgs_number: string | null;
      current_image_number: number | null;
    };
    expect(parentFallbackJson.dgs_number).toBe('007600999');
    expect(parentFallbackJson.current_image_number).toBe(2);

    // 6. Unresolvable APID and 404 APID return structured errors with actionable download/catalog hints
    const unresolvableCap = makeTestContext({ env: authEnv, fetchHandler });
    const unresolvableRes = await runFamilySearchCommand(
      ['film', 'TH-1000-00001-00005-01', '--json'],
      unresolvableCap.ctx
    );
    expect(unresolvableRes.exitCode).toBe(1);
    const unresolvablePayload = JSON.parse(unresolvableCap.stdout.join('\n')) as {
      error_code: string;
      hint?: string;
    };
    expect(unresolvablePayload.error_code).toBe('IMAGE_UNAVAILABLE');
    expect(unresolvablePayload.hint).toContain(
      'kinloom familysearch download TH-1000-00001-00005-01 --out <PATH>'
    );
    expect(unresolvablePayload.hint).toContain('kinloom familysearch catalog');

    const missingApidCap = makeTestContext({ env: authEnv, fetchHandler });
    const missingApidRes = await runFamilySearchCommand(
      ['film', 'TH-1000-00001-00006-01', '--json'],
      missingApidCap.ctx
    );
    expect(missingApidRes.exitCode).toBe(1);
    const missingApidPayload = JSON.parse(missingApidCap.stdout.join('\n')) as {
      error_code: string;
      hint?: string;
    };
    expect(missingApidPayload.error_code).toBe('NOT_FOUND');
    expect(missingApidPayload.hint).toContain(
      'kinloom familysearch download TH-1000-00001-00006-01 --out <PATH>'
    );

    // 7. film --help and FAMILYSEARCH_GUIDE document TH- APIDs and rmsId=TH-... URLs
    const filmHelpCap = makeTestContext({ env: authEnv });
    expect((await runFamilySearchCommand(['film', '--help'], filmHelpCap.ctx)).exitCode).toBe(0);
    const filmHelpText = filmHelpCap.stdout.join('\n');
    expect(filmHelpText).toContain('rmsId=TH-...');
    expect(FAMILYSEARCH_GUIDE.body).toContain('rmsId=TH-...');
  });

  it('supports download --memory <id-or-url>, rejects conflicting --memory + --dgs, and documents --memory in help and guide', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pass41-download-');
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass41-memory' };
    const sampleJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const requestedUrls: string[] = [];

    const fetchHandler = async (url: string): Promise<Response> => {
      requestedUrls.push(url);
      if (
        url === 'https://api.familysearch.org/platform/memories/memories/12345678' ||
        url === 'https://api.familysearch.org/platform/memories/memories/MEM-0001'
      ) {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              {
                id: 'MEM-0001',
                about: 'https://familysearch.org/patron/v2/TH-1/12345678.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      if (url === 'https://familysearch.org/patron/v2/TH-1/12345678.jpg') {
        return new Response(sampleJpeg, {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    // 1. Bare numeric ID, synthetic ID, and memory URL via --memory
    const byNumOut = path.join(tmpDir, 'by-num.jpg');
    const byNumCap = makeTestContext({ env: authEnv, fetchHandler });
    const byNumRes = await runFamilySearchCommand(
      ['download', '--memory', '12345678', '--out', byNumOut, '--json'],
      byNumCap.ctx
    );
    expect(byNumRes.exitCode, byNumCap.stderr.join('\n')).toBe(0);
    const byNumJson = JSON.parse(byNumCap.stdout.join('\n')) as {
      ok: boolean;
      path: string;
      output_path: string;
      bytes: number;
      content_type: string;
    };
    expect(byNumJson.ok).toBe(true);
    expect(byNumJson.path).toBe(byNumOut);
    expect(byNumJson.output_path).toBe(byNumOut);
    expect(byNumJson.bytes).toBe(sampleJpeg.length);
    expect(byNumJson.content_type).toBe('image/jpeg');
    expect(fs.readFileSync(byNumOut)).toEqual(sampleJpeg);

    const byIdOut = path.join(tmpDir, 'by-id.jpg');
    const byIdCap = makeTestContext({ env: authEnv, fetchHandler });
    expect(
      (
        await runFamilySearchCommand(
          ['download', '--memory', 'MEM-0001', '--out', byIdOut, '--json'],
          byIdCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(fs.readFileSync(byIdOut)).toEqual(sampleJpeg);

    const byUrlOut = path.join(tmpDir, 'by-url.jpg');
    const byUrlCap = makeTestContext({ env: authEnv, fetchHandler });
    expect(
      (
        await runFamilySearchCommand(
          [
            'download',
            '--memory',
            'https://www.familysearch.org/memories/memory/12345678',
            '--out',
            byUrlOut,
            '--json',
          ],
          byUrlCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(fs.readFileSync(byUrlOut)).toEqual(sampleJpeg);

    // 2. Mutually conflicting and invalid --memory combinations fail locally with INVALID_ARGUMENT
    const countBeforeErrors = requestedUrls.length;
    const conflictCases: readonly (readonly string[])[] = [
      ['download', '--memory', '12345678', '--dgs', '007600999', '--image', '1', '--out', byNumOut, '--json'],
      ['download', '12345678', '--memory', '12345678', '--out', byNumOut, '--json'],
      ['download', '--memory', '   ', '--out', byNumOut, '--json'],
      ['download', '--memory', 'dgs:007600999:1', '--out', byNumOut, '--json'],
      ['download', '--memory', 'TH-1000-00001-00001-01', '--out', byNumOut, '--json'],
      ['download', '--memory', 'ark:/61903/3:1:33SQ-SYNTH-002', '--out', byNumOut, '--json'],
    ];
    for (const argv of conflictCases) {
      const cap = makeTestContext({ env: authEnv, fetchHandler });
      const res = await runFamilySearchCommand(argv, cap.ctx);
      expect(res.exitCode).toBe(2);
      const errJson = JSON.parse(cap.stdout.join('\n')) as { ok: boolean; error_code: string };
      expect(errJson).toMatchObject({ ok: false, error_code: 'INVALID_ARGUMENT' });
    }
    expect(requestedUrls.length).toBe(countBeforeErrors);

    // 3. --memory-id typo hint suggests --memory, and help/guide document --memory
    const typoCap = makeTestContext({ env: authEnv, fetchHandler });
    const typoRes = await runFamilySearchCommand(
      ['download', '--memory-id', '12345678', '--out', byNumOut, '--json'],
      typoCap.ctx
    );
    expect(typoRes.exitCode).toBe(2);
    const typoJson = JSON.parse(typoCap.stdout.join('\n')) as { error_code: string; message: string };
    expect(typoJson.error_code).toBe('INVALID_ARGUMENT');
    expect(typoJson.message).toContain('Did you mean --memory?');

    const dlHelpCap = makeTestContext({ env: authEnv });
    expect((await runFamilySearchCommand(['download', '--help'], dlHelpCap.ctx)).exitCode).toBe(0);
    const dlHelpText = dlHelpCap.stdout.join('\n');
    expect(dlHelpText).toContain('--memory <ID_OR_URL>');
    expect(FAMILYSEARCH_GUIDE.body).toContain('download --memory 98765432');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--memory <ID_OR_URL>');
  });
});

describe('Between-Wave Pass #42: catalog capped-page truncation hint, place typo hints, and film rights parsing', () => {
  it('emits catalog truncation hint with next --offset on capped pages, string/fallback totals, and paginated slices', async () => {
    const buildCatalogHit = (index: number) => ({
      metadataHit: {
        score: 100 - index,
        metadata: {
          identifier: { value: `koha:${800000 + index}` },
          title: `Example County Deed Index Vol ${index + 1}`,
          place: 'Example County, Example State',
        },
      },
    });

    const cappedV2 = normalizeCatalogResponse(
      {
        totalHits: 50,
        searchHits: Array.from({ length: 40 }, (_, idx) => buildCatalogHit(idx)),
      },
      { place: 'Example County', wiki: false, limit: 50, offset: 0 },
      'production',
      'browser'
    );
    expect(cappedV2.total).toBe(50);
    expect(cappedV2.returned).toBe(40);
    expect(cappedV2.hint).toBe(
      'Showing 40 of 50 catalog matches (page capped at 40); pass --offset 40 for the next page, --limit <n>, or --title <term> to narrow results.'
    );

    const stringTotalV2 = normalizeCatalogResponse(
      {
        totalHits: '50',
        searchHits: Array.from({ length: 40 }, (_, idx) => buildCatalogHit(idx)),
      },
      { place: 'Example County', wiki: false, limit: 50 },
      'production',
      'oauth'
    );
    expect(stringTotalV2.total).toBe(50);
    expect(stringTotalV2.hint).toBe(
      'Showing 40 of 50 catalog matches (page capped at 40); pass --offset 40 for the next page, --limit <n>, or --title <term> to narrow results.'
    );

    const fallbackResultsWithCount = normalizeCatalogResponse(
      {
        count: 50,
        results: Array.from({ length: 40 }, (_, idx) => ({
          id: `koha:${810000 + idx}`,
          title: `Example County Probate Vol ${idx + 1}`,
          place: 'Example County',
        })),
      },
      { place: 'Example County', wiki: false, limit: 50 },
      'production',
      'public'
    );
    expect(fallbackResultsWithCount.total).toBe(50);
    expect(fallbackResultsWithCount.returned).toBe(40);
    expect(fallbackResultsWithCount.hint).toBe(
      'Showing 40 of 50 catalog matches (page capped at 40); pass --offset 40 for the next page, --limit <n>, or --title <term> to narrow results.'
    );

    const middlePage = normalizeCatalogResponse(
      {
        totalHits: 50,
        searchHits: Array.from({ length: 20 }, (_, idx) => buildCatalogHit(idx + 20)),
      },
      { place: 'Example County', wiki: false, limit: 20, offset: 20 },
      'production',
      'browser'
    );
    expect(middlePage.hint).toBe(
      'Showing 20 of 50 catalog matches (offset 20); pass --offset 40 for the next page, --limit <n>, or --title <term> to narrow results.'
    );

    const finalPage = normalizeCatalogResponse(
      {
        totalHits: 50,
        searchHits: Array.from({ length: 10 }, (_, idx) => buildCatalogHit(idx + 40)),
      },
      { place: 'Example County', wiki: false, limit: 50, offset: 40 },
      'production',
      'browser'
    );
    expect(finalPage.hint).toBe(
      'Showing 10 of 50 catalog matches (offset 40; end of results); pass --offset 0 or --title <term> to narrow results.'
    );

    const zeroNoiseAtOffset = normalizeCatalogResponse(
      {
        totalHits: 2049912,
        searchHits: [
          buildCatalogHit(0),
          {
            metadataHit: {
              score: 0,
              metadata: {
                identifier: { value: 'koha:899999' },
                title: 'Unrelated Volume',
              },
            },
          },
        ],
      },
      { place: 'Example County', wiki: false, limit: 10, offset: 40 },
      'production',
      'browser'
    );
    expect(zeroNoiseAtOffset.total).toBe(41);
    expect(zeroNoiseAtOffset.returned).toBe(1);
    expect(zeroNoiseAtOffset.hint).toBe(
      'Showing 1 of 41 catalog matches (offset 40; end of results); pass --offset 0 or --title <term> to narrow results.'
    );

    const cappedWiki = normalizeCatalogResponse(
      {
        query: {
          searchinfo: { totalhits: '50' },
          search: Array.from({ length: 40 }, (_, idx) => ({
            pageid: 9000 + idx,
            title: `Example County Guide ${idx + 1}`,
            snippet: 'Guide excerpt.',
          })),
        },
      },
      { query: 'Example County', wiki: true, limit: 50 },
      'production',
      'public'
    );
    expect(cappedWiki.hint).toBe(
      'Showing 40 of 50 wiki matches (page capped at 40); pass --offset 40 for the next page, --limit <n>, or a more specific --query <term> to narrow results.'
    );

    const completePage = normalizeCatalogResponse(
      {
        totalHits: 40,
        searchHits: Array.from({ length: 40 }, (_, idx) => buildCatalogHit(idx)),
      },
      { place: 'Example County', wiki: false, limit: 50 },
      'production',
      'public'
    );
    expect(completePage.hint).toBeUndefined();
  });

  it('suggests --place <location> for --any-place, --anyplace, --event-place, and --eventplace typo flags', async () => {
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass42-place-hints' };
    let networkCalls = 0;
    const fetchHandler = async (): Promise<Response> => {
      networkCalls += 1;
      throw new Error('place typo must fail locally before any network call');
    };

    for (const flag of ['--any-place', '--anyplace', '--eventplace']) {
      const cap = makeTestContext({ env: authEnv, fetchHandler });
      const res = await runFamilySearchCommand(
        ['search', '--scope', 'records', '--surname', 'Jones', flag, 'Example County', '--json'],
        cap.ctx
      );
      expect(res.exitCode).toBe(2);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        message: string;
        hint?: string;
      };
      expect(payload.ok).toBe(false);
      expect(payload.error_code).toBe('INVALID_ARGUMENT');
      expect(payload.message).toContain(`Unknown option '${flag}'.`);
      expect(payload.message).toContain('Did you mean --place <location>?');
      expect(payload.hint).toBe(`Use --place <location> instead of ${flag}.`);
    }

    for (const flag of ['--any-place', '--anyplace', '--event-place', '--eventplace']) {
      const cap = makeTestContext({ env: {}, fetchHandler });
      const res = await runFamilySearchCommand(['catalog', flag, 'Example County', '--json'], cap.ctx);
      expect(res.exitCode).toBe(2);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        message: string;
        hint?: string;
      };
      expect(payload.ok).toBe(false);
      expect(payload.error_code).toBe('INVALID_ARGUMENT');
      expect(payload.message).toContain('Did you mean --place <location>?');
      expect(payload.hint).toBe(`Use --place <location> instead of ${flag}.`);

      expect(
        suggestFamilySearchOption(flag, [{ key: 'place', kind: 'string', flags: ['--place'], help: 'Place' }])
      ).toBe('--place');
    }
    expect(networkCalls).toBe(0);
  });

  it('extracts film rights from alternate catalog keys/icons while preserving null when omitted and documenting film --dgs verification', async () => {
    const detail = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 700001,
          display_title: 'Example County Court Records',
          available_online: 'Y',
          film_note: [
            {
              digital_film_no: '000000001',
              filmno: '100001',
              digital_film_rights: '',
              text: 'Volume 1 (rights omitted by catalog API)',
            },
            {
              digital_film_no: '000000002',
              filmno: '100002',
              filmRights: 'AFFILIATE',
              text: 'Volume 2',
            },
            {
              digital_film_no: '000000003',
              filmno: '100003',
              dgsPermissions: ['ThemisPrmAffiliate', 'ThemisPrmFhlc'],
              text: 'Volume 3',
            },
            {
              digital_film_no: '000000004',
              filmno: '100004',
              restrictions: 'FHC only',
              text: 'Volume 4',
            },
            {
              digital_film_no: '000000005',
              filmno: '100005',
              digital_film_rights: '',
              icon: 'camera-key',
              text: 'Volume 5',
            },
            {
              digital_film_no: '000000006',
              filmno: '100006',
              restrictions: 'none',
              icon: 'camera',
              text: 'Volume 6',
            },
          ],
        },
      },
      '700001',
      'production',
      'browser'
    );

    expect(detail.available_online).toBe(true);
    expect(
      detail.films.map((film) => [film.dgs_number, film.digital_film_rights, film.available_online])
    ).toEqual([
      ['000000001', null, true],
      ['000000002', 'AFFILIATE', true],
      ['000000003', 'ThemisPrmAffiliate, ThemisPrmFhlc', true],
      ['000000004', 'FHC only', true],
      ['000000005', 'camera-key', true],
      ['000000006', null, true],
    ]);

    const helpCap = makeTestContext({ env: {} });
    const helpRes = await runFamilySearchCommand(['catalog', '--help'], helpCap.ctx);
    expect(helpRes.exitCode).toBe(0);
    const helpText = helpCap.stdout.join('\n');
    expect(helpText).toContain('digital_film_rights: null');
    expect(helpText).toContain('UNREST');
    expect(helpText).toContain('film --dgs <DGS>');
    expect(FAMILYSEARCH_GUIDE.body).toContain('digital_film_rights: null');
    expect(FAMILYSEARCH_GUIDE.body).toContain('film --dgs <DGS>');
  });
});

describe('Between-Wave Pass #43: catalog place typo rejection, FHL-only CD-Rom available_online, and explicit film restricted: false', () => {
  it('rejects --any-place and --event-place with --title on familysearch catalog with INVALID_ARGUMENT and --place <location> hint', async () => {
    let networkCalls = 0;
    const fetchHandler = async (): Promise<Response> => {
      networkCalls += 1;
      throw new Error('catalog place typo must fail fast before any network call');
    };

    const cases: readonly { readonly argv: readonly string[]; readonly flag: string }[] = [
      {
        argv: ['catalog', '--any-place', 'Example County', '--title', 'Wills', '--json'],
        flag: '--any-place',
      },
      {
        argv: ['catalog', '--title', 'Wills', '--any-place', 'Example County', '--json'],
        flag: '--any-place',
      },
      {
        argv: ['catalog', '--any-place=Example County', '--title', 'Wills', '--json'],
        flag: '--any-place',
      },
      {
        argv: ['catalog', '--event-place', 'Example County', '--title', 'Wills', '--json'],
        flag: '--event-place',
      },
    ];

    for (const testCase of cases) {
      const cap = makeTestContext({ env: {}, fetchHandler });
      const res = await runFamilySearchCommand(testCase.argv, cap.ctx);
      expect(res.exitCode).toBe(2);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        readonly ok: boolean;
        readonly error_code: string;
        readonly message: string;
        readonly hint?: string;
      };
      expect(payload.ok).toBe(false);
      expect(payload.error_code).toBe('INVALID_ARGUMENT');
      expect(payload.message).toContain(`Unknown option '${testCase.flag}'.`);
      expect(payload.message).toContain('Did you mean --place <location>?');
      expect(payload.hint).toBe(`Use --place <location> instead of ${testCase.flag}.`);
    }
    expect(networkCalls).toBe(0);
  });

  it('returns available_online: false for FHL-only CD-Rom and physical-only catalog items without online URLs or digital films while preserving online books and DGS films', () => {
    const fhlCdRom = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 700101,
          display_title: 'Example County Wills Index',
          format: 'CD-Rom',
          available_online: 'Y',
          note: [
            {
              text: 'Available only on Family History Library computers in Salt Lake City, Utah.',
            },
          ],
          copy: [{ copy_location: 'Family History Library' }],
        },
      },
      '700101',
      'production',
      'public'
    );
    expect(fhlCdRom.format).toBe('CD-Rom');
    expect(fhlCdRom.online_urls).toEqual([]);
    expect(fhlCdRom.films).toEqual([]);
    expect(fhlCdRom.available_online).toBe(false);

    const cdRomOnlineRepoNoAssets = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 700102,
          display_title: 'Example County Marriage Index CD',
          format: 'CD-Rom',
          copy: [{ copy_location: 'Online' }],
        },
      },
      '700102',
      'production',
      'public'
    );
    expect(cdRomOnlineRepoNoAssets.available_online).toBe(false);

    const fhlOnlyBook = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 700103,
          display_title: 'Example County Deed Abstracts',
          format: 'Books/Monographs',
          available_online: 'Y',
          note: [{ text: 'For use in the Family History Library only.' }],
        },
      },
      '700103',
      'production',
      'public'
    );
    expect(fhlOnlyBook.available_online).toBe(false);

    const fhlOnlyFiche = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 700104,
          display_title: 'Example County Tax Lists',
          format: 'Microfiche',
          available_online: 'Y',
          notes: ['Available only at the FamilySearch Library in Salt Lake City.'],
        },
      },
      '700104',
      'production',
      'public'
    );
    expect(fhlOnlyFiche.available_online).toBe(false);

    const onlineBookWithUrl = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 700105,
          display_title: 'Example County Local History',
          format: 'Books/Monographs',
          available_online: 'Y',
          note: [
            { text: 'Original held at the Family History Library in Salt Lake City.' },
            {
              text: '<a href="https://www.familysearch.org/library/books/idurl/1/700105">View digital copy</a>',
            },
          ],
        },
      },
      '700105',
      'production',
      'public'
    );
    expect(onlineBookWithUrl.online_urls).toEqual([
      'https://www.familysearch.org/library/books/idurl/1/700105',
    ]);
    expect(onlineBookWithUrl.available_online).toBe(true);

    const digitizedDgsCatalogItem = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 700106,
          display_title: 'Example County Probate Records',
          format: 'Film/Digital Notes',
          available_online: 'Y',
          note: [{ text: 'Microfilm of original records at the Family History Library, Salt Lake City.' }],
          film_note: [
            {
              digital_film_no: '000000001',
              filmno: '100001',
              text: 'Will books A-B',
            },
          ],
        },
      },
      '700106',
      'production',
      'public'
    );
    expect(digitizedDgsCatalogItem.dgs_numbers).toEqual(['000000001']);
    expect(digitizedDgsCatalogItem.available_online).toBe(true);

    const normalBookWithFhlProvenanceNote = normalizeCatalogItemResponse(
      {
        source: {
          titleno: 700107,
          display_title: 'Example County Gazetteer',
          format: 'Books/Monographs',
          available_online: 'Y',
          note: [{ text: 'Copy held at the Family History Library, Salt Lake City, Utah.' }],
        },
      },
      '700107',
      'production',
      'public'
    );
    expect(normalBookWithFhlProvenanceNote.available_online).toBe(true);

    const fhlOnlySearchResult = normalizeCatalogResponse(
      {
        totalHits: 1,
        searchHits: [
          {
            metadataHit: {
              score: 12.5,
              metadata: {
                identifier: { value: 'koha:700108' },
                title: 'Example County CD Index',
                available_online: true,
                summary: 'Available on computers at the Family History Library in Salt Lake City.',
              },
            },
          },
        ],
      },
      { place: 'Example County', wiki: false, limit: 10 },
      'production',
      'public'
    );
    expect(fhlOnlySearchResult.items[0]?.available_online).toBe(false);
  });

  it('emits explicit restricted: false on open readable film results across oauth and browser transports while preserving restricted: true and empty null', async () => {
    const openNoFlags = assembleFilmResult({
      dgsNumber: '000000001',
      filmApid: 'TH-1-2-3-701',
      totalImages: 2,
      start: 1,
      limit: 2,
      fetchedFrames: [
        {
          image_number: 1,
          name: '000000001_00001',
          apid: 'TH-1-2-3-702',
          locator: 'dgs:000000001.000000001_00001',
          ark: null,
          viewer_url: 'https://www.familysearch.org/search/film/000000001?i=0',
          restricted: null,
        },
      ],
      filmRestricted: null,
      currentImageNumber: null,
      currentImageArk: null,
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: null,
      waypointImageCount: null,
      env: 'production',
      transport: 'oauth',
    });
    expect(openNoFlags.restricted).toBe(false);
    expect(openNoFlags.warnings).toEqual([]);

    const restrictedParent = assembleFilmResult({
      dgsNumber: '000000001',
      filmApid: 'TH-1-2-3-701',
      totalImages: 1,
      start: 1,
      limit: 1,
      fetchedFrames: [
        {
          image_number: 1,
          name: '000000001_00001',
          apid: 'TH-1-2-3-702',
          locator: 'dgs:000000001.000000001_00001',
          ark: null,
          viewer_url: 'https://www.familysearch.org/search/film/000000001?i=0',
          restricted: null,
        },
      ],
      filmRestricted: true,
      currentImageNumber: null,
      currentImageArk: null,
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: null,
      waypointImageCount: null,
      env: 'production',
      transport: 'oauth',
    });
    expect(restrictedParent.restricted).toBe(true);
    expect(restrictedParent.warnings).toHaveLength(1);

    const dasNodeBody = JSON.stringify({
      name: '000000001',
      apid: 'TH-1-2-3-701',
      childCount: 2,
    });
    const dasChildrenBody = JSON.stringify({
      position: '2',
      children: [
        { apid: 'TH-1-2-3-702', locator: 'dgs:000000001.000000001_00001', name: '000000001_00001', order: 1 },
        { apid: 'TH-1-2-3-703', locator: 'dgs:000000001.000000001_00002', name: '000000001_00002', order: 2 },
      ],
    });

    const oauthCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p43-film-oauth-'),
        KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'synthetic-p43-film-token',
      },
      fetchHandler: async (url: string) => {
        if (url.endsWith('/das/v2/dgs%3A000000001')) {
          return new Response(dasNodeBody, { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (url.includes('/das/v2/dgs%3A000000001/children')) {
          return new Response(dasChildrenBody, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    const oauthRes = await runFamilySearchCommand(
      ['film', '--dgs', '000000001', '--limit', '2', '--mode', 'oauth', '--json'],
      oauthCap.ctx
    );
    expect(oauthRes.exitCode, oauthCap.stderr.join('\n')).toBe(0);
    const oauthPayload = JSON.parse(oauthCap.stdout.join('\n')) as {
      readonly ok: boolean;
      readonly dgs_number: string;
      readonly restricted: boolean | null;
      readonly returned: number;
    };
    expect(oauthPayload.ok).toBe(true);
    expect(oauthPayload.dgs_number).toBe('000000001');
    expect(oauthPayload.returned).toBe(2);
    expect(oauthPayload.restricted).toBe(false);

    const browserCmd = createFamilySearchCommand({
      browserFactory: async () => ({
        kind: 'cdp',
        cdpUrl: 'http://127.0.0.1:9222',
        async goto(url) {
          return { url, html: '<html><body>Signed in</body></html>' };
        },
        async currentState() {
          return {
            url: 'https://www.familysearch.org/tree/overview',
            html: '<html><body>Signed in</body></html>',
          };
        },
        async fetchInContext(url) {
          if (url.endsWith('/das/v2/dgs%3A000000001')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(dasNodeBody, 'utf8').toString('base64'),
            };
          }
          if (url.includes('/das/v2/dgs%3A000000001/children')) {
            return {
              status: 200,
              url,
              contentType: 'application/json',
              bodyBase64: Buffer.from(dasChildrenBody, 'utf8').toString('base64'),
            };
          }
          return { status: 404, url, contentType: 'text/plain', bodyBase64: '' };
        },
        async close() {},
      }),
    });
    const browserCap = makeTestContext({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: makeTempDir('kinloom-fs-p43-film-browser-'),
        KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
        KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      },
    });
    const browserRes = await browserCmd(
      ['film', '--dgs', '000000001', '--limit', '2', '--mode', 'browser', '--json'],
      browserCap.ctx
    );
    expect(browserRes.exitCode, browserCap.stderr.join('\n')).toBe(0);
    const browserPayload = JSON.parse(browserCap.stdout.join('\n')) as {
      readonly ok: boolean;
      readonly dgs_number: string;
      readonly restricted: boolean | null;
      readonly returned: number;
    };
    expect(browserPayload.ok).toBe(true);
    expect(browserPayload.dgs_number).toBe('000000001');
    expect(browserPayload.returned).toBe(2);
    expect(browserPayload.restricted).toBe(false);
  });
});

describe('Between-Wave Pass #44: download --ark alias and film --film-number typo hint', () => {
  it('supports download --ark <ark-or-url> with optional --offset, rejects conflicts, and updates help and guide', async () => {
    const tmpDir = makeTempDir('kinloom-fs-pass44-ark-');
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass44-ark' };
    const sampleJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const requestedUrls: string[] = [];

    const fetchHandler = async (url: string): Promise<Response> => {
      requestedUrls.push(url);
      if (url.endsWith('/ark:/61903/3:1:TEST-0001')) {
        return new Response(
          JSON.stringify({
            rights: [
              'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
            ],
            links: {
              next: { href: 'https://www.familysearch.org/ark:/61903/3:1:TEST-0002' },
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1000-00001-00001-01/dist.jpg',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      if (url.endsWith('/ark:/61903/3:1:TEST-0002')) {
        return new Response(
          JSON.stringify({
            rights: [
              'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
            ],
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1000-00001-00002-01/dist.jpg',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      if (
        url ===
          'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1000-00001-00001-01/dist.jpg' ||
        url ===
          'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-1000-00001-00002-01/dist.jpg'
      ) {
        return new Response(sampleJpeg, {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    const byArkOut = path.join(tmpDir, 'by-ark.jpg');
    const byArkCap = makeTestContext({ env: authEnv, fetchHandler });
    const byArkRes = await runFamilySearchCommand(
      ['download', '--ark', 'ark:/61903/3:1:TEST-0001', '--out', byArkOut, '--json'],
      byArkCap.ctx
    );
    expect(byArkRes.exitCode, byArkCap.stderr.join('\n')).toBe(0);
    const byArkJson = JSON.parse(byArkCap.stdout.join('\n')) as {
      ok: boolean;
      ark: string;
      bytes: number;
    };
    expect(byArkJson).toMatchObject({
      ok: true,
      ark: 'ark:/61903/3:1:TEST-0001',
      bytes: sampleJpeg.length,
    });
    expect(fs.readFileSync(byArkOut)).toEqual(sampleJpeg);

    const byUrlOut = path.join(tmpDir, 'by-url.jpg');
    const byUrlCap = makeTestContext({ env: authEnv, fetchHandler });
    const byUrlRes = await runFamilySearchCommand(
      [
        'download',
        '--ark',
        'https://www.familysearch.org/ark:/61903/3:1:TEST-0001',
        '--offset',
        '1',
        '--out',
        byUrlOut,
        '--json',
      ],
      byUrlCap.ctx
    );
    expect(byUrlRes.exitCode, byUrlCap.stderr.join('\n')).toBe(0);
    const byUrlJson = JSON.parse(byUrlCap.stdout.join('\n')) as {
      ok: boolean;
      ark: string;
      bytes: number;
    };
    expect(byUrlJson).toMatchObject({
      ok: true,
      ark: 'ark:/61903/3:1:TEST-0002',
      bytes: sampleJpeg.length,
    });
    expect(fs.readFileSync(byUrlOut)).toEqual(sampleJpeg);

    const countBeforeConflicts = requestedUrls.length;
    const conflictCases: readonly (readonly string[])[] = [
      [
        'download',
        '--ark',
        'ark:/61903/3:1:TEST-0001',
        '--dgs',
        '007600999',
        '--image',
        '1',
        '--out',
        byArkOut,
        '--json',
      ],
      ['download', '--ark', 'ark:/61903/3:1:TEST-0001', '--memory', '12345678', '--out', byArkOut, '--json'],
      [
        'download',
        'ark:/61903/3:1:TEST-0001',
        '--ark',
        'ark:/61903/3:1:TEST-0001',
        '--out',
        byArkOut,
        '--json',
      ],
      ['download', '--ark', 'ark:/61903/3:1:TEST-0001', '--image', '1', '--out', byArkOut, '--json'],
      ['download', '--ark', '   ', '--out', byArkOut, '--json'],
      ['download', '--ark', 'dgs:007600999:1', '--out', byArkOut, '--json'],
      ['download', '--ark', '12345678', '--out', byArkOut, '--json'],
    ];
    for (const argv of conflictCases) {
      const cap = makeTestContext({ env: authEnv, fetchHandler });
      const res = await runFamilySearchCommand(argv, cap.ctx);
      expect(res.exitCode).toBe(2);
      const errJson = JSON.parse(cap.stdout.join('\n')) as { ok: boolean; error_code: string };
      expect(errJson).toMatchObject({ ok: false, error_code: 'INVALID_ARGUMENT' });
    }
    expect(requestedUrls.length).toBe(countBeforeConflicts);

    const dlHelpCap = makeTestContext({ env: authEnv });
    expect((await runFamilySearchCommand(['download', '--help'], dlHelpCap.ctx)).exitCode).toBe(0);
    expect(dlHelpCap.stdout.join('\n')).toContain('--ark <ARK_OR_URL>');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--ark <ARK_OR_URL>');
    expect(FAMILYSEARCH_GUIDE.body).toContain('download --ark ark:/61903/3:1:33SQ-GYBZ-R43');
  });

  it('hints --dgs <DGS> on film --film-number typos without breaking catalog --film-number or search --filmnumber', async () => {
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass44-film-hint' };

    for (const badFlag of ['--film-number', '--filmnumber', '--film-num']) {
      const cap = makeTestContext({ env: authEnv });
      const res = await runFamilySearchCommand(['film', badFlag, '007600999', '--json'], cap.ctx);
      expect(res.exitCode).toBe(2);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        message: string;
        hint: string;
      };
      expect(payload.ok).toBe(false);
      expect(payload.error_code).toBe('INVALID_ARGUMENT');
      expect(payload.message).toContain('Did you mean --dgs <DGS>?');
      expect(payload.hint).toBe(`Use --dgs <DGS> instead of ${badFlag}.`);
    }

    const catalogCap = makeTestContext({
      env: authEnv,
      fetchHandler: async (url) => {
        expect(url).toContain('film_number');
        return new Response(
          JSON.stringify({
            totalHits: 1,
            searchHits: [
              {
                metadataHit: {
                  score: 100,
                  metadata: {
                    identifier: { value: 'koha:513294' },
                    title: 'Example County Deeds',
                    film_number: ['803226'],
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    const catalogRes = await runFamilySearchCommand(
      ['catalog', '--film-number', '803226', '--json'],
      catalogCap.ctx
    );
    expect(catalogRes.exitCode, catalogCap.stderr.join('\n')).toBe(0);
    const catalogJson = JSON.parse(catalogCap.stdout.join('\n')) as {
      ok: boolean;
      items: Array<{ id: string }>;
    };
    expect(catalogJson.ok).toBe(true);
    expect(catalogJson.items[0]?.id).toBe('513294');

    const catalogTypoCap = makeTestContext({ env: authEnv });
    const catalogTypoRes = await runFamilySearchCommand(
      ['catalog', '--filmnumber', '803226', '--json'],
      catalogTypoCap.ctx
    );
    expect(catalogTypoRes.exitCode).toBe(2);
    const catalogTypoJson = JSON.parse(catalogTypoCap.stdout.join('\n')) as { message: string };
    expect(catalogTypoJson.message).toContain('Did you mean --film-number?');
  });
});

describe('Between-Wave Pass #45: search year-from/year-to and catalog catalog-id typo hints', () => {
  it('hints --event-year <YYYY-YYYY> for --year-from, --yearfrom, --year-to, and --yearto on search', async () => {
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass45-year-hint' };
    const fetchFail = async () => {
      throw new Error('search year-from/year-to typo must fail locally before any network call');
    };

    for (const badFlag of ['--year-from', '--yearfrom', '--year-to', '--yearto']) {
      const cap = makeTestContext({ env: authEnv, fetchHandler: fetchFail });
      const res = await runFamilySearchCommand(
        ['search', '--surname', 'Jones', badFlag, '1850', '--json'],
        cap.ctx
      );
      expect(res.exitCode).toBe(2);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        message: string;
        hint: string;
      };
      expect(payload.ok).toBe(false);
      expect(payload.error_code).toBe('INVALID_ARGUMENT');
      expect(payload.message).toContain('Did you mean --event-year <YYYY-YYYY>?');
      expect(payload.hint).toBe(`Use --event-year <YYYY-YYYY> instead of ${badFlag}.`);
      expect(
        suggestFamilySearchOption(badFlag, [
          { key: 'eventYear', kind: 'string', flags: ['--event-year'], help: '' },
        ])
      ).toBe('--event-year');
    }
  });

  it('hints --id <id> (or positional <id>) for --catalog-id and --catalogid on catalog', async () => {
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass45-catalog-id-hint' };
    const fetchFail = async () => {
      throw new Error('catalog --catalog-id typo must fail locally before any network call');
    };

    for (const badFlag of ['--catalog-id', '--catalogid']) {
      const cap = makeTestContext({ env: authEnv, fetchHandler: fetchFail });
      const res = await runFamilySearchCommand(['catalog', badFlag, '123456', '--json'], cap.ctx);
      expect(res.exitCode).toBe(2);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        error_code: string;
        message: string;
        hint: string;
      };
      expect(payload.ok).toBe(false);
      expect(payload.error_code).toBe('INVALID_ARGUMENT');
      expect(payload.message).toContain('Did you mean --id <id> (or positional <id>)?');
      expect(payload.hint).toBe(`Use --id <id> (or positional <id>) instead of ${badFlag}.`);
      expect(
        suggestFamilySearchOption(badFlag, [{ key: 'id', kind: 'string', flags: ['--id'], help: '' }])
      ).toBe('--id');
    }
  });
});

describe('Between-Wave Pass #46: film --ark alias and film --dgs dgs_number guarantee', () => {
  it('supports film --ark <ARK_OR_URL> (full ARK, bare 3:1:..., and URL), rejects conflicts, and documents --ark and dgs_number', async () => {
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass46-film-ark' };
    const requestedUrls: string[] = [];
    const fetchHandler = async (url: string) => {
      requestedUrls.push(url);
      if (url.endsWith('/ark:/61903/3:1:33SQ-SYNTH-460')) {
        return new Response(
          JSON.stringify({
            apid: 'TH-1961-46000-00001-01',
            links: {
              prev: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-459' },
              next: { href: 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-461' },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('/das/v2/TH-1961-46000-00001-01/parents')) {
        return new Response(
          JSON.stringify({
            parents: [
              {
                nameSpace: 'dgs',
                parentApid: 'TH-1961-46000-00000-00',
                childName: '007600460_00012',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('/das/v2/dgs%3A007600460')) {
        return new Response(
          JSON.stringify({
            name: '007600460',
            apid: 'TH-1961-46000-00000-00',
            childCount: 50,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/das/v2/dgs%3A007600460/children')) {
        return new Response(
          JSON.stringify({
            children: [
              { apid: 'TH-1961-46000-00001-00', name: '007600460_00011', order: 11 },
              { apid: 'TH-1961-46000-00001-01', name: '007600460_00012', order: 12 },
              { apid: 'TH-1961-46000-00001-02', name: '007600460_00013', order: 13 },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    for (const arkInput of [
      'ark:/61903/3:1:33SQ-SYNTH-460',
      '3:1:33SQ-SYNTH-460',
      'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-460',
    ]) {
      const cap = makeTestContext({ env: authEnv, fetchHandler });
      const res = await runFamilySearchCommand(['film', '--ark', arkInput, '--json'], cap.ctx);
      expect(res.exitCode, cap.stderr.join('\n')).toBe(0);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        dgs_number: string | null;
        current_image_number: number | null;
        current_image_ark: string | null;
        prev_image_ark: string | null;
        next_image_ark: string | null;
      };
      expect(payload).toMatchObject({
        ok: true,
        dgs_number: '007600460',
        current_image_number: 12,
        current_image_ark: 'ark:/61903/3:1:33SQ-SYNTH-460',
        prev_image_ark: 'ark:/61903/3:1:33SQ-SYNTH-459',
        next_image_ark: 'ark:/61903/3:1:33SQ-SYNTH-461',
      });
    }

    const callsBeforeConflicts = requestedUrls.length;
    const conflictCases: readonly (readonly string[])[] = [
      ['film', '--ark', 'ark:/61903/3:1:33SQ-SYNTH-460', '--dgs', '007600460', '--json'],
      ['film', '007600460', '--ark', 'ark:/61903/3:1:33SQ-SYNTH-460', '--json'],
      ['film', '--ark', '   ', '--json'],
      ['film', '--ark', '007600460', '--json'],
      ['film', '--ark', 'TH-1961-46000-00000-00', '--json'],
    ];
    for (const argv of conflictCases) {
      const cap = makeTestContext({ env: authEnv, fetchHandler });
      const res = await runFamilySearchCommand(argv, cap.ctx);
      expect(res.exitCode).toBe(2);
      const errJson = JSON.parse(cap.stdout.join('\n')) as { ok: boolean; error_code: string };
      expect(errJson).toMatchObject({ ok: false, error_code: 'INVALID_ARGUMENT' });
    }
    expect(requestedUrls.length).toBe(callsBeforeConflicts);

    const filmHelpCap = makeTestContext({ env: authEnv });
    expect((await runFamilySearchCommand(['film', '--help'], filmHelpCap.ctx)).exitCode).toBe(0);
    const filmHelpText = filmHelpCap.stdout.join('\n');
    expect(filmHelpText).toContain('--ark <ARK_OR_URL>');
    expect(filmHelpText).toContain('named dgs_number (not dgs)');

    const rootHelpCap = makeTestContext({ env: authEnv });
    expect((await runFamilySearchCommand(['--help'], rootHelpCap.ctx)).exitCode).toBe(0);
    expect(rootHelpCap.stdout.join('\n')).toContain('--ark <ARK_OR_URL>');

    expect(FAMILYSEARCH_GUIDE.body).toContain('film --ark ark:/61903/3:1:33SQ-GYBZ-R43 --json');
    expect(FAMILYSEARCH_GUIDE.body).toContain('named `dgs_number`, not `dgs`');
  });

  it('always populates normalized dgs_number (never null) for film --dgs queries and assembleFilmResult', async () => {
    const authEnv = { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'fs-tok-pass46-film-dgs' };
    const fetchHandler = async (url: string) => {
      if (url.endsWith('/das/v2/dgs%3A007600461')) {
        // Deliberately omit `name` in DAS node payload to verify fallback to normalized queried DGS.
        return new Response(
          JSON.stringify({
            apid: 'TH-1961-46100-00000-00',
            childCount: 2,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/das/v2/dgs%3A007600461/children')) {
        return new Response(
          JSON.stringify({
            children: [
              { apid: 'TH-1961-46100-00001-01', name: '007600461_00001', order: 1 },
              { apid: 'TH-1961-46100-00001-02', name: '007600461_00002', order: 2 },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    for (const dgsInput of ['007600461', '7600461', '007600461_002_M9SC-D2K']) {
      const cap = makeTestContext({ env: authEnv, fetchHandler });
      const res = await runFamilySearchCommand(
        ['film', '--dgs', dgsInput, '--limit', '2', '--json'],
        cap.ctx
      );
      expect(res.exitCode, cap.stderr.join('\n')).toBe(0);
      const payload = JSON.parse(cap.stdout.join('\n')) as {
        ok: boolean;
        dgs_number: string | null;
        total_images: number;
        frames: Array<{ locator: string }>;
      };
      expect(payload.ok).toBe(true);
      expect(payload.dgs_number).toBe('007600461');
      expect(payload.total_images).toBe(2);
      expect(payload.frames[0]?.locator).toBe('dgs:007600461.007600461_00001');
    }

    const normalizedDirect = assembleFilmResult({
      dgsNumber: '7600461_002_M9SC-D2K',
      filmApid: 'TH-1961-46100-00000-00',
      totalImages: 2,
      start: 1,
      limit: 2,
      fetchedFrames: [],
      currentImageNumber: null,
      currentImageArk: null,
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: null,
      waypointImageCount: null,
      env: 'production',
      transport: 'oauth',
    });
    expect(normalizedDirect.dgs_number).toBe('007600461');
    expect(normalizedDirect.url).toContain('imageGroupNumbers=007600461');

    const blankDgs = assembleFilmResult({
      dgsNumber: '   ',
      filmApid: 'TH-1961-46100-00000-00',
      totalImages: 1,
      start: 1,
      limit: 1,
      fetchedFrames: [],
      currentImageNumber: null,
      currentImageArk: null,
      prevImageArk: null,
      nextImageArk: null,
      waypointImageIndex: null,
      waypointImageCount: null,
      env: 'production',
      transport: 'oauth',
    });
    expect(blankDgs.dgs_number).toBeNull();
    expect(blankDgs.url).toContain('rmsId=TH-1961-46100-00000-00');
  });
});
