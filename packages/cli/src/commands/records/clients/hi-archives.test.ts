import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  corruptedJsonPayloadGen,
  genealogyQueryGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import {
  buildHiDigitalArchivesUrl,
  buildHiEvolsSearchUrl,
  HI_DIGITAL_ARCHIVES_BASE,
  HI_EVOLS_BASE,
  parseHiDigitalArchivesHtml,
  parseHiEvolsJson,
  runHiArchivesCommand,
} from './hi-archives.js';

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

const SAMPLE_EVOLS_HAL = {
  query: 'Honolulu',
  _embedded: {
    searchResult: {
      page: {
        number: 0,
        size: 10,
        totalPages: 4,
        totalElements: 37,
      },
      _embedded: {
        objects: [
          {
            _links: {
              indexableObject: {
                href: `${HI_EVOLS_BASE}/server/api/core/items/fc4c9733-a04e-4477-98c6-88d9c9fa0705`,
              },
            },
            _embedded: {
              indexableObject: {
                id: 'fc4c9733-a04e-4477-98c6-88d9c9fa0705',
                uuid: 'fc4c9733-a04e-4477-98c6-88d9c9fa0705',
                name: 'Honolulu Harbor Register 1894',
                handle: '10524/87904',
                metadata: {
                  'dc.date.issued': [{ value: '1894' }],
                  'dc.creator': [{ value: 'Alden Mercer' }],
                  'dc.coverage.spatial': [{ value: 'Oahu (Hawaii)' }, { value: 'Honolulu (Hawaii)' }],
                  'dc.subject.lcsh': [{ value: 'Harbors--Hawaii' }],
                  'dcterms.type': [{ value: 'Text' }],
                  'dc.description': [{ value: 'Passenger arrival register for Honolulu port.' }],
                  'dc.identifier.uri': [{ value: 'http://hdl.handle.net/10524/87904' }],
                },
              },
            },
          },
          {
            _embedded: {
              indexableObject: {
                id: 'item-id-only',
                handle: '10524/99999',
                metadata: {
                  'dc.title': [{ value: 'Maui Parish Notes' }, { value: '   ' }, 'skip'],
                },
              },
            },
          },
          {
            _embedded: {
              indexableObject: {
                metadata: {},
              },
            },
          },
          { _embedded: {} },
          'skip-me',
        ],
      },
    },
  },
};

const SAMPLE_DAH_HTML = `<!DOCTYPE html>
<html lang="en"><body>
  <nav>
    <a href="?page=0&amp;query=honolulu">1</a>
    <a href="?page=1&amp;query=honolulu">2</a>
    <a href="?page=11&amp;query=honolulu">12</a>
  </nav>
  <div class="search-result-card card">
    <div class="search-result-thumbnail">
      <img src="/resources/images/ark_70111_47Gf.0.thumbnail.jpeg" alt="Preview">
    </div>
    <div class="search-result-body">
      <h2 class="search-result-title">
        <a href="/browse/parent/ark:70111/47Gf">Port of Honolulu Shipping Ledger</a>
      </h2>
      <div class="search-result-description">
        <span class="search-result-extra-field">• Subject: HONOLULU HARBOR</span>
        <span class="search-result-extra-field">   </span>
      </div>
      <ul>
        <li><span class="label">Level:</span> <span class="value">Record</span></li>
        <li><span class="label">ID:</span> <span class="value">ark:70111/47Gf</span></li>
        <li><span class="label">Empty:</span> <span class="value">  </span></li>
      </ul>
    </div>
  </div>
  <div class="search-result-card card">
    <div class="search-result-body">
      <h2 class="search-result-title">
        <a href="/browse/parent/ark:70111/GBj">  </a>
      </h2>
    </div>
  </div>
  <div class="search-result-card card">
    <div class="search-result-body">
      <h2 class="search-result-title">
        <a href="http://[invalid">Broken link</a>
      </h2>
    </div>
  </div>
  <div class="search-result-card card"><span>No anchor</span></div>
</body></html>`;

describe('hi-archives URL builders and parsers', () => {
  it('builds UH Manoa eVols and Digital Archives of Hawaii URLs with validation', () => {
    const evolsUrl = buildHiEvolsSearchUrl({
      query: 'Honolulu',
      scope: '1234-5678',
      sort: 'dc.date.issued,DESC',
      page: 2,
      limit: 15,
    });
    expect(evolsUrl).toBe(
      `${HI_EVOLS_BASE}/server/api/discover/search/objects?query=Honolulu&scope=1234-5678&sort=dc.date.issued%2CDESC&size=15&page=1`
    );
    expect(buildHiEvolsSearchUrl({ query: 'Honolulu' })).toBe(
      `${HI_EVOLS_BASE}/server/api/discover/search/objects?query=Honolulu`
    );
    expect(() => buildHiEvolsSearchUrl({ query: '   ' })).toThrow(/Missing search query/);

    expect(buildHiDigitalArchivesUrl({ query: 'Honolulu' })).toBe(
      `${HI_DIGITAL_ARCHIVES_BASE}/searchResults?query=Honolulu`
    );
    expect(buildHiDigitalArchivesUrl({ query: 'Honolulu', page: 3 })).toBe(
      `${HI_DIGITAL_ARCHIVES_BASE}/searchResults?query=Honolulu&page=2`
    );
    expect(() => buildHiDigitalArchivesUrl({ query: '' })).toThrow(/Missing search query/);
  });

  it('parses eVols HAL+JSON and Digital Archives of Hawaii HTML cards', () => {
    const evols = parseHiEvolsJson(SAMPLE_EVOLS_HAL, 10);
    expect(evols.total).toBe(37);
    expect(evols.page).toBe(1);
    expect(evols.total_pages).toBe(4);
    expect(evols.results).toHaveLength(3);
    expect(evols.results[0]).toEqual({
      id: 'fc4c9733-a04e-4477-98c6-88d9c9fa0705',
      handle: '10524/87904',
      title: 'Honolulu Harbor Register 1894',
      date: '1894',
      creators: ['Alden Mercer'],
      spatial: ['Oahu (Hawaii)', 'Honolulu (Hawaii)'],
      subjects: ['Harbors--Hawaii'],
      type: 'Text',
      description: 'Passenger arrival register for Honolulu port.',
      item_url: `${HI_EVOLS_BASE}/items/fc4c9733-a04e-4477-98c6-88d9c9fa0705`,
      handle_url: 'http://hdl.handle.net/10524/87904',
      api_url: `${HI_EVOLS_BASE}/server/api/core/items/fc4c9733-a04e-4477-98c6-88d9c9fa0705`,
    });
    expect(evols.results[1]).toMatchObject({
      id: 'item-id-only',
      title: 'Maui Parish Notes',
      handle_url: 'https://hdl.handle.net/10524/99999',
    });
    expect(evols.results[2]).toMatchObject({
      id: null,
      title: '(untitled)',
      item_url: null,
      handle_url: null,
    });

    const minimalEvols = parseHiEvolsJson({ _embedded: { searchResult: {} } }, 5);
    expect(minimalEvols).toEqual({ total: 0, page: 1, total_pages: 0, results: [] });

    expect(() => parseHiEvolsJson('bad', 5)).toThrow(/Unexpected UH Manoa eVols/);
    expect(() => parseHiEvolsJson({}, 5)).toThrow(/missing _embedded\.searchResult/);

    const dah = parseHiDigitalArchivesHtml(SAMPLE_DAH_HTML, 10);
    expect(dah.total_pages).toBe(12);
    expect(dah.results).toEqual([
      {
        ark_id: 'ark:70111/47Gf',
        title: 'Port of Honolulu Shipping Ledger',
        level: 'Record',
        extra_fields: ['Subject: HONOLULU HARBOR'],
        url: `${HI_DIGITAL_ARCHIVES_BASE}/browse/parent/ark:70111/47Gf`,
        thumbnail_url: `${HI_DIGITAL_ARCHIVES_BASE}/resources/images/ark_70111_47Gf.0.thumbnail.jpeg`,
      },
      {
        ark_id: 'ark:70111/GBj',
        title: '(untitled)',
        level: null,
        extra_fields: [],
        url: `${HI_DIGITAL_ARCHIVES_BASE}/browse/parent/ark:70111/GBj`,
        thumbnail_url: null,
      },
    ]);
    expect(parseHiDigitalArchivesHtml(SAMPLE_DAH_HTML, 1).results).toHaveLength(1);
    expect(parseHiDigitalArchivesHtml('<html><body>No hits</body></html>', 5)).toEqual({
      total_pages: null,
      results: [],
    });
  });
});

describe('kinloom hi-archives CLI subcommands', () => {
  it('handles help, unknown subcommand, evols, digital-archives, and HTTP/JSON errors', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url.includes('evols.library.manoa.hawaii.edu')) {
        return new Response(JSON.stringify(SAMPLE_EVOLS_HAL), {
          status: 200,
          headers: { 'content-type': 'application/hal+json' },
        });
      }
      return new Response(SAMPLE_DAH_HTML, { status: 200 });
    });

    expect((await runHiArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom hi-archives');
    expect((await runHiArchivesCommand(['evols', '--help'], ctx)).exitCode).toBe(0);
    expect((await runHiArchivesCommand(['digital-archives', '--help'], ctx)).exitCode).toBe(0);

    expect((await runHiArchivesCommand(['bad'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'bad'");

    // Missing query
    expect((await runHiArchivesCommand(['evols'], ctx)).exitCode).toBe(2);
    expect((await runHiArchivesCommand(['digital-archives'], ctx)).exitCode).toBe(2);

    // eVols text & JSON
    stdout.length = 0;
    expect((await runHiArchivesCommand(['dspace', '--query', 'Honolulu', 'Harbor'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('UH Manoa eVols: 37 total (page 1/4, 3 shown)');
    expect(stdout.join('\n')).toContain('Honolulu Harbor Register 1894 | 1894 | Text | Oahu (Hawaii)');

    stdout.length = 0;
    expect((await runHiArchivesCommand(['evols', 'Honolulu', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ total: 37, count: 3 });

    // Digital Archives text & JSON
    stdout.length = 0;
    expect((await runHiArchivesCommand(['dah', 'Honolulu'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Digital Archives of Hawaii: 2 item(s) (page 1/12)');
    expect(stdout.join('\n')).toContain('Port of Honolulu Shipping Ledger | Record | ark:70111/47Gf');

    stdout.length = 0;
    expect((await runHiArchivesCommand(['digital-archives', 'Honolulu', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ total_pages: 12, count: 2 });

    // Minimal HTML page without pagination or ARK/level metadata
    const bareDahCtx = makeCaptureCtx(
      async () =>
        new Response(
          '<div class="search-result-card"><h2 class="search-result-title"><a href="/browse/item/99">Kauai Map</a></h2></div>',
          { status: 200 }
        )
    );
    expect((await runHiArchivesCommand(['digital-archives', 'Kauai'], bareDahCtx.ctx)).exitCode).toBe(0);
    expect(bareDahCtx.stdout.join('\n')).toContain('Digital Archives of Hawaii: 1 item(s) for "Kauai"');
    expect(bareDahCtx.stdout.join('\n')).toContain('- Kauai Map');

    // Error paths
    const errCtx = makeCaptureCtx(async () => new Response('down', { status: 404 }));
    expect((await runHiArchivesCommand(['evols', 'Honolulu'], errCtx.ctx)).exitCode).toBe(1);
    expect((await runHiArchivesCommand(['digital-archives', 'Honolulu'], errCtx.ctx)).exitCode).toBe(1);

    const badJsonCtx = makeCaptureCtx(async () => new Response('not-json', { status: 200 }));
    expect((await runHiArchivesCommand(['evols', 'Honolulu'], badJsonCtx.ctx)).exitCode).toBe(1);
    expect(badJsonCtx.stderr.join('\n')).toContain('invalid JSON');
  });

  it('satisfies Hegel + NetEm property suite across evols and digital-archives', async () => {
    const evolsReport = await runClientHegelNetemSuite({
      name: 'hi-archives-evols',
      handler: runHiArchivesCommand,
      buildArgs: (query) => ['evols', '--query', query, '--json'],
      probeArgs: ['evols', '--query', 'Honolulu', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_EVOLS_HAL), {
          status: 200,
          headers: { 'content-type': 'application/hal+json' },
        }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(evolsReport.totalityCases).toBe(12);

    const dahReport = await runClientHegelNetemSuite({
      name: 'hi-archives-digital-archives',
      handler: runHiArchivesCommand,
      buildArgs: (query) => ['digital-archives', '--query', query, '--json'],
      probeArgs: ['digital-archives', '--query', 'Honolulu', '--json'],
      baseFetch: async () => new Response(SAMPLE_DAH_HTML, { status: 200 }),
      testCases: 10,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(dahReport.totalityCases).toBe(10);
  });

  it('maintains eVols and Digital Archives parser/URL invariants under arbitrary Hegel inputs', async () => {
    await hegel.testAsync(
      async (tc) => {
        const query = tc.draw(genealogyQueryGen(), 'query');
        const page = tc.draw(gs.integers({ minValue: 1, maxValue: 10 }), 'page');
        const rawJson = tc.draw(corruptedJsonPayloadGen(), 'rawJson');
        const rawHtml = tc.draw(corruptedHtmlPayloadGen(), 'rawHtml');

        try {
          const evolsUrl = new URL(buildHiEvolsSearchUrl({ query, page, limit: 10 }));
          expect(evolsUrl.origin).toBe(HI_EVOLS_BASE);
          expect(evolsUrl.searchParams.get('page')).toBe(String(page - 1));
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }

        try {
          const dahUrl = new URL(buildHiDigitalArchivesUrl({ query, page }));
          expect(dahUrl.origin).toBe(HI_DIGITAL_ARCHIVES_BASE);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }

        const dahParsed = parseHiDigitalArchivesHtml(rawHtml, 5);
        expect(dahParsed.results.length).toBeLessThanOrEqual(5);

        let obj: unknown;
        try {
          obj = JSON.parse(rawJson);
        } catch {
          return;
        }
        try {
          const evolsParsed = parseHiEvolsJson(obj, 5);
          expect(evolsParsed.results.length).toBeLessThanOrEqual(5);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
