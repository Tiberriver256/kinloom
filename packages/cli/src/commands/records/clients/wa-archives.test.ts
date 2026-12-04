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
  assertNotWaAntiBotChallenge,
  buildWaDetailedSearchBody,
  buildWaResultsTableUrl,
  parseWaResultsHtml,
  resolveWaCountyCode,
  runWaArchivesCommand,
  validateWaYear,
  WA_COLLECTION_KEYS,
  WA_DIGITAL_ARCHIVES_BASE,
  WA_SEARCH_PAGE_URL,
} from './wa-archives.js';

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

const SAMPLE_WA_DEATHS_HTML = `<!doctype html>
<html><body>
<script>
  grecaptcha.execute('6Lc_synthetic_test_key', { action: 'detailSearchGridLink' });
</script>
<table id="searchResultTable" class="searchGrid">
<thead>
  <tr>
    <th>LastName</th>
    <th>FirstName</th>
    <th>MiddleName</th>
    <th>DeathYear</th>
    <th>DeathLocation</th>
    <th>County</th>
    <th>Image Exists</th>
  </tr>
  <tr class="sort">
    <th><input type="button" /></th>
    <th><input type="button" /></th>
    <th><input type="button" /></th>
    <th><input type="button" /></th>
    <th><input type="button" /></th>
    <th><input type="button" /></th>
    <th><input type="button" /></th>
  </tr>
</thead>
<tbody>
  <tr class="even">
    <td><a href="/Record/View/SYNTHETICREC0001">Mercer</a></td>
    <td><a href="/Record/View/SYNTHETICREC0001">Alden</a></td>
    <td><a href="/Record/View/SYNTHETICREC0001">J.</a></td>
    <td><a href="/Record/View/SYNTHETICREC0001">1914</a></td>
    <td><a href="/Record/View/SYNTHETICREC0001">Seattle</a></td>
    <td><a href="/Record/View/SYNTHETICREC0001">King</a></td>
    <td class="searchGridImage"><a href="/Record/View/SYNTHETICREC0001"><img src="/img.gif" alt="Image Available"/></a></td>
  </tr>
  <tr class="odd">
    <td><a href="/Record/View/SYNTHETICREC0002">Vance</a></td>
    <td><a href="/Record/View/SYNTHETICREC0002">Clara</a></td>
    <td>&nbsp;</td>
    <td><a href="/Record/View/SYNTHETICREC0002">1918-04-03</a></td>
    <td><a href="/Record/View/SYNTHETICREC0002">Tacoma</a></td>
    <td><a href="/Record/View/SYNTHETICREC0002">Pierce</a></td>
    <td class="searchGridImage">&nbsp;</td>
  </tr>
  <tr></tr>
  <tr><td></td><td></td></tr>
</tbody>
<tfoot>
  <tr><td colspan="7"><span id="pageSummary">Page 1 of 2, Records 1-2 of 42</span></td></tr>
</tfoot>
</table>
</body></html>`;

const SAMPLE_WA_MARRIAGES_HTML = `<table class="searchGrid">
<thead>
  <tr>
    <th>GroomLastName</th>
    <th>GroomFirstName</th>
    <th>GroomMiddleName</th>
    <th>MarriageDate</th>
    <th>County</th>
    <th>Image Exists</th>
  </tr>
</thead>
<tbody>
  <tr>
    <td><a href="http://[::1">Lindholm</a></td>
    <td>Nils</td>
    <td>E.</td>
    <td>1907-06-15</td>
    <td>Spokane</td>
    <td>Yes</td>
  </tr>
  <tr>
    <td></td>
    <td></td>
    <td></td>
    <td>1910</td>
    <td>Statewide</td>
    <td>No</td>
  </tr>
</tbody>
</table>`;

describe('wa-archives helpers', () => {
  it('resolves WA county names and 2-letter codes and rejects unknown counties', () => {
    expect(resolveWaCountyCode(undefined)).toBeUndefined();
    expect(resolveWaCountyCode('   ')).toBeUndefined();
    expect(resolveWaCountyCode('King')).toBe('KI');
    expect(resolveWaCountyCode('King County')).toBe('KI');
    expect(resolveWaCountyCode('grays harbor county')).toBe('GH');
    expect(resolveWaCountyCode('sp')).toBe('SP');
    expect(resolveWaCountyCode('Statewide')).toBe('SW');
    expect(() => resolveWaCountyCode('Atlantis')).toThrow(/Unknown Washington county/);
  });

  it('validates WA year bounds cleanly', () => {
    expect(validateWaYear(undefined, '--start-year')).toBeUndefined();
    expect(validateWaYear('  ', '--start-year')).toBeUndefined();
    expect(validateWaYear('1895', '--start-year')).toBe('1895');
    expect(() => validateWaYear('95', '--start-year')).toThrow(/expected 4-digit YYYY/);
    expect(() => validateWaYear('1600', '--start-year')).toThrow(/between 1700 and 2100/);
    expect(() => validateWaYear('2200', '--end-year')).toThrow(/between 1700 and 2100/);
  });

  it('builds form bodies for regular collections and marriages plus results table URLs', () => {
    const deathBody = new URLSearchParams(
      buildWaDetailedSearchBody({
        collection: 'deaths',
        surname: 'Mercer',
        given: 'Alden',
        countyCode: 'KI',
        startYear: '1900',
        endYear: '1920',
      })
    );
    expect(deathBody.get('RecordSeriesID')).toBe('4');
    expect(deathBody.get('LastName')).toBe('Mercer');
    expect(deathBody.get('FirstName')).toBe('Alden');
    expect(deathBody.get('CountyID')).toBe('KI');
    expect(deathBody.get('StartYear')).toBe('1900');
    expect(deathBody.get('EndYear')).toBe('1920');

    const marriageBody = new URLSearchParams(
      buildWaDetailedSearchBody({
        collection: 'marriages',
        surname: 'Vance',
        given: 'Clara',
      })
    );
    expect(marriageBody.get('RecordSeriesID')).toBe('1');
    expect(marriageBody.get('GroomLastName')).toBe('Vance');
    expect(marriageBody.get('GroomFirstName')).toBe('Clara');

    expect(buildWaResultsTableUrl('7', 20, 1)).toContain(
      'id=7&sortColumn=null&direction=null&pageSize=50&page=0'
    );
    expect(buildWaResultsTableUrl('7', 80, 2)).toContain('pageSize=100&page=1');
    expect(buildWaResultsTableUrl('7', 150, 3)).toContain('pageSize=200&page=2');
  });

  it('parses WA results HTML, handles no-records and edge rows, and honors limit', () => {
    const parsed = parseWaResultsHtml(SAMPLE_WA_DEATHS_HTML, 10);
    expect(parsed.total).toBe(42);
    expect(parsed.page).toBe(1);
    expect(parsed.total_pages).toBe(2);
    expect(parsed.results).toEqual([
      {
        record_id: 'SYNTHETICREC0001',
        surname: 'Mercer',
        given: 'Alden',
        middle: 'J.',
        year: '1914',
        county: 'King',
        location: 'Seattle',
        has_image: true,
        url: `${WA_DIGITAL_ARCHIVES_BASE}/Record/View/SYNTHETICREC0001`,
        fields: {
          LastName: 'Mercer',
          FirstName: 'Alden',
          MiddleName: 'J.',
          DeathYear: '1914',
          DeathLocation: 'Seattle',
          County: 'King',
        },
      },
      {
        record_id: 'SYNTHETICREC0002',
        surname: 'Vance',
        given: 'Clara',
        middle: null,
        year: '1918',
        county: 'Pierce',
        location: 'Tacoma',
        has_image: false,
        url: `${WA_DIGITAL_ARCHIVES_BASE}/Record/View/SYNTHETICREC0002`,
        fields: {
          LastName: 'Vance',
          FirstName: 'Clara',
          DeathYear: '1918-04-03',
          DeathLocation: 'Tacoma',
          County: 'Pierce',
        },
      },
    ]);

    expect(parseWaResultsHtml(SAMPLE_WA_DEATHS_HTML, 1).results).toHaveLength(1);

    const marriages = parseWaResultsHtml(SAMPLE_WA_MARRIAGES_HTML, 10);
    expect(marriages.total).toBe(2);
    expect(marriages.results[0]!.surname).toBe('Lindholm');
    expect(marriages.results[0]!.given).toBe('Nils');
    expect(marriages.results[0]!.middle).toBe('E.');
    expect(marriages.results[0]!.year).toBe('1907');
    expect(marriages.results[0]!.has_image).toBe(true);
    expect(marriages.results[0]!.url).toBe(WA_SEARCH_PAGE_URL);
    expect(marriages.results[1]!.surname).toBeNull();
    expect(marriages.results[1]!.has_image).toBe(false);

    expect(parseWaResultsHtml('<div>No records found matching your query</div>', 10)).toEqual({
      total: 0,
      page: 1,
      total_pages: 0,
      results: [],
    });
    expect(parseWaResultsHtml('<html><body><p>Empty shell</p></body></html>', 10)).toEqual({
      total: null,
      page: null,
      total_pages: null,
      results: [],
    });
  });

  it('distinguishes benign WA ResultsTable grecaptcha hook from real anti-bot blocks', () => {
    expect(() =>
      assertNotWaAntiBotChallenge({
        status: 200,
        url: WA_SEARCH_PAGE_URL,
        headers: new Headers(),
        bytes: Buffer.from(SAMPLE_WA_DEATHS_HTML, 'utf8'),
      })
    ).not.toThrow();

    expect(() =>
      assertNotWaAntiBotChallenge({
        status: 403,
        url: WA_SEARCH_PAGE_URL,
        headers: new Headers({ 'cf-mitigated': 'challenge' }),
        bytes: Buffer.from('<html><title>Just a moment...</title></html>', 'utf8'),
      })
    ).toThrow(/anti-bot challenge/);

    expect(() =>
      assertNotWaAntiBotChallenge({
        status: 200,
        url: WA_SEARCH_PAGE_URL,
        headers: new Headers(),
        bytes: Buffer.from(
          '<html><body>Please verify you are not a robot <div class="g-recaptcha"></div></body></html>',
          'utf8'
        ),
      })
    ).toThrow(/anti-bot challenge/);
  });
});

describe('kinloom wa-archives CLI subcommands', () => {
  it('handles root help, subcommand help, unknown subcommands, and validation errors', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('', { status: 200 }));
    expect((await runWaArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom wa-archives');

    stdout.length = 0;
    expect((await runWaArchivesCommand(['--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Washington State Digital Archives');

    stdout.length = 0;
    expect((await runWaArchivesCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('--collection');

    expect((await runWaArchivesCommand(['bogus'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'bogus'");

    expect((await runWaArchivesCommand(['search'], ctx)).exitCode).toBe(2);
    expect(
      (
        await runWaArchivesCommand(
          ['search', '--surname', 'Mercer', '--start-year', '1920', '--end-year', '1900'],
          ctx
        )
      ).exitCode
    ).toBe(2);
    expect(
      (await runWaArchivesCommand(['search', '--surname', 'Mercer', '--collection', 'invalid'], ctx)).exitCode
    ).toBe(2);
    expect(
      (await runWaArchivesCommand(['search', '--surname', 'Mercer', '--county', 'Nope'], ctx)).exitCode
    ).toBe(2);
  });

  it('executes 2-step session search in text and JSON modes and handles direct HTML responses', async () => {
    let callCount = 0;
    const seenCookies: (string | null)[] = [];
    const { ctx, stdout } = makeCaptureCtx(async (input, init) => {
      callCount += 1;
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenCookies.push(headers.get('cookie'));
      if (url.includes('/Search/DetailedSearch')) {
        return new Response(JSON.stringify({ Result: true, Status: 'success', Redirect: 1 }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'set-cookie': 'ASP.NET_SessionId=synthetic_wa_sess; path=/; HttpOnly',
          },
        });
      }
      return new Response(SAMPLE_WA_DEATHS_HTML, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    });

    const textRes = await runWaArchivesCommand(
      [
        'search',
        '--surname',
        'Mercer',
        '--given',
        'Alden',
        '--county',
        'King',
        '--start-year',
        '1900',
        '--end-year',
        '1920',
      ],
      ctx
    );
    expect(textRes.exitCode).toBe(0);
    expect(callCount).toBe(2);
    expect(seenCookies[1]).toContain('ASP.NET_SessionId=synthetic_wa_sess');
    expect(stdout.join('\n')).toContain('Alden J. Mercer | 1914 | King | Seattle | [image]');

    stdout.length = 0;
    const jsonRes = await runWaArchivesCommand(
      ['find', 'Mercer', '--collection', 'births', '--limit', '1', '--json'],
      ctx
    );
    expect(jsonRes.exitCode).toBe(0);
    const parsed = JSON.parse(stdout.join('\n')) as {
      collection: string;
      collection_id: string;
      total: number;
      count: number;
      results: { record_id: string }[];
    };
    expect(parsed.collection).toBe('births');
    expect(parsed.collection_id).toBe('5');
    expect(parsed.total).toBe(42);
    expect(parsed.count).toBe(1);
    expect(parsed.results[0]!.record_id).toBe('SYNTHETICREC0001');

    // Direct HTML table response on Step 1
    const directCtx = makeCaptureCtx(
      async () =>
        new Response(SAMPLE_WA_MARRIAGES_HTML, { status: 200, headers: { 'content-type': 'text/html' } })
    );
    const directRes = await runWaArchivesCommand(
      ['search', '--surname', 'Lindholm', '--collection', 'marriages'],
      directCtx.ctx
    );
    expect(directRes.exitCode).toBe(0);
    expect(directCtx.stdout.join('\n')).toContain('Nils E. Lindholm');
    expect(directCtx.stdout.join('\n')).toContain('1910');
  });

  it('handles HTTP errors, malformed JSON, missing Redirect, step-2 errors, and anti-bot challenges cleanly', async () => {
    const httpErr = makeCaptureCtx(async () => new Response('down', { status: 500 }));
    expect((await runWaArchivesCommand(['search', '--surname', 'Mercer'], httpErr.ctx)).exitCode).toBe(1);
    expect(httpErr.stderr.join('\n')).toContain('HTTP 500');

    const badJson = makeCaptureCtx(async () => new Response('{"Result": true', { status: 200 }));
    expect((await runWaArchivesCommand(['search', '--surname', 'Mercer'], badJson.ctx)).exitCode).toBe(1);
    expect(badJson.stderr.join('\n')).toContain('invalid JSON');

    const noRedirect = makeCaptureCtx(
      async () => new Response(JSON.stringify({ Result: false, Message: 'Search timeout' }), { status: 200 })
    );
    expect((await runWaArchivesCommand(['search', '--surname', 'Mercer'], noRedirect.ctx)).exitCode).toBe(1);
    expect(noRedirect.stderr.join('\n')).toContain('Search timeout');

    const noMsgRedirect = makeCaptureCtx(
      async () => new Response(JSON.stringify({ Result: false }), { status: 200 })
    );
    expect((await runWaArchivesCommand(['search', '--surname', 'Mercer'], noMsgRedirect.ctx)).exitCode).toBe(
      1
    );
    expect(noMsgRedirect.stderr.join('\n')).toContain('no search session ID');

    const unexpectedHtml = makeCaptureCtx(
      async () => new Response('<html><body>Maintenance</body></html>', { status: 200 })
    );
    expect((await runWaArchivesCommand(['search', '--surname', 'Mercer'], unexpectedHtml.ctx)).exitCode).toBe(
      1
    );
    expect(unexpectedHtml.stderr.join('\n')).toContain('unexpected response');

    const step2Err = makeCaptureCtx(async (input) => {
      if (String(input).includes('/DetailedSearch')) {
        return new Response(JSON.stringify({ Result: true, Redirect: 9 }), { status: 200 });
      }
      return new Response('boom', { status: 502 });
    });
    expect((await runWaArchivesCommand(['search', '--surname', 'Mercer'], step2Err.ctx)).exitCode).toBe(1);
    expect(step2Err.stderr.join('\n')).toContain('HTTP 502');

    const step2Cf = makeCaptureCtx(async (input) => {
      if (String(input).includes('/DetailedSearch')) {
        return new Response(JSON.stringify({ Result: true, Redirect: 9 }), { status: 200 });
      }
      return new Response('<html><title>Just a moment...</title></html>', {
        status: 403,
        headers: { 'cf-mitigated': 'challenge' },
      });
    });
    expect((await runWaArchivesCommand(['search', '--surname', 'Mercer'], step2Cf.ctx)).exitCode).toBe(1);
    expect(step2Cf.stderr.join('\n')).toContain('anti-bot challenge');
  });

  it('satisfies Hegel + NetEm suite and WA-specific parser, form, and secret invariants', async () => {
    const report = await runClientHegelNetemSuite({
      name: 'wa-archives:search',
      handler: runWaArchivesCommand,
      buildArgs: (query, years) => [
        'search',
        '--surname',
        query,
        '--start-year',
        String(years.from),
        '--end-year',
        String(years.to),
        '--json',
      ],
      probeArgs: ['search', '--surname', 'Alden Mercer', '--collection', 'deaths', '--json'],
      baseFetch: async (input) => {
        if (String(input).includes('/DetailedSearch')) {
          return new Response(JSON.stringify({ Result: true, Status: 'success', Redirect: 1 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(SAMPLE_WA_DEATHS_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(report.totalityCases).toBe(12);
    expect(report.antiBotCases).toBe(10);

    // Client-specific Hegel properties: HTML parser totality + form body encoding + NetEm fault resilience
    await hegel.testAsync(
      async (tc) => {
        const html = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 50 }), 'limit');
        const parsed = parseWaResultsHtml(html, limit);
        expect(parsed.results.length).toBeLessThanOrEqual(limit);
        for (const r of parsed.results) {
          expect(r.url.startsWith('https://')).toBe(true);
        }
      },
      buildHegelSettings({ testCases: 20 })
    );

    await hegel.testAsync(
      async (tc) => {
        const surname = tc.draw(genealogyQueryGen(), 'surname');
        const collection = tc.draw(gs.sampledFrom([...WA_COLLECTION_KEYS]), 'collection');
        const faults = tc.draw(netemFaultScheduleGen({ minSize: 0, maxSize: 3 }), 'faults');
        const body = buildWaDetailedSearchBody({ collection, surname });
        const decoded = new URLSearchParams(body);
        expect(decoded.get('SearchType')).toBe('DetailedSearch');
        expect(decoded.get('RecordSeriesID')).toBeTruthy();

        const env = createNetemContext({
          faults,
          baseFetch: async (input) => {
            if (String(input).includes('/DetailedSearch')) {
              return new Response(JSON.stringify({ Result: true, Redirect: 1 }), { status: 200 });
            }
            return new Response(SAMPLE_WA_DEATHS_HTML, { status: 200 });
          },
          maxCalls: 12,
          env: { KINLOOM_API_KEY: 'kl_wa_secret_token_xyz' },
        });
        const outcome = await runWaArchivesCommand(
          ['search', '--surname', surname || 'Mercer', '--collection', collection, '--json'],
          env.ctx
        );
        expect([0, 1, 2]).toContain(outcome.exitCode);
        const out = `${env.stdout.join('\n')}\n${env.stderr.join('\n')}`;
        expect(out).not.toContain('kl_wa_secret_token_xyz');
      },
      buildHegelSettings({ testCases: 12 })
    );
  });
});
