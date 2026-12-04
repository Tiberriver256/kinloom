import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { afterEach, describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/index.js';
import {
  buildHegelSettings,
  corruptedJsonPayloadGen,
  genealogyQueryGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import { createNetemContext, type NetemAtomicFault } from '../testing/netem.js';
import {
  buildMissouriResourceGuide,
  buildShsmoSearchUrl,
  cleanShsmoHtmlText,
  KCHISTORY_BASE,
  MO_ARCHIVES_RESOURCES_URL,
  MO_LAND_DB_URL,
  MO_SOLDIERS_DB_URL,
  parseDeathName,
  parseShsmoCollections,
  parseShsmoSearchResponse,
  runMoArchivesCommand,
  SHSMO_COLLECTIONS_URL,
  SHSMO_DIGITAL_BASE,
} from './mo-archives.js';

const FORM_HTML = '<form><input type="hidden" name="__ncforminfo" value="tok123" /></form>';

const DEATH_RESULTS_HTML =
  '<p>Showing records 1 to 1 of 1</p>' +
  '<table>' +
  '<tr><th>Name</th><th>Age</th><th>Date of Death</th><th>County</th><th>Cert</th><th>SSN</th><th>Image</th></tr>' +
  '<tr><td>Smith, John</td><td>70</td><td>1920-04-02</td><td>Marion</td><td>1001</td><td></td>' +
  '<td><a href="/images/archives/deathcerts/1920/0001001.PDF">PDF</a></td></tr>' +
  '</table>';

const PRE1910_RESULTS_HTML =
  '<p>Showing records 1 to 1 of 1</p>' +
  '<table>' +
  '<tr><th>Name</th><th>Age</th><th>Sex</th><th>Color</th><th>Date Of Death</th><th>County</th><th>Details</th></tr>' +
  '<tr><td>Smith, Jane</td><td>62</td><td>F</td><td>W</td><td>1885-06-10</td><td>Marion</td>' +
  '<td><a href="Detail?id=555">View</a></td></tr>' +
  '</table>';

const DETAIL_HTML =
  '<table>' +
  '<tr><th>Name</th><th>County</th></tr>' +
  '<tr><td>Smith, Jane</td><td>Marion</td></tr>' +
  '</table>';

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8');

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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-mo-test-'));
  tempDirs.push(dir);
  return dir;
}

async function invokeMo(
  args: readonly string[],
  cacheDir: string,
  opts: { readonly fetchImpl?: typeof fetch | undefined; readonly cwd?: string | undefined } = {}
): Promise<{ exitCode: number; stdout: string; stderr: string; cacheHit?: boolean | undefined }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env: { KINLOOM_MO_ARCHIVES_CACHE_DIR: cacheDir },
    cwd: opts.cwd ?? cacheDir,
    fetchImpl:
      opts.fetchImpl ??
      (async () => {
        throw new Error('unexpected network call');
      }),
    sleepFn: async () => {},
  });
  const outcome = await runMoArchivesCommand(args, ctx);
  return {
    exitCode: outcome.exitCode,
    stdout: stdout.join('\n'),
    stderr: stderr.join('\n'),
    cacheHit: outcome.cacheHit,
  };
}

describe('mo-archives native client', () => {
  it('caches death search with __ncforminfo POST and zero repeat HTTP calls', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    let sawToken = false;
    let sawCookie = false;

    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1;
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(FORM_HTML, {
          status: 200,
          headers: { 'set-cookie': 'ASP.NET_SessionId=mo123; Path=/' },
        });
      }
      const headers = new Headers(init?.headers);
      if (headers.get('cookie')?.includes('ASP.NET_SessionId=mo123')) {
        sawCookie = true;
      }
      if (String(init?.body ?? '').includes('__ncforminfo=tok123')) {
        sawToken = true;
      }
      return new Response(DEATH_RESULTS_HTML, { status: 200 });
    };

    const r1 = await invokeMo(['death', '--last', 'Smith', '--json'], cacheDir, { fetchImpl });
    const r2 = await invokeMo(['death', '--last', 'Smith', '--json'], cacheDir, { fetchImpl });
    const r3 = await invokeMo(['death', '--last', 'Smith'], cacheDir, { fetchImpl });

    expect([r1.exitCode, r2.exitCode, r3.exitCode]).toEqual([0, 0, 0]);
    expect(calls).toBe(2);
    expect(sawToken).toBe(true);
    expect(sawCookie).toBe(true);
    expect((JSON.parse(r1.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect((JSON.parse(r2.stdout) as { cache_hit: boolean }).cache_hit).toBe(true);
    expect(r2.cacheHit).toBe(true);
    expect(r3.stdout).toContain('[cache]');
  });

  it('caches pre1910 and detail lookups and honors --refresh and ttl 0', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;

    const fetchImpl: typeof fetch = async (input, init) => {
      calls += 1;
      if (String(input).includes('Detail')) {
        return new Response(DETAIL_HTML, { status: 200 });
      }
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(FORM_HTML, { status: 200 });
      }
      return new Response(PRE1910_RESULTS_HTML, { status: 200 });
    };

    const p1 = await invokeMo(['pre1910', '--name', 'Smith', '--json'], cacheDir, { fetchImpl });
    const p2 = await invokeMo(['pre1910', '--name', 'Smith', '--json'], cacheDir, { fetchImpl });
    const pRef = await invokeMo(['pre1910', '--name', 'Smith', '--refresh', '--json'], cacheDir, {
      fetchImpl,
    });
    const d1 = await invokeMo(['detail', '555', '--json'], cacheDir, { fetchImpl });
    const d2 = await invokeMo(['detail', '555'], cacheDir, { fetchImpl });
    const dTtl = await invokeMo(['detail', '555', '--cache-ttl-hours', '0', '--json'], cacheDir, {
      fetchImpl,
    });

    expect((JSON.parse(p1.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect((JSON.parse(p2.stdout) as { cache_hit: boolean }).cache_hit).toBe(true);
    expect((JSON.parse(pRef.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect((JSON.parse(d1.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect(d2.stdout).toContain('[cache]');
    expect((JSON.parse(dTtl.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect(calls).toBe(6);
  });

  it('never caches HTTP 500 errors or unverified empty pages', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;

    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1;
      if (calls === 1) {
        return new Response('server error', { status: 500 });
      }
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(FORM_HTML, { status: 200 });
      }
      if (calls === 3) {
        return new Response('<html><body>Blocked</body></html>', { status: 200 });
      }
      return new Response(DEATH_RESULTS_HTML, { status: 200 });
    };

    const r1 = await invokeMo(['death', '--last', 'Smith'], cacheDir, { fetchImpl });
    const r2 = await invokeMo(['death', '--last', 'Smith', '--json'], cacheDir, { fetchImpl });
    expect(fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'))).toEqual([]);
    const r3 = await invokeMo(['death', '--last', 'Smith', '--json'], cacheDir, { fetchImpl });

    expect(r1.exitCode).toBe(1);
    expect(r2.exitCode).toBe(0);
    expect(r3.exitCode).toBe(0);
    expect(fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'))).toHaveLength(1);
  });

  it('downloads death certificate PDFs, skips existing files, prints mdh info, and parses multi-role names', async () => {
    const cacheDir = await makeTempDir();
    const outDir = path.join(cacheDir, 'pdfs');
    let dlCalls = 0;

    const fetchImpl: typeof fetch = async () => {
      dlCalls += 1;
      return new Response(PDF_BYTES, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    };

    const url = 'https://s1.sos.mo.gov/images/archives/deathcerts/1920/0001001.PDF';
    const d1 = await invokeMo(['download', url, '--out', outDir], cacheDir, { fetchImpl });
    const d2 = await invokeMo(['download', url, '--out', outDir], cacheDir, { fetchImpl });
    expect(d1.exitCode).toBe(0);
    expect(d2.exitCode).toBe(0);
    expect(dlCalls).toBe(1);
    expect(d1.stdout).toContain('Downloaded:');
    expect(d2.stdout).toContain('Exists (skip):');
    expect(fs.readFileSync(path.join(outDir, '0001001.PDF'))).toEqual(PDF_BYTES);

    const mdh = await invokeMo(['mdh'], cacheDir);
    expect(mdh.exitCode).toBe(0);
    expect(mdh.stdout).toContain('https://www.sos.mo.gov/mdh');
    expect(mdh.stdout).toContain('https://mdh.deepwebaccess.com/mdh/');

    expect(
      parseDeathName('Jane Doe - Deceased John Doe - Spouse Thomas Roe - Father Mary Roe - Mother')
    ).toEqual({
      name: 'Jane Doe',
      deceased: 'Jane Doe',
      spouse: 'John Doe',
      father: 'Thomas Roe',
      mother: 'Mary Roe',
    });
  });

  it('shows updated root help with shsmo, soldiers, and land and rejects unknown subcommands', async () => {
    const cacheDir = await makeTempDir();
    const help = await invokeMo(['--help'], cacheDir);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('shsmo');
    expect(help.stdout).toContain('soldiers');
    expect(help.stdout).toContain('land');

    const bad = await invokeMo(['unknown-cmd'], cacheDir);
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toContain("No such command 'unknown-cmd'");
  });

  it('queries SHSMO Digital Collections search API with caching, citations, and HTML cleanup', async () => {
    const cacheDir = await makeTempDir();
    const capturedUrls: string[] = [];
    const shsmoSearchFixture = {
      totalResults: 2,
      items: [
        {
          collectionAlias: 'plat',
          itemId: '412',
          filetype: 'jp2',
          thumbnailUri: '/api/singleitem/collection/plat/id/412/thumbnail',
          itemLink: '/singleitem/collection/plat/id/412',
          metadataFields: [
            { field: 'title', value: 'Riverton Township Plat Map' },
            { field: 'date', value: '1898' },
            { field: 'covera', value: 'United States; Missouri; Mercer County (Mo.);' },
            { field: 'descri', value: 'Surveyed by Alden Mercer.<br>Includes school district bounds.' },
          ],
        },
        {
          collectionAlias: 'amcw',
          itemId: 901,
          thumbnailUri: 'https://digital.shsmo.org/digital/api/singleitem/collection/amcw/id/901/thumbnail',
          metadataFields: [{ field: 'title', value: 'Clara Vance Letter' }],
        },
      ],
    };

    const fetchImpl: typeof fetch = async (input) => {
      capturedUrls.push(String(input));
      return new Response(JSON.stringify(shsmoSearchFixture), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const helpRes = await invokeMo(['shsmo', '--help'], cacheDir, { fetchImpl });
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain('--collections');

    const r1 = await invokeMo(['shsmo', 'Alden', 'Mercer', '--limit', '5', '--json'], cacheDir, {
      fetchImpl,
    });
    const r2 = await invokeMo(['shsmo', '--query', 'Alden Mercer', '--limit', '5', '--json'], cacheDir, {
      fetchImpl,
    });
    const rText = await invokeMo(['shsmo', 'Alden', 'Mercer', '--limit', '5'], cacheDir, { fetchImpl });

    expect(r1.exitCode, r1.stderr).toBe(0);
    expect(r2.exitCode, r2.stderr).toBe(0);
    expect(rText.exitCode, rText.stderr).toBe(0);
    expect(capturedUrls).toEqual([
      `${SHSMO_DIGITAL_BASE}/digital/api/search/collection/all/searchterm/Alden%20Mercer/field/all/mode/all/conn/all/maxRecords/5`,
    ]);

    const p1 = JSON.parse(r1.stdout) as {
      total: number;
      cache_hit: boolean;
      items: {
        collection: string;
        item_id: string;
        title: string;
        description: string;
        url: string;
        thumbnail_url: string;
        citation: string;
      }[];
    };
    const p2 = JSON.parse(r2.stdout) as { cache_hit: boolean };
    expect(p1.total).toBe(2);
    expect(p1.cache_hit).toBe(false);
    expect(p2.cache_hit).toBe(true);
    expect(p1.items[0]!.url).toBe(`${SHSMO_DIGITAL_BASE}/digital/collection/plat/id/412`);
    expect(p1.items[0]!.thumbnail_url).toBe(
      `${SHSMO_DIGITAL_BASE}/digital/api/singleitem/collection/plat/id/412/thumbnail`
    );
    expect(p1.items[0]!.description).toBe('Surveyed by Alden Mercer.Includes school district bounds.');
    expect(p1.items[0]!.citation).toContain('State Historical Society of Missouri Digital Collections');
    expect(p1.items[1]!.item_id).toBe('901');
    expect(rText.stdout).toContain('[cache]');
    expect(rText.stdout).toContain('Citation:');

    const badAlias = await invokeMo(['shsmo', 'Mercer', '--collection', '../bad'], cacheDir, { fetchImpl });
    expect(badAlias.exitCode).toBe(2);
    expect(badAlias.stderr).toContain('Invalid SHSMO collection alias');

    const missingQuery = await invokeMo(['shsmo'], cacheDir, { fetchImpl });
    expect(missingQuery.exitCode).toBe(2);
    expect(missingQuery.stderr).toContain('Provide a search term');
  });

  it('lists SHSMO Digital Collections via /digital/api/collections and decodes double-encoded HTML', async () => {
    const cacheDir = await makeTempDir();
    const capturedUrls: string[] = [];
    const collectionsFixture = {
      totalCollections: 2,
      cards: [
        {
          alias: 'plat',
          title: 'Plat Maps of Missouri',
          description: '&lt;p class=&quot;cdm&quot;&gt;County plat books &amp; maps.&lt;/p&gt;',
        },
        {
          alias: 'amcw',
          title: 'American Civil War in Missouri',
          description: '',
        },
        { alias: '', title: 'Skipped Invalid' },
        'not-a-record',
      ],
    };

    const fetchImpl: typeof fetch = async (input) => {
      capturedUrls.push(String(input));
      return new Response(JSON.stringify(collectionsFixture), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const c1 = await invokeMo(['shsmo', '--collections', '--json'], cacheDir, { fetchImpl });
    const c2 = await invokeMo(['shsmo', '--collections'], cacheDir, { fetchImpl });
    expect(c1.exitCode, c1.stderr).toBe(0);
    expect(c2.exitCode, c2.stderr).toBe(0);
    expect(capturedUrls).toEqual([SHSMO_COLLECTIONS_URL]);

    const payload = JSON.parse(c1.stdout) as {
      total: number;
      cache_hit: boolean;
      collections: { alias: string; title: string; description: string | null; url: string }[];
    };
    expect(payload.total).toBe(2);
    expect(payload.collections).toHaveLength(2);
    expect(payload.collections[0]!.description).toBe('County plat books & maps.');
    expect(payload.collections[0]!.url).toBe(`${SHSMO_DIGITAL_BASE}/digital/collection/plat`);
    expect(payload.collections[1]!.description).toBeNull();
    expect(c2.stdout).toContain('SHSMO Digital Collections: 2 [cache]');

    expect(cleanShsmoHtmlText(null)).toBeNull();
    expect(parseShsmoCollections({ cards: 'invalid' })).toEqual({ total: 0, collections: [] });
    expect(
      parseShsmoSearchResponse(
        {
          items: [
            'ignored',
            {
              collectionAlias: '',
              itemId: '',
              itemLink: '/singleitem/collection/ohc/id/5',
              thumbnailUri: '/digital/api/thumb.jpg',
              metadataFields: ['bad', { field: 'title', value: 'Oral History' }],
            },
            {
              collectionAlias: '',
              itemId: '',
              itemLink: 'custom/path',
              thumbnailUri: 'relative/thumb.jpg',
            },
            { collectionAlias: '', itemId: '' },
          ],
        },
        { query: 'test', collection: '', requestUrl: 'https://digital.shsmo.org/test' }
      ).items.map((item) => [item.url, item.thumbnail_url])
    ).toEqual([
      [
        `${SHSMO_DIGITAL_BASE}/digital/singleitem/collection/ohc/id/5`,
        `${SHSMO_DIGITAL_BASE}/digital/api/thumb.jpg`,
      ],
      [`${SHSMO_DIGITAL_BASE}/digital/custom/path`, `${SHSMO_DIGITAL_BASE}/digital/relative/thumb.jpg`],
      [`${SHSMO_DIGITAL_BASE}/digital/`, null],
    ]);
    expect(buildShsmoSearchUrl({ term: 'Mercer', collection: 'Maps', limit: 25 })).toBe(
      `${SHSMO_DIGITAL_BASE}/digital/api/search/collection/Maps/searchterm/Mercer/field/all/mode/all/conn/all/maxRecords/25`
    );
  });

  it('builds structured soldiers and land resource links for MSA, KCPL MVSC, and SHSMO', async () => {
    const cacheDir = await makeTempDir();

    const soldiersHelp = await invokeMo(['soldiers', '--help'], cacheDir);
    const landHelp = await invokeMo(['land', '--help'], cacheDir);
    expect(soldiersHelp.exitCode).toBe(0);
    expect(landHelp.exitCode).toBe(0);

    const soldiersJson = await invokeMo(
      ['soldiers', 'Hendrik Bakker', '--war', 'Civil War', '--county', 'Jackson', '--json'],
      cacheDir
    );
    const soldiersText = await invokeMo(
      ['soldiers', '--name', 'Hendrik Bakker', '--war', 'Civil War'],
      cacheDir
    );
    expect(soldiersJson.exitCode, soldiersJson.stderr).toBe(0);
    expect(soldiersText.exitCode, soldiersText.stderr).toBe(0);

    const sData = JSON.parse(soldiersJson.stdout) as {
      topic: string;
      query: string;
      war: string;
      county: string;
      resources: { url: string; cli_hint?: string }[];
    };
    expect(sData.topic).toBe('soldiers');
    expect(sData.resources.map((r) => r.url)).toEqual([
      MO_SOLDIERS_DB_URL,
      MO_ARCHIVES_RESOURCES_URL,
      `${KCHISTORY_BASE}/search?q=Hendrik%20Bakker%20Jackson%20Civil%20War`,
      `${SHSMO_DIGITAL_BASE}/digital/collection/amcw`,
    ]);
    expect(sData.resources[3]!.cli_hint).toContain('--collection amcw');
    expect(soldiersText.stdout).toContain(MO_ARCHIVES_RESOURCES_URL);
    expect(soldiersText.stdout).toContain('kchistory.org');

    const landJson = await invokeMo(['land', 'Riverton', '--county', 'Mercer', '--json'], cacheDir);
    const landText = await invokeMo(['land', '--county', 'Mercer'], cacheDir);
    const landEmpty = buildMissouriResourceGuide('land');
    expect(landJson.exitCode, landJson.stderr).toBe(0);
    expect(landText.exitCode, landText.stderr).toBe(0);

    const lData = JSON.parse(landJson.stdout) as {
      topic: string;
      resources: { url: string; cli_hint?: string }[];
    };
    expect(lData.topic).toBe('land');
    expect(lData.resources.map((r) => r.url)).toEqual([
      MO_LAND_DB_URL,
      MO_ARCHIVES_RESOURCES_URL,
      `${KCHISTORY_BASE}/search?q=Riverton%20Mercer`,
      `${SHSMO_DIGITAL_BASE}/digital/collection/plat`,
    ]);
    expect(lData.resources[3]!.cli_hint).toContain('--collection plat');
    expect(landEmpty.resources[2]!.url).toBe(`${KCHISTORY_BASE}/`);
  });

  it('rejects Cloudflare/WAF anti-bot challenges and HTML/non-object SHSMO responses without retrying', async () => {
    const cacheDir = await makeTempDir();

    for (const [label, respFactory] of [
      [
        '403 cf-mitigated',
        () =>
          new Response('blocked', {
            status: 403,
            headers: { 'cf-mitigated': 'challenge', 'content-type': 'text/html' },
          }),
      ],
      [
        '202 waf',
        () =>
          new Response('', {
            status: 202,
            headers: { 'x-amzn-waf-action': 'challenge', 'content-length': '0' },
          }),
      ],
      [
        '200 cloudflare html',
        () =>
          new Response(
            '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>challenges.cloudflare.com</body></html>',
            { status: 200, headers: { 'content-type': 'text/html' } }
          ),
      ],
    ] as const) {
      let calls = 0;
      const fetchImpl: typeof fetch = async () => {
        calls += 1;
        return respFactory();
      };

      const shsmoRes = await invokeMo(['shsmo', 'Mercer', '--json'], cacheDir, { fetchImpl });
      expect(shsmoRes.exitCode, `${label} shsmo`).toBe(1);
      expect(calls, `${label} shsmo calls`).toBe(1);
      expect(shsmoRes.stderr.toLowerCase()).toContain('anti-bot challenge');

      calls = 0;
      const deathRes = await invokeMo(['death', '--last', 'Mercer'], cacheDir, { fetchImpl });
      expect(deathRes.exitCode, `${label} death`).toBe(1);
      expect(calls, `${label} death calls`).toBe(1);
      expect(deathRes.stderr.toLowerCase()).toContain('anti-bot challenge');
    }

    const htmlRes = await invokeMo(['shsmo', 'Mercer'], cacheDir, {
      fetchImpl: async () =>
        new Response('<!DOCTYPE html><html><body>Error page</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    });
    expect(htmlRes.exitCode).toBe(1);
    expect(htmlRes.stderr).toContain('HTML page instead of JSON');

    const nonObjRes = await invokeMo(['shsmo', 'Mercer'], cacheDir, {
      fetchImpl: async () =>
        new Response('[1, 2]', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(nonObjRes.exitCode).toBe(1);
    expect(nonObjRes.stderr).toContain('non-object JSON');
  });
});

describe('mo-archives shsmo Hegel + NetEm property tests', () => {
  it('passes shared Hegel + NetEm suite for shsmo search', async () => {
    const report = await runClientHegelNetemSuite({
      name: 'mo-archives-shsmo',
      handler: runMoArchivesCommand,
      buildArgs: (query) => ['shsmo', query, '--limit', '5', '--json'],
      probeArgs: ['shsmo', 'Alden Mercer', '--limit', '5', '--json'],
      baseFetch: async () =>
        new Response(
          JSON.stringify({
            totalResults: 1,
            items: [
              {
                collectionAlias: 'plat',
                itemId: '10',
                metadataFields: [{ field: 'title', value: 'Mercer County Plat' }],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
      testCases: 12,
      maxRetryCalls: 4,
    });
    expect(report.totalityCases).toBe(12);
    expect(report.antiBotCases).toBe(10);
  }, 30_000);

  it('proves bounded retry/backoff under 429/503/520/timeout storms on SHSMO', async () => {
    const stormFaultGen: gs.PrintableGenerator<NetemAtomicFault> = gs.oneOf(
      gs.just<NetemAtomicFault>({ kind: 'http_status', status: 503 }),
      gs.just<NetemAtomicFault>({ kind: 'http_status', status: 520 }),
      gs.just<NetemAtomicFault>({ kind: 'http_status', status: 429, retryAfter: '1' }),
      gs.just<NetemAtomicFault>({ kind: 'timeout' })
    );

    await hegel.testAsync(
      async (tc) => {
        const failCount = tc.draw(gs.integers({ minValue: 1, maxValue: 4 }));
        const faults: NetemAtomicFault[] = [];
        for (let i = 0; i < failCount; i += 1) {
          faults.push(tc.draw(stormFaultGen));
        }
        const cacheDir = await makeTempDir();
        const env = createNetemContext({
          faults,
          onExhausted: 'passthrough',
          maxCalls: 6,
          env: { KINLOOM_MO_ARCHIVES_CACHE_DIR: cacheDir },
          baseFetch: async () =>
            new Response(
              JSON.stringify({
                totalResults: 1,
                items: [
                  {
                    collectionAlias: 'ohc',
                    itemId: '7',
                    metadataFields: [{ field: 'title', value: 'Demo' }],
                  },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            ),
        });

        const outcome = await runMoArchivesCommand(['shsmo', 'Nils Lindholm', '--json'], env.ctx);
        expect(env.callLimitExceeded).toBe(false);
        expect(env.calls.length).toBeLessThanOrEqual(4);
        expect(env.totalSimulatedDelayMs).toBeGreaterThan(0);
        expect(env.totalSimulatedDelayMs).toBeLessThanOrEqual(120_000);
        if (failCount < 4) {
          expect(outcome.exitCode).toBe(0);
          expect(env.calls.length).toBe(failCount + 1);
        } else {
          expect(outcome.exitCode).toBe(1);
          expect(env.calls.length).toBe(4);
        }
      },
      buildHegelSettings({ testCases: 16 })
    );
  });

  it('proves total parsing under truncated and corrupted SHSMO JSON payloads', async () => {
    await hegel.testAsync(
      async (tc) => {
        const listMode = tc.draw(gs.booleans());
        const query = tc.draw(genealogyQueryGen());
        const body = tc.draw(corruptedJsonPayloadGen());
        const cutBytes = tc.draw(gs.integers({ minValue: 0, maxValue: 96 }));
        const truncate = tc.draw(gs.booleans());
        const cacheDir = await makeTempDir();

        const env = createNetemContext({
          faults: truncate ? [{ kind: 'truncated_body', maxBytes: cutBytes }] : [],
          env: { KINLOOM_MO_ARCHIVES_CACHE_DIR: cacheDir },
          baseFetch: async () =>
            new Response(body, {
              status: 200,
              headers: { 'content-type': 'application/json; charset=utf-8' },
            }),
        });

        const args = listMode ? ['shsmo', '--collections', '--json'] : ['shsmo', query, '--json'];
        const outcome = await runMoArchivesCommand(args, env.ctx);
        expect(Number.isInteger(outcome.exitCode)).toBe(true);
        expect(outcome.exitCode).toBeGreaterThanOrEqual(0);
        expect(outcome.exitCode).toBeLessThanOrEqual(2);
        if (outcome.exitCode === 0) {
          const parsed = JSON.parse(env.stdout.join('\n')) as Record<string, unknown>;
          expect(typeof parsed['total']).toBe('number');
        } else {
          expect(env.stderr.join('').trim().length).toBeGreaterThan(0);
        }
      },
      buildHegelSettings({ testCases: 20 })
    );
  });
});
