import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedJsonPayloadGen,
  genealogyQueryGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import { createNetemContext, type NetemAtomicFault } from '../testing/netem.js';
import {
  buildNpsNrhpSearchPayload,
  formatNpsNrhpCitation,
  NPS_NPGALLERY_SEARCH_URL,
  normalizeCountyFilter,
  parseNpsNrhpAsset,
  parseNpsNrhpSearchResponse,
  resolveUsStateFips,
  runNpsNrhpCommand,
} from './nps-nrhp.js';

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

const SAMPLE_NPS_RESPONSE = {
  Page: 1,
  PageSize: 10,
  SearchType: 'NRHP',
  Branding: 'NRHP',
  ResultCount: 2,
  Results: [
    {
      ItemNumber: 1,
      Asset: {
        NRHP_ID: '71000702',
        PhotoAssetID: '11111111-2222-3333-4444-555555555555',
        TextAssetID: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        AssetID: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        AssetType: 'National Register File',
        ImageCreateDate: { Date: '05/27/1971' },
        Locations: [
          {
            StateName: 'PENNSYLVANIA',
            CountyName: 'Mercer',
            SpecificLocation: 'Oakridge; 100 Market St.',
          },
        ],
        Title: 'Oakridge Historic Courthouse',
      },
    },
    {
      ItemNumber: 2,
      Asset: {
        NRHP_ID: '82001455',
        PairedAssetID: '66666666-7777-8888-9999-000000000000',
        AssetID: 'ffffffff-1111-2222-3333-444444444444',
        AssetType: 'National Register File',
        ImageCreateDateTime: '09/14/1982 12:00:00 AM',
        Locations: [
          {
            StateName: 'PENNSYLVANIA',
            CountyName: 'Chester',
            SpecificLocation: 'Cedar Creek Rd.',
          },
        ],
        Title: 'Cedar Creek Stone Mill',
      },
    },
  ],
};

describe('nps-nrhp pure helpers', () => {
  it('resolves state abbreviations, names, and FIPS codes and normalizes counties', () => {
    expect(resolveUsStateFips('PA')).toEqual({ code: 'PA', name: 'Pennsylvania', fips: 42 });
    expect(resolveUsStateFips('california')).toEqual({ code: 'CA', name: 'California', fips: 6 });
    expect(resolveUsStateFips('06')).toEqual({ code: 'CA', name: 'California', fips: 6 });
    expect(resolveUsStateFips('11')).toEqual({ code: 'DC', name: 'District of Columbia', fips: 11 });
    expect(() => resolveUsStateFips('Narnia')).toThrow(/Unrecognized U\.S\. state/);

    expect(normalizeCountyFilter('Mercer County')).toBe('mercer');
    expect(normalizeCountyFilter('Orleans Parish')).toBe('orleans');
    expect(normalizeCountyFilter('  Fairfax  ')).toBe('fairfax');
  });

  it('builds NRHP search payloads with single and combined operands', () => {
    const queryOnly = buildNpsNrhpSearchPayload({ query: 'Courthouse', page: 1, pageSize: 10 });
    expect(queryOnly.Operand).toEqual({
      Term: 'Name',
      ContainsType: 'AllWords',
      Attribute: 'Courthouse',
    });

    const withState = buildNpsNrhpSearchPayload({
      query: 'Courthouse',
      stateEntry: resolveUsStateFips('PA'),
      page: 2,
      pageSize: 25,
    });
    expect(withState.Operand).toEqual({
      Operator: 'AND',
      LeftOperand: { Term: 'Name', ContainsType: 'AllWords', Attribute: 'Courthouse' },
      RightOperand: { Term: 'StateAndCounty', MatchType: 'Exact', Attribute: '42' },
    });

    const refOnly = buildNpsNrhpSearchPayload({ referenceNumber: '71000702', page: 1, pageSize: 5 });
    expect(refOnly.Operand).toEqual({
      Term: 'ReferenceNumber',
      MatchType: 'Exact',
      Attribute: '71000702',
    });

    const bare = buildNpsNrhpSearchPayload({ page: 1, pageSize: 5 });
    expect(bare.Operand).toBeUndefined();
  });

  it('parses NRHP assets, applies county filtering, formats citations, and rejects errors', () => {
    const parsed = parseNpsNrhpSearchResponse(SAMPLE_NPS_RESPONSE, {
      query: 'Courthouse',
      state: 'Pennsylvania',
      county: null,
      page: 1,
      limit: 10,
    });
    expect(parsed.total_count).toBe(2);
    expect(parsed.results[0]).toMatchObject({
      reference_number: '71000702',
      title: 'Oakridge Historic Courthouse',
      state: 'PENNSYLVANIA',
      county: 'Mercer',
      specific_location: 'Oakridge; 100 Market St.',
      listed_date: '05/27/1971',
      detail_url: 'https://npgallery.nps.gov/AssetDetail/NRIS/71000702',
      pdf_url: 'https://npgallery.nps.gov/GetAsset/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      photo_url: 'https://npgallery.nps.gov/GetAsset/11111111-2222-3333-4444-555555555555',
    });
    expect(parsed.results[0]?.citation).toContain(
      'Ref. #71000702, Mercer County, Pennsylvania, listed 05/27/1971'
    );
    expect(parsed.results[1]?.listed_date).toBe('09/14/1982');

    // County filter narrows to matching county and updates total_count
    const countyFiltered = parseNpsNrhpSearchResponse(SAMPLE_NPS_RESPONSE, {
      query: 'Courthouse',
      state: 'Pennsylvania',
      county: 'Mercer County',
      page: 1,
      limit: 10,
    });
    expect(countyFiltered.total_count).toBe(1);
    expect(countyFiltered.results).toHaveLength(1);
    expect(countyFiltered.results[0]?.reference_number).toBe('71000702');

    // Limit cap
    const capped = parseNpsNrhpSearchResponse(SAMPLE_NPS_RESPONSE, {
      query: 'Courthouse',
      state: null,
      county: null,
      page: 1,
      limit: 1,
    });
    expect(capped.results).toHaveLength(1);

    // Fallback asset parsing variants
    const fallbackAsset = parseNpsNrhpAsset({
      AssetID: 'guid-only-1',
      ImageCreateDate: { Text: '20130130' },
      Locations: [{ StateName: 'DISTRICT OF COLUMBIA' }],
    });
    expect(fallbackAsset).toMatchObject({
      reference_number: 'guid-only-1',
      title: '(untitled NRHP property)',
      listed_date: '20130130',
      detail_url: 'https://npgallery.nps.gov/AssetDetail/guid-only-1',
      pdf_url: 'https://npgallery.nps.gov/GetAsset/guid-only-1',
      photo_url: null,
    });
    expect(fallbackAsset?.citation).toContain('District of Columbia');

    expect(parseNpsNrhpAsset(null)).toBeNull();
    expect(parseNpsNrhpAsset({})).toBeNull();

    // Non-record rows & missing assets skipped cleanly
    const sparse = parseNpsNrhpSearchResponse(
      { Results: ['bad', { Asset: {} }, { Asset: { ReferenceNumber: '99000001', Title: 'Barn' } }] },
      { query: 'Barn', state: null, county: null, page: 1, limit: 10 }
    );
    expect(sparse.total_count).toBe(3);
    expect(sparse.results).toHaveLength(1);

    // County filter skips assets lacking a county name
    const noCountyFiltered = parseNpsNrhpSearchResponse(
      { Results: [{ Asset: { NRHP_ID: '99000002', Title: 'Unlocated Mill' } }] },
      { query: 'Mill', state: null, county: 'Mercer', page: 1, limit: 10 }
    );
    expect(noCountyFiltered.results).toHaveLength(0);

    // Error handling
    expect(() =>
      parseNpsNrhpSearchResponse('bad', { query: 'x', state: null, county: null, page: 1, limit: 10 })
    ).toThrow(/non-object JSON/);
    expect(() =>
      parseNpsNrhpSearchResponse(
        { ErrorMessage: 'Invalid operand cast' },
        { query: 'x', state: null, county: null, page: 1, limit: 10 }
      )
    ).toThrow(/NPS NPGallery API error: Invalid operand cast/);
    expect(() =>
      parseNpsNrhpSearchResponse({}, { query: 'x', state: null, county: null, page: 1, limit: 10 })
    ).toThrow(/unexpected JSON response shape/);

    expect(
      formatNpsNrhpCitation({
        title: 'Old Bridge',
        referenceNumber: '',
        county: null,
        state: null,
        listedDate: null,
        detailUrl: 'https://npgallery.nps.gov/AssetDetail/1',
      })
    ).toBe(
      '"Old Bridge", National Register of Historic Places, National Park Service NPGallery (https://npgallery.nps.gov/AssetDetail/1).'
    );
  });
});

describe('kinloom nps-nrhp CLI subcommands', () => {
  it('handles help, missing args, invalid state/ref, and unknown subcommands', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('{}', { status: 200 }));
    expect((await runNpsNrhpCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom nps-nrhp');

    expect((await runNpsNrhpCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect((await runNpsNrhpCommand(['ref', '--help'], ctx)).exitCode).toBe(0);

    expect((await runNpsNrhpCommand(['search'], ctx)).exitCode).toBe(2);
    expect((await runNpsNrhpCommand(['search', 'Courthouse', '--state', 'ZZ'], ctx)).exitCode).toBe(2);
    expect((await runNpsNrhpCommand(['ref'], ctx)).exitCode).toBe(2);
    expect((await runNpsNrhpCommand(['ref', 'bad/ref!'], ctx)).exitCode).toBe(2);
    expect((await runNpsNrhpCommand(['nope'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'nope'");
  });

  it('runs search and ref subcommands in text and JSON modes and detects anti-bot challenges', async () => {
    const sentBodies: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toBe(NPS_NPGALLERY_SEARCH_URL);
      expect(init?.method).toBe('POST');
      sentBodies.push(typeof init?.body === 'string' ? init.body : '');
      return new Response(JSON.stringify(SAMPLE_NPS_RESPONSE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const { ctx, stdout } = makeCaptureCtx(fetchImpl);
    expect(
      (
        await runNpsNrhpCommand(
          ['search', 'Courthouse', '--state', 'PA', '--county', 'Mercer', '--limit', '5'],
          ctx
        )
      ).exitCode
    ).toBe(0);
    const outText = stdout.join('\n');
    expect(outText).toContain('NPS NRHP: 1 listing(s) for "Courthouse" (Mercer County, Pennsylvania)');
    expect(outText).toContain('[71000702] Oakridge Historic Courthouse');
    expect(outText).toContain('PDF: https://npgallery.nps.gov/GetAsset/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(outText).toContain(
      'Photo: https://npgallery.nps.gov/GetAsset/11111111-2222-3333-4444-555555555555'
    );
    expect(JSON.parse(sentBodies[0] ?? '{}')).toMatchObject({ PageSize: 50, SearchType: 'NRHP' });

    stdout.length = 0;
    expect((await runNpsNrhpCommand(['find', '--query', 'Courthouse', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ total_count: 2, page: 1 });

    stdout.length = 0;
    expect((await runNpsNrhpCommand(['ref', '71000702'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Oakridge Historic Courthouse [NRHP #71000702]');
    expect(stdout.join('\n')).toContain('Citation:');

    stdout.length = 0;
    expect((await runNpsNrhpCommand(['get', '71000702', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ reference_number: '71000702' });

    // Minimal asset exercises text-mode fallbacks without state/county/location/pdf/photo
    const minimalCtx = makeCaptureCtx(
      async () =>
        new Response(
          JSON.stringify({
            ResultCount: 1,
            Results: [{ Asset: { NRHP_ID: '99000009', Title: 'Plain Cabin' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    expect((await runNpsNrhpCommand(['search', 'Plain Cabin'], minimalCtx.ctx)).exitCode).toBe(0);
    expect(minimalCtx.stdout.join('\n')).toContain('- [99000009] Plain Cabin');
    expect(minimalCtx.stdout.join('\n')).not.toContain('PDF:');
    minimalCtx.stdout.length = 0;
    expect((await runNpsNrhpCommand(['ref', '99000009'], minimalCtx.ctx)).exitCode).toBe(0);
    expect(minimalCtx.stdout.join('\n')).toContain('Location: unknown');
    expect(minimalCtx.stdout.join('\n')).toContain('Listed: unknown');

    // Ref not found returns exit 1
    const emptyCtx = makeCaptureCtx(
      async () =>
        new Response(JSON.stringify({ ResultCount: 0, Results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );
    expect((await runNpsNrhpCommand(['lookup', '99999999'], emptyCtx.ctx)).exitCode).toBe(1);
    expect(emptyCtx.stderr.join('\n')).toContain('listing not found');

    // Cloudflare 403 challenge fails immediately with zero retries
    let calls = 0;
    const cfCtx = makeCaptureCtx(async () => {
      calls += 1;
      return new Response('<html><title>Just a moment...</title></html>', {
        status: 403,
        headers: { 'cf-mitigated': 'challenge' },
      });
    });
    expect((await runNpsNrhpCommand(['search', 'Courthouse'], cfCtx.ctx)).exitCode).toBe(1);
    expect(calls).toBe(1);
    expect(cfCtx.stderr.join('\n')).toContain('anti-bot challenge');
  });
});

describe('nps-nrhp Hegel + NetEm property tests', () => {
  it('passes shared Hegel + NetEm suite for nps-nrhp search and ref', async () => {
    const searchReport = await runClientHegelNetemSuite({
      name: 'nps-nrhp-search',
      handler: runNpsNrhpCommand,
      buildArgs: (query) => ['search', query, '--state', 'PA', '--limit', '5', '--json'],
      probeArgs: ['search', 'Oakridge Courthouse', '--state', 'PA', '--limit', '5', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_NPS_RESPONSE), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 4,
    });
    expect(searchReport.totalityCases).toBe(12);
    expect(searchReport.antiBotCases).toBe(10);

    const refReport = await runClientHegelNetemSuite({
      name: 'nps-nrhp-ref',
      handler: runNpsNrhpCommand,
      buildArgs: (query) => ['ref', query, '--json'],
      probeArgs: ['ref', '71000702', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_NPS_RESPONSE), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 4,
    });
    expect(refReport.totalityCases).toBe(12);
    expect(refReport.antiBotCases).toBe(10);
  }, 30_000);

  it('proves state FIPS resolution and county filtering invariants under Hegel inputs', () => {
    hegel.test(
      (tc) => {
        const stateCode = tc.draw(
          gs.sampledFrom(['AL', 'CA', 'DC', 'MI', 'NY', 'OH', 'PA', 'TX', 'VA', 'WA'])
        );
        const county = tc.draw(gs.sampledFrom(['Mercer', 'Chester', 'Unmatched']));
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 5 }));
        const stateEntry = resolveUsStateFips(stateCode);
        const payload = buildNpsNrhpSearchPayload({
          query: tc.draw(genealogyQueryGen()).trim() || 'Courthouse',
          stateEntry,
          page: 1,
          pageSize: limit,
        });
        expect(payload.SearchType).toBe('NRHP');
        expect(payload.Branding).toBe('NRHP');

        const parsed = parseNpsNrhpSearchResponse(SAMPLE_NPS_RESPONSE, {
          query: 'Courthouse',
          state: stateEntry.name,
          county,
          page: 1,
          limit,
        });
        expect(parsed.results.length).toBeLessThanOrEqual(limit);
        for (const rec of parsed.results) {
          expect(rec.county?.toLowerCase()).toContain(county.toLowerCase());
        }
      },
      buildHegelSettings({ testCases: 20 })
    );
  });

  it('proves bounded retries under NetEm storms and totality under corrupted JSON', async () => {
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
        const env = createNetemContext({
          faults,
          onExhausted: 'passthrough',
          maxCalls: 6,
          baseFetch: async () =>
            new Response(JSON.stringify(SAMPLE_NPS_RESPONSE), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
        });
        const outcome = await runNpsNrhpCommand(['search', 'Jane Doe House', '--json'], env.ctx);
        expect(env.callLimitExceeded).toBe(false);
        expect(env.calls.length).toBeLessThanOrEqual(4);
        expect(env.totalSimulatedDelayMs).toBeGreaterThan(0);
        expect(outcome.exitCode).toBe(failCount < 4 ? 0 : 1);
      },
      buildHegelSettings({ testCases: 14 })
    );

    await hegel.testAsync(
      async (tc) => {
        const body = tc.draw(corruptedJsonPayloadGen());
        const env = createNetemContext({
          baseFetch: async () =>
            new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
        });
        const outcome = await runNpsNrhpCommand(['search', 'Alden Mercer', '--json'], env.ctx);
        expect(outcome.exitCode === 0 || outcome.exitCode === 1).toBe(true);
      },
      buildHegelSettings({ testCases: 16 })
    );
  });
});
