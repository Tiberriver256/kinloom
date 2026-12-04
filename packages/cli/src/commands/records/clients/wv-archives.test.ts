import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  genealogyQueryGen,
  historicalYearRangeGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import {
  buildWvVrrUrls,
  parseWvVrrResultsHtml,
  runWvArchivesCommand,
  WV_VRR_BASE,
  type WvRecordType,
} from './wv-archives.js';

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

const SAMPLE_BIRTHS_HTML = `<!DOCTYPE html>
<html><body>
  <p>Found 42 records matching your query.</p>
  <table id="VABirthsDataGrid">
    <tr><td>Result #</td><td>Name</td><td>Birth Date</td><td>County</td><td>Image Size</td></tr>
    <tr>
      <td><span id="VABirthsDataGrid_ctl03_IndexLbl">1</span></td>
      <td><a href="va_bcdetail.aspx?Id=2534242">Alden Mercer</a></td>
      <td>17 Jun 1874</td>
      <td>Berkeley</td>
      <td><a href="va_view.aspx?Id=2534242&amp;Type=Birth">1152 Kb</a></td>
    </tr>
    <tr>
      <td><span>2</span></td>
      <td><a href="va_bcdetail.aspx?Id=2534299">Clara Mercer</a></td>
      <td>1882</td>
      <td>Kanawha</td>
      <td>No image</td>
    </tr>
    <tr><td>short</td></tr>
  </table>
</body></html>`;

const SAMPLE_DEATHS_HTML = `<!DOCTYPE html>
<html><body>
  <p>2 records found</p>
  <table id="VADeathsDataGrid">
    <tr><td>Result #</td><td>Name</td><td>Date</td><td>County</td><td>Image Size</td></tr>
    <tr>
      <td><span>1</span></td>
      <td><a href="va_dcdetail.aspx?Id=3785336">Hendrik Bakker</a></td>
      <td>1 Oct 1893</td>
      <td>Marshall</td>
      <td><a href="va_view.aspx?Id=3785336&amp;Type=Death">981 Kb</a></td>
    </tr>
    <tr>
      <td><span>x</span></td>
      <td><a href="javascript:void(0)">   </a></td>
      <td></td>
      <td></td>
      <td><a href="va_view.aspx?Id=3785999&amp;Type=Death">512 Kb</a></td>
    </tr>
  </table>
</body></html>`;

const SAMPLE_MARRIAGES_HTML = `<!DOCTYPE html>
<html><body>
  <table id="VAMarriageDataGrid">
    <tr><td>Result #</td><td>Groom</td><td>Bride</td><td>Date</td><td>County</td><td>Image Size</td></tr>
    <tr>
      <td><span>1</span></td>
      <td><a href="va_mcdetail.aspx?Id=12499943">Nils Lindholm</a></td>
      <td><a href="va_mcdetail.aspx?Id=12499943">Clara Vance</a></td>
      <td>20 Apr 1889</td>
      <td>Berkeley</td>
      <td><a href="va_view.aspx?Id=12499943&amp;Type=Marriage">840 Kb</a></td>
    </tr>
    <tr>
      <td><span>bad</span></td>
      <td></td>
      <td><a href="va_mcdetail.aspx?Id=12499999">Jane Doe</a></td>
      <td></td>
      <td></td>
      <td></td>
    </tr>
    <tr>
      <td><span>3</span></td>
      <td></td>
      <td></td>
      <td>1895</td>
      <td>Ohio</td>
      <td></td>
    </tr>
    <tr><td>too-short</td></tr>
  </table>
</body></html>`;

describe('wv-archives URL builders and HTML parsers', () => {
  it('builds WV VRR search and result URLs with exact NumRec sizing and validation', () => {
    const birth = buildWvVrrUrls({
      recordType: 'births',
      surname: 'Mercer',
      given: 'Alden',
      county: 'Berkeley',
      year: '1874',
      plusMinus: 2,
      similar: true,
      limit: 25,
    });
    expect(birth.searchFormUrl).toBe(`${WV_VRR_BASE}/va_bcsearch.aspx`);
    expect(birth.resultsUrl).toContain(`${WV_VRR_BASE}/va_bcresults.aspx?`);
    expect(birth.resultsUrl).toContain('LastName=Mercer');
    expect(birth.resultsUrl).toContain('FirstName=Alden');
    expect(birth.resultsUrl).toContain('Gender=NA');
    expect(birth.resultsUrl).toContain('County=Berkeley');
    expect(birth.resultsUrl).toContain('Year=1874');
    expect(birth.resultsUrl).toContain('PlusMinus=2');
    expect(birth.resultsUrl).toContain('Search=Similar');
    expect(birth.resultsUrl).toContain('NumRec=25');

    const death = buildWvVrrUrls({ recordType: 'deaths', surname: 'Bakker', year: '   ', limit: 40 });
    expect(death.searchFormUrl).toBe(`${WV_VRR_BASE}/va_dcsearch.aspx`);
    expect(death.resultsUrl).toContain('NumRec=50');
    expect(death.resultsUrl).not.toContain('Gender=');

    const marriage = buildWvVrrUrls({
      recordType: 'marriages',
      surname: 'Lindholm',
      given: 'Nils',
      brideSurname: 'Vance',
      brideGiven: 'Clara',
      limit: 80,
    });
    expect(marriage.searchFormUrl).toBe(`${WV_VRR_BASE}/va_mcsearch.aspx`);
    expect(marriage.resultsUrl).toContain('GroomsLastName=Lindholm');
    expect(marriage.resultsUrl).toContain('BridesLastName=Vance');
    expect(marriage.resultsUrl).toContain('BridesFirstName=Clara');
    expect(marriage.resultsUrl).toContain('NumRec=100');

    expect(() => buildWvVrrUrls({ recordType: 'births', limit: 10 })).toThrow(/At least one search filter/);
    expect(() => buildWvVrrUrls({ recordType: 'deaths', surname: 'Mercer', year: '189', limit: 10 })).toThrow(
      /Invalid --year/
    );
  });

  it('parses birth, death, marriage tables, fallback DataGrid, and empty HTML', () => {
    const births = parseWvVrrResultsHtml(SAMPLE_BIRTHS_HTML, 'births', 10);
    expect(births.total).toBe(42);
    expect(births.results).toEqual([
      {
        record_type: 'births',
        id: '2534242',
        result_number: 1,
        name: 'Alden Mercer',
        groom: null,
        bride: null,
        date: '17 Jun 1874',
        county: 'Berkeley',
        detail_url: `${WV_VRR_BASE}/va_bcdetail.aspx?Id=2534242`,
        image_url: `${WV_VRR_BASE}/va_view.aspx?Id=2534242&Type=Birth`,
        image_size: '1152 Kb',
      },
      {
        record_type: 'births',
        id: '2534299',
        result_number: 2,
        name: 'Clara Mercer',
        groom: null,
        bride: null,
        date: '1882',
        county: 'Kanawha',
        detail_url: `${WV_VRR_BASE}/va_bcdetail.aspx?Id=2534299`,
        image_url: null,
        image_size: 'No image',
      },
    ]);

    expect(parseWvVrrResultsHtml(SAMPLE_BIRTHS_HTML, 'births', 1).results).toHaveLength(1);

    const deaths = parseWvVrrResultsHtml(SAMPLE_DEATHS_HTML, 'deaths', 10);
    expect(deaths.total).toBe(2);
    expect(deaths.results[0]).toMatchObject({
      id: '3785336',
      name: 'Hendrik Bakker',
      county: 'Marshall',
      image_url: `${WV_VRR_BASE}/va_view.aspx?Id=3785336&Type=Death`,
    });
    expect(deaths.results[1]).toMatchObject({
      id: '3785999',
      result_number: null,
      name: '(unnamed)',
      detail_url: null,
      date: null,
      county: null,
    });

    const marriages = parseWvVrrResultsHtml(SAMPLE_MARRIAGES_HTML, 'marriages', 10);
    expect(marriages.total).toBeNull();
    expect(marriages.results).toHaveLength(3);
    expect(marriages.results[0]).toMatchObject({
      id: '12499943',
      name: 'Nils Lindholm & Clara Vance',
      groom: 'Nils Lindholm',
      bride: 'Clara Vance',
      image_url: `${WV_VRR_BASE}/va_view.aspx?Id=12499943&Type=Marriage`,
    });
    expect(marriages.results[1]).toMatchObject({
      id: '12499999',
      name: 'Jane Doe',
      groom: null,
      bride: 'Jane Doe',
    });
    expect(marriages.results[2]).toMatchObject({
      id: null,
      name: '(unnamed)',
    });

    // Fallback generic DataGrid id and empty page
    const fallbackGrid = parseWvVrrResultsHtml(
      '<table id="CustomDataGrid"><tr><td>#</td><td>Name</td><td>Date</td><td>County</td><td>Img</td></tr>' +
        '<tr><td>1</td><td><a href="http://[bad">Matti Virtanen</a></td><td>1900</td><td>Wood</td><td></td></tr></table>',
      'births',
      5
    );
    expect(fallbackGrid.results[0]).toMatchObject({ name: 'Matti Virtanen', detail_url: null, id: null });

    expect(parseWvVrrResultsHtml('<html><body>No records</body></html>', 'deaths', 5)).toEqual({
      total: null,
      results: [],
    });
  });
});

describe('kinloom wv-archives CLI subcommands', () => {
  it('handles root help, subcommand help, unknown subcommand, and missing filters', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('', { status: 200 }));
    expect((await runWvArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom wv-archives');

    expect((await runWvArchivesCommand(['births', '--help'], ctx)).exitCode).toBe(0);
    expect((await runWvArchivesCommand(['deaths', '--help'], ctx)).exitCode).toBe(0);
    expect((await runWvArchivesCommand(['marriages', '--help'], ctx)).exitCode).toBe(0);

    expect((await runWvArchivesCommand(['births'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain('At least one search filter is required');

    stderr.length = 0;
    expect((await runWvArchivesCommand(['invalid'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'invalid'");
  });

  it('executes births, deaths, and marriages searches in text and JSON modes and handles errors', async () => {
    const requestedUrls: string[] = [];
    const { ctx, stdout } = makeCaptureCtx(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('va_bcresults.aspx')) {
        return new Response(SAMPLE_BIRTHS_HTML, { status: 200 });
      }
      if (url.includes('va_dcresults.aspx')) {
        return new Response(SAMPLE_DEATHS_HTML, { status: 200 });
      }
      return new Response(SAMPLE_MARRIAGES_HTML, { status: 200 });
    });

    expect((await runWvArchivesCommand(['birth', 'Mercer', '--county', 'Berkeley'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('WV Birth Records: 42 total (2 shown)');
    expect(stdout.join('\n')).toContain('Alden Mercer | 17 Jun 1874 | Berkeley | 1152 Kb');
    expect(stdout.join('\n')).toContain(
      'Scan:   https://archive.wvculture.org/vrr/va_view.aspx?Id=2534242&Type=Birth'
    );

    stdout.length = 0;
    expect(
      (await runWvArchivesCommand(['dc', '--surname', 'Bakker', '--year', '1893', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      record_type: 'deaths',
      total: 2,
      count: 2,
    });

    stdout.length = 0;
    expect(
      (
        await runWvArchivesCommand(
          ['mc', '--surname', 'Lindholm', '--bride-surname', 'Vance', '--limit', '2'],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('WV Marriage Records: 2 shown');
    expect(stdout.join('\n')).toContain('Nils Lindholm & Clara Vance');
    expect(requestedUrls).toHaveLength(3);

    // HTTP 404 error
    const errCtx = makeCaptureCtx(async () => new Response('not found', { status: 404 }));
    expect((await runWvArchivesCommand(['births', '--surname', 'Mercer'], errCtx.ctx)).exitCode).toBe(1);
    expect(errCtx.stderr.join('\n')).toContain('HTTP 404');

    // Cloudflare 403 challenge rejected cleanly
    const cfCtx = makeCaptureCtx(
      async () =>
        new Response('<html><head><title>Just a moment...</title></head></html>', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        })
    );
    expect((await runWvArchivesCommand(['births', '--surname', 'Mercer'], cfCtx.ctx)).exitCode).toBe(1);
    expect(cfCtx.stderr.join('\n')).toContain('anti-bot challenge');
  });

  it('satisfies Hegel + NetEm property suite across births, deaths, and marriages', async () => {
    const birthReport = await runClientHegelNetemSuite({
      name: 'wv-archives-births',
      handler: runWvArchivesCommand,
      buildArgs: (query, years) => ['births', '--surname', query, '--year', String(years.from), '--json'],
      probeArgs: ['births', '--surname', 'Mercer', '--json'],
      baseFetch: async () => new Response(SAMPLE_BIRTHS_HTML, { status: 200 }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(birthReport.totalityCases).toBe(12);

    const marriageReport = await runClientHegelNetemSuite({
      name: 'wv-archives-marriages',
      handler: runWvArchivesCommand,
      buildArgs: (query) => ['marriages', '--surname', query, '--json'],
      probeArgs: ['marriages', '--surname', 'Lindholm', '--json'],
      baseFetch: async () => new Response(SAMPLE_MARRIAGES_HTML, { status: 200 }),
      testCases: 8,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(marriageReport.totalityCases).toBe(8);
  });

  it('maintains WV URL builder and HTML parser invariants under arbitrary Hegel inputs', async () => {
    await hegel.testAsync(
      async (tc) => {
        const recordType = tc.draw(
          gs.sampledFrom<WvRecordType>(['births', 'deaths', 'marriages']),
          'recordType'
        );
        const query = tc.draw(genealogyQueryGen(), 'query');
        const years = tc.draw(historicalYearRangeGen(), 'years');
        const html = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 25 }), 'limit');

        try {
          const urls = buildWvVrrUrls({
            recordType,
            surname: query,
            year: String(years.from),
            limit,
          });
          const parsedUrl = new URL(urls.resultsUrl);
          expect(parsedUrl.origin).toBe('https://archive.wvculture.org');
          expect(parsedUrl.pathname).toMatch(/^\/vrr\/va_(bc|dc|mc)results\.aspx$/);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }

        const parsed = parseWvVrrResultsHtml(html, recordType, limit);
        expect(parsed.results.length).toBeLessThanOrEqual(limit);
        for (const row of parsed.results) {
          expect(row.record_type).toBe(recordType);
          if (row.image_url) {
            expect(row.image_url).toMatch(/^https?:\/\//);
          }
        }
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
