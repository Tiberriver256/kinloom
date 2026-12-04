import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedJsonPayloadGen,
  genealogyQueryGen,
  netemFaultScheduleGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import { createNetemContext, type NetemAtomicFault } from '../testing/netem.js';
import {
  buildDplaSearchParams,
  buildDplaWebSearchUrl,
  DPLA_API_BASE,
  formatDplaCitation,
  normalizeDplaHub,
  normalizeDplaState,
  parseDplaDoc,
  parseDplaItemResponse,
  parseDplaSearchResponse,
  redactDplaSecret,
  resolveDplaApiKey,
  runDplaCommand,
  validateDplaItemId,
} from './dpla.js';

function makeCaptureCtx(fetchImpl: typeof fetch, env: NodeJS.ProcessEnv = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env,
    fetchImpl,
    sleepFn: async () => {},
  });
  return { ctx, stdout, stderr };
}

const SAMPLE_DPLA_DOC = {
  id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  isShownAt: 'https://archive.example.org/items/mercer-plat-1888',
  object: 'https://archive.example.org/thumbs/mercer-plat-1888.jpg',
  dataProvider: 'Cedar Creek Historical Society',
  provider: {
    name: 'Michigan Service Hub',
    '@id': 'http://dp.la/api/contributor/michigan',
  },
  rights: 'No Copyright - United States',
  sourceResource: {
    title: ['Cedar Creek Township Plat Map, 1888'],
    creator: ['Alden Mercer'],
    date: [{ displayDate: '1888', begin: '1888', end: '1888' }],
    spatial: [{ name: 'Cedar Creek, Michigan', state: 'Michigan' }],
    type: ['image'],
    subject: [{ name: 'Plat maps' }, { name: 'Michigan' }],
    description: ['Hand-colored township plat showing mill parcels along Cedar Creek.'],
  },
};

const SAMPLE_SEARCH_RESPONSE = {
  count: 14,
  start: 0,
  limit: 10,
  docs: [SAMPLE_DPLA_DOC],
};

describe('dpla pure helpers', () => {
  it('resolves and redacts API keys cleanly without leaking raw or encoded secrets', () => {
    expect(resolveDplaApiKey('cli-key-1', { DPLA_API_KEY: 'env-key-2' })).toBe('cli-key-1');
    expect(resolveDplaApiKey(undefined, { DPLA_API_KEY: '  env-key-2  ' })).toBe('env-key-2');
    expect(() => resolveDplaApiKey(undefined, {})).toThrow(/curl -X POST https:\/\/api\.dp\.la\/v2\/api_key/);

    const key = 'kl_secret+key/42=test';
    const encoded = encodeURIComponent(key);
    const leaked = `HTTP 500 for ${DPLA_API_BASE}?q=Mercer&api_key=${encoded} (raw=${key})`;
    const redacted = redactDplaSecret(leaked, key);
    expect(redacted).not.toContain(key);
    expect(redacted).not.toContain(encoded);
    expect(redacted).toContain('api_key=[REDACTED]');
    expect(redactDplaSecret('api_key=abc123456 failed')).toBe('api_key=[REDACTED] failed');
  });

  it('normalizes hubs, states, search params, item IDs, and web URLs', () => {
    expect(normalizeDplaHub('michigan')).toBe('Michigan Service Hub');
    expect(normalizeDplaHub('calisphere')).toBe('Calisphere');
    expect(normalizeDplaHub('Digital Commonwealth')).toBe('Digital Commonwealth');
    expect(normalizeDplaHub('Custom Regional Hub')).toBe('Custom Regional Hub');
    expect(normalizeDplaHub('   ')).toBeUndefined();

    expect(normalizeDplaState('mi')).toBe('Michigan');
    expect(normalizeDplaState('NY')).toBe('New York');
    expect(normalizeDplaState('Ohio')).toBe('Ohio');
    expect(normalizeDplaState('')).toBeUndefined();

    const params = buildDplaSearchParams({
      query: 'Alden Mercer',
      hub: 'empire',
      state: 'NY',
      startYear: '1870',
      endYear: '1910',
      limit: 25,
      page: 2,
    });
    expect(params.get('q')).toBe('Alden Mercer');
    expect(params.get('provider.name')).toBe('Empire State Digital Network');
    expect(params.get('sourceResource.spatial.state')).toBe('New York');
    expect(params.get('sourceResource.date.after')).toBe('1870-01-01');
    expect(params.get('sourceResource.date.before')).toBe('1910-12-31');
    expect(params.get('page_size')).toBe('25');
    expect(params.get('page')).toBe('2');

    expect(() =>
      buildDplaSearchParams({ query: 'Mercer', startYear: '1920', endYear: '1880', limit: 10, page: 1 })
    ).toThrow(/--start-year \(1920\) must be <= --end-year \(1880\)/);
    expect(() => buildDplaSearchParams({ query: 'Mercer', startYear: '18x0', limit: 10, page: 1 })).toThrow(
      /Invalid --start-year/
    );

    const webUrl = buildDplaWebSearchUrl({ query: 'Clara Vance', hub: 'ohio', state: 'OH' });
    expect(webUrl).toBe('https://dp.la/search?q=Clara+Vance&partner=Ohio+Digital+Network&state=Ohio');
    expect(webUrl).not.toContain('api_key');

    expect(validateDplaItemId('abc123_def-456')).toBe('abc123_def-456');
    expect(() => validateDplaItemId('')).toThrow(/Invalid DPLA item id/);
    expect(() => validateDplaItemId('../secret')).toThrow(/Invalid DPLA item id/);
    expect(() => validateDplaItemId('id/with/slash')).toThrow(/Invalid DPLA item id/);
  });

  it('parses DPLA search and item documents across field shape variants', () => {
    const parsedSearch = parseDplaSearchResponse(SAMPLE_SEARCH_RESPONSE, {
      query: 'Alden Mercer',
      page: 1,
      limit: 10,
      webUrl: 'https://dp.la/search?q=Alden+Mercer',
    });
    expect(parsedSearch.count).toBe(14);
    expect(parsedSearch.results[0]).toMatchObject({
      id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
      title: 'Cedar Creek Township Plat Map, 1888',
      creators: ['Alden Mercer'],
      date_display: '1888',
      hub: 'Michigan Service Hub',
      data_provider: 'Cedar Creek Historical Society',
      states: ['Michigan'],
      types: ['image'],
      subjects: ['Plat maps', 'Michigan'],
    });
    expect(parsedSearch.results[0]?.citation).toContain('via Michigan Service Hub');

    // Alternate field shapes: string date, begin-end range, single object provider, missing id skipped
    const altDoc = parseDplaDoc({
      id: 'alt-1',
      provider: 'Digital Commonwealth',
      dataProvider: { name: 'Digital Commonwealth' },
      sourceResource: {
        title: 'Harbor Ledger',
        creator: [{ name: 'Clara Vance' }],
        date: { begin: '1850', end: '1860' },
        spatial: [null, { name: 'Massachusetts' }, { name: 'Massachusetts' }],
        rights: 'Public Domain',
      },
    });
    expect(altDoc?.date_display).toBe('1850-1860');
    expect(altDoc?.states).toEqual(['Massachusetts']);
    expect(altDoc?.rights).toBe('Public Domain');
    expect(altDoc?.citation).not.toContain('via Digital Commonwealth');

    const stringDateDoc = parseDplaDoc({
      id: 'alt-2',
      sourceResource: {
        date: '1875',
      },
    });
    expect(stringDateDoc?.title).toBe('(untitled DPLA item)');
    expect(stringDateDoc?.date_display).toBe('1875');

    const arrayStringDateDoc = parseDplaDoc({
      id: 'alt-3',
      sourceResource: {
        date: ['   ', 'circa 1890'],
      },
    });
    expect(arrayStringDateDoc?.date_display).toBe('circa 1890');

    const beginOnlyDoc = parseDplaDoc({
      id: 'alt-4',
      sourceResource: {
        date: [{ begin: '1905' }],
      },
    });
    expect(beginOnlyDoc?.date_display).toBe('1905');

    const emptyFieldsDoc = parseDplaDoc({
      id: 'alt-5',
      provider: { name: '   ' },
      dataProvider: '   ',
      sourceResource: {
        title: '   ',
        creator: ['   ', { name: '   ' }, 42],
        date: [null, {}, { begin: '   ', end: '   ' }],
        spatial: [{}],
      },
    });
    expect(emptyFieldsDoc?.date_display).toBeNull();
    expect(emptyFieldsDoc?.hub).toBeNull();
    expect(emptyFieldsDoc?.data_provider).toBeNull();
    expect(emptyFieldsDoc?.creators).toEqual([]);
    expect(emptyFieldsDoc?.states).toEqual([]);

    expect(parseDplaDoc(null)).toBeNull();
    expect(parseDplaDoc({ id: '   ' })).toBeNull();
    expect(
      parseDplaSearchResponse(
        { docs: [null, SAMPLE_DPLA_DOC] },
        { query: 'x', page: 1, limit: 10, webUrl: 'https://dp.la/search?q=x' }
      ).count
    ).toBe(2);

    expect(parseDplaItemResponse({ docs: [SAMPLE_DPLA_DOC] }, 'a1b2c3d4e5f60718293a4b5c6d7e8f90').id).toBe(
      'a1b2c3d4e5f60718293a4b5c6d7e8f90'
    );
    expect(parseDplaItemResponse(SAMPLE_DPLA_DOC, 'a1b2c3d4e5f60718293a4b5c6d7e8f90').id).toBe(
      'a1b2c3d4e5f60718293a4b5c6d7e8f90'
    );
    expect(() => parseDplaItemResponse({ docs: [] }, 'missing')).toThrow(/DPLA item not found: missing/);
    expect(() => parseDplaItemResponse({}, 'missing')).toThrow(/DPLA item not found: missing/);
    expect(() => parseDplaItemResponse('bad', 'missing')).toThrow(/non-object JSON/);
    expect(() =>
      parseDplaSearchResponse({}, { query: 'x', page: 1, limit: 10, webUrl: 'https://dp.la/search?q=x' })
    ).toThrow(/unexpected JSON response shape/);

    expect(
      formatDplaCitation({
        title: 'Ledger',
        creators: [],
        dateDisplay: null,
        dataProvider: null,
        hub: null,
        dplaUrl: 'https://dp.la/item/1',
      })
    ).toBe('"Ledger", Digital Public Library of America (https://dp.la/item/1).');
  });
});

describe('kinloom dpla CLI subcommands', () => {
  it('handles help, unknown subcommand, missing API key, and missing query cleanly', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('{}', { status: 200 }));
    expect((await runDplaCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom dpla');
    expect(stdout.join('\n')).toContain('DPLA_API_KEY');

    expect((await runDplaCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect((await runDplaCommand(['item', '--help'], ctx)).exitCode).toBe(0);

    expect((await runDplaCommand(['search'], ctx)).exitCode).toBe(2);
    expect((await runDplaCommand(['item'], ctx)).exitCode).toBe(2);
    expect((await runDplaCommand(['badcmd'], ctx)).exitCode).toBe(2);

    stderr.length = 0;
    expect((await runDplaCommand(['search', 'Alden Mercer'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain('Missing DPLA API key');
    expect(stderr.join('\n')).toContain('https://api.dp.la/v2/api_key/');
  });

  it('runs search and item commands in text and JSON modes and never leaks API key on errors', async () => {
    const requestedUrls: string[] = [];
    const secretKey = 'kl_unit_secret_dpla_998877';
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes('/v2/items/a1b2c3d4e5f60718293a4b5c6d7e8f90')) {
        return new Response(JSON.stringify({ count: 1, docs: [SAMPLE_DPLA_DOC] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(SAMPLE_SEARCH_RESPONSE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const { ctx, stdout, stderr } = makeCaptureCtx(fetchImpl, { DPLA_API_KEY: secretKey });
    expect(
      (
        await runDplaCommand(
          [
            'search',
            'Alden Mercer',
            '--hub',
            'Michigan Service Hub',
            '--state',
            'MI',
            '--start-year',
            '1880',
            '--end-year',
            '1900',
          ],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(requestedUrls[0]).toContain(`api_key=${secretKey}`);
    expect(stdout.join('\n')).toContain('Cedar Creek Township Plat Map, 1888');
    expect(stdout.join('\n')).not.toContain(secretKey);

    stdout.length = 0;
    expect((await runDplaCommand(['find', '--query', 'Alden Mercer', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ count: 14, page: 1 });
    expect(stdout.join('\n')).not.toContain(secretKey);

    stdout.length = 0;
    expect((await runDplaCommand(['item', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Creators: Alden Mercer');
    expect(stdout.join('\n')).toContain('Citation: Alden Mercer');
    expect(stdout.join('\n')).not.toContain(secretKey);

    stdout.length = 0;
    expect(
      (
        await runDplaCommand(
          ['get', 'a1b2c3d4e5f60718293a4b5c6d7e8f90', '--api-key', 'cli_override_secret', '--json'],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' });
    expect(stdout.join('\n')).not.toContain('cli_override_secret');

    // Error response MUST redact the API key from stderr!
    const errCtx = makeCaptureCtx(
      async () => new Response('Forbidden', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
      { DPLA_API_KEY: secretKey }
    );
    expect((await runDplaCommand(['search', 'Alden Mercer'], errCtx.ctx)).exitCode).toBe(1);
    expect(errCtx.stderr.join('\n')).toContain('anti-bot challenge');
    expect(errCtx.stderr.join('\n')).not.toContain(secretKey);
    expect(errCtx.stderr.join('\n')).toContain('api_key=[REDACTED]');

    // Minimal item exercises text-mode fallbacks when optional fields are absent
    const minCtx = makeCaptureCtx(
      async () =>
        new Response(
          JSON.stringify({ count: 1, docs: [{ id: 'min-1', sourceResource: { title: ['Plain Note'] } }] }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        ),
      { DPLA_API_KEY: secretKey }
    );
    expect((await runDplaCommand(['search', 'Plain'], minCtx.ctx)).exitCode).toBe(0);
    expect(minCtx.stdout.join('\n')).toContain('https://dp.la/item/min-1');
    minCtx.stdout.length = 0;
    expect((await runDplaCommand(['item', 'min-1'], minCtx.ctx)).exitCode).toBe(0);
    expect(minCtx.stdout.join('\n')).toContain('Date: unknown');
    expect(minCtx.stdout.join('\n')).toContain('Hub: unknown');

    // Non-RecordRuntimeError generic error still exits 1 and redacts secret
    const genericErrStderr: string[] = [];
    const genericErrCtx = createRecordContext({
      io: {
        stdout: () => {
          throw new Error(`boom api_key=${secretKey}`);
        },
        stderr: (line) => genericErrStderr.push(line),
      },
      env: { DPLA_API_KEY: secretKey },
      fetchImpl,
      sleepFn: async () => {},
    });
    expect((await runDplaCommand(['search', 'Alden Mercer'], genericErrCtx)).exitCode).toBe(1);
    expect(genericErrStderr.join('\n')).not.toContain(secretKey);
    expect(genericErrStderr.join('\n')).toContain('api_key=[REDACTED]');

    // Broken pipe exits 0 silently
    const pipeCtx = createRecordContext({
      io: {
        stdout: () => {
          const e = new Error('write EPIPE');
          Object.assign(e, { code: 'EPIPE' });
          throw e;
        },
        stderr: (line) => stderr.push(line),
      },
      env: { DPLA_API_KEY: secretKey },
      fetchImpl,
      sleepFn: async () => {},
    });
    expect((await runDplaCommand(['search', 'Alden Mercer'], pipeCtx)).exitCode).toBe(0);
  });
});

describe('dpla Hegel + NetEm property tests', () => {
  it('passes shared Hegel + NetEm suite for dpla search and item', async () => {
    const searchReport = await runClientHegelNetemSuite({
      name: 'dpla-search',
      handler: runDplaCommand,
      buildArgs: (query, years) => [
        'search',
        query,
        '--start-year',
        String(years.from),
        '--end-year',
        String(years.to),
        '--limit',
        '5',
        '--json',
      ],
      probeArgs: ['search', 'Alden Mercer', '--hub', 'Calisphere', '--limit', '5', '--json'],
      baseEnv: { DPLA_API_KEY: 'dpla_fixture_base_key_01' },
      secretEnvVars: ['DPLA_API_KEY', 'KINLOOM_API_KEY'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_SEARCH_RESPONSE), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 4,
    });
    expect(searchReport.totalityCases).toBe(12);
    expect(searchReport.secretHygieneCases).toBe(12);
    expect(searchReport.antiBotCases).toBe(10);

    const itemReport = await runClientHegelNetemSuite({
      name: 'dpla-item',
      handler: runDplaCommand,
      buildArgs: (query) => ['item', query, '--json'],
      probeArgs: ['item', 'a1b2c3d4e5f60718293a4b5c6d7e8f90', '--json'],
      baseEnv: { DPLA_API_KEY: 'dpla_fixture_base_key_02' },
      secretEnvVars: ['DPLA_API_KEY', 'KINLOOM_API_KEY'],
      baseFetch: async () =>
        new Response(JSON.stringify({ count: 1, docs: [SAMPLE_DPLA_DOC] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 4,
    });
    expect(itemReport.totalityCases).toBe(12);
    expect(itemReport.secretHygieneCases).toBe(12);
    expect(itemReport.antiBotCases).toBe(10);
  }, 30_000);

  it('proves secret redaction across arbitrary --api-key and env keys under NetEm faults', async () => {
    await hegel.testAsync(
      async (tc) => {
        const rawToken = tc.draw(
          gs.text({
            minSize: 10,
            maxSize: 22,
            alphabet: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_+=',
          }),
          'apiKey'
        );
        const secretKey = `dpla_prop_${rawToken}`;
        const viaCliFlag = tc.draw(gs.booleans(), 'viaCliFlag');
        const faults = tc.draw(netemFaultScheduleGen({ minSize: 1, maxSize: 3 }), 'faults');
        const corruptedBody = tc.draw(corruptedJsonPayloadGen(), 'corruptedBody');
        const query = tc.draw(genealogyQueryGen(), 'query');

        const env = createNetemContext({
          faults,
          maxCalls: 8,
          env: viaCliFlag ? {} : { DPLA_API_KEY: secretKey },
          baseFetch: async () =>
            new Response(corruptedBody, {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
        });

        const args = viaCliFlag
          ? ['search', query || 'Hendrik Bakker', '--api-key', secretKey, '--json']
          : ['search', query || 'Hendrik Bakker', '--json'];
        const outcome = await runDplaCommand(args, env.ctx);
        expect(Number.isInteger(outcome.exitCode)).toBe(true);

        const combined = `${env.stdout.join('\n')}\n${env.stderr.join('\n')}`;
        expect(combined).not.toContain(secretKey);
        expect(combined).not.toContain(encodeURIComponent(secretKey));
      },
      buildHegelSettings({ testCases: 20 })
    );
  });

  it('proves bounded retries and virtual delay under NetEm retryable storms', async () => {
    const stormFaultGen: gs.PrintableGenerator<NetemAtomicFault> = gs.oneOf(
      gs.just<NetemAtomicFault>({ kind: 'http_status', status: 503 }),
      gs.just<NetemAtomicFault>({ kind: 'http_status', status: 429, retryAfter: '2' }),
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
          env: { DPLA_API_KEY: 'dpla_storm_secret_key' },
          baseFetch: async () =>
            new Response(JSON.stringify(SAMPLE_SEARCH_RESPONSE), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
        });
        const outcome = await runDplaCommand(['search', 'Matti Virtanen', '--json'], env.ctx);
        expect(env.callLimitExceeded).toBe(false);
        expect(env.calls.length).toBeLessThanOrEqual(4);
        expect(env.totalSimulatedDelayMs).toBeGreaterThan(0);
        expect(outcome.exitCode).toBe(failCount < 4 ? 0 : 1);
        expect(`${env.stdout.join('\n')}\n${env.stderr.join('\n')}`).not.toContain('dpla_storm_secret_key');
      },
      buildHegelSettings({ testCases: 14 })
    );
  });
});
