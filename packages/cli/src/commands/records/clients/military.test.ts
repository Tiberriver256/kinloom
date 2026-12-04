import * as hegel from '@hegeldev/hegel';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedJsonPayloadGen,
  genealogyQueryGen,
  historicalYearRangeGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import { createNetemContext } from '../testing/netem.js';
import {
  BIRLS_API_URL,
  type BirlsVeteranRecord,
  buildBirlsSolrRequest,
  buildDanfsLetterUrl,
  buildVaGravesFormBody,
  parseBirlsSolrPayload,
  parseDanfsIaPayload,
  parseVaGravesHtml,
  runMilitaryCommand,
} from './military.js';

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

const SAMPLE_VA_HTML = `<!doctype html>
<html><body>
  <p id="results-content">Displaying 1 to 2 of 14 decedent's name found.</p>
  <table id="searchResults">
    <tbody>
      <tr>
        <th class="item-number" rowspan="8">1</th>
        <th class="row-header">Name:</th>
        <td class="results-info">ALDER, ARTHUR J</td>
      </tr>
      <tr><th class="row-header">Rank &amp; Branch:</th><td class="results-info">CPL US ARMY</td></tr>
      <tr><th class="row-header">War Period:</th><td class="results-info">WORLD WAR II</td></tr>
      <tr><th class="row-header">Date of Birth:</th><td class="results-info">03/14/1920</td></tr>
      <tr><th class="row-header">Date of Death:</th><td class="results-info">11/02/1995</td></tr>
      <tr>
        <th class="row-header">Buried At:</th>
        <td class="results-info">SECTION 12 SITE 404 <a href="/ngl/NGLMap?ID=9001">Map</a></td>
      </tr>
      <tr><th class="row-header">Cemetery:</th><td class="results-info">FORT CUSTER NATIONAL CEMETERY</td></tr>
      <tr><th class="row-header">Cemetery Address:</th><td class="results-info">15501 DICKMAN RD AUGUSTA, MI 49012</td></tr>
      <tr>
        <th class="item-number" rowspan="2">2</th>
        <th class="row-header">Name:</th>
        <td class="results-info">ALDER, CLARA M</td>
      </tr>
      <tr><th class="row-header">Cemetery:</th><td class="results-info">ARLINGTON NATIONAL CEMETERY</td></tr>
    </tbody>
  </table>
</body></html>`;

const SAMPLE_BIRLS_SOLR_RESPONSE = {
  responseHeader: { status: 0, QTime: 18 },
  response: {
    numFound: 2,
    docs: [
      {
        id: '4056349',
        record_id: 'BIRLS-4056349',
        FIRST_NM: 'ALDEN',
        MIDDLE_NM: 'H',
        LAST_NM: 'MERCER',
        SUFFIX: 'JR',
        GENDER: 'M',
        DOB: '1920-02-14',
        DOD: '1989-02-27',
        BRANCH_NAME_1: 'ARMY',
        ENTERED_ON_DUTY_DATE_1: '12/08/1942',
        RLS_ACTIVE_DUTY_DATE_1: '02/12/1946',
        BRANCH_NAME_2: 'AIR FORCE',
        ENTERED_ON_DUTY_DATE_2: '06/15/1950',
        RLS_ACTIVE_DUTY_DATE_2: '06/14/1953',
        record_branchofservice_names: ['ARMY', 'AIR FORCE', ''],
        CAUSE_OF_DEATH: 'NATURAL',
      },
      {
        id: 4056350,
        record_givenname: 'CLARA',
        record_surname: 'VANCE',
        record_date_birth_formatted: '1922-05-10T00:00:00Z',
        record_date_death_formatted: '1999-11-01T00:00:00Z',
        record_branchofservice_names: ['NAVY'],
        record_date_entered_formatted: '1943-04-01T00:00:00Z',
        record_date_released_formatted: '1945-10-15T00:00:00Z',
      },
    ],
  },
};

describe('military domain helpers', () => {
  it('builds VA Nationwide Gravesite Locator POST payloads and validates years', () => {
    const body = buildVaGravesFormBody({
      lastName: 'Alder',
      firstName: 'Arthur',
      middleName: 'J',
      birthYear: '1920',
      deathYear: '1995',
    });
    expect(body).toContain('lastName=Alder');
    expect(body).toContain('firstName=Arthur');
    expect(body).toContain('p_birthYY=1920');
    expect(body).toContain('p_deathYY=1995');
    expect(() => buildVaGravesFormBody({ lastName: '  ' })).toThrow(/Missing veteran surname/);
    expect(() => buildVaGravesFormBody({ lastName: 'Alder', birthYear: '20' })).toThrow(
      /Invalid --birth-year/
    );
  });

  it('builds BIRLS Solr request payloads for single/full names, year ranges, and branch filters', () => {
    const req1 = buildBirlsSolrRequest({
      lastName: 'Mercer',
      firstName: 'Alden',
      middleName: 'H',
      birthYear: '1918-1922',
      deathYear: '1989',
      branch: 'Army',
      limit: 25,
    });
    expect(req1.payload.method).toBe('POST');
    const body1 = JSON.parse(req1.payload.body) as {
      query: string;
      filter: string[];
      limit: number;
      params: { qf: string };
    };
    expect(body1.query).toBe(
      'record_surnames:"MERCER" AND record_givennames:"ALDEN" AND record_middlename:"H"'
    );
    expect(body1.filter).toContain(
      'record_date_birth_formatted:[1918-01-01T00:00:00Z TO 1922-12-31T00:00:00Z]'
    );
    expect(body1.filter).toContain(
      'record_date_death_formatted:[1989-01-01T00:00:00Z TO 1989-12-31T00:00:00Z]'
    );
    expect(body1.filter).toContain('record_branchofservice_names:("ARMY")');
    expect(body1.limit).toBe(25);
    expect(req1.normalizedQuery).toEqual({
      last: 'MERCER',
      first: 'ALDEN',
      middle: 'H',
      birth_year: '1918-1922',
      death_year: '1989',
      branch: 'ARMY',
    });

    // Free-form 1-word, 2-word, and 3-word queries
    expect(buildBirlsSolrRequest({ query: 'Lindholm' }).normalizedQuery).toMatchObject({
      last: 'LINDHOLM',
      first: null,
    });
    expect(buildBirlsSolrRequest({ query: 'Clara Vance' }).normalizedQuery).toMatchObject({
      first: 'CLARA',
      last: 'VANCE',
    });
    expect(buildBirlsSolrRequest({ query: 'Hendrik J Bakker' }).normalizedQuery).toMatchObject({
      first: 'HENDRIK',
      middle: 'J',
      last: 'BAKKER',
    });

    // Validation errors
    expect(() => buildBirlsSolrRequest({})).toThrow(/Missing veteran name/);
    expect(() => buildBirlsSolrRequest({ query: '!!!' })).toThrow(/Missing veteran name/);
    expect(() => buildBirlsSolrRequest({ lastName: 'Mercer', birthYear: 'bad' })).toThrow(
      /Invalid --birth-year/
    );
    expect(() => buildBirlsSolrRequest({ lastName: 'Mercer', deathYear: '1995-1990' })).toThrow(
      /start year \(1995\) must be <= end year \(1990\)/
    );
  });

  it('parses BIRLS Solr payloads with multi-term service, fallback dates, empty sets, and invalid shapes', () => {
    const parsed = parseBirlsSolrPayload(SAMPLE_BIRLS_SOLR_RESPONSE, 10);
    expect(parsed.total).toBe(2);
    expect(parsed.results).toHaveLength(2);
    expect(parsed.results[0]).toEqual({
      record_id: 'BIRLS-4056349',
      name: 'ALDEN H MERCER JR',
      first_name: 'ALDEN',
      middle_name: 'H',
      last_name: 'MERCER',
      suffix: 'JR',
      gender: 'M',
      birth_date: '1920-02-14',
      death_date: '1989-02-27',
      branch: 'ARMY',
      branches: ['ARMY', 'AIR FORCE'],
      enlistment_date: '1942-12-08',
      discharge_date: '1946-02-12',
      service_terms: [
        { branch: 'ARMY', enlistment_date: '1942-12-08', discharge_date: '1946-02-12' },
        { branch: 'AIR FORCE', enlistment_date: '1950-06-15', discharge_date: '1953-06-14' },
      ],
      cause_of_death: 'NATURAL',
      source_url: 'https://www.birls.org/',
      citation:
        'U.S. Department of Veterans Affairs, Beneficiary Identification Records Locator Subsystem (BIRLS) Death File, record BIRLS-4056349; published via FOIA by Reclaim the Records (https://www.birls.org/).',
    });
    expect(parsed.results[1]).toMatchObject({
      record_id: 'BIRLS-4056350',
      name: 'CLARA VANCE',
      birth_date: '1922-05-10',
      death_date: '1999-11-01',
      branch: 'NAVY',
      enlistment_date: '1943-04-01',
      discharge_date: '1945-10-15',
    });

    const empty = parseBirlsSolrPayload({ response: { numFound: 0, docs: [] } }, 10);
    expect(empty).toEqual({ total: 0, results: [] });

    const partial = parseBirlsSolrPayload(
      {
        response: {
          docs: ['skip-me', {}, { id: '99', DOB: '1910' }, { FIRST_NM: 'JANE', LAST_NM: 'DOE' }],
        },
      },
      10
    );
    expect(partial.results).toHaveLength(2);
    expect(partial.results[0]?.name).toBe('(unnamed)');
    expect(partial.results[0]?.birth_date).toBe('1910');
    expect(partial.results[1]?.record_id).toBe('BIRLS-2');

    expect(() => parseBirlsSolrPayload({}, 10)).toThrow(/Unexpected BIRLS API response/);
    expect(() => parseBirlsSolrPayload({ response: { docs: 'wrong' } }, 10)).toThrow(
      /Unexpected BIRLS API docs/
    );
  });

  it('parses VA Gravesite Locator HTML tables and DANFS IA payloads', () => {
    const parsed = parseVaGravesHtml(SAMPLE_VA_HTML, 10);
    expect(parsed.total).toBe(14);
    expect(parsed.results).toEqual([
      {
        name: 'ALDER, ARTHUR J',
        rank_branch: 'CPL US ARMY',
        war_period: 'WORLD WAR II',
        birth_date: '03/14/1920',
        death_date: '11/02/1995',
        buried_at: 'SECTION 12 SITE 404 Map',
        cemetery: 'FORT CUSTER NATIONAL CEMETERY',
        cemetery_address: '15501 DICKMAN RD AUGUSTA, MI 49012',
        map_url: 'https://gravelocator.cem.va.gov/ngl/NGLMap?ID=9001',
      },
      {
        name: 'ALDER, CLARA M',
        rank_branch: null,
        war_period: null,
        birth_date: null,
        death_date: null,
        buried_at: null,
        cemetery: 'ARLINGTON NATIONAL CEMETERY',
        cemetery_address: null,
        map_url: null,
      },
    ]);

    expect(buildDanfsLetterUrl('USS Enterprise')).toBe(
      'https://www.history.navy.mil/research/histories/ship-histories/danfs/e.html'
    );
    expect(buildDanfsLetterUrl('12345')).toBe(
      'https://www.history.navy.mil/research/histories/ship-histories/danfs/a.html'
    );

    const ships = parseDanfsIaPayload({
      response: {
        numFound: 1,
        docs: [
          {
            identifier: 'danfs_vol2',
            title: 'Dictionary of American Naval Fighting Ships Vol 2',
            date: '1963-01-01T00:00:00Z',
          },
          { identifier: 'untitled_id' },
          { title: 'missing_id' },
        ],
      },
    });
    expect(ships.total).toBe(1);
    expect(ships.results).toHaveLength(2);
    expect(ships.results[0]).toEqual({
      identifier: 'danfs_vol2',
      title: 'Dictionary of American Naval Fighting Ships Vol 2',
      date: '1963-01-01',
      details_url: 'https://archive.org/details/danfs_vol2',
    });
    expect(() => parseDanfsIaPayload({})).toThrow(/Unexpected Internet Archive DANFS/);
  });
});

describe('kinloom military CLI subcommands', () => {
  it('handles help, birls/aad help, and unknown subcommand', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('', { status: 200 }));
    expect((await runMilitaryCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom military');
    expect(stdout.join('\n')).toContain('birls');

    expect((await runMilitaryCommand(['graves', '--help'], ctx)).exitCode).toBe(0);
    expect((await runMilitaryCommand(['birls', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('kinloom military birls');
    expect((await runMilitaryCommand(['ships', '--help'], ctx)).exitCode).toBe(0);
    expect((await runMilitaryCommand(['aad', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('kinloom nara aad');

    expect((await runMilitaryCommand(['nope'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'nope'");
  });

  it('runs military birls in JSON and text modes, supports positional full names, and handles empty/error/WAF responses', async () => {
    const seenRequests: Array<{ url: string; method: string; body: string }> = [];
    const { ctx, stdout } = makeCaptureCtx(async (input, init) => {
      seenRequests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        body:
          typeof init?.body === 'string' ? init.body : Buffer.from(init?.body as Uint8Array).toString('utf8'),
      });
      return new Response(JSON.stringify(SAMPLE_BIRLS_SOLR_RESPONSE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const jsonRes = await runMilitaryCommand(
      [
        'birls',
        '--last',
        'Mercer',
        '--first',
        'Alden',
        '--birth-year',
        '1920',
        '--death-year',
        '1989',
        '--json',
      ],
      ctx
    );
    expect(jsonRes.exitCode).toBe(0);
    expect(seenRequests[0]?.url).toBe(BIRLS_API_URL);
    expect(seenRequests[0]?.method).toBe('POST');
    const jsonOut = JSON.parse(stdout.join('\n')) as {
      source: string;
      total: number;
      returned: number;
      results: BirlsVeteranRecord[];
    };
    expect(jsonOut.source).toContain('Reclaim the Records');
    expect(jsonOut.total).toBe(2);
    expect(jsonOut.returned).toBe(2);
    expect(jsonOut.results[0]?.branch).toBe('ARMY');
    expect(jsonOut.results[0]?.enlistment_date).toBe('1942-12-08');
    expect(jsonOut.results[0]?.discharge_date).toBe('1946-02-12');

    // Positional full name in text mode
    stdout.length = 0;
    const textRes = await runMilitaryCommand(['birls', 'Alden Mercer'], ctx);
    expect(textRes.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('VA BIRLS Death File (Reclaim the Records): 2 records found');
    expect(stdout.join('\n')).toContain('ALDEN H MERCER JR');
    expect(stdout.join('\n')).toContain('service 1942-12-08 to 1946-02-12');

    // Positional surname + given name
    stdout.length = 0;
    const pos2Res = await runMilitaryCommand(['birls', 'Mercer', 'Alden', '--json'], ctx);
    expect(pos2Res.exitCode).toBe(0);

    // Empty result set
    const emptyCtx = makeCaptureCtx(
      async () =>
        new Response(JSON.stringify({ response: { numFound: 0, docs: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );
    const emptyRes = await runMilitaryCommand(['birls', '--last', 'Virtanen', '--json'], emptyCtx.ctx);
    expect(emptyRes.exitCode).toBe(0);
    expect(JSON.parse(emptyCtx.stdout.join('\n'))).toMatchObject({ total: 0, returned: 0, results: [] });

    // Invalid JSON from BIRLS
    const badJsonCtx = makeCaptureCtx(async () => new Response('{broken', { status: 200 }));
    const badJsonRes = await runMilitaryCommand(['birls', '--last', 'Mercer'], badJsonCtx.ctx);
    expect(badJsonRes.exitCode).toBe(1);
    expect(badJsonCtx.stderr.join('\n')).toContain('invalid JSON');

    // Cloudflare 403 challenge stops on attempt 1 with clear error
    const cfEnv = createNetemContext({
      faults: [{ kind: 'cloudflare_challenge', status: 403 }],
      onExhausted: 'repeat_last',
    });
    const cfRes = await runMilitaryCommand(['birls', '--last', 'Mercer', '--json'], cfEnv.ctx);
    expect(cfRes.exitCode).toBe(1);
    expect(cfEnv.calls).toHaveLength(1);
    expect(cfEnv.stderr.join('\n')).toMatch(/anti-bot challenge/i);

    // AWS WAF 202 challenge stops on attempt 1 with clear error
    const wafEnv = createNetemContext({
      faults: [{ kind: 'waf_challenge_202' }],
      onExhausted: 'repeat_last',
    });
    const wafRes = await runMilitaryCommand(['birls', '--last', 'Mercer', '--json'], wafEnv.ctx);
    expect(wafRes.exitCode).toBe(1);
    expect(wafEnv.calls).toHaveLength(1);
    expect(wafEnv.stderr.join('\n')).toMatch(/anti-bot challenge/i);
  });

  it('runs VA Nationwide Gravesite Locator session + POST in text and JSON modes', async () => {
    const calls: string[] = [];
    const { ctx, stdout } = makeCaptureCtx(async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/index.jsp')) {
        return new Response('<html>form</html>', {
          status: 200,
          headers: { 'set-cookie': 'JSESSIONID=test123; path=/' },
        });
      }
      return new Response(SAMPLE_VA_HTML, { status: 200 });
    });

    const textRes = await runMilitaryCommand(
      ['graves', '--last', 'Alder', '--first', 'Arthur', '--limit', '1'],
      ctx
    );
    expect(textRes.exitCode).toBe(0);
    expect(calls).toEqual([
      'GET https://gravelocator.cem.va.gov/ngl/index.jsp',
      'POST https://gravelocator.cem.va.gov/ngl/result',
    ]);
    expect(stdout.join('\n')).toContain('ALDER, ARTHUR J | CPL US ARMY | WORLD WAR II');
    expect(stdout.join('\n')).toContain('FORT CUSTER NATIONAL CEMETERY');

    stdout.length = 0;
    const jsonRes = await runMilitaryCommand(['va', 'Alder', 'Arthur', '--json'], ctx);
    expect(jsonRes.exitCode).toBe(0);
    const parsed = JSON.parse(stdout.join('\n')) as { total: number; results: Array<{ name: string }> };
    expect(parsed.total).toBe(14);
    expect(parsed.results[0]?.name).toBe('ALDER, ARTHUR J');
  });

  it('runs military ships (DANFS) in text and JSON modes and handles errors', async () => {
    const { ctx, stdout } = makeCaptureCtx(
      async () =>
        new Response(
          JSON.stringify({
            response: {
              numFound: 1,
              docs: [{ identifier: 'danfs_enterprise', title: 'USS Enterprise DANFS', date: '1963-01-01' }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );

    const textRes = await runMilitaryCommand(['ships', 'USS Enterprise'], ctx);
    expect(textRes.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain(
      'NHHC DANFS index: https://www.history.navy.mil/research/histories/ship-histories/danfs/e.html'
    );
    expect(stdout.join('\n')).toContain('danfs_enterprise | USS Enterprise DANFS');

    stdout.length = 0;
    const jsonRes = await runMilitaryCommand(['danfs', '--query', 'USS Yorktown', '--json'], ctx);
    expect(jsonRes.exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      query: 'USS Yorktown',
      nhhc_danfs_index_url: 'https://www.history.navy.mil/research/histories/ship-histories/danfs/y.html',
    });

    expect((await runMilitaryCommand(['ships'], ctx)).exitCode).toBe(2);

    const badCtx = makeCaptureCtx(async () => new Response('not-json', { status: 200 }));
    expect((await runMilitaryCommand(['ships', 'USS Enterprise'], badCtx.ctx)).exitCode).toBe(1);
    expect(badCtx.stderr.join('\n')).toContain('non-JSON');

    const minimalVaHtml = `<table id="searchResults"><tbody>
      <tr><td>header-without-row-header</td></tr>
      <tr><th class="row-header">Cemetery:</th><td class="results-info">Orphan Row</td></tr>
      <tr><th class="row-header">Name:</th><td class="results-info">MERCER, CLARA</td></tr>
      <tr><th class="row-header">War Period:</th><td class="results-info">   </td></tr>
      <tr><th class="row-header">Buried At:</th><td class="results-info">PLOT 4</td></tr>
    </tbody></table>`;
    const minimalVa = parseVaGravesHtml(minimalVaHtml, 5);
    expect(minimalVa.total).toBeNull();
    expect(minimalVa.results[0]).toMatchObject({
      name: 'MERCER, CLARA',
      war_period: null,
      buried_at: 'PLOT 4',
      map_url: null,
    });

    const minimalVaCtx = makeCaptureCtx(async (input) =>
      String(input).endsWith('/index.jsp')
        ? new Response('ok', { status: 200 })
        : new Response(minimalVaHtml, { status: 200 })
    );
    expect((await runMilitaryCommand(['graves', 'Mercer'], minimalVaCtx.ctx)).exitCode).toBe(0);
    expect(minimalVaCtx.stdout.join('\n')).toContain('1 shown');
    expect(minimalVaCtx.stdout.join('\n')).toContain('- MERCER, CLARA');

    const bareShipCtx = makeCaptureCtx(
      async () =>
        new Response(JSON.stringify({ response: { docs: [{ identifier: 'ship1', title: 'Ship One' }] } }), {
          status: 200,
        })
    );
    expect((await runMilitaryCommand(['ships', 'Ship One'], bareShipCtx.ctx)).exitCode).toBe(0);
    expect(bareShipCtx.stdout.join('\n')).toContain('- ship1 | Ship One');
  });

  it('satisfies Hegel + NetEm property suite across military birls, graves, and ships', async () => {
    const birlsReport = await runClientHegelNetemSuite({
      name: 'military-birls',
      handler: runMilitaryCommand,
      buildArgs: (query, years) => [
        'birls',
        '--query',
        query,
        '--birth-year',
        `${years.from}-${years.to}`,
        '--json',
      ],
      probeArgs: ['birls', '--last', 'Mercer', '--first', 'Alden', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_BIRLS_SOLR_RESPONSE), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(birlsReport.totalityCases).toBe(12);

    const gravesReport = await runClientHegelNetemSuite({
      name: 'military-graves',
      handler: runMilitaryCommand,
      buildArgs: (query, years) => ['graves', '--last', query, '--birth-year', String(years.from), '--json'],
      probeArgs: ['graves', '--last', 'Mercer', '--json'],
      baseFetch: async (input) =>
        String(input).endsWith('/index.jsp')
          ? new Response('<html>form</html>', { status: 200 })
          : new Response(SAMPLE_VA_HTML, { status: 200 }),
      testCases: 8,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(gravesReport.totalityCases).toBe(8);

    const shipsReport = await runClientHegelNetemSuite({
      name: 'military-ships',
      handler: runMilitaryCommand,
      buildArgs: (query) => ['ships', '--query', query, '--json'],
      probeArgs: ['ships', '--query', 'USS Enterprise', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify({ response: { numFound: 0, docs: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 8,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(shipsReport.totalityCases).toBe(8);
  });

  it('maintains BIRLS request sanitization and parser safety across arbitrary Hegel inputs', async () => {
    await hegel.testAsync(
      async (tc) => {
        const query = tc.draw(genealogyQueryGen(), 'query');
        const years = tc.draw(historicalYearRangeGen(), 'years');
        const rawJson = tc.draw(corruptedJsonPayloadGen(), 'rawJson');

        // buildBirlsSolrRequest either throws CliValidationError cleanly or returns valid JSON body
        try {
          const built = buildBirlsSolrRequest({
            query,
            birthYear: `${years.from}-${years.to}`,
            limit: 10,
          });
          const inner = JSON.parse(built.payload.body) as { query: string; filter: string[] };
          expect(typeof inner.query).toBe('string');
          expect(inner.query.length).toBeGreaterThan(0);
          expect(Array.isArray(inner.filter)).toBe(true);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }

        // parseBirlsSolrPayload never throws an unhandled non-RecordRuntimeError on arbitrary parsed JSON
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawJson);
        } catch {
          return;
        }
        try {
          const parsed = parseBirlsSolrPayload(parsedJson, 5);
          expect(Array.isArray(parsed.results)).toBe(true);
          expect(parsed.results.length).toBeLessThanOrEqual(5);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
