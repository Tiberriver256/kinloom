import fs from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CdpEndpointError,
  getDefaultDevToolsActivePortPaths,
  isInteractiveTerminal,
  loadOptionalPlaywrightHeaded,
  type PlaywrightHeadedModule,
  parseDevToolsActivePortContent,
  resolveLocalhostCdpEndpoint,
  validateLocalhostCdpUrl,
} from '../runtime/cdp.js';
import { resolveBridgeSocketPathForDir } from '../runtime/cdpBridge.js';
import { createRecordContext, type RecordCommandContext } from '../runtime/types.js';
import {
  callGrplBridgeRpc,
  cleanupGrplBridgeFiles,
  createGrplBridgeClientHandle,
  ensureGrplBridgeRunning,
  inspectGrplBridgeStatus,
  readGrplBridgeMetadata,
  resolveGrplBridgeCliEntry,
  resolveGrplBridgeMetadataPath,
  startGrplBridgeServer,
  stopGrplBridge,
} from './grpl/bridge.js';
import {
  assertAllowedGrplUrl,
  assertGrplNotGated,
  buildGrplSearchExpression,
  buildGrplSearchUrl,
  detectArchivalMediaMagic,
  detectGrplBanGate,
  detectGrplCloudflareChallenge,
  isGrplPageAuthenticated,
  parseGrplDetailHtml,
  parseGrplObjectTarget,
  parseGrplSearchHtml,
  sanitizeGrplFilename,
} from './grpl/parsers.js';
import {
  loadGrplSession,
  normalizeGrplCookieHeader,
  redactGrplSecrets,
  resolveGrplCacheDir,
  resolveGrplConfigDir,
  resolveGrplSessionPath,
  saveGrplSession,
} from './grpl/session.js';
import { defaultGrplBrowserFactory, isReusableGrplTabUrl, resolveGrplCdpEndpoint } from './grpl/transport.js';
import { type GrplBrowserFetchResponse, type GrplBrowserHandle, GrplError } from './grpl/types.js';
import { createGrplCommand } from './grpl.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function createCaptureCtx(options: {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly fetchImpl?: typeof fetch;
  readonly nowMs?: () => number;
}): {
  readonly ctx: RecordCommandContext;
  readonly stdout: string[];
  readonly stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env: options.env ?? {},
    cwd: options.cwd ?? os.tmpdir(),
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    sleepFn: async () => {},
    nowMs: options.nowMs ?? (() => Date.parse('2026-12-21T12:00:00Z')),
  });
  return { ctx, stdout, stderr };
}

const SAMPLE_SEARCH_HTML = `<!doctype html>
<html>
<head><title>Search Results - Grand Rapids Public Library Digital Collections</title></head>
<body>
  <div class="resultsHeader">
    <span class="bResultCount">Showing 1 - 2 of 48 results</span>
  </div>
  <div class="bResultItem">
    <a href="/Detail/objects/10421" title="Grand Rapids City Hall, 1895">
      <img src="/media/grpl/images/1/0/thumb_10421.jpg" alt="City Hall" />
    </a>
    <div class="bResultItemText">
      <a href="/Detail/objects/10421">Grand Rapids City Hall, 1895</a>
    </div>
    <div class="bResultItemIdno">Coll. 054-02-01</div>
    <div class="bResultItemDate">1895</div>
    <div class="bResultItemCollection">Grand Rapids History Photo Collection</div>
  </div>
  <div class="bResultItem">
    <a href="https://digital.grpl.org/Detail/objects/10422">
      <img data-src="/media/grpl/images/1/0/thumb_10422.jpg" />
    </a>
    <div class="bResultItemText">
      <a href="/Detail/objects/10422">Monroe Avenue 1895 Streetcar</a>
    </div>
    <small class="idno">Coll. 054-02-02</small>
    <span class="date">circa 1895</span>
    <span class="collection">Streetcar Photograph Series</span>
  </div>
  <a class="jscroll-next" href="/Search/objects?search=Grand+Rapids+City+Hall&page=2">Next</a>
</body>
</html>`;

const SAMPLE_DETAIL_HTML = `<!doctype html>
<html>
<head>
  <title>Grand Rapids City Hall, 1895 - Grand Rapids Public Library</title>
  <meta property="og:title" content="Grand Rapids City Hall, 1895" />
</head>
<body>
  <nav aria-label="breadcrumb">
    <a href="/Detail/collections/54">Grand Rapids History Photo Collection</a>
    <a href="/Detail/collections/55">Civic Buildings Series</a>
  </nav>
  <h1 class="detailTitle">Grand Rapids City Hall, 1895</h1>
  <div class="unit"><h6>Identifier</h6>Coll. 054-02-01</div>
  <div class="unit"><h6>Date</h6>1895</div>
  <div class="unit"><h6>Description</h6>Exterior view of the 1888 limestone Grand Rapids City Hall facing Lyon Street.</div>
  <div class="unit"><h6>Box / Folder</h6>Box 2, Folder 1</div>
  <div class="unit"><h6>Subjects</h6>Civic buildings; Grand Rapids (Mich.)</div>
  <div class="unit"><h6>Rights</h6>Public Domain (pre-1923 publication)</div>
  <dl>
    <dt>Collection</dt>
    <dd>Grand Rapids History Photo Collection</dd>
  </dl>
  <a href="/Detail/DownloadRepresentation/representation_id/8801/object_id/10421/download/1/version/original">Download Original TIFF</a>
  <a href="/media/grpl/images/1/0/10421_large.jpg">Full Image</a>
  <a href="/media/grpl/docs/10421_notes.pdf">Finding Aid PDF</a>
  <script>var iiif = "https://digital.grpl.org/service.php/IIIF/manifest/10421";</script>
</body>
</html>`;

const BAN_GATE_HTML = `<!doctype html>
<html>
<head><title>Confirm you are human</title></head>
<body>
  <form action="/Ban/verify" method="post">
    <div id="banCaptcha" class="g-recaptcha" data-sitekey="example"></div>
  </form>
</body>
</html>`;

const CLOUDFLARE_HTML = `<!doctype html>
<html>
<head><title>Just a moment...</title></head>
<body>
  <div id="cf-browser-verification">Checking your browser before accessing digital.grpl.org</div>
</body>
</html>`;

const AUTH_LANDING_HTML = `<!doctype html>
<html>
<head><title>Advanced Search - Grand Rapids Public Library Digital Collections</title></head>
<body><form id="caAdvancedSearch"><input name="search" /></form></body>
</html>`;

const SAMPLE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const SAMPLE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const SAMPLE_TIFF_LE = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
const SAMPLE_TIFF_BE = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08]);
const SAMPLE_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'ascii');
const SAMPLE_GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'ascii');
const SAMPLE_WEBP = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 ', 'ascii');

function makeMockBrowserHandle(options: {
  readonly initialUrl?: string;
  readonly initialHtml?: string;
  readonly hasCookie?: boolean;
  readonly stateSequence?: readonly {
    readonly url: string;
    readonly html: string;
    readonly hasCookie: boolean;
  }[];
  readonly onFetch?: (url: string, accept: string) => Promise<GrplBrowserFetchResponse>;
}): GrplBrowserHandle & { readonly visited: string[]; closedCount: number } {
  let currentUrl = options.initialUrl ?? 'https://digital.grpl.org/Search/advanced/objects';
  let currentHtml = options.initialHtml ?? AUTH_LANDING_HTML;
  let cookiePresent = options.hasCookie ?? true;
  let seqIdx = 0;
  const visited: string[] = [];

  const handle: GrplBrowserHandle & { readonly visited: string[]; closedCount: number } = {
    kind: 'cdp',
    cdpUrl: 'ws://127.0.0.1:9222/devtools/browser/test',
    visited,
    closedCount: 0,
    async goto(url: string) {
      visited.push(url);
      currentUrl = url;
      return { url: currentUrl, html: currentHtml };
    },
    async currentState() {
      if (options.stateSequence && options.stateSequence.length > 0) {
        const entry = options.stateSequence[Math.min(seqIdx, options.stateSequence.length - 1)]!;
        seqIdx += 1;
        currentUrl = entry.url;
        currentHtml = entry.html;
        cookiePresent = entry.hasCookie;
      }
      return { url: currentUrl, html: currentHtml };
    },
    async hasCookie(name: string) {
      return name === 'collectiveaccess' && cookiePresent;
    },
    async fetchInContext(url: string, accept: string) {
      if (options.onFetch) {
        return options.onFetch(url, accept);
      }
      return {
        status: 200,
        url,
        contentType: 'text/html; charset=utf-8',
        bodyBase64: Buffer.from(SAMPLE_SEARCH_HTML, 'utf8').toString('base64'),
      };
    },
    async close() {
      handle.closedCount += 1;
    },
  };
  return handle;
}

describe('shared CDP endpoint helpers', () => {
  it('validates localhost CDP URLs and parses DevToolsActivePort across platforms', () => {
    expect(validateLocalhostCdpUrl('http://127.0.0.1:9222')).toBe('http://127.0.0.1:9222/');
    expect(validateLocalhostCdpUrl('ws://localhost:9222/devtools/browser/abc')).toBe(
      'ws://localhost:9222/devtools/browser/abc'
    );
    expect(() => validateLocalhostCdpUrl('not a url')).toThrow(CdpEndpointError);
    expect(() => validateLocalhostCdpUrl('ftp://127.0.0.1:9222')).toThrow(/Unsupported --cdp-url scheme/);
    expect(() => validateLocalhostCdpUrl('http://192.168.1.50:9222')).toThrow(/Refused remote/);

    const darwinPaths = getDefaultDevToolsActivePortPaths({ HOME: '/Users/tester' }, 'darwin');
    expect(darwinPaths[0]).toContain('Library/Application Support/Google/Chrome/DevToolsActivePort');

    const linuxPaths = getDefaultDevToolsActivePortPaths(
      { HOME: '/home/tester', XDG_CONFIG_HOME: '/tmp/xdg' },
      'linux'
    );
    expect(linuxPaths.some((p) => p.includes('/tmp/xdg/google-chrome/DevToolsActivePort'))).toBe(true);

    expect(parseDevToolsActivePortContent('abc\n/devtools/browser/1', '/p').ok).toBe(false);
    expect(parseDevToolsActivePortContent('99999\n/devtools/browser/1', '/p').ok).toBe(false);
    expect(parseDevToolsActivePortContent('9222\n/bad-path', '/p').ok).toBe(false);
    expect(parseDevToolsActivePortContent('9222\n/devtools/browser/uuid-1', '/p')).toEqual({
      ok: true,
      url: 'ws://127.0.0.1:9222/devtools/browser/uuid-1',
    });

    const resolved = resolveLocalhostCdpEndpoint('auto', {
      candidatePaths: ['/missing', '/present'],
      readFileSync: (p) => {
        if (p === '/present') return '9222\n/devtools/browser/ok-id\n';
        throw new Error('ENOENT');
      },
    });
    expect(resolved).toBe('ws://127.0.0.1:9222/devtools/browser/ok-id');

    expect(() =>
      resolveLocalhostCdpEndpoint('auto', {
        candidatePaths: ['/bad'],
        readFileSync: () => 'invalid',
      })
    ).toThrow(/Malformed DevToolsActivePort/);

    expect(() =>
      resolveLocalhostCdpEndpoint('auto', {
        candidatePaths: ['/missing'],
        readFileSync: () => {
          throw new Error('ENOENT');
        },
      })
    ).toThrow(/No Chrome DevToolsActivePort file found/);
  });

  it('surfaces BROWSER_UNAVAILABLE when playwright-core loader fails', async () => {
    await expect(
      loadOptionalPlaywrightHeaded(async () => {
        throw new Error('Cannot find module playwright-core');
      })
    ).rejects.toThrow(/playwright-core/);
  });
});

describe('GRPL parsers, gate detection, URL builders, and media validation', () => {
  it('builds Pawtucket2 search expressions and URLs for all scopes', () => {
    expect(
      buildGrplSearchExpression({
        query: 'Grand Rapids City Hall',
        title: 'furniture exhibition',
        idno: 'Coll. 054',
        date: '1895',
        collection: 'History Photos',
      })
    ).toBe(
      'Grand Rapids City Hall AND ca_objects.preferred_labels:"furniture exhibition" AND ca_objects.idno:"Coll. 054" AND ca_objects.dates:"1895" AND ca_collections.preferred_labels:"History Photos"'
    );

    expect(buildGrplSearchUrl({ query: '1895 streetcar', type: 'objects', page: 2 })).toBe(
      'https://digital.grpl.org/Search/objects?search=1895+streetcar&page=2'
    );
    expect(buildGrplSearchUrl({ query: 'Abraham Lincoln', type: 'publications' })).toBe(
      'https://digital.grpl.org/Search/publications?search=Abraham+Lincoln'
    );
    expect(buildGrplSearchUrl({ query: 'furniture', type: 'multi' })).toBe(
      'https://digital.grpl.org/MultiSearch/Index?search=furniture'
    );
    expect(() => buildGrplSearchUrl({ type: 'objects' })).toThrow(/Provide a search query/);
  });

  it('parses numeric object IDs and Detail URLs while rejecting off-origin or malformed targets', () => {
    expect(parseGrplObjectTarget('10421')).toEqual({
      objectId: '10421',
      recordType: 'objects',
      detailUrl: 'https://digital.grpl.org/Detail/objects/10421',
    });
    expect(parseGrplObjectTarget('https://digital.grpl.org/index.php/Detail/publications/77')).toEqual({
      objectId: '77',
      recordType: 'publications',
      detailUrl: 'https://digital.grpl.org/Detail/publications/77',
    });
    expect(() => parseGrplObjectTarget('')).toThrow(GrplError);
    expect(() => parseGrplObjectTarget('https://example.com/Detail/objects/1')).toThrow(
      /not in the allowlist/
    );
    expect(() => parseGrplObjectTarget('https://digital.grpl.org/About')).toThrow(/Could not parse/);
    expect(() => assertAllowedGrplUrl('http://127.0.0.1/test')).toThrow(GrplError);
  });

  it('detects /Ban/confirm reCAPTCHA gates and Cloudflare anti-bot challenges cleanly', () => {
    expect(detectGrplBanGate('https://digital.grpl.org/Ban/confirm', '<html></html>')).toBe(true);
    expect(detectGrplBanGate('https://digital.grpl.org/Search/objects', BAN_GATE_HTML)).toBe(true);
    expect(detectGrplBanGate('https://digital.grpl.org/Search/objects', SAMPLE_SEARCH_HTML)).toBe(false);

    expect(detectGrplCloudflareChallenge({ cfMitigated: 'challenge', html: '' })).toBe(true);
    expect(detectGrplCloudflareChallenge({ status: 403, html: CLOUDFLARE_HTML })).toBe(true);
    expect(detectGrplCloudflareChallenge({ status: 403, html: '<html>Cloudflare blocked</html>' })).toBe(
      true
    );
    expect(detectGrplCloudflareChallenge({ status: 200, html: SAMPLE_SEARCH_HTML })).toBe(false);

    expect(() =>
      assertGrplNotGated({ url: 'https://digital.grpl.org/Ban/confirm', html: BAN_GATE_HTML })
    ).toThrow(/\/Ban\/confirm/);
    expect(() =>
      assertGrplNotGated({
        url: 'https://digital.grpl.org/Search/objects',
        html: CLOUDFLARE_HTML,
        status: 403,
      })
    ).toThrow(/Cloudflare/);

    expect(
      isGrplPageAuthenticated('https://digital.grpl.org/Search/advanced/objects', AUTH_LANDING_HTML)
    ).toBe(true);
    expect(isGrplPageAuthenticated('https://digital.grpl.org/Ban/confirm', BAN_GATE_HTML)).toBe(false);
    expect(isGrplPageAuthenticated('https://example.com/', AUTH_LANDING_HTML)).toBe(false);
    expect(isGrplPageAuthenticated('not-a-url', AUTH_LANDING_HTML)).toBe(false);
  });

  it('parses Pawtucket2 search result tiles, fallback links, and pagination metadata', () => {
    const parsed = parseGrplSearchHtml(
      SAMPLE_SEARCH_HTML,
      { query: 'Grand Rapids City Hall', type: 'objects', page: 1, limit: 24 },
      'https://digital.grpl.org/Search/objects?search=Grand+Rapids+City+Hall'
    );
    expect(parsed.resultCount).toBe(48);
    expect(parsed.returned).toBe(2);
    expect(parsed.hasNextPage).toBe(true);
    expect(parsed.nextPageUrl).toBe(
      'https://digital.grpl.org/Search/objects?search=Grand+Rapids+City+Hall&page=2'
    );
    expect(parsed.items[0]).toEqual({
      objectId: '10421',
      recordType: 'objects',
      title: 'Grand Rapids City Hall, 1895',
      identifier: 'Coll. 054-02-01',
      date: '1895',
      collection: 'Grand Rapids History Photo Collection',
      detailUrl: 'https://digital.grpl.org/Detail/objects/10421',
      thumbnailUrl: 'https://digital.grpl.org/media/grpl/images/1/0/thumb_10421.jpg',
    });

    const fallbackHtml =
      '<html><body><h1>12 results</h1><a href="/Detail/publications/99">City Directory 1895</a></body></html>';
    const fallbackParsed = parseGrplSearchHtml(
      fallbackHtml,
      { query: 'City Directory', type: 'publications', page: 1, limit: 10 },
      'https://digital.grpl.org/Search/publications?search=City+Directory'
    );
    expect(fallbackParsed.resultCount).toBe(12);
    expect(fallbackParsed.items).toHaveLength(1);
    expect(fallbackParsed.items[0]?.objectId).toBe('99');
    expect(fallbackParsed.items[0]?.recordType).toBe('publications');
  });

  it('parses Pawtucket2 object detail pages and media representations', () => {
    const detail = parseGrplDetailHtml(SAMPLE_DETAIL_HTML, {
      objectId: '10421',
      recordType: 'objects',
      detailUrl: 'https://digital.grpl.org/Detail/objects/10421',
    });
    expect(detail.title).toBe('Grand Rapids City Hall, 1895');
    expect(detail.identifier).toBe('Coll. 054-02-01');
    expect(detail.dates).toEqual(['1895']);
    expect(detail.description).toContain('limestone Grand Rapids City Hall');
    expect(detail.collection).toBe('Grand Rapids History Photo Collection');
    expect(detail.hierarchy).toEqual(['Grand Rapids History Photo Collection', 'Civic Buildings Series']);
    expect(detail.physicalNotes).toEqual(['Box 2, Folder 1']);
    expect(detail.subjects).toEqual(['Civic buildings; Grand Rapids (Mich.)']);
    expect(detail.rights).toBe('Public Domain (pre-1923 publication)');
    expect(detail.media).toHaveLength(4);
    expect(detail.media[0]).toMatchObject({
      kind: 'download',
      representationId: '8801',
    });
    expect(detail.media[1]).toMatchObject({ kind: 'image', mimeHint: 'image/jpeg' });
    expect(detail.media[2]).toMatchObject({ kind: 'pdf', mimeHint: 'application/pdf' });
    expect(detail.media[3]).toMatchObject({ kind: 'iiif', mimeHint: 'application/json' });
  });

  it('validates archival media magic bytes and sanitizes download filenames', () => {
    expect(detectArchivalMediaMagic(SAMPLE_JPEG)?.format).toBe('jpeg');
    expect(detectArchivalMediaMagic(SAMPLE_PNG)?.format).toBe('png');
    expect(detectArchivalMediaMagic(SAMPLE_TIFF_LE)?.format).toBe('tiff');
    expect(detectArchivalMediaMagic(SAMPLE_TIFF_BE)?.format).toBe('tiff');
    expect(detectArchivalMediaMagic(SAMPLE_PDF)?.format).toBe('pdf');
    expect(detectArchivalMediaMagic(SAMPLE_GIF)?.format).toBe('gif');
    expect(detectArchivalMediaMagic(SAMPLE_WEBP)?.format).toBe('webp');
    expect(detectArchivalMediaMagic(Buffer.from('<!doctype html><html></html>'))).toBeNull();
    expect(detectArchivalMediaMagic(Buffer.from([0x01, 0x02]))).toBeNull();
    expect(detectArchivalMediaMagic(Buffer.from('plain text payload'))).toBeNull();

    expect(sanitizeGrplFilename({ objectId: '10421', recordType: 'objects', index: 1, ext: '.jpg' })).toBe(
      'grpl-objects-10421.jpg'
    );
    expect(
      sanitizeGrplFilename({ objectId: '../bad/id', recordType: 'objects', index: 2, ext: '.pdf' })
    ).toBe('grpl-objects-bad-id-2.pdf');
  });
});

describe('GRPL session, CDP browser factory, and local mode-0600 bridge daemon', () => {
  it('saves, loads, and redacts GRPL session secrets safely', async () => {
    const tmp = await makeTempDir('kinloom-grpl-sess-');
    const env: NodeJS.ProcessEnv = { KINLOOM_GRPL_CONFIG_DIR: tmp, HOME: tmp };
    expect(resolveGrplConfigDir(env)).toBe(tmp);
    expect(resolveGrplCacheDir(env)).toBe(path.join(tmp, '.cache', 'kinloom-grpl'));
    expect(loadGrplSession(env)).toBeNull();

    expect(normalizeGrplCookieHeader('abc123')).toBe('collectiveaccess=abc123');
    expect(normalizeGrplCookieHeader('collectiveaccess=xyz; cf_clearance=q')).toBe(
      'collectiveaccess=xyz; cf_clearance=q'
    );
    expect(() => normalizeGrplCookieHeader('  ')).toThrow(GrplError);
    expect(() => normalizeGrplCookieHeader('a=1\r\nb=2')).toThrow(GrplError);

    const sessionPath = saveGrplSession(env, {
      schema: 1,
      cdp_url: 'auto',
      cookie: 'collectiveaccess=secret-session-value',
      authenticated_at: '2026-12-21T12:00:00.000Z',
    });
    expect(sessionPath).toBe(resolveGrplSessionPath(env));
    expect(loadGrplSession(env)).toMatchObject({
      cdp_url: 'auto',
      cookie: 'collectiveaccess=secret-session-value',
    });

    await writeFile(sessionPath, '{bad json', 'utf8');
    expect(loadGrplSession(env)).toBeNull();
    await writeFile(sessionPath, JSON.stringify({ schema: 2 }), 'utf8');
    expect(loadGrplSession(env)).toBeNull();

    expect(redactGrplSecrets('Cookie: collectiveaccess=tok123', ['tok123'])).not.toContain('tok123');
  });

  it('connects over CDP (reusing GRPL tab or opening temp tab) and persistent visible browser via defaultGrplBrowserFactory', async () => {
    const tmp = await makeTempDir('kinloom-grpl-pw-');
    const makeMockPage = (pageUrl: string) => ({
      goto: vi.fn(async () => undefined),
      url: () => pageUrl,
      content: async () => AUTH_LANDING_HTML,
      evaluate: async <R, A>(_fn: (arg: A) => R | Promise<R>, _arg: A): Promise<R> =>
        ({
          status: 200,
          url: 'https://digital.grpl.org/Search/objects?search=test',
          contentType: 'text/html',
          bodyBase64: Buffer.from(SAMPLE_SEARCH_HTML).toString('base64'),
        }) as R,
      close: vi.fn(async () => undefined),
    });

    const grplPage = makeMockPage('https://digital.grpl.org/Search/advanced/objects');
    const cdpClose = vi.fn(async () => undefined);
    const mockPlaywright: PlaywrightHeadedModule = {
      chromium: {
        connectOverCDP: vi.fn(async () => ({
          contexts: () => [
            {
              pages: () => [grplPage],
              newPage: async () => makeMockPage('about:blank'),
              cookies: async () => [{ name: 'collectiveaccess', value: 'cookie-val' }],
              close: async () => undefined,
            },
          ],
          newContext: async () => ({
            pages: () => [],
            newPage: async () => makeMockPage('about:blank'),
            close: async () => undefined,
          }),
          close: cdpClose,
          on: () => undefined,
        })),
        launchPersistentContext: vi.fn(async () => ({
          pages: () => [makeMockPage('about:blank')],
          newPage: async () => makeMockPage('about:blank'),
          cookies: async () => [{ name: 'collectiveaccess', value: 'cookie-val' }],
          close: async () => undefined,
        })),
      },
    };

    const reusedHandle = await defaultGrplBrowserFactory({
      env: {},
      profileDir: path.join(tmp, 'profile'),
      cdpUrl: 'http://127.0.0.1:9222',
      timeoutMs: 5_000,
      loadPlaywright: async () => mockPlaywright,
    });
    expect(reusedHandle.kind).toBe('cdp');
    expect(await reusedHandle.hasCookie('collectiveaccess')).toBe(true);
    const state = await reusedHandle.currentState();
    expect(state.url).toBe('https://digital.grpl.org/Search/advanced/objects');
    const fetched = await reusedHandle.fetchInContext(
      'https://digital.grpl.org/Search/objects?search=test',
      'text/html',
      5_000
    );
    expect(fetched.status).toBe(200);
    await reusedHandle.close();
    expect(grplPage.close).not.toHaveBeenCalled();
    expect(cdpClose).toHaveBeenCalledTimes(1);

    const persistentHandle = await defaultGrplBrowserFactory({
      env: {},
      profileDir: path.join(tmp, 'profile-persist'),
      timeoutMs: 5_000,
      loadPlaywright: async () => mockPlaywright,
    });
    expect(persistentHandle.kind).toBe('persistent');
    await persistentHandle.goto('https://digital.grpl.org/Search/advanced/objects', 5_000);
    await persistentHandle.close();

    expect(isReusableGrplTabUrl('https://digital.grpl.org/Detail/objects/1')).toBe(true);
    expect(isReusableGrplTabUrl('https://digital.grpl.org/Ban/confirm')).toBe(false);
    expect(isReusableGrplTabUrl('bad-url')).toBe(false);
    expect(() => resolveGrplCdpEndpoint('http://example.com:9222', {})).toThrow(GrplError);
  });

  it('runs a real localhost Unix-socket GRPL CDP bridge daemon with auth token checks and clean stop', async () => {
    const tmp = await makeTempDir('kinloom-grpl-bridge-');
    const env: NodeJS.ProcessEnv = { KINLOOM_GRPL_CONFIG_DIR: tmp };
    expect(resolveBridgeSocketPathForDir(tmp, 'kinloom-grpl-', 'win32')).toMatch(
      /^\\\\\.\\pipe\\kinloom-grpl-/
    );
    expect(await inspectGrplBridgeStatus(env)).toMatchObject({ active: false, pid: null });

    const mockHandle = makeMockBrowserHandle({ hasCookie: true });
    const server = await startGrplBridgeServer({
      env,
      cdpTarget: 'auto',
      resolvedCdpUrl: 'ws://127.0.0.1:9222/devtools/browser/test',
      browserFactory: async () => mockHandle,
      idleTimeoutMs: 60_000,
    });

    try {
      const status = await inspectGrplBridgeStatus(env);
      expect(status.active).toBe(true);
      expect(status.cdp_target).toBe('auto');

      const meta = readGrplBridgeMetadata(env);
      expect(meta?.auth_token).toBe(server.metadata.auth_token);

      await expect(
        callGrplBridgeRpc(server.socketPath, 'wrong-token', { method: 'ping' }, 2_000)
      ).rejects.toThrow(/Unauthorized/);

      const client = createGrplBridgeClientHandle(server.metadata);
      expect(await client.hasCookie('collectiveaccess')).toBe(true);
      expect((await client.currentState()).url).toBe('https://digital.grpl.org/Search/advanced/objects');
      expect((await client.goto('https://digital.grpl.org/Search/objects?search=test', 2_000)).url).toBe(
        'https://digital.grpl.org/Search/objects?search=test'
      );
      const res = await client.fetchInContext(
        'https://digital.grpl.org/Search/objects?search=test',
        'text/html',
        2_000
      );
      expect(res.status).toBe(200);
      await client.close();

      // ensureGrplBridgeRunning reuses already active matching bridge
      const reused = await ensureGrplBridgeRunning({ env, cdpTarget: 'auto' });
      expect(reused.kind).toBe('cdp');

      // stopGrplBridge shuts down cleanly and removes metadata/socket files
      const stopRes = await stopGrplBridge(env);
      expect(stopRes.stopped).toBe(true);
      await server.closed;
      expect(fs.existsSync(resolveGrplBridgeMetadataPath(env))).toBe(false);
    } finally {
      await server.stop();
    }

    // Spawn failure path: daemon exits before ready
    await expect(
      ensureGrplBridgeRunning({
        env,
        cdpTarget: 'auto',
        readyTimeoutMs: 200,
        pollIntervalMs: 10,
        spawnDaemon: () => ({ pid: 999999, exited: Promise.resolve(1) }),
      })
    ).rejects.toThrow(/exited before becoming ready/);

    // Stale bridge file cleanup
    await writeFile(
      resolveGrplBridgeMetadataPath(env),
      JSON.stringify({
        schema: 1,
        pid: 1,
        socket_path: '/tmp/nonexistent.sock',
        auth_token: 'tok',
        cdp_target: 'auto',
        started_at: '2026-01-01',
        idle_timeout_ms: 1000,
        last_activity_at: '2026-01-01',
        expires_at: '2026-01-01',
      })
    );
    const staleStop = await stopGrplBridge(env);
    expect(staleStop.stopped).toBe(false);
    expect(staleStop.cleanedStale).toBe(true);
    expect(cleanupGrplBridgeFiles(env)).toBe(false);

    // Malformed RPC line on raw socket returns INVALID_ARGUMENT cleanly
    const server2 = await startGrplBridgeServer({
      env,
      cdpTarget: 'auto',
      resolvedCdpUrl: 'ws://127.0.0.1:9222/devtools/browser/test2',
      browserFactory: async () => mockHandle,
      idleTimeoutMs: 60_000,
    });
    try {
      const rawResp = await new Promise<string>((resolve, reject) => {
        const s = net.createConnection(server2.socketPath);
        s.once('error', reject);
        s.once('connect', () => s.write('{bad json\n'));
        let buf = '';
        s.on('data', (c) => {
          buf += c.toString('utf8');
        });
        s.once('end', () => resolve(buf));
      });
      expect(rawResp).toContain('Malformed GRPL bridge RPC request');
    } finally {
      await server2.stop();
    }
  });

  it('enforces GRPL 64 MiB frame limit, closes browserHandle on bind failure, and coordinates concurrent startups with bridge.lock', async () => {
    const tmp = await makeTempDir('kinloom-grpl-guards-');
    const env: NodeJS.ProcessEnv = { KINLOOM_GRPL_CONFIG_DIR: tmp };

    // 1. Bind failure must close browserHandle cleanly.
    const bindFailDir = path.join(tmp, 'bind-fail');
    fs.mkdirSync(path.join(bindFailDir, 'bridge.sock'), { recursive: true });
    const closeSpy = vi.fn(async () => undefined);
    const mockHandle = { ...makeMockBrowserHandle({ hasCookie: true }), close: closeSpy };
    await expect(
      startGrplBridgeServer({
        env: { KINLOOM_GRPL_CONFIG_DIR: bindFailDir },
        cdpTarget: 'auto',
        resolvedCdpUrl: 'ws://127.0.0.1:9222/devtools/browser/bindfail',
        browserFactory: async () => mockHandle,
        idleTimeoutMs: 60_000,
      })
    ).rejects.toThrow();
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // 2. Oversized request frame (> 64 MiB) is rejected by server.
    const server = await startGrplBridgeServer({
      env,
      cdpTarget: 'auto',
      resolvedCdpUrl: 'ws://127.0.0.1:9222/devtools/browser/framecap',
      browserFactory: async () => makeMockBrowserHandle({ hasCookie: true }),
      idleTimeoutMs: 60_000,
    });
    try {
      const oversizeResp = await new Promise<string>((resolve, reject) => {
        const socket = net.createConnection(server.socketPath);
        const chunk = Buffer.alloc(1024 * 1024, 0x78);
        let received = '';
        let written = 0;
        const pump = (): void => {
          while (written < 66 && !socket.destroyed) {
            written += 1;
            if (!socket.write(chunk)) {
              socket.once('drain', pump);
              return;
            }
          }
        };
        socket.once('error', (err) => {
          if (received.length > 0) {
            resolve(received);
          } else {
            reject(err);
          }
        });
        socket.once('connect', pump);
        socket.on('data', (c) => {
          received += c.toString('utf8');
        });
        socket.once('end', () => resolve(received));
        socket.once('close', () => {
          if (received.length > 0) {
            resolve(received);
          }
        });
      });
      expect(oversizeResp).toContain('exceeded maximum frame size');
    } finally {
      await server.stop();
    }

    // 3. Concurrent ensureGrplBridgeRunning callers serialize via bridge.lock and spawn once.
    const raceDir = path.join(tmp, 'race');
    const raceEnv: NodeJS.ProcessEnv = { KINLOOM_GRPL_CONFIG_DIR: raceDir };
    let spawns = 0;
    let spawnedServer: Awaited<ReturnType<typeof startGrplBridgeServer>> | undefined;
    try {
      const spawnOnce = async () => {
        spawns += 1;
        await new Promise((resolve) => setTimeout(resolve, 60));
        spawnedServer = await startGrplBridgeServer({
          env: raceEnv,
          cdpTarget: 'auto',
          resolvedCdpUrl: 'ws://127.0.0.1:9222/devtools/browser/race',
          browserFactory: async () => makeMockBrowserHandle({ hasCookie: true }),
          idleTimeoutMs: 60_000,
        });
        return { pid: process.pid };
      };
      const [h1, h2] = await Promise.all([
        ensureGrplBridgeRunning({
          env: raceEnv,
          cdpTarget: 'auto',
          readyTimeoutMs: 5_000,
          pollIntervalMs: 15,
          spawnDaemon: spawnOnce,
        }),
        ensureGrplBridgeRunning({
          env: raceEnv,
          cdpTarget: 'auto',
          readyTimeoutMs: 5_000,
          pollIntervalMs: 15,
          spawnDaemon: spawnOnce,
        }),
      ]);
      expect(spawns).toBe(1);
      expect(h1.kind).toBe('cdp');
      expect(h2.kind).toBe('cdp');
      expect(await h1.hasCookie('collectiveaccess')).toBe(true);
    } finally {
      await spawnedServer?.stop();
    }
  });
});

describe('kinloom grpl end-to-end CLI subcommands', () => {
  it('supports root help, offline url builder, and unknown subcommand validation', async () => {
    const cmd = createGrplCommand();
    const { ctx, stdout } = createCaptureCtx({});
    const helpRes = await cmd(['--help'], ctx);
    expect(helpRes.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('kinloom grpl <command>');

    const urlCap = createCaptureCtx({});
    const urlRes = await cmd(['url', 'Grand Rapids City Hall', '--type', 'objects', '--json'], urlCap.ctx);
    expect(urlRes.exitCode).toBe(0);
    expect(JSON.parse(urlCap.stdout.join(''))).toEqual({
      ok: true,
      source: 'grpl',
      type: 'objects',
      url: 'https://digital.grpl.org/Search/objects?search=Grand+Rapids+City+Hall',
    });

    const badCap = createCaptureCtx({});
    const badRes = await cmd(['nope', '--json'], badCap.ctx);
    expect(badRes.exitCode).toBe(2);
    expect(JSON.parse(badCap.stdout.join(''))).toMatchObject({
      ok: false,
      error_code: 'INVALID_ARGUMENT',
    });
  });

  it('handles grpl auth interactive polling, --cookie, --status, --stop, and non-interactive rejection', async () => {
    const tmp = await makeTempDir('kinloom-grpl-auth-');
    const env: NodeJS.ProcessEnv = { KINLOOM_GRPL_CONFIG_DIR: tmp, KINLOOM_GRPL_NO_BRIDGE: '1' };

    // Non-interactive terminal fails fast with exit 2
    const nonIntCmd = createGrplCommand({ isInteractive: () => false });
    const nonIntCap = createCaptureCtx({ env });
    const nonIntRes = await nonIntCmd(['auth', '--json'], nonIntCap.ctx);
    expect(nonIntRes.exitCode).toBe(2);
    expect(JSON.parse(nonIntCap.stdout.join(''))).toMatchObject({
      ok: false,
      error_code: 'INTERACTIVE_HUMAN_AUTH_REQUIRED',
      requires_interactive_human: true,
    });

    // Save cookie via --cookie without leaking cookie value in stdout
    const cookieCap = createCaptureCtx({ env });
    const cookieRes = await nonIntCmd(['auth', '--cookie', 'collectiveaccess=topsecret123'], cookieCap.ctx);
    expect(cookieRes.exitCode).toBe(0);
    expect(cookieCap.stdout.join('\n')).not.toContain('topsecret123');

    // Inspect status
    const statusCap = createCaptureCtx({ env });
    const statusRes = await nonIntCmd(['auth', '--status', '--json'], statusCap.ctx);
    expect(statusRes.exitCode).toBe(0);
    expect(JSON.parse(statusCap.stdout.join(''))).toMatchObject({
      ok: true,
      has_session: true,
      has_cookie: true,
    });

    // Stop when no bridge active
    const stopCap = createCaptureCtx({ env });
    const stopRes = await nonIntCmd(['auth', '--stop'], stopCap.ctx);
    expect(stopRes.exitCode).toBe(0);
    expect(stopCap.stdout.join('\n')).toContain('No active GRPL CDP bridge');

    // Interactive auth polling transitions from /Ban/confirm -> authenticated #caAdvancedSearch with cookie
    let now = Date.parse('2026-12-21T12:00:00Z');
    const pollingHandle = makeMockBrowserHandle({
      stateSequence: [
        { url: 'https://digital.grpl.org/Ban/confirm', html: BAN_GATE_HTML, hasCookie: false },
        { url: 'https://digital.grpl.org/Ban/confirm', html: BAN_GATE_HTML, hasCookie: false },
        { url: 'https://digital.grpl.org/Search/advanced/objects', html: AUTH_LANDING_HTML, hasCookie: true },
        { url: 'https://digital.grpl.org/Search/advanced/objects', html: AUTH_LANDING_HTML, hasCookie: true },
      ],
    });
    const authCmd = createGrplCommand({
      isInteractive: () => true,
      authPollIntervalMs: 10,
      browserFactory: async () => pollingHandle,
    });
    const authCap = createCaptureCtx({
      env,
      nowMs: () => {
        now += 50;
        return now;
      },
    });
    const authRes = await authCmd(
      ['auth', '--cdp-url', 'http://127.0.0.1:9222', '--daemon', '--json'],
      authCap.ctx
    );
    expect(authRes.exitCode).toBe(0);
    expect(JSON.parse(authCap.stdout.join(''))).toMatchObject({
      ok: true,
      authenticated: true,
      has_session_cookie: true,
      bridge_active: true,
    });
  });

  it('executes search, get, and download through CDP transport with SHA-256 disk cache and magic-byte checks', async () => {
    const tmp = await makeTempDir('kinloom-grpl-e2e-');
    const cacheDir = path.join(tmp, 'cache');
    const outDir = path.join(tmp, 'downloads');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_GRPL_CONFIG_DIR: path.join(tmp, 'config'),
      KINLOOM_GRPL_CACHE_DIR: cacheDir,
      KINLOOM_GRPL_NO_BRIDGE: '1',
    };

    let fetchCount = 0;
    const mockHandle = makeMockBrowserHandle({
      onFetch: async (url) => {
        fetchCount += 1;
        if (url.includes('/Search/objects')) {
          return {
            status: 200,
            url,
            contentType: 'text/html; charset=utf-8',
            bodyBase64: Buffer.from(SAMPLE_SEARCH_HTML).toString('base64'),
          };
        }
        if (url.includes('/Detail/objects/10421')) {
          return {
            status: 200,
            url,
            contentType: 'text/html; charset=utf-8',
            bodyBase64: Buffer.from(SAMPLE_DETAIL_HTML).toString('base64'),
          };
        }
        if (url.includes('DownloadRepresentation')) {
          return {
            status: 200,
            url,
            contentType: 'image/tiff',
            bodyBase64: SAMPLE_TIFF_LE.toString('base64'),
          };
        }
        if (url.endsWith('.jpg')) {
          return {
            status: 200,
            url,
            contentType: 'image/jpeg',
            bodyBase64: SAMPLE_JPEG.toString('base64'),
          };
        }
        if (url.endsWith('.pdf')) {
          return {
            status: 200,
            url,
            contentType: 'application/pdf',
            bodyBase64: SAMPLE_PDF.toString('base64'),
          };
        }
        return {
          status: 404,
          url,
          contentType: 'text/html',
          bodyBase64: Buffer.from('Not found').toString('base64'),
        };
      },
    });

    const cmd = createGrplCommand({
      browserFactory: async () => mockHandle,
      minIntervalMs: 0,
    });

    // 1. Search live -> caches on disk
    const searchCap1 = createCaptureCtx({ env });
    const searchRes1 = await cmd(
      ['search', 'Grand Rapids City Hall', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      searchCap1.ctx
    );
    expect(searchRes1.exitCode).toBe(0);
    expect(searchRes1.cacheHit).toBe(false);
    const searchJson1 = JSON.parse(searchCap1.stdout.join(''));
    expect(searchJson1.resultCount).toBe(48);
    expect(searchJson1.items).toHaveLength(2);
    expect(fetchCount).toBe(1);

    // 2. Second identical search hits SHA-256 disk cache without hitting browser
    const searchCap2 = createCaptureCtx({ env });
    const searchRes2 = await cmd(
      ['search', 'Grand Rapids City Hall', '--cdp-url', 'http://127.0.0.1:9222'],
      searchCap2.ctx
    );
    expect(searchRes2.exitCode).toBe(0);
    expect(searchRes2.cacheHit).toBe(true);
    expect(fetchCount).toBe(1);
    expect(searchCap2.stdout.join('\n')).toContain('[cached]');

    // 3. Get object detail
    const getCap = createCaptureCtx({ env });
    const getRes = await cmd(['get', '10421', '--cdp-url', 'http://127.0.0.1:9222', '--json'], getCap.ctx);
    expect(getRes.exitCode).toBe(0);
    const getJson = JSON.parse(getCap.stdout.join(''));
    expect(getJson.title).toBe('Grand Rapids City Hall, 1895');
    expect(getJson.media).toHaveLength(4);

    // 4. Download --all saves verified TIFF, JPEG, and PDF (skipping IIIF JSON manifest) with SHA-256 hashes
    const dlCap = createCaptureCtx({ env });
    const dlRes = await cmd(
      ['download', '10421', '--all', '--out-dir', outDir, '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      dlCap.ctx
    );
    expect(dlRes.exitCode).toBe(0);
    const dlJson = JSON.parse(dlCap.stdout.join(''));
    expect(dlJson.count).toBe(3);
    expect(dlJson.files.map((f: { format: string }) => f.format)).toEqual(['tiff', 'jpeg', 'pdf']);
    for (const file of dlJson.files as { outputPath: string; sha256: string }[]) {
      expect(fs.existsSync(file.outputPath)).toBe(true);
      expect(file.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it('fails fast on /Ban/confirm, Cloudflare 403, invalid media bytes, and cookie HTTP mode', async () => {
    const tmp = await makeTempDir('kinloom-grpl-gates-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_GRPL_CONFIG_DIR: path.join(tmp, 'config'),
      KINLOOM_GRPL_CACHE_DIR: path.join(tmp, 'cache'),
    };
    const cmd = createGrplCommand({ minIntervalMs: 0 });

    // Direct HTTP /Ban/confirm detection
    const banCap = createCaptureCtx({
      env,
      fetchImpl: (async () => new Response(BAN_GATE_HTML, { status: 200 })) as unknown as typeof fetch,
    });
    const banRes = await cmd(['search', 'furniture exhibition', '--refresh', '--json'], banCap.ctx);
    expect(banRes.exitCode).toBe(1);
    expect(JSON.parse(banCap.stdout.join(''))).toMatchObject({
      ok: false,
      error_code: 'BAN_GATE_ACTIVE',
      requires_interactive_human: true,
    });

    // Direct HTTP Cloudflare 403 detection
    const cfCap = createCaptureCtx({
      env,
      fetchImpl: (async () =>
        new Response(CLOUDFLARE_HTML, {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        })) as unknown as typeof fetch,
    });
    const cfRes = await cmd(
      ['search', 'Abraham Lincoln', '--cookie', 'collectiveaccess=secret99', '--refresh', '--json'],
      cfCap.ctx
    );
    expect(cfRes.exitCode).toBe(1);
    const cfOut = cfCap.stdout.join('');
    expect(cfOut).not.toContain('secret99');
    expect(JSON.parse(cfOut)).toMatchObject({
      ok: false,
      error_code: 'CLOUDFLARE_CHALLENGE',
      requires_interactive_human: true,
    });

    // Direct media URL with HTML payload fails magic-byte validation
    const badMediaCap = createCaptureCtx({
      env,
      fetchImpl: (async () =>
        new Response('<html><body>Error</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })) as unknown as typeof fetch,
    });
    const badMediaRes = await cmd(
      ['download', 'https://digital.grpl.org/media/grpl/images/bad.jpg', '--out-dir', tmp, '--json'],
      badMediaCap.ctx
    );
    expect(badMediaRes.exitCode).toBe(1);
    expect(JSON.parse(badMediaCap.stdout.join(''))).toMatchObject({
      ok: false,
      error_code: 'INVALID_MEDIA',
    });

    // Direct HTTP cookie mode succeeds when server returns valid HTML
    const okHttpCap = createCaptureCtx({
      env,
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const hdrs = new Headers(init?.headers);
        expect(hdrs.get('cookie')).toBe('collectiveaccess=validtok');
        return new Response(SAMPLE_DETAIL_HTML, { status: 200, headers: { 'content-type': 'text/html' } });
      }) as typeof fetch,
    });
    const okHttpRes = await cmd(['get', '10421', '--cookie', 'validtok', '--refresh'], okHttpCap.ctx);
    expect(okHttpRes.exitCode).toBe(0);
    expect(okHttpCap.stdout.join('\n')).toContain('Grand Rapids City Hall, 1895');
  });

  it('covers subcommand help, error modes, rate limiting, download edge cases, and session fallback paths', async () => {
    const tmp = await makeTempDir('kinloom-grpl-edges-');
    const cfgDir = path.join(tmp, 'cfg');
    const cacheDir = path.join(tmp, 'cache');
    const outDir = path.join(tmp, 'out');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_GRPL_CONFIG_DIR: cfgDir,
      KINLOOM_GRPL_CACHE_DIR: cacheDir,
      KINLOOM_GRPL_NO_BRIDGE: '1',
      KINLOOM_GRPL_COOKIE: 'envsecretcookie',
    };

    const cmd = createGrplCommand({ minIntervalMs: 50 });

    // Subcommand --help across all subcommands
    for (const sub of ['auth', '_bridge', 'search', 'get', 'download', 'url']) {
      const cap = createCaptureCtx({ env });
      const res = await cmd([sub, '--help'], cap.ctx);
      expect(res.exitCode, sub).toBe(0);
      expect(cap.stdout.join('\n'), sub).toContain(`kinloom grpl ${sub}`);
    }

    // Text-mode url output + text-mode errors (CliValidationError, GrplError, generic Error, EPIPE)
    const urlTextCap = createCaptureCtx({ env });
    expect((await cmd(['url', '1895 streetcar', '--title', 'Streetcar'], urlTextCap.ctx)).exitCode).toBe(0);
    expect(urlTextCap.stdout.join('\n')).toContain('digital.grpl.org/Search/objects');

    const badSubTextCap = createCaptureCtx({ env });
    expect((await cmd(['unknown-subcmd'], badSubTextCap.ctx)).exitCode).toBe(2);
    expect(badSubTextCap.stderr.join('\n')).toContain("No such command 'unknown-subcmd'");

    const grplErrTextCap = createCaptureCtx({
      env,
      fetchImpl: (async () => new Response('Not found', { status: 404 })) as unknown as typeof fetch,
    });
    expect((await cmd(['get', '99999', '--refresh'], grplErrTextCap.ctx)).exitCode).toBe(1);
    expect(grplErrTextCap.stderr.join('\n')).toContain('[NOT_FOUND]');

    const rateLimitCap = createCaptureCtx({
      env,
      fetchImpl: (async () => new Response('Slow down', { status: 429 })) as unknown as typeof fetch,
    });
    expect((await cmd(['get', '99998', '--refresh', '--json'], rateLimitCap.ctx)).exitCode).toBe(1);
    expect(JSON.parse(rateLimitCap.stdout.join(''))).toMatchObject({ error_code: 'RATE_LIMITED' });

    const serverErrCap = createCaptureCtx({
      env,
      fetchImpl: (async () => new Response('Server error', { status: 500 })) as unknown as typeof fetch,
    });
    expect((await cmd(['get', '99997', '--refresh', '--json'], serverErrCap.ctx)).exitCode).toBe(1);
    expect(JSON.parse(serverErrCap.stdout.join(''))).toMatchObject({ error_code: 'TRANSPORT_ERROR' });

    // Non-GrplError thrown during execution (both JSON and text) + EPIPE ignored cleanly
    const throwingCmd = createGrplCommand({
      browserFactory: async () => {
        throw new Error('unexpected crash envsecretcookie');
      },
    });
    const crashJsonCap = createCaptureCtx({ env });
    const crashJsonRes = await throwingCmd(
      ['search', 'city hall', '--cdp-url', 'http://127.0.0.1:9222', '--refresh', '--json'],
      crashJsonCap.ctx
    );
    expect(crashJsonRes.exitCode).toBe(1);
    expect(crashJsonCap.stdout.join('')).not.toContain('envsecretcookie');

    const crashTextCap = createCaptureCtx({ env });
    const crashTextRes = await throwingCmd(
      ['search', 'city hall', '--cdp-url', 'http://127.0.0.1:9222', '--refresh'],
      crashTextCap.ctx
    );
    expect(crashTextRes.exitCode).toBe(1);
    expect(crashTextCap.stderr.join('\n')).toContain('unexpected crash');

    const epipeCtx = createRecordContext({
      io: {
        stdout: () => {
          const err = new Error('write EPIPE') as NodeJS.ErrnoException;
          err.code = 'EPIPE';
          throw err;
        },
        stderr: () => {},
      },
      env,
      cwd: tmp,
      fetchImpl: globalThis.fetch,
    });
    expect((await cmd(['--help'], epipeCtx)).exitCode).toBe(0);

    // Download: single index, text output, out-of-range index, and no downloadable media
    const singleDlCap = createCaptureCtx({
      env,
      fetchImpl: (async (input: string | URL | Request) => {
        const u = String(input);
        if (u.includes('/Detail/objects/10421')) {
          return new Response(SAMPLE_DETAIL_HTML, { status: 200, headers: { 'content-type': 'text/html' } });
        }
        return new Response(SAMPLE_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });
    const singleDlRes = await cmd(
      ['download', '10421', '--index', '2', '--out-dir', outDir, '--refresh'],
      singleDlCap.ctx
    );
    expect(singleDlRes.exitCode).toBe(0);
    expect(singleDlCap.stdout.join('\n')).toContain('JPEG');

    const oobCap = createCaptureCtx({
      env,
      fetchImpl: (async () => new Response(SAMPLE_DETAIL_HTML, { status: 200 })) as unknown as typeof fetch,
    });
    const oobRes = await cmd(
      ['download', '10421', '--index', '99', '--out-dir', outDir, '--json'],
      oobCap.ctx
    );
    expect(oobRes.exitCode).toBe(2);
    expect(JSON.parse(oobCap.stdout.join(''))).toMatchObject({ error_code: 'INVALID_ARGUMENT' });

    const noMediaCap = createCaptureCtx({
      env,
      fetchImpl: (async () =>
        new Response('<html><body><h1>Empty Object</h1></body></html>', {
          status: 200,
        })) as unknown as typeof fetch,
    });
    const noMediaRes = await cmd(
      ['download', '55555', '--out-dir', outDir, '--refresh', '--json'],
      noMediaCap.ctx
    );
    expect(noMediaRes.exitCode).toBe(1);
    expect(JSON.parse(noMediaCap.stdout.join(''))).toMatchObject({ error_code: 'NOT_FOUND' });

    // Stored session branches: status text output (unconfigured and configured), persistent profile mode, waitForEnter auth, gated auth failure, browser 404/429/500
    const emptyCfgEnv: NodeJS.ProcessEnv = {
      KINLOOM_GRPL_CONFIG_DIR: path.join(tmp, 'empty-cfg'),
      KINLOOM_GRPL_CACHE_DIR: cacheDir,
      KINLOOM_GRPL_NO_BRIDGE: '1',
    };
    const emptyStatusCap = createCaptureCtx({ env: emptyCfgEnv });
    expect((await cmd(['auth', '--status'], emptyStatusCap.ctx)).exitCode).toBe(0);
    expect(emptyStatusCap.stdout.join('\n')).toContain('not configured');

    // waitForEnter interactive auth + text output + non-reusable initial tab navigates to landing
    const enterHandle = makeMockBrowserHandle({
      initialUrl: 'about:blank',
      initialHtml: AUTH_LANDING_HTML,
      hasCookie: true,
    });
    let enterPrompted = false;
    const enterAuthCmd = createGrplCommand({
      isInteractive: () => true,
      waitForEnter: async () => {
        enterPrompted = true;
      },
      browserFactory: async () => enterHandle,
      minIntervalMs: 50,
    });
    const enterAuthCap = createCaptureCtx({ env: emptyCfgEnv });
    const enterAuthRes = await enterAuthCmd(['auth'], enterAuthCap.ctx);
    expect(enterAuthRes.exitCode).toBe(0);
    expect(enterPrompted).toBe(true);
    expect(enterHandle.visited).toContain('https://digital.grpl.org/Search/advanced/objects');
    expect(enterAuthCap.stdout.join('\n')).toContain('visible browser profile');

    // Status text when configured
    const cfgStatusCap = createCaptureCtx({ env: emptyCfgEnv });
    expect((await enterAuthCmd(['auth', '--status'], cfgStatusCap.ctx)).exitCode).toBe(0);
    expect(cfgStatusCap.stdout.join('\n')).toContain('configured');

    // Stored profile_dir session used automatically for search + rate-limit sleep on second request + browser 404/429/500
    let browserCall = 0;
    let fakeClock = Date.parse('2026-12-21T12:00:00Z');
    const browserStatusesHandle = makeMockBrowserHandle({
      initialUrl: 'about:blank',
      initialHtml: AUTH_LANDING_HTML,
      onFetch: async (url) => {
        browserCall += 1;
        if (browserCall === 1) {
          return {
            status: 404,
            url,
            contentType: 'text/html',
            bodyBase64: Buffer.from('missing').toString('base64'),
          };
        }
        if (browserCall === 2) {
          return {
            status: 429,
            url,
            contentType: 'text/html',
            bodyBase64: Buffer.from('limit').toString('base64'),
          };
        }
        if (browserCall === 3) {
          return {
            status: 500,
            url,
            contentType: 'text/html',
            bodyBase64: Buffer.from('err').toString('base64'),
          };
        }
        return {
          status: 200,
          url,
          contentType: 'text/html',
          bodyBase64: Buffer.from(SAMPLE_DETAIL_HTML).toString('base64'),
        };
      },
    });
    const statusCmd = createGrplCommand({
      browserFactory: async () => browserStatusesHandle,
      minIntervalMs: 100,
    });
    const clockFn = () => {
      fakeClock += 10;
      return fakeClock;
    };
    const b404 = createCaptureCtx({ env: emptyCfgEnv, nowMs: clockFn });
    expect((await statusCmd(['get', '1001', '--refresh', '--json'], b404.ctx)).exitCode).toBe(1);
    expect(JSON.parse(b404.stdout.join(''))).toMatchObject({ error_code: 'NOT_FOUND' });

    const b429 = createCaptureCtx({ env: emptyCfgEnv, nowMs: clockFn });
    expect((await statusCmd(['get', '1002', '--refresh', '--json'], b429.ctx)).exitCode).toBe(1);
    expect(JSON.parse(b429.stdout.join(''))).toMatchObject({ error_code: 'RATE_LIMITED' });

    const b500 = createCaptureCtx({ env: emptyCfgEnv, nowMs: clockFn });
    expect((await statusCmd(['get', '1003', '--refresh', '--json'], b500.ctx)).exitCode).toBe(1);
    expect(JSON.parse(b500.stdout.join(''))).toMatchObject({ error_code: 'TRANSPORT_ERROR' });

    // Stored cookie session fallback when no explicit flag or env var
    const cookieOnlyEnv: NodeJS.ProcessEnv = {
      KINLOOM_GRPL_CONFIG_DIR: path.join(tmp, 'cookie-only'),
      KINLOOM_GRPL_CACHE_DIR: cacheDir,
    };
    saveGrplSession(cookieOnlyEnv, {
      schema: 1,
      cookie: 'collectiveaccess=storedcookie',
      authenticated_at: '2026-12-21T12:00:00Z',
    });
    let sawStoredCookie = false;
    const storedCookieCap = createCaptureCtx({
      env: cookieOnlyEnv,
      fetchImpl: (async (_u: string | URL | Request, init?: RequestInit) => {
        if (new Headers(init?.headers).get('cookie') === 'collectiveaccess=storedcookie') {
          sawStoredCookie = true;
        }
        return new Response(SAMPLE_DETAIL_HTML, { status: 200 });
      }) as typeof fetch,
    });
    expect((await cmd(['get', '10421', '--refresh'], storedCookieCap.ctx)).exitCode).toBe(0);
    expect(sawStoredCookie).toBe(true);

    // Gated interactive auth failure (page stays on /Ban/confirm)
    const gatedHandle = makeMockBrowserHandle({
      initialUrl: 'https://digital.grpl.org/Ban/confirm',
      initialHtml: BAN_GATE_HTML,
      hasCookie: false,
    });
    const gatedAuthCmd = createGrplCommand({
      isInteractive: () => true,
      waitForEnter: async () => {},
      browserFactory: async () => gatedHandle,
    });
    const gatedAuthCap = createCaptureCtx({ env: emptyCfgEnv });
    const gatedAuthRes = await gatedAuthCmd(['auth', '--json'], gatedAuthCap.ctx);
    expect(gatedAuthRes.exitCode).toBe(1);
    expect(JSON.parse(gatedAuthCap.stdout.join(''))).toMatchObject({ error_code: 'BAN_GATE_ACTIVE' });
  });

  it('covers bridge idle auto-close, mismatch restart, temp tab close, and extra parser branches', async () => {
    const tmp = await makeTempDir('kinloom-grpl-extra-');
    const env: NodeJS.ProcessEnv = { KINLOOM_GRPL_CONFIG_DIR: tmp };

    // Idle timeout auto-closes bridge server
    const idleHandle = makeMockBrowserHandle({ hasCookie: true });
    const idleServer = await startGrplBridgeServer({
      env,
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: async () => idleHandle,
      idleTimeoutMs: 120,
      registerSignalHandlers: true,
    });
    await idleServer.closed;
    expect(idleHandle.closedCount).toBe(1);

    // Bridge error serialization when browser handle throws GrplError
    const errHandle = makeMockBrowserHandle({
      onFetch: async () => {
        throw new GrplError('NOT_FOUND', 'missing page', { status: 404 });
      },
    });
    const errServer = await startGrplBridgeServer({
      env,
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: async () => errHandle,
      idleTimeoutMs: 60_000,
    });
    try {
      const client = createGrplBridgeClientHandle(errServer.metadata);
      await expect(
        client.fetchInContext('https://digital.grpl.org/Detail/objects/1', 'text/html', 2_000)
      ).rejects.toThrow(/missing page/);

      // Mismatched cdpTarget stops old bridge before spawning new one
      await expect(
        ensureGrplBridgeRunning({
          env,
          cdpTarget: 'http://127.0.0.1:9333/',
          readyTimeoutMs: 120,
          pollIntervalMs: 15,
          spawnDaemon: () => ({ pid: 1 }),
        })
      ).rejects.toThrow(/Timed out/);
    } finally {
      await errServer.stop();
    }

    // defaultGrplBrowserFactory temp tab path (no existing GRPL tab) + missing playwright error
    const tempClose = vi.fn(async () => undefined);
    const browserClose = vi.fn(async () => undefined);
    const tempPage = {
      goto: vi.fn(async () => undefined),
      url: () => 'about:blank',
      content: async () => '<html></html>',
      evaluate: async <R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> => {
        const origFetch = globalThis.fetch;
        globalThis.fetch = (async () =>
          new Response(SAMPLE_PNG, {
            status: 200,
            headers: { 'content-type': 'image/png' },
          })) as typeof fetch;
        try {
          return await fn(arg);
        } finally {
          globalThis.fetch = origFetch;
        }
      },
      close: tempClose,
    };
    const tempHandle = await defaultGrplBrowserFactory({
      env: {},
      profileDir: path.join(tmp, 'prof'),
      cdpUrl: 'http://127.0.0.1:9222',
      timeoutMs: 5_000,
      loadPlaywright: async () => ({
        chromium: {
          connectOverCDP: async () => ({
            contexts: () => [],
            newContext: async () => ({
              pages: () => [],
              newPage: async () => tempPage,
              close: async () => undefined,
            }),
            close: browserClose,
          }),
          launchPersistentContext: async () => ({
            pages: () => [],
            newPage: async () => tempPage,
            close: async () => undefined,
          }),
        },
      }),
    });
    expect(await tempHandle.hasCookie('collectiveaccess')).toBe(false);
    const evalRes = await tempHandle.fetchInContext(
      'https://digital.grpl.org/media/grpl/images/test.png',
      'image/png',
      5_000
    );
    expect(evalRes.status).toBe(200);
    await tempHandle.close();
    expect(tempClose).toHaveBeenCalledTimes(1);
    expect(browserClose).toHaveBeenCalledTimes(1);

    await expect(
      defaultGrplBrowserFactory({
        env: {},
        profileDir: path.join(tmp, 'prof2'),
        timeoutMs: 1_000,
        loadPlaywright: async () => {
          throw new Error('missing');
        },
      })
    ).rejects.toThrow(GrplError);

    // Extra detail media parsing: PNG + TIFF + img tag + fallback title
    const mediaDetail = parseGrplDetailHtml(
      `<html><body>
        <a href="/media/grpl/images/map.png">PNG Map</a>
        <a href="/media/grpl/images/scan.tif">TIFF Scan</a>
        <img src="/media/grpl/images/photo.jpg" alt="Street photo" />
        <img src="/media/grpl/images/logo.png" alt="Logo" />
        <a href="https://other.example.com/media/ignored.jpg">External</a>
      </body></html>`,
      { objectId: '42', recordType: 'objects', detailUrl: 'https://digital.grpl.org/Detail/objects/42' }
    );
    expect(mediaDetail.title).toBe('GRPL object 42');
    expect(mediaDetail.media.map((m) => m.mimeHint)).toEqual(['image/png', 'image/tiff', 'image/jpeg']);

    // Additional branch coverage for cdp, session, bridge, commands, and parsers
    expect(isInteractiveTerminal({ CI: 'true' })).toBe(false);
    expect(isInteractiveTerminal({ KINLOOM_NON_INTERACTIVE: '1' })).toBe(false);
    expect(typeof isInteractiveTerminal({})).toBe('boolean');

    expect(resolveGrplConfigDir({ XDG_CONFIG_HOME: path.join(tmp, 'xdg') })).toBe(
      path.join(tmp, 'xdg', 'kinloom', 'grpl')
    );
    expect(resolveGrplConfigDir({ HOME: tmp })).toBe(path.join(tmp, '.config', 'kinloom', 'grpl'));
    const missingTsEnv: NodeJS.ProcessEnv = { KINLOOM_GRPL_CONFIG_DIR: path.join(tmp, 'missing-ts') };
    saveGrplSession(missingTsEnv, { schema: 1, authenticated_at: '2026-12-21T00:00:00Z' });
    await writeFile(resolveGrplSessionPath(missingTsEnv), JSON.stringify({ schema: 1 }), 'utf8');
    expect(loadGrplSession(missingTsEnv)).toBeNull();

    // Bridge CLI entry resolution, missing socket error, invalid metadata, mismatched token cleanup
    expect(resolveGrplBridgeCliEntry('/custom/cli.js')).toBe('/custom/cli.js');
    expect(resolveGrplBridgeCliEntry('')).toContain('cli.js');
    await expect(
      callGrplBridgeRpc(path.join(tmp, 'no.sock'), 'tok', { method: 'ping' }, 500)
    ).rejects.toThrow(/socket error/);
    await writeFile(resolveGrplBridgeMetadataPath(env), '{not json', 'utf8');
    expect(readGrplBridgeMetadata(env)).toBeNull();
    await writeFile(resolveGrplBridgeMetadataPath(env), JSON.stringify({ schema: 1, pid: -1 }), 'utf8');
    expect(readGrplBridgeMetadata(env)).toBeNull();
    await writeFile(
      resolveGrplBridgeMetadataPath(env),
      JSON.stringify({
        schema: 1,
        pid: process.pid,
        socket_path: path.join(tmp, 'other.sock'),
        auth_token: 'expected-token',
        cdp_target: 'auto',
        started_at: '2026-01-01',
        idle_timeout_ms: 1000,
        last_activity_at: '2026-01-01',
        expires_at: '2026-01-01',
      }),
      'utf8'
    );
    expect(cleanupGrplBridgeFiles(env, { expectedAuthToken: 'other-token' })).toBe(false);
    expect(cleanupGrplBridgeFiles(env, { expectedAuthToken: 'expected-token' })).toBe(true);

    // _bridge subcommand runs server and exits cleanly when stopped
    const bridgeCmdEnv: NodeJS.ProcessEnv = { KINLOOM_GRPL_CONFIG_DIR: path.join(tmp, 'subcmd-bridge') };
    const bridgeCmd = createGrplCommand({
      browserFactory: async () => makeMockBrowserHandle({ hasCookie: true }),
    });
    const bridgeCap = createCaptureCtx({ env: bridgeCmdEnv });
    const bridgeRunPromise = bridgeCmd(
      ['_bridge', '--cdp-url', 'http://127.0.0.1:9222', '--idle-ms', '5000'],
      bridgeCap.ctx
    );
    for (let i = 0; i < 40; i += 1) {
      if ((await inspectGrplBridgeStatus(bridgeCmdEnv)).active) {
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    const stopActiveCap = createCaptureCtx({ env: bridgeCmdEnv });
    expect((await bridgeCmd(['auth', '--stop'], stopActiveCap.ctx)).exitCode).toBe(0);
    expect(stopActiveCap.stdout.join('\n')).toContain('Stopped GRPL CDP bridge daemon');
    expect((await bridgeRunPromise).exitCode).toBe(0);

    // auth --cookie --json and --stop --json
    const cookieJsonCap = createCaptureCtx({ env: bridgeCmdEnv });
    expect((await bridgeCmd(['auth', '--cookie', 'abc', '--json'], cookieJsonCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(cookieJsonCap.stdout.join(''))).toMatchObject({ ok: true, mode: 'cookie' });
    const stopJsonCap = createCaptureCtx({ env: bridgeCmdEnv });
    expect((await bridgeCmd(['auth', '--stop', '--json'], stopJsonCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(stopJsonCap.stdout.join(''))).toMatchObject({ ok: true, stopped: false });

    // Parser fallbacks: og:title, <title>, and count-based hasNextPage
    const ogDetail = parseGrplDetailHtml(
      '<html><head><meta property="og:title" content="OG Historical Map" /></head><body></body></html>',
      { objectId: '7', recordType: 'objects', detailUrl: 'https://digital.grpl.org/Detail/objects/7' }
    );
    expect(ogDetail.title).toBe('OG Historical Map');
    const titleTagDetail = parseGrplDetailHtml(
      '<html><head><title>Bridge Photo - Grand Rapids Public Library</title></head><body></body></html>',
      { objectId: '8', recordType: 'objects', detailUrl: 'https://digital.grpl.org/Detail/objects/8' }
    );
    expect(titleTagDetail.title).toBe('Bridge Photo');
    const countNext = parseGrplSearchHtml(
      '<html><body><p>50 results</p><div class="bResultItem"><a href="/Detail/objects/1">One</a></div></body></html>',
      { query: 'bridge', type: 'objects', page: 1, limit: 24 },
      'https://digital.grpl.org/Search/objects?search=bridge'
    );
    expect(countNext.hasNextPage).toBe(true);

    // Bridge RPC parser error branches (invalid methods/args) + non-JSON raw server response + timeout
    const rpcEnv: NodeJS.ProcessEnv = { KINLOOM_GRPL_CONFIG_DIR: path.join(tmp, 'rpc-edges') };
    const rpcServer = await startGrplBridgeServer({
      env: rpcEnv,
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: async () => makeMockBrowserHandle({ hasCookie: true }),
      idleTimeoutMs: 60_000,
    });
    try {
      const sendRawLine = (line: string): Promise<string> =>
        new Promise((resolve, reject) => {
          const s = net.createConnection(rpcServer.socketPath);
          s.once('error', reject);
          s.once('connect', () => s.write(`${line}\n`));
          let data = '';
          s.on('data', (c) => {
            data += c.toString('utf8');
          });
          s.once('end', () => resolve(data));
        });
      const tok = rpcServer.metadata.auth_token;
      expect(await sendRawLine(JSON.stringify({ auth_token: tok, method: 'hasCookie', name: '' }))).toContain(
        'Malformed'
      );
      expect(await sendRawLine(JSON.stringify({ auth_token: tok, method: 'goto', url: 123 }))).toContain(
        'Malformed'
      );
      expect(
        await sendRawLine(
          JSON.stringify({ auth_token: tok, method: 'fetchInContext', url: 'https://digital.grpl.org' })
        )
      ).toContain('Malformed');
      expect(await sendRawLine(JSON.stringify({ auth_token: tok, method: 'unknownOp' }))).toContain(
        'Malformed'
      );
      expect(await sendRawLine(JSON.stringify({ auth_token: 123, method: 'ping' }))).toContain('Malformed');
    } finally {
      await rpcServer.stop();
    }

    // Malformed server responses to callGrplBridgeRpc (bad JSON, bad envelope, closed without data)
    const badSock = path.join(tmp, 'bad-rpc.sock');
    let badMode: 'bad-json' | 'bad-env' | 'empty' = 'bad-json';
    const rawBadServer = net.createServer((sock) => {
      sock.once('data', () => {
        if (badMode === 'bad-json') {
          sock.end('{broken\n');
        } else if (badMode === 'bad-env') {
          sock.end('{"nope":1}\n');
        } else {
          sock.end();
        }
      });
    });
    await new Promise<void>((resolve) => rawBadServer.listen(badSock, resolve));
    try {
      badMode = 'bad-json';
      await expect(callGrplBridgeRpc(badSock, 't', { method: 'ping' }, 500)).rejects.toThrow(
        /Malformed GRPL bridge/
      );
      badMode = 'bad-env';
      await expect(callGrplBridgeRpc(badSock, 't', { method: 'ping' }, 500)).rejects.toThrow(/envelope/);
      badMode = 'empty';
      await expect(callGrplBridgeRpc(badSock, 't', { method: 'ping' }, 500)).rejects.toThrow(/closed before/);
    } finally {
      await new Promise<void>((resolve) => rawBadServer.close(() => resolve()));
    }

    // Stored cdp_url session automatic resolution + invalid cdp-url rejection in search
    const cdpOnlyEnv: NodeJS.ProcessEnv = {
      KINLOOM_GRPL_CONFIG_DIR: path.join(tmp, 'cdp-only'),
      KINLOOM_GRPL_CACHE_DIR: path.join(tmp, 'cdp-cache'),
      KINLOOM_GRPL_NO_BRIDGE: '1',
    };
    saveGrplSession(cdpOnlyEnv, {
      schema: 1,
      cdp_url: 'http://127.0.0.1:9222/',
      authenticated_at: '2026-12-21T12:00:00Z',
    });
    const cdpAutoCmd = createGrplCommand({
      browserFactory: async () => makeMockBrowserHandle({ hasCookie: true }),
      minIntervalMs: 0,
    });
    const cdpAutoCap = createCaptureCtx({ env: cdpOnlyEnv });
    expect((await cdpAutoCmd(['search', 'Grand Rapids City Hall', '--json'], cdpAutoCap.ctx)).exitCode).toBe(
      0
    );
    const badCdpCap = createCaptureCtx({ env: cdpOnlyEnv });
    expect(
      (
        await cdpAutoCmd(
          [
            'search',
            'Grand Rapids City Hall',
            '--cdp-url',
            'http://evil.example:9222',
            '--refresh',
            '--json',
          ],
          badCdpCap.ctx
        )
      ).exitCode
    ).toBe(2);
  });
});
