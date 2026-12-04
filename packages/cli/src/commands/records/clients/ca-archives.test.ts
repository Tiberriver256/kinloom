import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRecordContext, type OptionalBrowser, type OptionalBrowserProcess } from '../runtime/index.js';
import { runClientHegelNetemSuite } from '../testing/hegelArbitraries.js';
import { createNetemContext } from '../testing/netem.js';
import {
  browserSearch,
  type CaArchivesOverrides,
  createCaArchivesCommand,
  mjcUrl,
  parseMjcSearchHtml,
  runCaArchivesCommand,
} from './ca-archives.js';

const PORTAL_SEARCH_HTML =
  '<html><body><p>Search Results 1 to 1 of 1</p>' +
  '<a href="/Items/Details/42">Lincoln Petition, Sacramento</a>' +
  '</body></html>';

const PORTAL_ITEM_HTML =
  '<html><head><title>Lincoln Petition | California Archives Search</title></head></html>';

const EXHIBITS_SEARCH_JSON = [
  { 'o:id': 99, 'o:title': 'Sacramento Exhibit', '@type': ['o:Item', 'dctype:Image'] },
];

const EXHIBITS_ITEM_JSON = {
  'o:id': 99,
  'o:title': 'Sacramento Exhibit',
  '@type': ['o:Item', 'dctype:Image'],
  'dcterms:description': [{ '@value': 'Historic photo' }],
};

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-ca-archives-test-'));
  tempDirs.push(dir);
  return dir;
}

async function invokeCa(
  args: readonly string[],
  cacheDir: string,
  fetchImpl: typeof fetch,
  extraEnv: NodeJS.ProcessEnv = {},
  overrides?: CaArchivesOverrides
): Promise<{ exitCode: number; stdout: string; stderr: string; cacheHit?: boolean | undefined }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env: { KINLOOM_CA_ARCHIVES_CACHE_DIR: cacheDir, ...extraEnv },
    fetchImpl,
    sleepFn: async () => {},
  });
  const handler = overrides ? createCaArchivesCommand(overrides) : runCaArchivesCommand;
  const outcome = await handler(args, ctx);
  return {
    exitCode: outcome.exitCode,
    stdout: stdout.join('\n'),
    stderr: stderr.join('\n'),
    cacheHit: outcome.cacheHit,
  };
}

describe('ca-archives native client', () => {
  it('caches portal and exhibits search with zero repeat HTTP calls', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const fetchImpl: typeof fetch = async (input) => {
      calls += 1;
      if (new URL(String(input)).hostname === 'archives.sos.ca.gov') {
        return new Response(PORTAL_SEARCH_HTML, { status: 200 });
      }
      return new Response(JSON.stringify(EXHIBITS_SEARCH_JSON), {
        status: 200,
        headers: {
          'content-type': 'application/ld+json',
          'Omeka-S-Total-Results': '1',
        },
      });
    };

    const r1 = await invokeCa(
      ['search', 'Sacramento', '--source', 'portal', '--source', 'exhibits', '--json'],
      cacheDir,
      fetchImpl
    );
    const r2 = await invokeCa(
      ['search', 'Sacramento', '--source', 'portal', '--source', 'exhibits', '--json'],
      cacheDir,
      fetchImpl
    );
    const r3 = await invokeCa(['search', 'Sacramento', '--source', 'portal'], cacheDir, fetchImpl);

    expect(r1.exitCode).toBe(0);
    expect(r2.exitCode).toBe(0);
    expect(r3.exitCode).toBe(0);
    expect(calls).toBe(2);
    expect((JSON.parse(r1.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect((JSON.parse(r2.stdout) as { cache_hit: boolean }).cache_hit).toBe(true);
    expect(r1.cacheHit).toBe(false);
    expect(r2.cacheHit).toBe(true);
    expect(r3.cacheHit).toBe(true);
    expect(r3.stdout).toContain('[cache]');
  });

  it('bypasses cache on --refresh and --cache-ttl-hours 0', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(PORTAL_SEARCH_HTML, { status: 200 });
    };

    await invokeCa(['search', 'Lincoln', '--source', 'portal', '--json'], cacheDir, fetchImpl);
    const rRef = await invokeCa(
      ['search', 'Lincoln', '--source', 'portal', '--refresh', '--json'],
      cacheDir,
      fetchImpl
    );
    const rTtl = await invokeCa(
      ['search', 'Lincoln', '--source', 'portal', '--cache-ttl-hours', '0', '--json'],
      cacheDir,
      fetchImpl
    );

    expect(calls).toBe(3);
    expect((JSON.parse(rRef.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect((JSON.parse(rTtl.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
  });

  it('caches get --portal and get --exhibits', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const fetchImpl: typeof fetch = async (input) => {
      calls += 1;
      if (String(input).includes('Items/Details')) {
        return new Response(PORTAL_ITEM_HTML, { status: 200 });
      }
      return new Response(JSON.stringify(EXHIBITS_ITEM_JSON), {
        status: 200,
        headers: { 'content-type': 'application/ld+json' },
      });
    };

    const rp1 = await invokeCa(['get', '--portal', '42', '--json'], cacheDir, fetchImpl);
    const rp2 = await invokeCa(['get', '--portal', '42'], cacheDir, fetchImpl);
    const re1 = await invokeCa(['get', '--exhibits', '99', '--json'], cacheDir, fetchImpl);
    const re2 = await invokeCa(['get', '--exhibits', '99', '--json'], cacheDir, fetchImpl);

    expect(calls).toBe(2);
    expect((JSON.parse(rp1.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect(rp2.stdout).toContain('[cache]');
    expect((JSON.parse(re1.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect((JSON.parse(re2.stdout) as { cache_hit: boolean }).cache_hit).toBe(true);
  });

  it('never caches HTTP errors or blocked empty portal pages', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('error', { status: 500 });
      }
      if (calls === 2) {
        return new Response('<html><body>Temporary block</body></html>', { status: 200 });
      }
      return new Response(PORTAL_SEARCH_HTML, { status: 200 });
    };

    const r1 = await invokeCa(['search', 'Lincoln', '--source', 'portal'], cacheDir, fetchImpl);
    const r2 = await invokeCa(['search', 'Lincoln', '--source', 'portal', '--json'], cacheDir, fetchImpl);
    expect(fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'))).toEqual([]);
    const r3 = await invokeCa(['search', 'Lincoln', '--source', 'portal', '--json'], cacheDir, fetchImpl);

    expect(r1.exitCode).toBe(1);
    expect(r1.stderr).not.toContain('Traceback');
    expect(r2.exitCode).toBe(0);
    expect(r3.exitCode).toBe(0);
    expect(calls).toBe(3);
  });

  it('builds verified URLs, validates get flags, and supports OAC/Calisphere browser search', async () => {
    const cacheDir = await makeTempDir();
    const unusedFetch: typeof fetch = async () => {
      throw new Error('unexpected HTTP call');
    };

    const urlRes = await invokeCa(['url', 'Gold', 'Rush'], cacheDir, unusedFetch);
    expect(urlRes.exitCode).toBe(0);
    expect(urlRes.stdout).toContain('oac: https://oac.cdlib.org/search?q=Gold%20Rush');
    expect(urlRes.stdout).toContain('calisphere: https://calisphere.org/search/?q=Gold%20Rush');
    expect(urlRes.stdout).toContain('cdnc: https://cdnc.ucr.edu/cgi-bin/cdnc');
    expect(urlRes.stdout).toContain('note: CDNC is behind a Cloudflare challenge');
    expect(urlRes.stdout).toContain('note: Minerva is a catalog');

    const badGet = await invokeCa(['get'], cacheDir, unusedFetch);
    expect(badGet.exitCode).toBe(2);

    const visited: string[] = [];
    const fakeBrowser: OptionalBrowser = {
      newContext: async () => ({
        newPage: async () => {
          let currentUrl = '';
          return {
            goto: async (u) => {
              currentUrl = u;
              visited.push(u);
            },
            content: async () => '',
            waitForFunction: async () => true,
            waitForTimeout: async (ms) => {
              await new Promise((resolve) => setTimeout(resolve, Math.min(25, ms) + 10));
            },
            evaluate: async <T>(fn: string | (() => T)): Promise<T> => {
              const expr = String(fn);
              if (new URL(currentUrl).hostname === 'oac.cdlib.org') {
                if (expr.includes('innerText')) {
                  return 'Showing 1-2 of 2 entries' as unknown as T;
                }
                return [
                  { href: '/findaid/ark:/13030/c81111', text: 'Sacramento Papers' },
                  { href: '/findaid/ark:/13030/c81111/dsc/#aspace_1_aspace_2', text: 'Box 1' },
                ] as unknown as T;
              }
              if (expr.includes('innerText')) {
                return '3 items found' as unknown as T;
              }
              return [
                { href: '/item/abc123/', text: 'Historic Map' },
                { href: '/item/abc123/', text: 'Historic Map Duplicate' },
              ] as unknown as T;
            },
            close: async () => {},
          };
        },
        close: async () => {},
      }),
      close: async () => {},
    };

    const ctx = createRecordContext({
      env: { KINLOOM_CA_ARCHIVES_CACHE_DIR: cacheDir },
      fetchImpl: unusedFetch,
      sleepFn: async () => {},
    });
    const browserResult = await browserSearch(
      ctx,
      ['oac', 'calisphere'],
      'Sacramento',
      10,
      5000,
      async () => fakeBrowser
    );

    expect(visited).toHaveLength(2);
    expect(browserResult.oac?.total).toBe(2);
    expect(browserResult.oac?.results).toEqual([
      {
        title: 'Sacramento Papers',
        url: 'https://oac.cdlib.org/findaid/ark:/13030/c81111',
        kind: 'collection',
      },
      {
        title: 'Box 1',
        url: 'https://oac.cdlib.org/findaid/ark:/13030/c81111/dsc/#aspace_1_aspace_2',
        kind: 'component',
      },
    ]);
    expect(browserResult.calisphere?.total).toBe(3);
    expect(browserResult.calisphere?.results).toEqual([
      {
        title: 'Historic Map',
        url: 'https://calisphere.org/item/abc123/',
      },
    ]);
  });

  it('aborts hanging browser launch/evaluate/close promptly and keeps partial results from fast sources', async () => {
    const cacheDir = await makeTempDir();
    const signals: (NodeJS.Signals | number | undefined)[] = [];
    let signalCode: NodeJS.Signals | null = null;
    const proc: OptionalBrowserProcess = {
      pid: 99901,
      get exitCode() {
        return null;
      },
      get signalCode() {
        return signalCode;
      },
      kill(sig) {
        signals.push(sig);
        if (sig === 'SIGKILL') {
          signalCode = 'SIGKILL';
        }
        return true;
      },
    };

    const hangingEvalBrowser: OptionalBrowser = {
      newContext: async () => ({
        newPage: async () => {
          let currentUrl = '';
          return {
            goto: async (u) => {
              currentUrl = u;
            },
            content: async () => '',
            evaluate: async <T>(fn: string | (() => T)): Promise<T> => {
              if (new URL(currentUrl).hostname === 'calisphere.org') {
                return new Promise<T>(() => {});
              }
              const expr = String(fn);
              if (expr.includes('innerText')) {
                return 'Showing 1-1 of 1 entries' as unknown as T;
              }
              return [{ href: '/findaid/ark:/13030/c81111', text: 'Fast OAC Entry' }] as unknown as T;
            },
            close: () => new Promise<void>(() => {}),
          };
        },
        close: () => new Promise<void>(() => {}),
      }),
      close: () => new Promise<void>(() => {}),
      process: () => proc,
    };

    const ctx = createRecordContext({
      env: { KINLOOM_CA_ARCHIVES_CACHE_DIR: cacheDir },
      fetchImpl: async () => {
        throw new Error('unexpected HTTP');
      },
      sleepFn: async () => {},
    });

    const t0 = Date.now();
    const partial = await browserSearch(
      ctx,
      ['oac', 'calisphere'],
      'Sacramento',
      5,
      80,
      async () => hangingEvalBrowser,
      { closeTimeoutMs: 25, killGraceMs: 10 }
    );
    expect(Date.now() - t0).toBeLessThan(600);
    expect(partial.oac?.timed_out).toBeUndefined();
    expect(partial.oac?.results).toEqual([
      {
        title: 'Fast OAC Entry',
        url: 'https://oac.cdlib.org/findaid/ark:/13030/c81111',
        kind: 'collection',
      },
    ]);
    expect(partial.calisphere?.timed_out).toBe(true);
    expect(partial.calisphere?.error).toContain('timed out');
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);

    const fetchFast: typeof fetch = async (input) => {
      if (new URL(String(input)).hostname === 'archives.sos.ca.gov') {
        return new Response(PORTAL_SEARCH_HTML, { status: 200 });
      }
      return new Response(JSON.stringify(EXHIBITS_SEARCH_JSON), {
        status: 200,
        headers: { 'content-type': 'application/ld+json', 'Omeka-S-Total-Results': '1' },
      });
    };

    const hangingLauncher = (): Promise<OptionalBrowser> => new Promise<OptionalBrowser>(() => {});

    const t1 = Date.now();
    const mixed = await invokeCa(
      ['search', 'Sacramento', '--timeout', '0.04', '--json'],
      cacheDir,
      fetchFast,
      {},
      { launcher: hangingLauncher, closeTimeoutMs: 20, killGraceMs: 10 }
    );
    expect(Date.now() - t1).toBeLessThan(600);
    expect(mixed.exitCode).toBe(0);
    expect(mixed.stderr).toContain('Warning: oac timed out:');
    expect(mixed.stderr).toContain('Warning: calisphere timed out:');
    const mixedJson = JSON.parse(mixed.stdout) as {
      timed_out_sources: string[];
      sources: { source: string; timed_out?: boolean; results: unknown[] }[];
    };
    expect(mixedJson.timed_out_sources).toEqual(['oac', 'calisphere']);
    expect(mixedJson.sources.find((s) => s.source === 'oac')?.timed_out).toBe(true);
    expect(mixedJson.sources.find((s) => s.source === 'portal')?.results).toHaveLength(1);
    expect(mixedJson.sources.find((s) => s.source === 'exhibits')?.results).toHaveLength(1);

    const onlyHanging = await invokeCa(
      ['search', 'Sacramento', '--source', 'oac', '--timeout', '0.03', '--json'],
      cacheDir,
      fetchFast,
      {},
      { launcher: hangingLauncher, closeTimeoutMs: 20, killGraceMs: 10 }
    );
    expect(onlyHanging.exitCode).toBe(1);
    const onlyJson = JSON.parse(onlyHanging.stdout) as {
      timed_out_sources: string[];
      sources: { source: string; timed_out?: boolean; error?: string }[];
    };
    expect(onlyJson.timed_out_sources).toEqual(['oac']);
    expect(onlyJson.sources[0]?.timed_out).toBe(true);
    expect(onlyJson.sources[0]?.error).toContain('launch');

    const badTimeout = await invokeCa(['search', 'Sacramento', '--timeout', '0'], cacheDir, fetchFast);
    expect(badTimeout.exitCode).toBe(2);
  });
});

const MJC_SEARCH_HTML = `<!DOCTYPE html>
<html lang="en-US">
<body>
<h1>Browse Items (2 total)</h1>
<div class="item hentry">
  <h2><a href="/items/show/32472" class="permalink">1940 Buccaneer</a></h2>
  <div class="item-meta">
    <div class="item-img">
      <a href="/items/show/32472"><img src="https://mjclibrarydigitalcollections.org/files/thumbnails/12/32472/buccaneer_1940.jpg" alt="http://mjclibrarydigitalcollections.org/files/original/yearbookpdf/buccaneer_1940.pdf" title="http://mjclibrarydigitalcollections.org/files/original/yearbookpdf/buccaneer_1940.pdf"></a>
    </div>
    <div class="item-description">Modesto Junior College yearbook featuring Alden Mercer.</div>
  </div>
</div>
<div class="item hentry">
  <h2><a href="/items/show/35351" class="permalink">Collegian 1944-04-21</a></h2>
  <div class="item-meta">
    <div class="item-img">
      <a href="/items/show/35351"><img src="https://mjclibrarydigitalcollections.org/files/thumbnails/16/35351/collegian_19440421.jpg" alt="http://mjclibrarydigitalcollections.org/files/original/collegianpdf/collegian_19440421.pdf" title="http://mjclibrarydigitalcollections.org/files/original/collegianpdf/collegian_19440421.pdf"></a>
    </div>
  </div>
</div>
</body>
</html>`;

describe('ca-archives mjc (Modesto Junior College Digital Collections)', () => {
  it('builds MJC URLs, parses Omeka HTML, caches results, and keeps CDNC browser-handoff only', async () => {
    const cacheDir = await makeTempDir();
    expect(mjcUrl('Alden Mercer')).toBe(
      'https://mjclibrarydigitalcollections.org/items/browse?search=Alden+Mercer'
    );
    expect(mjcUrl('1940', { collection: 'yearbooks', page: 2 })).toBe(
      'https://mjclibrarydigitalcollections.org/items/browse?search=1940&collection=1&page=2'
    );
    expect(mjcUrl('1944', { collection: 'collegian' })).toBe(
      'https://mjclibrarydigitalcollections.org/items/browse?search=1944&collection=16'
    );
    expect(mjcUrl('   ')).toBe('https://mjclibrarydigitalcollections.org/items/browse');

    const fallbackHtml =
      '<html><body><h1>Browse Items (3 total)</h1>' +
      '<a href="/items/show/101">Pirates Log 1986-10-24</a>' +
      '<a href="/items/show/101">Duplicate Pirates Log</a>' +
      '<a href="/items/show/102">Focus 1995-05-04</a>' +
      '<a href="/items/show/103">Campus Bulletin</a>' +
      '</body></html>';
    const fallbackParsed = parseMjcSearchHtml(fallbackHtml, {
      query: 'Mercer',
      collection: 'all',
      page: 1,
      url: mjcUrl('Mercer'),
      limit: 10,
    });
    expect(fallbackParsed.total).toBe(3);
    expect(fallbackParsed.results[0]?.publication).toBe("Pirate's Log (Newspaper)");
    expect(fallbackParsed.results[1]?.publication).toBe('Focus (Newspaper)');
    expect(fallbackParsed.results[2]?.publication).toBeUndefined();
    expect(fallbackParsed.results[2]?.date).toBeUndefined();

    // Non-MJC asset URLs and empty/no-total HTML are handled safely.
    const emptyMjc = parseMjcSearchHtml(
      '<html><body><div class="item hentry"><h2><a href="/items/show/555">Campus Flyer</a></h2><img src="https://evil.example/a.jpg" title="   "></div></body></html>',
      { query: 'Flyer', collection: 'all', page: 1, url: mjcUrl('Flyer') }
    );
    expect(emptyMjc.total).toBeNull();
    expect(emptyMjc.results[0]?.thumbnail_url).toBeUndefined();
    expect(emptyMjc.results[0]?.file_url).toBeUndefined();

    const requested: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      requested.push(String(input));
      return new Response(MJC_SEARCH_HTML, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };

    const helpRoot = await invokeCa(['--help'], cacheDir, fetchImpl);
    expect(helpRoot.exitCode).toBe(0);
    expect(helpRoot.stdout).toContain('mjc');

    const helpMjc = await invokeCa(['mjc', '--help'], cacheDir, fetchImpl);
    expect(helpMjc.exitCode).toBe(0);
    expect(helpMjc.stdout).toContain('The Buccaneer');
    expect(helpMjc.stdout).toContain('The Collegian');
    expect(requested).toHaveLength(0);

    const r1 = await invokeCa(
      ['mjc', 'Alden', 'Mercer', '--collection', 'yearbooks', '--json'],
      cacheDir,
      fetchImpl
    );
    expect(r1.exitCode).toBe(0);
    expect(requested).toHaveLength(1);
    expect(requested[0]).toBe(
      'https://mjclibrarydigitalcollections.org/items/browse?search=Alden+Mercer&collection=1'
    );
    const body1 = JSON.parse(r1.stdout) as {
      source: string;
      total: number;
      cache_hit: boolean;
      results: Array<{
        id: string;
        title: string;
        publication?: string;
        date?: string;
        file_url?: string;
      }>;
    };
    expect(body1.source).toBe('mjc');
    expect(body1.total).toBe(2);
    expect(body1.cache_hit).toBe(false);
    expect(body1.results[0]).toMatchObject({
      id: '32472',
      title: '1940 Buccaneer',
      publication: 'The Buccaneer (Yearbook)',
      date: '1940',
      file_url: 'https://mjclibrarydigitalcollections.org/files/original/yearbookpdf/buccaneer_1940.pdf',
    });
    expect(body1.results[1]).toMatchObject({
      id: '35351',
      title: 'Collegian 1944-04-21',
      publication: 'The Collegian (Newspaper)',
      date: '1944-04-21',
    });

    // Second identical call hits disk cache with zero additional HTTP calls.
    const r2 = await invokeCa(['mjc', 'Alden', 'Mercer', '--collection', 'yearbooks'], cacheDir, fetchImpl);
    expect(r2.exitCode).toBe(0);
    expect(r2.cacheHit).toBe(true);
    expect(requested).toHaveLength(1);
    expect(r2.stdout).toContain('MJC Digital Collections [yearbooks] (2 total) [cache]');
    expect(r2.stdout).toContain('1940 Buccaneer [The Buccaneer (Yearbook) | 1940]');
    expect(r2.stdout).toContain(
      'PDF: https://mjclibrarydigitalcollections.org/files/original/yearbookpdf/buccaneer_1940.pdf'
    );

    // Empty query rejected with validation exit code 2.
    const badQuery = await invokeCa(['mjc', '   '], cacheDir, fetchImpl);
    expect(badQuery.exitCode).toBe(2);

    // Empty results text formatting + total > shown formatting.
    const emptyRes = await invokeCa(
      ['mjc', 'NoMatchQuery'],
      cacheDir,
      async () => new Response('<html><body><p>No results</p></body></html>', { status: 200 })
    );
    expect(emptyRes.exitCode).toBe(0);
    expect(emptyRes.stdout).toContain('MJC Digital Collections [all] (showing 0)');
    expect(emptyRes.stdout).toContain('No results.');

    const limitedRes = await invokeCa(['mjc', 'Alden', 'Mercer', '--limit', '1'], cacheDir, fetchImpl);
    expect(limitedRes.exitCode).toBe(0);
    expect(limitedRes.stdout).toContain('(2 total, showing 1)');

    // URL subcommand includes mjc and keeps CDNC guide-only with zero HTTP calls.
    const urlRes = await invokeCa(
      ['url', '--source', 'mjc', '--source', 'cdnc', 'Clara Vance'],
      cacheDir,
      async () => {
        throw new Error('url command must never make HTTP calls');
      }
    );
    expect(urlRes.exitCode).toBe(0);
    expect(urlRes.stdout).toContain(
      'mjc: https://mjclibrarydigitalcollections.org/items/browse?search=Clara+Vance'
    );
    expect(urlRes.stdout).toContain('cdnc: https://cdnc.ucr.edu/cgi-bin/cdnc');
    expect(urlRes.stdout).toContain(
      'note: CDNC is behind a Cloudflare challenge; open the URL in a browser.'
    );
  });

  it('passes Hegel + NetEm totality, bounded retries, secret hygiene, and Cloudflare 403 compliance for mjc', async () => {
    const report = await runClientHegelNetemSuite({
      name: 'ca-archives-mjc',
      handler: runCaArchivesCommand,
      buildArgs: (query) => ['mjc', '--collection', 'all', '--json', '--', query],
      probeArgs: ['mjc', 'Alden Mercer', '--collection', 'collegian', '--json'],
      baseFetch: async () =>
        new Response(MJC_SEARCH_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      testCases: 20,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(report.totalityCases).toBe(20);
    expect(report.antiBotCases).toBe(10);

    // Explicit Cloudflare 403 and WAF 202 anti-bot verification on mjc & portal.
    const cfEnv = createNetemContext({
      faults: [{ kind: 'cloudflare_challenge', status: 403 }],
      onExhausted: 'repeat_last',
    });
    const cfRes = await runCaArchivesCommand(['mjc', 'Clara Vance', '--json'], cfEnv.ctx);
    expect(cfRes.exitCode).toBe(1);
    expect(cfEnv.calls).toHaveLength(1);
    expect(cfEnv.stderr.join('\n')).toMatch(/cloudflare|anti-bot/i);

    const wafPortalEnv = createNetemContext({
      faults: [{ kind: 'waf_challenge_202' }],
      onExhausted: 'repeat_last',
    });
    const wafPortalRes = await runCaArchivesCommand(
      ['search', 'Clara Vance', '--source', 'portal', '--json'],
      wafPortalEnv.ctx
    );
    expect(wafPortalRes.exitCode).toBe(1);
    expect(wafPortalEnv.calls).toHaveLength(1);
    expect(wafPortalEnv.stderr.join('\n')).toMatch(/waf|anti-bot/i);
  });
});
