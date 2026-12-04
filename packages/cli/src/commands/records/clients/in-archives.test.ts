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
  buildIaraSearchUrl,
  buildIaraSolrQuery,
  IN_COLLECTION_KEYS,
  IN_IARA_BASE,
  IN_IARA_SEARCH_URL,
  normalizeIndianaCounty,
  parseIaraSearchHtml,
  parseIaraSolrJson,
  runInArchivesCommand,
  sanitizeSolrPhrase,
} from './in-archives.js';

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

const SAMPLE_IARA_SOLR_JSON = {
  response: {
    numFound: 12,
    start: 0,
    docs: [
      {
        id: 'Container-2986',
        recordType: 'Container',
        containerRid: '2986',
        containerDesc_display: 'MERCER TO MOONEY',
        containerSeriesTitle: 'INDIANA GOLD STAR RECORDS',
        containerEntityOfficialName: 'Historical Bureau, Indiana',
        containerGeolocation: 'Marion County',
        containerDateRange: '1917 to 1919',
        containerBarcode: 'B100308714Z',
        containerType: '.4 c.f. MS Box',
      },
      {
        id: 'Series-22157',
        recordType: 'Series',
        seriesRid: 22157,
        seriesTitle: 'Probate/ Estate Case Files',
        seriesEntityOfficialName: 'Wayne County. Clerk.',
        seriesGeolocation: ['Wayne County', 'Wayne County'],
        seriesDateFrom: '1790-01-01T00:00:00Z',
        seriesDateThru: '2007-01-01T00:00:00Z',
      },
      {
        id: 'Entity-4104',
        recordType: 'Entity',
        entityNo: 4104,
        entityOfficialName: "Auditor of State's Office. Land Office. Brookville Land Office.",
        entityDateCreated: '1816-01-01T00:00:00Z',
      },
      {
        id: 'Misc-1',
        recordType: 'Other',
      },
      'skip-me',
    ],
  },
};

const SAMPLE_IARA_HTML = `<!doctype html>
<html><body>
<div>3 results found</div>
<ul class="results">
  <li class="result-document">
    <div>
      <a class="result-title value" href="//researchindiana.iara.in.gov/solrDetailPages/container/INA/Container_detail.html?fq=containerRid:2986">MERCER TO MOONEY</a>
      <span class="document-dates value">1917, - 1919,</span>
    </div>
    <div class="containerBarcode"><span class="value">B100308714Z</span></div>
    <div class="containerType"><span class="value">.4 c.f. MS Box</span></div>
    <div class="containerGeolocation"><span class="value">Marion County</span></div>
    <div><a href="/solrDetailPages/series/INA/Series_detail.html?fq=seriesRid:818">INDIANA GOLD STAR RECORDS</a></div>
    <div><a href="/solrDetailPages/entity/INA/Entity_detail.html?fq=entityNo:122">Historical Bureau, Indiana</a></div>
  </li>
  <li class="result-document">
    <div><a class="result-title" href="/solrDetailPages/series/INA/Series_detail.html?fq=seriesRid:22157">Probate Case Files</a></div>
  </li>
  <li class="result-document">
    <div><a class="result-title" href="/solrDetailPages/entity/INA/Entity_detail.html?fq=entityNo:4104">Brookville Land Office</a></div>
  </li>
  <li class="result-document">
    <div><a class="result-title" href="http://[::1">Broken Href Entry</a></div>
  </li>
  <li class="result-document"><span>Empty entry</span></li>
</ul>
</body></html>`;

describe('in-archives helpers', () => {
  it('sanitizes Solr phrases, normalizes counties, and constructs safe IARA URLs', () => {
    expect(sanitizeSolrPhrase('Mercer: (1850) + "test" / foo*')).toBe('Mercer 1850 test foo');
    expect(normalizeIndianaCounty(undefined)).toBeUndefined();
    expect(normalizeIndianaCounty('   ')).toBeUndefined();
    expect(normalizeIndianaCounty('Wayne')).toBe('Wayne County');
    expect(normalizeIndianaCounty('Marion County')).toBe('Marion County');

    expect(
      buildIaraSolrQuery({ surname: 'Mercer', given: 'Alden', county: 'Wayne', collection: 'probate' })
    ).toBe('"Mercer" AND "Alden" AND "Wayne County" AND (probate OR estate OR will)');
    expect(() => buildIaraSolrQuery({ collection: 'all' })).toThrow(/Missing search criteria/);

    const jsonUrl = buildIaraSearchUrl({
      surname: 'Mercer',
      county: 'Marion',
      collection: 'military',
      recordType: 'container',
      limit: 15,
      start: 20,
      formatJson: true,
    });
    const parsedUrl = new URL(jsonUrl);
    expect(parsedUrl.origin + parsedUrl.pathname).toBe(IN_IARA_SEARCH_URL);
    expect(parsedUrl.searchParams.get('rows')).toBe('15');
    expect(parsedUrl.searchParams.get('start')).toBe('20');
    expect(parsedUrl.searchParams.get('fq')).toBe('recordType:Container');
    expect(parsedUrl.searchParams.get('wt')).toBe('json');

    const htmlUrl = buildIaraSearchUrl({
      collection: 'land',
      recordType: 'all',
      limit: 10,
      start: 0,
      formatJson: false,
    });
    expect(new URL(htmlUrl).searchParams.get('wt')).toBeNull();
    expect(new URL(htmlUrl).searchParams.get('fq')).toBeNull();
  });

  it('parses IARA Solr JSON and HTML Velocity responses accurately', () => {
    const jsonRes = parseIaraSolrJson(SAMPLE_IARA_SOLR_JSON, 10);
    expect(jsonRes.total).toBe(12);
    expect(jsonRes.start).toBe(0);
    expect(jsonRes.results).toEqual([
      {
        id: 'Container-2986',
        record_type: 'Container',
        title: 'MERCER TO MOONEY',
        series_title: 'INDIANA GOLD STAR RECORDS',
        agency: 'Historical Bureau, Indiana',
        county: 'Marion County',
        date_range: '1917 to 1919',
        barcode: 'B100308714Z',
        container_type: '.4 c.f. MS Box',
        url: `${IN_IARA_BASE}/solrDetailPages/container/INA/Container_detail.html?fq=containerRid:2986`,
      },
      {
        id: 'Series-22157',
        record_type: 'Series',
        title: 'Probate/ Estate Case Files',
        series_title: 'Probate/ Estate Case Files',
        agency: 'Wayne County. Clerk.',
        county: 'Wayne County',
        date_range: '1790 - 2007',
        barcode: null,
        container_type: null,
        url: `${IN_IARA_BASE}/solrDetailPages/series/INA/Series_detail.html?fq=seriesRid:22157`,
      },
      {
        id: 'Entity-4104',
        record_type: 'Entity',
        title: "Auditor of State's Office. Land Office. Brookville Land Office.",
        series_title: null,
        agency: "Auditor of State's Office. Land Office. Brookville Land Office.",
        county: null,
        date_range: '1816',
        barcode: null,
        container_type: null,
        url: `${IN_IARA_BASE}/solrDetailPages/entity/INA/Entity_detail.html?fq=entityNo:4104`,
      },
      {
        id: 'Misc-1',
        record_type: 'Other',
        title: '(untitled record)',
        series_title: null,
        agency: null,
        county: null,
        date_range: null,
        barcode: null,
        container_type: null,
        url: IN_IARA_SEARCH_URL,
      },
    ]);

    expect(parseIaraSolrJson({ response: { docs: [] } }, 5)).toEqual({ total: 0, start: 0, results: [] });
    expect(() => parseIaraSolrJson({}, 5)).toThrow(/Unexpected Indiana Digital Archives/);

    const htmlRes = parseIaraSearchHtml(SAMPLE_IARA_HTML, 10);
    expect(htmlRes.total).toBe(3);
    expect(htmlRes.results).toHaveLength(4);
    expect(htmlRes.results[0]).toEqual({
      id: 'Container-2986',
      record_type: 'Container',
      title: 'MERCER TO MOONEY',
      series_title: 'INDIANA GOLD STAR RECORDS',
      agency: 'Historical Bureau, Indiana',
      county: 'Marion County',
      date_range: '1917 - 1919',
      barcode: 'B100308714Z',
      container_type: '.4 c.f. MS Box',
      url: `${IN_IARA_BASE}/solrDetailPages/container/INA/Container_detail.html?fq=containerRid:2986`,
    });
    expect(htmlRes.results[1]!.id).toBe('Series-22157');
    expect(htmlRes.results[2]!.id).toBe('Entity-4104');
    expect(htmlRes.results[3]!.url).toBe(IN_IARA_SEARCH_URL);

    expect(parseIaraSearchHtml(SAMPLE_IARA_HTML, 1).results).toHaveLength(1);
    expect(parseIaraSearchHtml('<html><body>No matches</body></html>', 10)).toEqual({
      total: null,
      start: 0,
      results: [],
    });
  });
});

describe('kinloom in-archives CLI subcommands', () => {
  it('handles help, unknown subcommands, and missing criteria', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('', { status: 200 }));
    expect((await runInArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom in-archives');

    stdout.length = 0;
    expect((await runInArchivesCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('--collection');

    expect((await runInArchivesCommand(['unknown'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'unknown'");

    expect((await runInArchivesCommand(['search'], ctx)).exitCode).toBe(2);
    expect((await runInArchivesCommand(['search', '--collection', 'invalid'], ctx)).exitCode).toBe(2);
  });

  it('runs search in Solr JSON mode and HTML fallback mode (text & JSON output)', async () => {
    const jsonCtx = makeCaptureCtx(
      async () =>
        new Response(JSON.stringify(SAMPLE_IARA_SOLR_JSON), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );
    const textOut = await runInArchivesCommand(
      ['search', '--surname', 'Mercer', '--collection', 'military', '--limit', '2'],
      jsonCtx.ctx
    );
    expect(textOut.exitCode).toBe(0);
    expect(jsonCtx.stdout.join('\n')).toContain(
      'MERCER TO MOONEY | Container | 1917 to 1919 | Marion County'
    );

    jsonCtx.stdout.length = 0;
    const jsonOut = await runInArchivesCommand(
      ['find', 'Mercer', '--given', 'Alden', '--county', 'Wayne', '--collection', 'probate', '--json'],
      jsonCtx.ctx
    );
    expect(jsonOut.exitCode).toBe(0);
    expect(JSON.parse(jsonCtx.stdout.join('\n'))).toMatchObject({
      source: 'indiana-iara',
      collection: 'probate',
      total: 12,
      count: 4,
    });

    const htmlCtx = makeCaptureCtx(
      async () =>
        new Response(SAMPLE_IARA_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
    );
    const htmlRes = await runInArchivesCommand(
      ['search', '--county', 'Marion', '--collection', 'land'],
      htmlCtx.ctx
    );
    expect(htmlRes.exitCode).toBe(0);
    expect(htmlCtx.stdout.join('\n')).toContain('3 total, 4 shown');

    const emptyHtmlCtx = makeCaptureCtx(
      async () => new Response('<html><body></body></html>', { status: 200 })
    );
    expect((await runInArchivesCommand(['search', '--surname', 'Mercer'], emptyHtmlCtx.ctx)).exitCode).toBe(
      0
    );
    expect(emptyHtmlCtx.stdout.join('\n')).toContain('0 shown');

    emptyHtmlCtx.stdout.length = 0;
    expect(
      (
        await runInArchivesCommand(
          ['search', '--collection', 'vital', '--record-type', 'series', '--json'],
          emptyHtmlCtx.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(emptyHtmlCtx.stdout.join('\n'))).toMatchObject({
      collection: 'vital',
      record_type: 'series',
      query: { surname: null, given: null, county: null },
      count: 0,
    });

    const noTitleHtml = parseIaraSearchHtml(
      '<ul class="results"><li class="result-document"><a class="result-title" href="/solrDetailPages/container/INA/Container_detail.html?fq=containerRid:12">   </a></li></ul>',
      5
    );
    expect(noTitleHtml.results[0]!.title).toBe('(untitled record)');
    expect(noTitleHtml.total).toBe(1);
  });

  it('handles HTTP errors, malformed JSON, and Cloudflare anti-bot challenges cleanly', async () => {
    const httpErr = makeCaptureCtx(async () => new Response('down', { status: 503 }));
    expect((await runInArchivesCommand(['search', '--surname', 'Mercer'], httpErr.ctx)).exitCode).toBe(1);
    expect(httpErr.stderr.join('\n')).toContain('HTTP 503');

    const badJson = makeCaptureCtx(async () => new Response('{broken', { status: 200 }));
    expect((await runInArchivesCommand(['search', '--surname', 'Mercer'], badJson.ctx)).exitCode).toBe(1);
    expect(badJson.stderr.join('\n')).toContain('invalid JSON');

    const cfErr = makeCaptureCtx(
      async () =>
        new Response('<html><title>Just a moment...</title></html>', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        })
    );
    expect((await runInArchivesCommand(['search', '--surname', 'Mercer'], cfErr.ctx)).exitCode).toBe(1);
    expect(cfErr.stderr.join('\n')).toContain('anti-bot challenge');
  });

  it('satisfies Hegel + NetEm suite and IARA-specific Solr escaping, parser, and secret invariants', async () => {
    const report = await runClientHegelNetemSuite({
      name: 'in-archives:search',
      handler: runInArchivesCommand,
      buildArgs: (query) => ['search', '--surname', query, '--json'],
      probeArgs: ['search', '--surname', 'Alden Mercer', '--collection', 'land', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_IARA_SOLR_JSON), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(report.totalityCases).toBe(12);
    expect(report.antiBotCases).toBe(10);

    // Client-specific Hegel properties: HTML parser totality + Solr sanitizer safety + NetEm secret hygiene
    await hegel.testAsync(
      async (tc) => {
        const html = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 50 }), 'limit');
        const parsed = parseIaraSearchHtml(html, limit);
        expect(parsed.results.length).toBeLessThanOrEqual(limit);
        for (const r of parsed.results) {
          expect(r.url.startsWith('https://')).toBe(true);
        }
      },
      buildHegelSettings({ testCases: 20 })
    );

    await hegel.testAsync(
      async (tc) => {
        const raw = tc.draw(genealogyQueryGen(), 'raw');
        const collection = tc.draw(gs.sampledFrom([...IN_COLLECTION_KEYS]), 'collection');
        const faults = tc.draw(netemFaultScheduleGen({ minSize: 0, maxSize: 3 }), 'faults');

        const cleaned = sanitizeSolrPhrase(raw);
        expect(cleaned).not.toMatch(/["\\:()*?[\]{}!^~]/);

        if (cleaned.length > 0 || collection !== 'all') {
          const url = buildIaraSearchUrl({
            surname: raw,
            collection,
            recordType: 'all',
            limit: 10,
            start: 0,
            formatJson: true,
          });
          expect(new URL(url).hostname).toBe('researchindiana.iara.in.gov');
        }

        const env = createNetemContext({
          faults,
          baseFetch: async () =>
            new Response(JSON.stringify(SAMPLE_IARA_SOLR_JSON), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          maxCalls: 10,
          env: { KINLOOM_API_KEY: 'kl_in_secret_token_543' },
        });
        const outcome = await runInArchivesCommand(
          ['search', '--surname', cleaned || 'Mercer', '--collection', collection, '--json'],
          env.ctx
        );
        expect([0, 1, 2]).toContain(outcome.exitCode);
        const out = `${env.stdout.join('\n')}\n${env.stderr.join('\n')}`;
        expect(out).not.toContain('kl_in_secret_token_543');
      },
      buildHegelSettings({ testCases: 12 })
    );
  });
});
