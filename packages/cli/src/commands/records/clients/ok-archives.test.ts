import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  corruptedJsonPayloadGen,
  corruptedXmlPayloadGen,
  genealogyQueryGen,
  historicalYearRangeGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import {
  buildOk2ExploreRequest,
  buildOkOaiUrl,
  buildOkOpenSearchUrl,
  OK_GATEWAY_BASE,
  OK2EXPLORE_BASE,
  type OkOaiVerb,
  parseOk2ExploreHtml,
  parseOk2ExploreJson,
  parseOkOaiXml,
  parseOkOpenSearchJson,
  runOkArchivesCommand,
} from './ok-archives.js';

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

const SAMPLE_OPENSEARCH_JSON = {
  feed: {
    'opensearch:totalResults': '2',
    entry: [
      {
        id: 'ark:/67531/metadc560036',
        title: 'Tulsa Daily Herald (1914-05-12)',
        'dc:date': '1914-05-12',
        'dc:creator': 'Tulsa Publishing Co.',
        'dc:type': 'text_newspaper',
        'dc:description': 'Front page mention of Alden Mercer.',
        link: 'https://gateway.okhistory.org/ark:/67531/metadc560036/',
        thumbnail: '/ark:/67531/metadc560036/small/',
      },
      {
        id: 'ark:/67531/metadc582471',
        title: 'Guthrie Town Square Photo',
        'dc:date': '1902-09-01',
        'dc:creator': 'Oklahoma Historical Society',
        'dc:type': 'image_photo',
        'dc:description': '',
        link: '',
        thumbnail: '',
      },
      {
        id: '',
        'dc:date': 'undated',
        'dc:type': 'text_newspaper',
      },
      'skip-non-object',
    ],
  },
};

const SAMPLE_OAI_IDENTIFY_XML = `<?xml version="1.0"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <Identify>
    <repositoryName>The Gateway to Oklahoma History</repositoryName>
    <baseURL>https://gateway.okhistory.org/oai/</baseURL>
    <earliestDatestamp>2004-05-19T00:00:00Z</earliestDatestamp>
    <granularity>YYYY-MM-DDThh:mm:ssZ</granularity>
  </Identify>
</OAI-PMH>`;

const SAMPLE_OAI_SETS_XML = `<?xml version="1.0"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListSets>
    <set><setSpec>collection:ODNP</setSpec><setName>Oklahoma Digital Newspaper Program</setName></set>
    <set><setSpec>partner:OKHS</setSpec></set>
    <set><setName>missing-spec</setName></set>
    <resumptionToken>tok-sets-2</resumptionToken>
  </ListSets>
</OAI-PMH>`;

const SAMPLE_OAI_RECORDS_XML = `<?xml version="1.0"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListRecords>
    <record>
      <header>
        <identifier>info:ark/67531/metadc67776</identifier>
        <datestamp>2012-01-07T12:36:11Z</datestamp>
        <setSpec>partner:OKHS</setSpec>
        <setSpec>collection:ODNP</setSpec>
      </header>
      <metadata>
        <oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>The Daily Oklahoma State Capital (1893-09-18)</dc:title>
          <dc:creator>Guthrie Press</dc:creator>
          <dc:date>1893-09-18</dc:date>
          <dc:type>text_newspaper</dc:type>
          <dc:description>Issue reporting territorial land filings.</dc:description>
          <dc:identifier>https://gateway.okhistory.org/ark:/67531/metadc67776/</dc:identifier>
        </oai_dc:dc>
      </metadata>
    </record>
    <record>
      <header><datestamp>2012-01-07</datestamp></header>
    </record>
    <resumptionToken>tok-rec-2</resumptionToken>
  </ListRecords>
</OAI-PMH>`;

const SAMPLE_OAI_GET_RECORD_XML = `<?xml version="1.0"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <GetRecord>
    <record>
      <header><identifier>info:ark/67531/metadc67776</identifier></header>
      <metadata><oai_dc:dc></oai_dc:dc></metadata>
    </record>
  </GetRecord>
</OAI-PMH>`;

const SAMPLE_OK2EXPLORE_DEATHS = {
  totalRecords: 1,
  searchResults: [
    {
      lastName: 'MERCER',
      firstName: 'ALDEN',
      middleName: 'B',
      deathDate: '1928-02-22T00:00:00',
      deathDay: 22,
      deathMonth: 2,
      deathYear: 1928,
      deathCounty: 'Tulsa',
      gender: 'M',
    },
  ],
  errorMessage: '',
};

const SAMPLE_OK2EXPLORE_BIRTHS = {
  totalRecords: 1,
  searchResults: [
    {
      lastName: 'VANCE',
      firstName: 'CLARA',
      middleName: 'C',
      birthDate: '1915-03-15T00:00:00',
      birthDay: 15,
      birthMonth: 3,
      birthYear: 1915,
      birthCounty: 'Garfield',
      gender: 'F',
    },
  ],
  errorMessage: '',
};

describe('ok-archives helpers and parsers', () => {
  it('builds OpenSearch, OAI-PMH, and OK2Explore requests with validation', () => {
    expect(buildOkOpenSearchUrl({ query: 'Tulsa', page: 2 })).toBe(
      `${OK_GATEWAY_BASE}/search/opensearch/?q=Tulsa&format=json&page=2`
    );
    expect(() => buildOkOpenSearchUrl({ query: '   ' })).toThrow(/Missing search query/);

    expect(
      buildOkOaiUrl({
        verb: 'ListRecords',
        set: 'collection:ODNP',
        from: '1890',
        until: '1900',
      })
    ).toContain('from=1890-01-01&until=1900-12-31');
    expect(buildOkOaiUrl({ verb: 'ListRecords', from: '1890-05-01', until: '   ' })).toContain(
      'from=1890-05-01'
    );
    expect(buildOkOaiUrl({ verb: 'ListRecords', resumptionToken: 'abc123' })).toBe(
      `${OK_GATEWAY_BASE}/oai/?verb=ListRecords&resumptionToken=abc123`
    );
    expect(buildOkOaiUrl({ verb: 'GetRecord', identifier: 'info:ark/67531/metadc1' })).toContain(
      'identifier=info%3Aark%2F67531%2Fmetadc1'
    );
    expect(() => buildOkOaiUrl({ verb: 'GetRecord' })).toThrow(/requires --identifier/);
    expect(() => buildOkOaiUrl({ verb: 'ListRecords', from: 'bad-date' })).toThrow(/Invalid --from/);
    expect(() => buildOkOaiUrl({ verb: 'ListRecords', until: 'bad-date' })).toThrow(/Invalid --until/);

    const birthReq = buildOk2ExploreRequest({
      recordType: 'birth',
      surname: 'Vance',
      given: 'Clara',
      year: '1915',
      month: 3,
      day: 15,
      variance: 2,
      gender: 'F',
    });
    expect(birthReq.apiUrl).toBe(`${OK2EXPLORE_BASE}/api/Birth`);
    expect(birthReq.payload).toMatchObject({ LastName: 'Vance', BirthYear: 1915, Variance: '2' });

    const deathReq = buildOk2ExploreRequest({ recordType: 'death', county: 'Tulsa', year: '   ' });
    expect(deathReq.apiUrl).toBe(`${OK2EXPLORE_BASE}/api/Death`);
    expect(deathReq.payload).toMatchObject({ DeathCounty: 'Tulsa', DeathYear: 0 });

    expect(() => buildOk2ExploreRequest({ recordType: 'death' })).toThrow(/requires at least one filter/);
    expect(() => buildOk2ExploreRequest({ recordType: 'birth', surname: 'Vance', year: '99' })).toThrow(
      /Invalid --year/
    );
  });

  it('parses OpenSearch JSON, OAI-PMH XML, and OK2Explore JSON/HTML responses', () => {
    const all = parseOkOpenSearchJson(SAMPLE_OPENSEARCH_JSON, { limit: 10 });
    expect(all.total).toBe(2);
    expect(all.results).toHaveLength(3);
    expect(all.results[0]).toMatchObject({
      id: 'ark:/67531/metadc560036',
      thumbnail_url: `${OK_GATEWAY_BASE}/ark:/67531/metadc560036/small/`,
    });
    expect(all.results[1]?.url).toBe(`${OK_GATEWAY_BASE}/ark:/67531/metadc582471/`);
    expect(all.results[2]?.url).toBe(OK_GATEWAY_BASE);

    const filtered = parseOkOpenSearchJson(SAMPLE_OPENSEARCH_JSON, {
      limit: 1,
      typeFilter: 'newspaper',
      fromYear: 1910,
      toYear: 1920,
    });
    expect(filtered.results).toHaveLength(1);
    expect(filtered.results[0]?.date).toBe('1914-05-12');

    const excludedByYear = parseOkOpenSearchJson(SAMPLE_OPENSEARCH_JSON, {
      limit: 5,
      fromYear: 1950,
    });
    expect(excludedByYear.results).toHaveLength(0);

    const excludedByTo = parseOkOpenSearchJson(SAMPLE_OPENSEARCH_JSON, {
      limit: 5,
      toYear: 1900,
    });
    expect(excludedByTo.results).toHaveLength(0);

    expect(parseOkOpenSearchJson({ feed: { totalResults: 5, entry: [] } }, { limit: 5 }).total).toBe(5);
    expect(
      parseOkOpenSearchJson(
        { feed: { entry: { id: 'ark:/67531/one', title: 'Single Entry' } } },
        { limit: 5 }
      )
    ).toMatchObject({ total: null, results: [{ title: 'Single Entry' }] });
    expect(() => parseOkOpenSearchJson({}, { limit: 5 })).toThrow(/Unexpected Gateway/);

    expect(parseOkOaiXml(SAMPLE_OAI_IDENTIFY_XML, 'Identify', 5).identity).toMatchObject({
      repository_name: 'The Gateway to Oklahoma History',
      earliest_datestamp: '2004-05-19T00:00:00Z',
    });
    expect(
      parseOkOaiXml(
        '<OAI-PMH><Identify><repositoryName attr="1">  </repositoryName></Identify></OAI-PMH>',
        'Identify',
        5
      ).identity
    ).toMatchObject({
      repository_name: null,
      base_url: null,
    });
    const sets = parseOkOaiXml(SAMPLE_OAI_SETS_XML, 'ListSets', 1);
    expect(sets.sets).toEqual([{ spec: 'collection:ODNP', name: 'Oklahoma Digital Newspaper Program' }]);
    expect(sets.resumption_token).toBe('tok-sets-2');
    expect(parseOkOaiXml(SAMPLE_OAI_SETS_XML, 'ListSets', 5).sets[1]).toEqual({
      spec: 'partner:OKHS',
      name: 'partner:OKHS',
    });
    expect(
      parseOkOaiXml('<OAI-PMH><responseDate>2026-01-01</responseDate></OAI-PMH>', 'ListSets', 5).sets
    ).toEqual([]);

    const recs = parseOkOaiXml(SAMPLE_OAI_RECORDS_XML, 'ListRecords', 5);
    expect(recs.records).toHaveLength(1);
    expect(recs.records[0]).toMatchObject({
      identifier: 'info:ark/67531/metadc67776',
      url: 'https://gateway.okhistory.org/ark:/67531/metadc67776/',
    });
    expect(parseOkOaiXml(SAMPLE_OAI_RECORDS_XML, 'ListRecords', 0).records).toEqual([]);
    const single = parseOkOaiXml(SAMPLE_OAI_GET_RECORD_XML, 'GetRecord', 5);
    expect(single.records[0]?.title).toBe('(untitled)');
    expect(
      parseOkOaiXml('<OAI-PMH><responseDate>2026-01-01</responseDate></OAI-PMH>', 'GetRecord', 5).records
    ).toEqual([]);
    expect(
      parseOkOaiXml('<OAI-PMH><responseDate>2026-01-01</responseDate></OAI-PMH>', 'ListRecords', 5).records
    ).toEqual([]);

    expect(() =>
      parseOkOaiXml(
        '<OAI-PMH><error code="noRecordsMatch">No records matched</error></OAI-PMH>',
        'ListRecords',
        5
      )
    ).toThrow(/noRecordsMatch/);
    expect(() => parseOkOaiXml('<OAI-PMH><error/></OAI-PMH>', 'ListRecords', 5)).toThrow(
      /Unknown OAI-PMH error/
    );
    expect(() => parseOkOaiXml('<not-oai/>', 'Identify', 5)).toThrow(/Unexpected OAI-PMH/);

    const deaths = parseOk2ExploreJson(SAMPLE_OK2EXPLORE_DEATHS, 'death', 10);
    expect(deaths.results[0]).toMatchObject({ last_name: 'MERCER', date: '1928-02-22', county: 'Tulsa' });
    const broad = parseOk2ExploreJson({ totalRecords: 99, searchResults: [] }, 'death', 15);
    expect(broad.narrow_search_hint).toContain('99 records');
    const arrForm = parseOk2ExploreJson([{ lastName: 'BAKKER', firstName: 'HENDRIK' }, 'skip'], 'birth', 5);
    expect(arrForm.results).toHaveLength(1);
    const bareObj = parseOk2ExploreJson({}, 'birth', 5);
    expect(bareObj).toEqual({ total: 0, results: [], narrow_search_hint: null });
    expect(() => parseOk2ExploreJson({ errorMessage: 'Invalid query' }, 'birth', 5)).toThrow(/Invalid query/);
    expect(() => parseOk2ExploreJson('bad', 'birth', 5)).toThrow(/Unexpected OK2Explore/);

    const htmlParsed = parseOk2ExploreHtml(
      '<table><tbody>' +
        '<tr><td>LINDHOLM</td><td>NILS</td><td></td><td>1920-04-02</td><td>Oklahoma</td><td>M</td></tr>' +
        '<tr><td></td><td></td><td></td><td>undated</td><td></td><td></td></tr>' +
        '<tr><td>short</td></tr></tbody></table>',
      'death',
      2
    );
    expect(htmlParsed.results[0]).toEqual({
      record_type: 'death',
      last_name: 'LINDHOLM',
      first_name: 'NILS',
      middle_name: null,
      date: '1920-04-02',
      year: 1920,
      month: null,
      day: null,
      county: 'Oklahoma',
      gender: 'M',
    });
    expect(htmlParsed.results[1]).toMatchObject({ last_name: '', year: null, county: null });
    expect(
      parseOk2ExploreHtml(
        '<table><tbody><tr><td>A</td><td>B</td><td>C</td><td>1900</td></tr><tr><td>D</td><td>E</td><td>F</td><td>1901</td></tr></tbody></table>',
        'birth',
        1
      ).results
    ).toHaveLength(1);
  });
});

describe('kinloom ok-archives CLI subcommands', () => {
  it('handles help, unknown subcommand, search, oai, vitals, and HTTP/anti-bot errors', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url.includes('/search/opensearch/')) {
        return new Response(JSON.stringify(SAMPLE_OPENSEARCH_JSON), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('verb=Identify')) {
        return new Response(SAMPLE_OAI_IDENTIFY_XML, { status: 200 });
      }
      if (url.includes('verb=ListSets')) {
        return new Response(SAMPLE_OAI_SETS_XML, { status: 200 });
      }
      if (url.includes('/oai/')) {
        return new Response(SAMPLE_OAI_RECORDS_XML, { status: 200 });
      }
      if (url.includes('/api/Birth')) {
        return new Response(JSON.stringify(SAMPLE_OK2EXPLORE_BIRTHS), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(SAMPLE_OK2EXPLORE_DEATHS), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    expect((await runOkArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom ok-archives');
    expect((await runOkArchivesCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect((await runOkArchivesCommand(['oai', '--help'], ctx)).exitCode).toBe(0);
    expect((await runOkArchivesCommand(['vitals', '--help'], ctx)).exitCode).toBe(0);

    expect((await runOkArchivesCommand(['unknown'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'unknown'");

    // OpenSearch text + JSON
    stdout.length = 0;
    expect((await runOkArchivesCommand(['search', 'Tulsa', '--query', 'Herald'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Gateway to Oklahoma History: 2 total');
    stdout.length = 0;
    expect((await runOkArchivesCommand(['gateway', 'Tulsa', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ total: 2, count: 3 });

    // OAI Identify, ListSets, ListRecords, JSON
    stdout.length = 0;
    expect((await runOkArchivesCommand(['oai', '--verb', 'Identify'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('The Gateway to Oklahoma History');
    stdout.length = 0;
    expect((await runOkArchivesCommand(['oai-pmh', '--verb', 'ListSets'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('[collection:ODNP]');
    stdout.length = 0;
    expect((await runOkArchivesCommand(['oai', '--verb', 'ListRecords'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Next resumption token: tok-rec-2');
    stdout.length = 0;
    expect((await runOkArchivesCommand(['oai', '--verb', 'Identify', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ verb: 'Identify' });

    // OK2Explore deaths text + births JSON + HTML fallback + broad hint
    stdout.length = 0;
    expect((await runOkArchivesCommand(['vitals', 'Mercer', '--year', '1928'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('OK2Explore Deaths: 1 total (1 shown)');
    expect(stdout.join('\n')).toContain('ALDEN B MERCER | 1928-02-22 | Tulsa | M');
    stdout.length = 0;
    expect(
      (await runOkArchivesCommand(['ok2explore', '--type', 'birth', '--surname', 'Vance', '--json'], ctx))
        .exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ record_type: 'birth', count: 1 });

    const htmlVitalsCtx = makeCaptureCtx(
      async () =>
        new Response(
          '<table><tbody><tr><td>MERCER</td><td>ALDEN</td><td></td><td>1928</td><td>Tulsa</td><td>M</td></tr></tbody></table>',
          { status: 200 }
        )
    );
    expect((await runOkArchivesCommand(['vitals', '--surname', 'Mercer'], htmlVitalsCtx.ctx)).exitCode).toBe(
      0
    );

    const broadCtx = makeCaptureCtx(
      async () => new Response(JSON.stringify({ totalRecords: 50, searchResults: [] }), { status: 200 })
    );
    expect((await runOkArchivesCommand(['vitals', '--surname', 'Mercer'], broadCtx.ctx)).exitCode).toBe(0);
    expect(broadCtx.stdout.join('\n')).toContain('narrow with --given');

    // Minimal text rendering paths (no total, no meta, unknown repo, unnamed vital)
    const minimalCtx = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url.includes('/search/opensearch/')) {
        return new Response(JSON.stringify({ feed: { entry: [{ title: 'Bare Item' }] } }), { status: 200 });
      }
      if (url.includes('verb=Identify')) {
        return new Response('<OAI-PMH><Identify/></OAI-PMH>', { status: 200 });
      }
      if (url.includes('/oai/')) {
        return new Response(SAMPLE_OAI_GET_RECORD_XML, { status: 200 });
      }
      return new Response(JSON.stringify({ totalRecords: 1, searchResults: [{}] }), { status: 200 });
    });
    expect((await runOkArchivesCommand(['search', 'Bare'], minimalCtx.ctx)).exitCode).toBe(0);
    expect(minimalCtx.stdout.join('\n')).toContain('1 shown');
    expect((await runOkArchivesCommand(['oai', '--verb', 'Identify'], minimalCtx.ctx)).exitCode).toBe(0);
    expect(minimalCtx.stdout.join('\n')).toContain('Repository: unknown');
    expect(
      (
        await runOkArchivesCommand(
          ['oai', '--verb', 'GetRecord', '--identifier', 'info:ark/67531/metadc67776'],
          minimalCtx.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(minimalCtx.stdout.join('\n')).toContain('- (untitled)');
    expect(
      (await runOkArchivesCommand(['vitals', '--type', 'birth', '--surname', 'Mercer'], minimalCtx.ctx))
        .exitCode
    ).toBe(0);
    expect(minimalCtx.stdout.join('\n')).toContain('OK2Explore Births');
    expect(minimalCtx.stdout.join('\n')).toContain('- (unnamed)');

    // Error paths: HTTP 500, HTML on JSON endpoint, malformed JSON, Cloudflare 403
    const htmlErrCtx = makeCaptureCtx(
      async () => new Response('<!DOCTYPE html><html><body>Maintenance</body></html>', { status: 200 })
    );
    expect((await runOkArchivesCommand(['search', 'Tulsa'], htmlErrCtx.ctx)).exitCode).toBe(1);
    expect(htmlErrCtx.stderr.join('\n')).toContain('received an HTML page');

    const badJsonCtx = makeCaptureCtx(async () => new Response('{broken', { status: 200 }));
    expect((await runOkArchivesCommand(['search', 'Tulsa'], badJsonCtx.ctx)).exitCode).toBe(1);
    expect(badJsonCtx.stderr.join('\n')).toContain('Invalid JSON');
    expect((await runOkArchivesCommand(['vitals', '--surname', 'Mercer'], badJsonCtx.ctx)).exitCode).toBe(1);

    const httpErrCtx = makeCaptureCtx(async () => new Response('fail', { status: 404 }));
    expect((await runOkArchivesCommand(['search', 'Tulsa'], httpErrCtx.ctx)).exitCode).toBe(1);
    expect((await runOkArchivesCommand(['oai', '--verb', 'Identify'], httpErrCtx.ctx)).exitCode).toBe(1);
    expect((await runOkArchivesCommand(['vitals', '--surname', 'Mercer'], httpErrCtx.ctx)).exitCode).toBe(1);
  });

  it('satisfies Hegel + NetEm property suite across search, oai, and vitals', async () => {
    const searchReport = await runClientHegelNetemSuite({
      name: 'ok-archives-search',
      handler: runOkArchivesCommand,
      buildArgs: (query, years) => [
        'search',
        '--query',
        query,
        '--from',
        String(years.from),
        '--to',
        String(years.to),
        '--json',
      ],
      probeArgs: ['search', '--query', 'Tulsa', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_OPENSEARCH_JSON), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(searchReport.totalityCases).toBe(12);

    const oaiReport = await runClientHegelNetemSuite({
      name: 'ok-archives-oai',
      handler: runOkArchivesCommand,
      buildArgs: (_query, years) => ['oai', '--verb', 'ListRecords', '--from', String(years.from), '--json'],
      probeArgs: ['oai', '--verb', 'ListRecords', '--json'],
      baseFetch: async () => new Response(SAMPLE_OAI_RECORDS_XML, { status: 200 }),
      testCases: 8,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(oaiReport.totalityCases).toBe(8);

    const vitalsReport = await runClientHegelNetemSuite({
      name: 'ok-archives-vitals',
      handler: runOkArchivesCommand,
      buildArgs: (query, years) => ['vitals', '--surname', query, '--year', String(years.from), '--json'],
      probeArgs: ['vitals', '--surname', 'Mercer', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_OK2EXPLORE_DEATHS), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 8,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(vitalsReport.totalityCases).toBe(8);
  });

  it('maintains OpenSearch/OAI/OK2Explore parser safety under arbitrary Hegel inputs', async () => {
    await hegel.testAsync(
      async (tc) => {
        const query = tc.draw(genealogyQueryGen(), 'query');
        const years = tc.draw(historicalYearRangeGen(), 'years');
        const rawJson = tc.draw(corruptedJsonPayloadGen(), 'rawJson');
        const rawXml = tc.draw(corruptedXmlPayloadGen(), 'rawXml');
        const rawHtml = tc.draw(corruptedHtmlPayloadGen(), 'rawHtml');
        const verb = tc.draw(
          gs.sampledFrom<OkOaiVerb>(['Identify', 'ListSets', 'ListRecords', 'GetRecord']),
          'verb'
        );

        try {
          const url = new URL(buildOkOpenSearchUrl({ query }));
          expect(url.origin).toBe(OK_GATEWAY_BASE);
          expect(url.searchParams.get('format')).toBe('json');
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }

        try {
          const req = buildOk2ExploreRequest({
            recordType: 'death',
            surname: query,
            year: String(years.from),
          });
          expect(req.apiUrl).toBe(`${OK2EXPLORE_BASE}/api/Death`);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }

        try {
          const parsedXml = parseOkOaiXml(rawXml, verb, 5);
          expect(parsedXml.records.length).toBeLessThanOrEqual(5);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }

        const htmlRes = parseOk2ExploreHtml(rawHtml, 'birth', 5);
        expect(htmlRes.results.length).toBeLessThanOrEqual(5);

        let obj: unknown;
        try {
          obj = JSON.parse(rawJson);
        } catch {
          return;
        }
        try {
          const parsedOs = parseOkOpenSearchJson(obj, { limit: 5 });
          expect(parsedOs.results.length).toBeLessThanOrEqual(5);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }
        try {
          const parsedVit = parseOk2ExploreJson(obj, 'death', 5);
          expect(parsedVit.results.length).toBeLessThanOrEqual(5);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
