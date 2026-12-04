import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  genealogyQueryGen,
  netemFaultScheduleGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import { createNetemContext } from '../testing/netem.js';
import {
  buildHayesObituaryFormBody,
  buildOhioMemoryApiUrl,
  HAYES_CASPIO_APP_KEY,
  HAYES_OBIT_BASE,
  HAYES_OBIT_PAGE_URL,
  OHIO_MEMORY_BASE,
  parseHayesObituariesHtml,
  parseOhioMemoryApiJson,
  parseOhioMemoryDmWebServicesJson,
  runOhArchivesCommand,
  validateOhDeathYear,
  validateOhioCollectionAlias,
} from './oh-archives.js';

function makeCaptureCtx(fetchImpl: typeof fetch) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    fetchImpl,
    sleepFn: async () => {},
  });
  return { ctx, stdout, stderr };
}

const SAMPLE_CONTENTDM_JSON = {
  totalResults: 24,
  items: [
    {
      collectionAlias: 'p15005coll36',
      itemId: '4021',
      filetype: 'pdf',
      thumbnailUri: '/api/singleitem/collection/p15005coll36/id/4021/thumbnail',
      itemLink: '/singleitem/collection/p15005coll36/id/4021',
      title: 'Cincinnati Land Office Ledger — Alden Mercer',
      metadataFields: [
        { field: 'title', value: 'Cincinnati Land Office Ledger — Alden Mercer' },
        { field: 'date', value: '1834-05-12' },
        { field: 'creato', value: 'Ohio Historical Connection' },
        { field: 'subjec', value: 'Land patents; Hamilton County' },
        { field: 'descri', value: 'Synthetic land entry for Alden Mercer.' },
        'ignore-non-object',
      ],
    },
    {
      collectionAlias: '/p16007coll98',
      itemId: 9012,
      itemLink: '/digital/singleitem/collection/p16007coll98/id/9012',
      thumbnailUri: '/digital/api/singleitem/collection/p16007coll98/id/9012/thumbnail',
      metadataFields: [{ field: 'contri', value: 'Clara Vance' }],
    },
    {
      collectionAlias: 'p16007coll98',
      itemId: '',
    },
    'skip-me',
  ],
};

const SAMPLE_DMWEB_JSON = {
  pager: { start: '1', maxrecs: '10', total: 15 },
  records: [
    {
      collection: '/p16007coll98',
      pointer: 184,
      filetype: 'cpd',
      title: 'Oberlin Civic Address — Hendrik Bakker',
      date: '1874-05-14',
      subjec: 'Civic history; Lorain County',
      descri: 'Synthetic address transcript.',
      creato: 'Bakker, Hendrik',
    },
    {
      collection: 'p16007coll51',
      pointer: '5234',
    },
    {
      collection: 'p16007coll51',
    },
    'skip-me',
  ],
};

const SAMPLE_HAYES_OBITS_HTML = `<!doctype html>
<html><body>
<div>Records 1-2 of 7</div>
<table data-cb-name="cbTable" class="cbResultSetTable">
  <tr class="cbResultSetTableHeader" data-cb-name="header">
    <th></th>
    <th>Last Name</th>
    <th>First Name</th>
    <th>Middle Name</th>
    <th>Prefix/Suffix</th>
    <th>Spouse's First Name</th>
    <th>Place of Death</th>
    <th>Age at Death</th>
    <th>Month of Death</th>
    <th>Day of Death</th>
    <th>Year of Death</th>
  </tr>
  <tr class="cbResultSetDataRow cbResultSetOddRow" data-cb-name="data">
    <td><a href="ohio-obituary-index/obituary-detail/?Obit_ID=794101">View</a></td>
    <td><span class="cbResultSetLabel">Last Name:</span>MERCER</td>
    <td><span class="cbResultSetLabel">First Name:</span>ALDEN</td>
    <td><span class="cbResultSetLabel">Middle Name:</span>J.</td>
    <td><span class="cbResultSetLabel">Prefix/Suffix:</span>JR.</td>
    <td><span class="cbResultSetLabel">Spouse's First Name:</span>CLARA</td>
    <td><span class="cbResultSetLabel">Place of Death:</span>Fremont, OH</td>
    <td><span class="cbResultSetLabel">Age at Death:</span>74</td>
    <td><span class="cbResultSetLabel">Month of Death:</span>7</td>
    <td><span class="cbResultSetLabel">Day of Death:</span>28</td>
    <td><span class="cbResultSetLabel">Year of Death:</span>1920</td>
  </tr>
  <tr class="cbResultSetDataRow cbResultSetEvenRow" data-cb-name="data">
    <td><a href="ohio-obituary-index/obituary-detail/?Obit_ID=794102">View</a></td>
    <td><span class="cbResultSetLabel">Last Name:</span>VANCE</td>
    <td><span class="cbResultSetLabel">First Name:</span>CLARA</td>
    <td><span class="cbResultSetLabel">Middle Name:</span>&nbsp;</td>
    <td><span class="cbResultSetLabel">Prefix/Suffix:</span>&nbsp;</td>
    <td><span class="cbResultSetLabel">Spouse's First Name:</span>&nbsp;</td>
    <td><span class="cbResultSetLabel">Place of Death:</span>Sandusky, OH</td>
    <td><span class="cbResultSetLabel">Age at Death:</span>&nbsp;</td>
    <td><span class="cbResultSetLabel">Month of Death:</span>3</td>
    <td><span class="cbResultSetLabel">Day of Death:</span>&nbsp;</td>
    <td><span class="cbResultSetLabel">Year of Death:</span>1925</td>
  </tr>
  <tr class="cbResultSetDataRow" data-cb-name="data">
    <td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>
  </tr>
</table>
</body></html>`;

describe('oh-archives helpers', () => {
  it('validates Ohio Memory collection aliases and Hayes death years', () => {
    expect(validateOhioCollectionAlias(undefined)).toBe('all');
    expect(validateOhioCollectionAlias('  ')).toBe('all');
    expect(validateOhioCollectionAlias('/p16007coll98')).toBe('p16007coll98');
    expect(() => validateOhioCollectionAlias('../etc/passwd')).toThrow(
      /Invalid Ohio Memory collection alias/
    );

    expect(validateOhDeathYear(undefined)).toBeUndefined();
    expect(validateOhDeathYear('   ')).toBeUndefined();
    expect(validateOhDeathYear('1920')).toBe('1920');
    expect(() => validateOhDeathYear('20')).toThrow(/expected 4-digit YYYY/);
    expect(() => validateOhDeathYear('1600')).toThrow(/between 1700 and 2100/);
  });

  it('builds Ohio Memory CONTENTdm and dmwebservices URLs safely', () => {
    const u1 = buildOhioMemoryApiUrl({
      query: 'Alden Mercer',
      collection: 'all',
      limit: 10,
      page: 1,
      api: 'contentdm',
    });
    expect(u1).toBe(
      `${OHIO_MEMORY_BASE}/digital/api/search/collection/all/searchterm/Alden%20Mercer/maxRecords/10`
    );

    const u2 = buildOhioMemoryApiUrl({
      query: 'Clara Vance',
      collection: 'p16007coll98',
      limit: 15,
      page: 3,
      api: 'contentdm',
    });
    expect(u2).toContain('/collection/p16007coll98/searchterm/Clara%20Vance/maxRecords/15/page/3');

    const u3 = buildOhioMemoryApiUrl({
      query: 'Mercer^test!foo/bar',
      collection: 'all',
      limit: 10,
      page: 2,
      api: 'dmwebservices',
    });
    expect(u3).toContain('/digital/bl/dmwebservices/index.php?q=');
    const qParam = new URL(u3).searchParams.get('q') ?? '';
    expect(qParam).toContain('dmQuery/all/CISOSEARCHALL^Mercer test foo bar^all^and/');
    expect(qParam).toContain('/10/11/0/0/0/0/json');

    expect(() =>
      buildOhioMemoryApiUrl({ query: '   ', collection: 'all', limit: 10, page: 1, api: 'contentdm' })
    ).toThrow(/Missing search query/);
  });

  it('parses CONTENTdm JSON and dmwebservices JSON responses', () => {
    const cdm = parseOhioMemoryApiJson(SAMPLE_CONTENTDM_JSON, 10);
    expect(cdm.total).toBe(24);
    expect(cdm.results).toHaveLength(2);
    expect(cdm.results[0]).toEqual({
      id: '4021',
      collection: 'p15005coll36',
      title: 'Cincinnati Land Office Ledger — Alden Mercer',
      date: '1834-05-12',
      creator: 'Ohio Historical Connection',
      subjects: 'Land patents; Hamilton County',
      description: 'Synthetic land entry for Alden Mercer.',
      filetype: 'pdf',
      url: `${OHIO_MEMORY_BASE}/digital/singleitem/collection/p15005coll36/id/4021`,
      thumbnail_url: `${OHIO_MEMORY_BASE}/digital/api/singleitem/collection/p15005coll36/id/4021/thumbnail`,
    });
    expect(cdm.results[1]!.title).toBe('(untitled)');
    expect(cdm.results[1]!.creator).toBe('Clara Vance');

    const minimalCdm = parseOhioMemoryApiJson(
      {
        items: [
          { itemId: '55' },
          {
            collectionAlias: '   ',
            itemId: '56',
            itemLink: 'singleitem/collection/p1/id/56',
            thumbnailUri: 'api/singleitem/collection/p1/id/56/thumbnail',
            metadataFields: [{ field: 'title', value: 'Relative Link Doc' }],
          },
        ],
      },
      5
    );
    expect(minimalCdm.total).toBe(2);
    expect(minimalCdm.results[0]!.collection).toBe('unknown');
    expect(minimalCdm.results[0]!.url).toBe(`${OHIO_MEMORY_BASE}/digital/collection/unknown/id/55`);
    expect(minimalCdm.results[0]!.thumbnail_url).toBeNull();
    expect(minimalCdm.results[1]!.url).toBe(`${OHIO_MEMORY_BASE}/digital/singleitem/collection/p1/id/56`);
    expect(minimalCdm.results[1]!.title).toBe('Relative Link Doc');
    expect(() => parseOhioMemoryApiJson({}, 5)).toThrow(/missing items array/);

    const minimalDmw = parseOhioMemoryDmWebServicesJson({ records: [{ pointer: '9' }] }, 5);
    expect(minimalDmw.total).toBe(1);
    expect(minimalDmw.results[0]!.collection).toBe('unknown');

    const dmw = parseOhioMemoryDmWebServicesJson(SAMPLE_DMWEB_JSON, 10);
    expect(dmw.total).toBe(15);
    expect(dmw.results).toHaveLength(2);
    expect(dmw.results[0]).toMatchObject({
      id: '184',
      collection: 'p16007coll98',
      title: 'Oberlin Civic Address — Hendrik Bakker',
      date: '1874-05-14',
      creator: 'Bakker, Hendrik',
      url: `${OHIO_MEMORY_BASE}/digital/collection/p16007coll98/id/184`,
    });
    expect(dmw.results[1]!.title).toBe('(untitled)');
    expect(() => parseOhioMemoryDmWebServicesJson({}, 5)).toThrow(/missing records array/);
  });

  it('builds Hayes Caspio form payloads and parses obituary HTML tables', () => {
    const body = new URLSearchParams(
      buildHayesObituaryFormBody({ surname: 'Mercer', given: 'Alden', middle: 'J', year: '1920' })
    );
    expect(body.get('AppKey')).toBe(HAYES_CASPIO_APP_KEY);
    expect(body.get('Value2_1')).toBe('Mercer');
    expect(body.get('Value3_1')).toBe('Alden');
    expect(body.get('Value4_1')).toBe('J');
    expect(body.get('Value5_1')).toBe('1920');

    const parsed = parseHayesObituariesHtml(SAMPLE_HAYES_OBITS_HTML, 10);
    expect(parsed.total).toBe(7);
    expect(parsed.results).toEqual([
      {
        obit_id: '794101',
        last_name: 'MERCER',
        first_name: 'ALDEN',
        middle_name: 'J.',
        prefix_suffix: 'JR.',
        spouse_first_name: 'CLARA',
        place_of_death: 'Fremont, OH',
        age: '74',
        death_month: '7',
        death_day: '28',
        death_year: '1920',
        death_date: '1920-07-28',
        url: `${HAYES_OBIT_BASE}/ohio-obituary-index/obituary-detail/?Obit_ID=794101`,
      },
      {
        obit_id: '794102',
        last_name: 'VANCE',
        first_name: 'CLARA',
        middle_name: null,
        prefix_suffix: null,
        spouse_first_name: null,
        place_of_death: 'Sandusky, OH',
        age: null,
        death_month: '3',
        death_day: null,
        death_year: '1925',
        death_date: '1925-03',
        url: `${HAYES_OBIT_BASE}/ohio-obituary-index/obituary-detail/?Obit_ID=794102`,
      },
    ]);

    expect(parseHayesObituariesHtml(SAMPLE_HAYES_OBITS_HTML, 1).results).toHaveLength(1);
    expect(parseHayesObituariesHtml('<div>No records found.</div>', 10)).toEqual({ total: 0, results: [] });
    expect(parseHayesObituariesHtml('<html><body>Other</body></html>', 10)).toEqual({
      total: null,
      results: [],
    });

    const yearOnly = parseHayesObituariesHtml(
      `<table class="cbResultSetTable">
        <tr class="cbResultSetTableHeader"><th></th><th>Last Name</th><th>First Name</th><th>Year of Death</th></tr>
        <tr class="cbResultSetDataRow"></tr>
        <tr class="cbResultSetDataRow"><td><a href="http://[::1">View</a></td><td>LINDHOLM</td><td>NILS</td><td>1912</td></tr>
        <tr class="cbResultSetDataRow"><td><a href="ohio-obituary-index/obituary-detail/?Obit_ID=794109">View</a></td><td></td><td></td><td>bad</td></tr>
      </table>`,
      10
    );
    expect(yearOnly.results[0]!.death_date).toBe('1912');
    expect(yearOnly.results[0]!.url).toBe(HAYES_OBIT_PAGE_URL);
    expect(yearOnly.results[1]!.death_date).toBeNull();
    expect(yearOnly.results[1]!.obit_id).toBe('794109');
  });
});

describe('kinloom oh-archives CLI subcommands', () => {
  it('handles help, unknown subcommand, and validation errors', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('', { status: 200 }));
    expect((await runOhArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom oh-archives');

    stdout.length = 0;
    expect((await runOhArchivesCommand(['memory', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Ohio Memory');

    stdout.length = 0;
    expect((await runOhArchivesCommand(['obituaries', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Hayes Ohio Obituary Index');

    expect((await runOhArchivesCommand(['unknown'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'unknown'");

    expect((await runOhArchivesCommand(['memory'], ctx)).exitCode).toBe(2);
    expect((await runOhArchivesCommand(['obituaries'], ctx)).exitCode).toBe(2);
    expect(
      (await runOhArchivesCommand(['obituaries', '--surname', 'Mercer', '--year', 'bad'], ctx)).exitCode
    ).toBe(2);
  });

  it('runs memory subcommand for both CONTENTdm and dmwebservices in text and JSON modes', async () => {
    const cdmCtx = makeCaptureCtx(
      async () =>
        new Response(JSON.stringify(SAMPLE_CONTENTDM_JSON), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );
    const textOut = await runOhArchivesCommand(['memory', 'Alden Mercer', '--limit', '5'], cdmCtx.ctx);
    expect(textOut.exitCode).toBe(0);
    expect(cdmCtx.stdout.join('\n')).toContain('Cincinnati Land Office Ledger');

    cdmCtx.stdout.length = 0;
    const jsonOut = await runOhArchivesCommand(
      ['ohiomemory', '--query', 'Alden Mercer', '--json'],
      cdmCtx.ctx
    );
    expect(jsonOut.exitCode).toBe(0);
    expect(JSON.parse(cdmCtx.stdout.join('\n'))).toMatchObject({
      source: 'ohio-memory',
      total: 24,
      count: 2,
    });

    const dmCtx = makeCaptureCtx(
      async () =>
        new Response(JSON.stringify(SAMPLE_DMWEB_JSON), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );
    const dmRes = await runOhArchivesCommand(
      ['memory', 'Bakker', '--api', 'dmwebservices', '--collection', 'p16007coll98', '--json'],
      dmCtx.ctx
    );
    expect(dmRes.exitCode).toBe(0);
    expect(JSON.parse(dmCtx.stdout.join('\n'))).toMatchObject({ api: 'dmwebservices', total: 15, count: 2 });

    const badJsonCtx = makeCaptureCtx(async () => new Response('{bad', { status: 200 }));
    expect((await runOhArchivesCommand(['memory', 'Mercer'], badJsonCtx.ctx)).exitCode).toBe(1);
    expect(badJsonCtx.stderr.join('\n')).toContain('invalid JSON');

    const httpErrCtx = makeCaptureCtx(async () => new Response('fail', { status: 503 }));
    expect((await runOhArchivesCommand(['memory', 'Mercer'], httpErrCtx.ctx)).exitCode).toBe(1);
    expect(httpErrCtx.stderr.join('\n')).toContain('HTTP 503');
  });

  it('runs obituaries subcommand in text and JSON modes and handles HTTP/anti-bot errors', async () => {
    const okCtx = makeCaptureCtx(
      async () =>
        new Response(SAMPLE_HAYES_OBITS_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
    );
    const textRes = await runOhArchivesCommand(['obits', '--surname', 'Mercer', '--year', '1920'], okCtx.ctx);
    expect(textRes.exitCode).toBe(0);
    expect(okCtx.stdout.join('\n')).toContain(
      'ALDEN J. MERCER JR. | 1920-07-28 | Fremont, OH | age 74 | spouse: CLARA'
    );

    okCtx.stdout.length = 0;
    const jsonRes = await runOhArchivesCommand(['hayes', 'Mercer', '--given', 'Alden', '--json'], okCtx.ctx);
    expect(jsonRes.exitCode).toBe(0);
    expect(JSON.parse(okCtx.stdout.join('\n'))).toMatchObject({
      source: 'rbhayes-ohio-obituary-index',
      total: 7,
      count: 2,
    });

    const noTotalObits = makeCaptureCtx(
      async () =>
        new Response(
          `<table class="cbResultSetTable">
            <tr class="cbResultSetDataRow"><td><a href="ohio-obituary-index/obituary-detail/?Obit_ID=99">View</a></td></tr>
          </table>`,
          { status: 200 }
        )
    );
    expect((await runOhArchivesCommand(['obituaries', '--given', 'Clara'], noTotalObits.ctx)).exitCode).toBe(
      0
    );
    expect(noTotalObits.stdout.join('\n')).toContain('(unnamed)');

    const emptyObits = makeCaptureCtx(
      async () => new Response('<html><body>empty</body></html>', { status: 200 })
    );
    expect((await runOhArchivesCommand(['obituaries', '--given', 'Clara'], emptyObits.ctx)).exitCode).toBe(0);
    expect(emptyObits.stdout.join('\n')).toContain('0 shown');

    const httpErr = makeCaptureCtx(async () => new Response('down', { status: 500 }));
    expect((await runOhArchivesCommand(['obituaries', '--surname', 'Mercer'], httpErr.ctx)).exitCode).toBe(1);
    expect(httpErr.stderr.join('\n')).toContain('HTTP 500');

    const cfErr = makeCaptureCtx(
      async () =>
        new Response('<html><title>Just a moment...</title></html>', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        })
    );
    expect((await runOhArchivesCommand(['obituaries', '--surname', 'Mercer'], cfErr.ctx)).exitCode).toBe(1);
    expect(cfErr.stderr.join('\n')).toContain('anti-bot challenge');
  });

  it('satisfies Hegel + NetEm suites for both memory and obituaries plus client-specific properties', async () => {
    const memoryReport = await runClientHegelNetemSuite({
      name: 'oh-archives:memory',
      handler: runOhArchivesCommand,
      buildArgs: (query) => ['memory', '--query', query, '--json'],
      probeArgs: ['memory', '--query', 'Alden Mercer', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_CONTENTDM_JSON), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(memoryReport.totalityCases).toBe(12);

    const obitReport = await runClientHegelNetemSuite({
      name: 'oh-archives:obituaries',
      handler: runOhArchivesCommand,
      buildArgs: (query, years) => ['obituaries', '--surname', query, '--year', String(years.from), '--json'],
      probeArgs: ['obituaries', '--surname', 'Alden Mercer', '--json'],
      baseFetch: async () =>
        new Response(SAMPLE_HAYES_OBITS_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(obitReport.totalityCases).toBe(12);

    // Client-specific Hegel properties: URL builder safety + HTML parser totality + secret redaction under NetEm
    await hegel.testAsync(
      async (tc) => {
        const html = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 50 }), 'limit');
        const parsed = parseHayesObituariesHtml(html, limit);
        expect(parsed.results.length).toBeLessThanOrEqual(limit);
        for (const r of parsed.results) {
          expect(r.url.startsWith('https://')).toBe(true);
        }
      },
      buildHegelSettings({ testCases: 20 })
    );

    await hegel.testAsync(
      async (tc) => {
        const query = tc.draw(genealogyQueryGen(), 'query');
        const api = tc.draw(gs.sampledFrom(['contentdm', 'dmwebservices'] as const), 'api');
        const faults = tc.draw(netemFaultScheduleGen({ minSize: 0, maxSize: 3 }), 'faults');

        if (query.trim().length > 0) {
          const url = buildOhioMemoryApiUrl({ query, collection: 'all', limit: 10, page: 1, api });
          expect(new URL(url).hostname).toBe('ohiomemory.org');
        }

        const env = createNetemContext({
          faults,
          baseFetch: async () =>
            new Response(
              JSON.stringify(api === 'dmwebservices' ? SAMPLE_DMWEB_JSON : SAMPLE_CONTENTDM_JSON),
              {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }
            ),
          maxCalls: 10,
          env: { KINLOOM_API_KEY: 'kl_oh_secret_token_987' },
        });
        const outcome = await runOhArchivesCommand(
          ['memory', '--query', query || 'Mercer', '--api', api, '--json'],
          env.ctx
        );
        expect([0, 1, 2]).toContain(outcome.exitCode);
        const out = `${env.stdout.join('\n')}\n${env.stderr.join('\n')}`;
        expect(out).not.toContain('kl_oh_secret_token_987');
      },
      buildHegelSettings({ testCases: 12 })
    );
  });
});
