import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectAntiBotChallenge } from '../runtime/http.js';
import { detectBotChallengeHtml } from '../runtime/primitives.js';
import { createRecordContext, type RecordCommandContext, RecordRuntimeError } from '../runtime/types.js';
import {
  assertAllowedFamilySearchUrl,
  buildAuthorizationUrl,
  buildCatalogWebUrl,
  buildGedcomXSearchQuery,
  buildSearchWebUrl,
  createFamilySearchCommand,
  DEFAULT_CDP_CONNECT_TIMEOUT_MS,
  defaultHeadedBrowserFactory,
  defaultOpenSystemBrowser,
  deriveCodeChallenge,
  detectFamilySearchChallenge,
  detectFamilySearchLoginRedirect,
  FAMILYSEARCH_LIVING_WARNING,
  type FamilySearchOverrides,
  getDefaultDevToolsActivePortPaths,
  type HeadedBrowserFactory,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
  isOAuthSessionExpired,
  isReusableFamilySearchPageUrl,
  loadSession,
  normalizeCatalogResponse,
  normalizeCurrentUser,
  normalizeMemoriesResponse,
  normalizeMemoryType,
  normalizePersonResponse,
  normalizeRecordResponse,
  normalizeSearchResponse,
  normalizeServiceAncestryResponse,
  normalizeServiceMemoriesResponse,
  normalizeServicePersonResponse,
  normalizeServiceSourcesResponse,
  normalizeSourcesResponse,
  type PlaywrightHeadedModule,
  parseArkOrUrl,
  redactFamilySearchSecrets,
  resolveBrowserProfileDir,
  resolveCdpEndpoint,
  resolveConfigDir,
  resolveFamilySearchEnv,
  runFamilySearchCommand,
  saveSession,
  startLoopbackCallbackServer,
  validateCdpUrl,
  validatePid,
  verifyOAuthState,
} from './familysearch.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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
    env: options.env ?? {},
    cwd: options.cwd ?? process.cwd(),
    fetchImpl,
    execFileImpl: async () => ({ stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }),
    sleepFn: async () => {},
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
    if (url.includes('/platform/records/search') || url.includes('/platform/tree/search')) {
      return new Response(JSON.stringify(SEARCH_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/x-gedcomx-v1+json' },
      });
    }
    if (url.includes('/ark:/61903/1:1:ABCD-1234')) {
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
      const cap = makeTestContext({ env });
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
      env: {},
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
      env: {},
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
        env: {},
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
      if (url.includes('/ark:/61903/1:1:ABCD-1234')) {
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
    expect(spAnc.stdout.join('\n')).toContain('G? #?');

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
      env: {},
      profileDir: path.join(tmpDir, 'p1'),
      timeoutMs: 1000,
      loadPlaywright: async () => emptyCtxPlaywright,
    });
    await h1.close();
    const h2 = await defaultHeadedBrowserFactory({
      env: {},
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
    ).toEqual([{ pid: 'L7XY-890', name: 'Clara Vance', relationship: 'spouse' }]);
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
      env: {},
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
        env: {},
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
    for (const args of readCases) {
      const cap = makeTestContext({ env: baseEnv });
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
        env: {},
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

      // Token must never be returned out of page.evaluate().
      expect(JSON.stringify([platformRes, serviceRes, cdnRes, arkRes])).not.toContain(secretSessionId);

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
          authorization: null,
          accept: 'application/x-gedcomx-v1+json',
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
        description: null,
      },
    ]);
  });
});
