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
  buildWikimediaFilePageUrl,
  buildWikimediaFileUrl,
  buildWikimediaSearchUrl,
  classifyWikimediaLicense,
  formatWikimediaCitation,
  normalizeWikimediaFileTitle,
  parseWikimediaFileResponse,
  parseWikimediaSearchResponse,
  runWikimediaCommand,
  WIKIMEDIA_API_BASE,
  WIKIMEDIA_USER_AGENT,
} from './wikimedia.js';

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

const SAMPLE_SEARCH_PAYLOAD = {
  batchcomplete: '',
  continue: { sroffset: 2, continue: '-||' },
  query: {
    searchinfo: { totalhits: 42 },
    search: [
      {
        ns: 6,
        title: 'File:Oakridge Courthouse 1894.jpg',
        pageid: 10042,
        size: 1204,
        wordcount: 112,
        snippet: 'Historic <span class="searchmatch">Courthouse</span> photograph by Alden Mercer.',
        timestamp: '2024-03-11T10:15:00Z',
      },
      {
        ns: 6,
        title: 'File:Cedar Creek Bridge 1902.tif',
        pageid: 10043,
        size: 980,
        wordcount: 64,
        snippet: '',
        timestamp: '2023-07-04T08:00:00Z',
      },
    ],
  },
};

const SAMPLE_FILE_PAYLOAD = {
  batchcomplete: '',
  query: {
    pages: {
      '10042': {
        pageid: 10042,
        ns: 6,
        title: 'File:Oakridge Courthouse 1894.jpg',
        imagerepository: 'local',
        imageinfo: [
          {
            timestamp: '2024-03-11T10:15:00Z',
            user: 'AldenMercerArchivist',
            size: 2450120,
            width: 3200,
            height: 2400,
            mime: 'image/jpeg',
            url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Oakridge_Courthouse_1894.jpg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Oakridge_Courthouse_1894.jpg',
            extmetadata: {
              Artist: {
                value: '<a href="//commons.wikimedia.org/wiki/User:AldenMercer">Alden Mercer</a>',
                source: 'commons-desc-page',
              },
              DateTimeOriginal: { value: '1894-06-15', source: 'commons-desc-page' },
              ImageDescription: {
                value: '<p>East facade of the <b>Oakridge Courthouse</b> in 1894.</p>',
                source: 'commons-desc-page',
              },
              Credit: { value: '<span>Municipal Archive Scan</span>', source: 'commons-desc-page' },
              LicenseShortName: { value: 'Public domain', source: 'commons-desc-page' },
              License: { value: 'pd', source: 'commons-templates' },
              LicenseUrl: {
                value: 'https://creativecommons.org/publicdomain/mark/1.0/',
                source: 'commons-desc-page',
              },
              UsageTerms: { value: 'Public domain', source: 'commons-desc-page' },
              Copyrighted: { value: 'False', source: 'commons-desc-page' },
              AttributionRequired: { value: 'false', source: 'commons-desc-page' },
            },
          },
        ],
      },
    },
  },
};

describe('wikimedia pure helpers', () => {
  it('normalizes file titles and builds valid Wikimedia Commons API and wiki URLs', () => {
    expect(normalizeWikimediaFileTitle('Oakridge_Courthouse.jpg')).toBe('File:Oakridge_Courthouse.jpg');
    expect(normalizeWikimediaFileTitle('file:Oakridge Courthouse.jpg')).toBe('File:Oakridge Courthouse.jpg');
    expect(() => normalizeWikimediaFileTitle('File:   ')).toThrow(/Missing Wikimedia Commons file title/);

    expect(buildWikimediaFilePageUrl('File:Oakridge Courthouse 1894.jpg')).toBe(
      'https://commons.wikimedia.org/wiki/File:Oakridge_Courthouse_1894.jpg'
    );

    const searchUrl = buildWikimediaSearchUrl({ query: 'Oakridge Courthouse', limit: 5, offset: 10 });
    expect(searchUrl).toContain(WIKIMEDIA_API_BASE);
    expect(searchUrl).toContain('srnamespace=6');
    expect(searchUrl).toContain('srlimit=5');
    expect(searchUrl).toContain('sroffset=10');

    const fileUrl = buildWikimediaFileUrl('File:Oakridge_Courthouse_1894.jpg');
    expect(fileUrl).toContain('prop=imageinfo');
    expect(fileUrl).toContain('extmetadata');
  });

  it('classifies PD, CC0, open CC, restricted, and unknown licenses accurately', () => {
    expect(
      classifyWikimediaLicense({
        licenseShortName: 'Public domain',
        licenseCode: 'pd',
        usageTerms: 'Public domain',
        copyrighted: false,
      })
    ).toEqual({ rights_status: 'public-domain', rights_verified_open: true });

    expect(
      classifyWikimediaLicense({
        licenseShortName: 'PD-US-expired',
        licenseCode: null,
        usageTerms: null,
        copyrighted: null,
      })
    ).toEqual({ rights_status: 'public-domain', rights_verified_open: true });

    expect(
      classifyWikimediaLicense({
        licenseShortName: 'CC0',
        licenseCode: 'cc0',
        usageTerms: null,
        copyrighted: null,
      })
    ).toEqual({ rights_status: 'public-domain', rights_verified_open: true });

    expect(
      classifyWikimediaLicense({
        licenseShortName: 'CC BY-SA 4.0',
        licenseCode: 'cc-by-sa-4.0',
        usageTerms: 'Creative Commons Attribution-Share Alike 4.0',
        copyrighted: true,
      })
    ).toEqual({ rights_status: 'cc-open', rights_verified_open: true });

    expect(
      classifyWikimediaLicense({
        licenseShortName: 'CC BY-NC 4.0',
        licenseCode: 'cc-by-nc-4.0',
        usageTerms: 'Creative Commons Attribution-NonCommercial 4.0',
        copyrighted: true,
      })
    ).toEqual({ rights_status: 'cc-noncommercial-or-restricted', rights_verified_open: false });

    expect(
      classifyWikimediaLicense({
        licenseShortName: 'Custom Proprietary',
        licenseCode: null,
        usageTerms: null,
        copyrighted: true,
      })
    ).toEqual({ rights_status: 'cc-noncommercial-or-restricted', rights_verified_open: false });

    expect(
      classifyWikimediaLicense({
        licenseShortName: null,
        licenseCode: null,
        usageTerms: null,
        copyrighted: null,
      })
    ).toEqual({ rights_status: 'unknown', rights_verified_open: false });
  });

  it('parses search and file payloads and handles edge cases and API errors', () => {
    const search = parseWikimediaSearchResponse(SAMPLE_SEARCH_PAYLOAD, 'Courthouse', 0, 10);
    expect(search.total_hits).toBe(42);
    expect(search.next_offset).toBe(2);
    expect(search.results).toHaveLength(2);
    expect(search.results[0]?.snippet).toBe('Historic Courthouse photograph by Alden Mercer.');

    const sparseSearch = parseWikimediaSearchResponse(
      {
        query: {
          search: ['skip', { pageid: 1 }, { title: 'File:NoId.jpg' }, { pageid: 5, title: 'File:Valid.jpg' }],
        },
      },
      'Valid',
      0,
      5
    );
    expect(sparseSearch.total_hits).toBe(4);
    expect(sparseSearch.next_offset).toBeNull();
    expect(sparseSearch.results).toHaveLength(1);

    expect(() => parseWikimediaSearchResponse([], 'x', 0, 5)).toThrow(/non-object JSON/);
    expect(() => parseWikimediaSearchResponse({ query: {} }, 'x', 0, 5)).toThrow(/unexpected JSON shape/);
    expect(() =>
      parseWikimediaSearchResponse({ error: { code: 'badquery', info: 'Invalid query' } }, 'x', 0, 5)
    ).toThrow(/Wikimedia Commons API error \(badquery\): Invalid query/);
    expect(() => parseWikimediaSearchResponse({ error: {} }, 'x', 0, 5)).toThrow(/api_error/);

    const fileRec = parseWikimediaFileResponse(SAMPLE_FILE_PAYLOAD, 'File:Oakridge Courthouse 1894.jpg');
    expect(fileRec).toMatchObject({
      pageid: 10042,
      title: 'File:Oakridge Courthouse 1894.jpg',
      mime: 'image/jpeg',
      width: 3200,
      height: 2400,
      size_bytes: 2450120,
      artist: 'Alden Mercer',
      date: '1894-06-15',
      description: 'East facade of the Oakridge Courthouse in 1894.',
      license_short_name: 'Public domain',
      copyrighted: false,
      attribution_required: false,
      rights_status: 'public-domain',
      rights_verified_open: true,
    });
    expect(fileRec.citation).toContain(
      'Alden Mercer, "Oakridge Courthouse 1894", 1894-06-15, Wikimedia Commons'
    );

    const fallbackFile = parseWikimediaFileResponse(
      {
        query: {
          pages: {
            '77': {
              pageid: 77,
              imageinfo: [
                {
                  extmetadata: {
                    DateTime: { value: 1912 },
                    ObjectName: { value: 'Town Square' },
                    Copyrighted: { value: 'maybe' },
                    AttributionRequired: { value: 'yes' },
                    Artist: { value: null },
                    Credit: { value: '   ' },
                  },
                },
              ],
            },
          },
        },
      },
      'File:Town_Square.jpg'
    );
    expect(fallbackFile.date).toBe('1912');
    expect(fallbackFile.description).toBe('Town Square');
    expect(fallbackFile.copyrighted).toBeNull();
    expect(fallbackFile.attribution_required).toBe(true);
    expect(fallbackFile.citation).toContain('Unknown creator');

    expect(
      formatWikimediaCitation({
        title: 'File:Bridge.png',
        artist: null,
        date: null,
        descriptionUrl: null,
        directUrl: null,
        licenseShortName: null,
      })
    ).toContain('license unverified');

    expect(() => parseWikimediaFileResponse('bad', 'File:X.jpg')).toThrow(/non-object JSON/);
    expect(() => parseWikimediaFileResponse({ query: {} }, 'File:X.jpg')).toThrow(/unexpected JSON shape/);
    expect(() => parseWikimediaFileResponse({ query: { pages: {} } }, 'File:X.jpg')).toThrow(/not found/);
    expect(() =>
      parseWikimediaFileResponse(
        { query: { pages: { '-1': { missing: '', title: 'File:Missing.jpg' } } } },
        'File:X.jpg'
      )
    ).toThrow(/not found: File:Missing.jpg/);
    expect(() =>
      parseWikimediaFileResponse({ query: { pages: { '-1': { missing: '' } } } }, 'File:Fallback.jpg')
    ).toThrow(/not found: File:Fallback.jpg/);
    expect(() =>
      parseWikimediaFileResponse(
        { query: { pages: { '1': { pageid: 1, title: 'File:NoInfo.jpg', imageinfo: [] } } } },
        'File:NoInfo.jpg'
      )
    ).toThrow(/no imageinfo metadata/);
  });
});

describe('kinloom wikimedia CLI subcommands', () => {
  it('handles root help, subcommand help, missing args, and unknown commands', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('{}', { status: 200 }));
    expect((await runWikimediaCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom wikimedia');

    expect((await runWikimediaCommand(['--help'], ctx)).exitCode).toBe(0);
    expect((await runWikimediaCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect((await runWikimediaCommand(['file', '--help'], ctx)).exitCode).toBe(0);

    expect((await runWikimediaCommand(['search'], ctx)).exitCode).toBe(2);
    expect((await runWikimediaCommand(['file'], ctx)).exitCode).toBe(2);
    expect((await runWikimediaCommand(['unknownsub'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'unknownsub'");
  });

  it('runs search and file commands in text and JSON modes and detects anti-bot challenges', async () => {
    const seenHeaders: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      seenHeaders.push(new Headers(init?.headers).get('user-agent') ?? '');
      if (url.includes('list=search')) {
        return new Response(JSON.stringify(SAMPLE_SEARCH_PAYLOAD), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(SAMPLE_FILE_PAYLOAD), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const { ctx, stdout } = makeCaptureCtx(fetchImpl);
    expect((await runWikimediaCommand(['search', 'Oakridge', '--limit', '2'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('File:Oakridge Courthouse 1894.jpg (pageid 10042)');
    expect(stdout.join('\n')).toContain('Next page: --offset 2');
    expect(seenHeaders[0]).toBe(WIKIMEDIA_USER_AGENT);

    stdout.length = 0;
    expect((await runWikimediaCommand(['find', '--query', 'Oakridge', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ total_hits: 42, offset: 0 });

    stdout.length = 0;
    expect((await runWikimediaCommand(['file', 'Oakridge_Courthouse_1894.jpg'], ctx)).exitCode).toBe(0);
    const fileText = stdout.join('\n');
    expect(fileText).toContain('License: Public domain [public-domain; open=yes]');
    expect(fileText).toContain('3200x2400 (2450120 bytes)');
    expect(fileText).toContain('Citation: Alden Mercer');

    stdout.length = 0;
    expect(
      (await runWikimediaCommand(['info', 'File:Oakridge_Courthouse_1894.jpg', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      pageid: 10042,
      rights_verified_open: true,
    });

    // File with minimal metadata exercises text-mode fallbacks
    const minimalCtx = makeCaptureCtx(
      async () =>
        new Response(
          JSON.stringify({
            query: {
              pages: {
                '99': {
                  pageid: 99,
                  title: 'File:Minimal.jpg',
                  imageinfo: [{ extmetadata: {} }],
                },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    expect((await runWikimediaCommand(['get', 'File:Minimal.jpg'], minimalCtx.ctx)).exitCode).toBe(0);
    expect(minimalCtx.stdout.join('\n')).toContain('open=no');
    expect(minimalCtx.stdout.join('\n')).toContain('unknown | unknown');

    // Anti-bot challenge returns non-zero without retrying
    let cfCalls = 0;
    const cfCtx = makeCaptureCtx(async () => {
      cfCalls += 1;
      return new Response('<html><title>Just a moment...</title></html>', {
        status: 403,
        headers: { 'cf-mitigated': 'challenge' },
      });
    });
    expect((await runWikimediaCommand(['search', 'Courthouse'], cfCtx.ctx)).exitCode).toBe(1);
    expect(cfCalls).toBe(1);
    expect(cfCtx.stderr.join('\n')).toContain('anti-bot challenge');
  });
});

describe('wikimedia Hegel + NetEm property tests', () => {
  it('passes shared Hegel + NetEm suite for wikimedia search and file', async () => {
    const searchReport = await runClientHegelNetemSuite({
      name: 'wikimedia-search',
      handler: runWikimediaCommand,
      buildArgs: (query) => ['search', query, '--limit', '5', '--json'],
      probeArgs: ['search', 'Alden Mercer', '--limit', '5', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_SEARCH_PAYLOAD), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 4,
    });
    expect(searchReport.totalityCases).toBe(12);
    expect(searchReport.antiBotCases).toBe(10);

    const fileReport = await runClientHegelNetemSuite({
      name: 'wikimedia-file',
      handler: runWikimediaCommand,
      buildArgs: (query) => ['file', query, '--json'],
      probeArgs: ['file', 'File:Oakridge_Courthouse_1894.jpg', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_FILE_PAYLOAD), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 4,
    });
    expect(fileReport.totalityCases).toBe(12);
    expect(fileReport.antiBotCases).toBe(10);
  }, 30_000);

  it('proves license classification safety and URL invariants under Hegel inputs', () => {
    hegel.test(
      (tc) => {
        const restrictedToken = tc.draw(
          gs.sampledFrom([
            'CC BY-NC 4.0',
            'CC BY-NC-SA 3.0',
            'CC BY-ND 4.0',
            'NonCommercial',
            'All Rights Reserved',
          ])
        );
        const prefix = tc.draw(gs.sampledFrom(['', 'Public domain ', 'CC BY 4.0 ']));
        const result = classifyWikimediaLicense({
          licenseShortName: `${prefix}${restrictedToken}`,
          licenseCode: null,
          usageTerms: null,
          copyrighted: tc.draw(gs.sampledFrom([true, false, null])),
        });
        expect(result.rights_verified_open).toBe(false);
        expect(result.rights_status).toBe('cc-noncommercial-or-restricted');
      },
      buildHegelSettings({ testCases: 20 })
    );

    hegel.test(
      (tc) => {
        const query = tc.draw(genealogyQueryGen()).trim();
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 50 }));
        const offset = tc.draw(gs.integers({ minValue: 0, maxValue: 200 }));
        const url = new URL(buildWikimediaSearchUrl({ query: query || 'Alden Mercer', limit, offset }));
        expect(url.origin).toBe('https://commons.wikimedia.org');
        expect(url.searchParams.get('srnamespace')).toBe('6');
        expect(url.searchParams.get('format')).toBe('json');
        expect(url.searchParams.get('srlimit')).toBe(String(limit));
        expect(url.searchParams.get('sroffset')).toBe(String(offset));
      },
      buildHegelSettings({ testCases: 20 })
    );
  });

  it('proves bounded retries under NetEm storms and total parsing under corrupted JSON', async () => {
    const stormFaultGen: gs.PrintableGenerator<NetemAtomicFault> = gs.oneOf(
      gs.just<NetemAtomicFault>({ kind: 'http_status', status: 503 }),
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
            new Response(JSON.stringify(SAMPLE_SEARCH_PAYLOAD), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
        });
        const outcome = await runWikimediaCommand(['search', 'Clara Vance', '--json'], env.ctx);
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
        const outcome = await runWikimediaCommand(['file', 'File:Nils_Lindholm.jpg', '--json'], env.ctx);
        expect(outcome.exitCode === 0 || outcome.exitCode === 1).toBe(true);
      },
      buildHegelSettings({ testCases: 16 })
    );
  });
});
