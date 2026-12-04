import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  corruptedJsonPayloadGen,
  genealogyQueryGen,
  historicalYearRangeGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import {
  buildNhhsCatalogRequestBody,
  buildNhhsCatalogWebUrl,
  buildNhOfflineArchiveGuide,
  NH_ROCKINGHAM_DEEDS_URL,
  NH_SOS_ARCHIVES_URL,
  NH_STRAFFORD_DEEDS_URL,
  NHHS_BASE,
  NHHS_CATALOG_URL,
  parseNhhsCatalogJson,
  parseNhhsResearchHtml,
  runNhArchivesCommand,
} from './nh-archives.js';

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

const SAMPLE_CATALOG_RESPONSE = {
  totalSearchRecords: 27,
  currentPage: 1,
  results: [
    {
      id: '2018.044.01',
      title: 'Diary of Hendrik Bakker in Exeter, 1852',
      date: '1852',
      description: 'Farm and parish diary kept in Rockingham County.',
      url: '/collections/item/90123/Diary-of-Hendrik-Bakker',
      image: '/api/collectionsimage/getimage/img-001?thumbnail=true',
    },
    {
      title: 'Matti Virtanen Portrait',
      url: 'javascript:void(0)',
      image: 'ftp://invalid.example/img.png',
    },
    'ignore-non-record',
  ],
};

const SAMPLE_RESEARCH_HTML = `<!DOCTYPE html>
<html><body>
  <main>
    <h2>Search the Collections</h2>
    <a href="/research/collections-catalog">Collections Catalog</a>
    <a href="/research/collections-catalog">Duplicate Catalog Link</a>
    <a href="#top">Anchor link</a>
    <h3>Finding Aids</h3>
    <a href="/research/finding-aids">Manuscript Finding Aids</a>
    <a href="/research/genealogy">Genealogy Research in New Hampshire</a>
  </main>
</body></html>`;

describe('nh-archives helpers and parsers', () => {
  it('builds structured offline guides for NH State Archives vitals and Rockingham/Strafford deeds', () => {
    const base = buildNhOfflineArchiveGuide();
    expect(base.sos_nh_gov_notice).toContain('HTTP 403');
    expect(base.sos_nh_gov_url).toBe(NH_SOS_ARCHIVES_URL);
    expect(base.pre_1900_vital_cards.summary).toContain('pre-1900 vital record index cards');
    expect(base.county_deeds.rockingham.registry_url).toBe(NH_ROCKINGHAM_DEEDS_URL);
    expect(base.county_deeds.strafford.registry_url).toBe(NH_STRAFFORD_DEEDS_URL);
    expect(base.recommended_for_county).toBeNull();

    expect(buildNhOfflineArchiveGuide('Rockingham').recommended_for_county).toContain('Rockingham County');
    expect(buildNhOfflineArchiveGuide('Strafford').recommended_for_county).toContain('Strafford County');
  });

  it('builds NHHS catalog request payloads, web URLs, and validates years', () => {
    const basic = buildNhhsCatalogRequestBody({
      query: 'Nils Lindholm',
      category: 'archives',
      limit: 15,
      page: 2,
    });
    expect(basic).toMatchObject({
      pageNumber: 2,
      isAdvancedSearch: false,
      type: 'archives',
      recordsPerPage: 15,
      basicSearch: { searchText: 'Nils Lindholm', fieldToSearch: 'all' },
    });

    const advanced = buildNhhsCatalogRequestBody({
      query: 'Nils Lindholm',
      startYear: '1840',
      endYear: '1890',
    });
    expect(advanced).toMatchObject({
      isAdvancedSearch: true,
      advancedSearch: {
        startYear: 1840,
        endYear: 1890,
        inclusions: [{ fieldToSearch: 'all', searchText: 'Nils Lindholm' }],
      },
    });

    const startOnly = buildNhhsCatalogRequestBody({ query: 'Concord', startYear: '1850' });
    expect(startOnly).toMatchObject({
      isAdvancedSearch: true,
      advancedSearch: { startYear: 1850, endYear: 0 },
    });

    const endOnly = buildNhhsCatalogRequestBody({ query: 'Concord', endYear: '1880' });
    expect(endOnly).toMatchObject({
      isAdvancedSearch: true,
      advancedSearch: { startYear: 0, endYear: 1880 },
    });

    expect(() => buildNhhsCatalogRequestBody({ query: '  ' })).toThrow(/Missing search query/);
    expect(() => buildNhhsCatalogRequestBody({ query: 'Concord', startYear: 'abc' })).toThrow(
      /Invalid --start-year/
    );
    expect(() =>
      buildNhhsCatalogRequestBody({ query: 'Concord', startYear: '1900', endYear: '1850' })
    ).toThrow(/cannot exceed --end-year/);

    const webUrl = buildNhhsCatalogWebUrl({
      query: 'Nils Lindholm',
      category: 'archives',
      startYear: '1840',
      endYear: '1890',
      page: 2,
    });
    expect(webUrl).toContain(`${NHHS_CATALOG_URL}?`);
    expect(webUrl).toContain('q=Nils+Lindholm');
    expect(webUrl).toContain('cat=archives');
    expect(webUrl).toContain('start_year=1840');
    expect(webUrl).toContain('end_year=1890');
    expect(webUrl).toContain('p=2');
  });

  it('parses NHHS catalog JSON and Research HTML', () => {
    const parsed = parseNhhsCatalogJson(SAMPLE_CATALOG_RESPONSE, 10);
    expect(parsed.total).toBe(27);
    expect(parsed.page).toBe(1);
    expect(parsed.results).toEqual([
      {
        id: '2018.044.01',
        title: 'Diary of Hendrik Bakker in Exeter, 1852',
        date: '1852',
        description: 'Farm and parish diary kept in Rockingham County.',
        url: `${NHHS_BASE}/collections/item/90123/Diary-of-Hendrik-Bakker`,
        image_url: `${NHHS_BASE}/api/collectionsimage/getimage/img-001?thumbnail=true`,
      },
      {
        id: null,
        title: 'Matti Virtanen Portrait',
        date: null,
        description: null,
        url: NHHS_CATALOG_URL,
        image_url: null,
      },
    ]);
    expect(parseNhhsCatalogJson(SAMPLE_CATALOG_RESPONSE, 1).results).toHaveLength(1);
    const bare = parseNhhsCatalogJson({ results: [{}] }, 5);
    expect(bare.total).toBe(1);
    expect(bare.page).toBe(1);
    expect(bare.results[0]?.title).toBe('(untitled record)');
    expect(() => parseNhhsCatalogJson({}, 5)).toThrow(/Unexpected New Hampshire Historical Society/);

    const guides = parseNhhsResearchHtml(SAMPLE_RESEARCH_HTML, { limit: 10 });
    expect(guides).toEqual([
      {
        section: 'Search the Collections',
        title: 'Collections Catalog',
        url: `${NHHS_BASE}/research/collections-catalog`,
      },
      {
        section: 'Finding Aids',
        title: 'Manuscript Finding Aids',
        url: `${NHHS_BASE}/research/finding-aids`,
      },
      {
        section: 'Finding Aids',
        title: 'Genealogy Research in New Hampshire',
        url: `${NHHS_BASE}/research/genealogy`,
      },
    ]);

    const filtered = parseNhhsResearchHtml(SAMPLE_RESEARCH_HTML, { filter: 'genealogy', limit: 1 });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.title).toContain('Genealogy');

    const bodyFallback = parseNhhsResearchHtml(
      '<html><body><h2>Section</h2><a href="/a">Link A</a><a href="http://[bad">Bad</a></body></html>',
      { limit: 1 }
    );
    expect(bodyFallback).toHaveLength(1);
  });
});

describe('kinloom nh-archives CLI subcommands', () => {
  it('handles help, unknown subcommands, catalog search, live/offline guides, and errors', async () => {
    let lastMethod = '';
    const { ctx, stdout, stderr } = makeCaptureCtx(async (input, init) => {
      const url = String(input);
      lastMethod = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/api/collectionscatalog/search')) {
        return new Response(JSON.stringify(SAMPLE_CATALOG_RESPONSE), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(SAMPLE_RESEARCH_HTML, { status: 200 });
    });

    expect((await runNhArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom nh-archives');
    expect((await runNhArchivesCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect((await runNhArchivesCommand(['guides', '--help'], ctx)).exitCode).toBe(0);

    expect((await runNhArchivesCommand(['bogus'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'bogus'");
    expect((await runNhArchivesCommand(['search'], ctx)).exitCode).toBe(2);

    stdout.length = 0;
    expect(
      (
        await runNhArchivesCommand(
          [
            'search',
            'Hendrik Bakker',
            '--category',
            'archives',
            '--start-year',
            '1840',
            '--end-year',
            '1880',
          ],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(lastMethod).toBe('POST');
    expect(stdout.join('\n')).toContain(
      'New Hampshire Historical Society Catalog: 27 total (2 shown, page 1)'
    );
    expect(stdout.join('\n')).toContain('Diary of Hendrik Bakker in Exeter, 1852');

    stdout.length = 0;
    expect((await runNhArchivesCommand(['catalog', '-q', 'Hendrik Bakker', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ total: 27, count: 2 });

    stdout.length = 0;
    expect(
      (await runNhArchivesCommand(['guides', '--filter', 'Finding', '--county', 'Rockingham'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Manuscript Finding Aids');
    expect(stdout.join('\n')).toContain('sos.nh.gov enforces an HTTP 403 anti-bot wall');
    expect(stdout.join('\n')).toContain('County Focus (Rockingham)');

    stdout.length = 0;
    expect(
      (await runNhArchivesCommand(['offline', '--offline', '--county', 'Strafford', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      offline: true,
      county: 'Strafford',
      count: 4,
      state_archives_and_deeds: {
        sos_nh_gov_url: NH_SOS_ARCHIVES_URL,
      },
    });

    const httpErrCtx = makeCaptureCtx(async () => new Response('down', { status: 404 }));
    expect((await runNhArchivesCommand(['search', 'Concord'], httpErrCtx.ctx)).exitCode).toBe(1);
    expect((await runNhArchivesCommand(['guides'], httpErrCtx.ctx)).exitCode).toBe(1);

    const htmlErrCtx = makeCaptureCtx(
      async () => new Response('<!DOCTYPE html><html><body>Error</body></html>', { status: 200 })
    );
    expect((await runNhArchivesCommand(['search', 'Concord'], htmlErrCtx.ctx)).exitCode).toBe(1);
    expect(htmlErrCtx.stderr.join('\n')).toContain('received HTML');

    const badJsonCtx = makeCaptureCtx(async () => new Response('{bad', { status: 200 }));
    expect((await runNhArchivesCommand(['search', 'Concord'], badJsonCtx.ctx)).exitCode).toBe(1);
    expect(badJsonCtx.stderr.join('\n')).toContain('Invalid JSON');
  });

  it('satisfies Hegel + NetEm property suite across search and guides subcommands', async () => {
    const searchReport = await runClientHegelNetemSuite({
      name: 'nh-archives-search',
      handler: runNhArchivesCommand,
      buildArgs: (query, years) => [
        'search',
        '--query',
        query,
        '--start-year',
        String(years.from),
        '--end-year',
        String(years.to),
        '--json',
      ],
      probeArgs: ['search', '--query', 'Concord', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_CATALOG_RESPONSE), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(searchReport.totalityCases).toBe(12);

    const guidesReport = await runClientHegelNetemSuite({
      name: 'nh-archives-guides',
      handler: runNhArchivesCommand,
      buildArgs: (query) => ['guides', '--filter', query, '--json'],
      probeArgs: ['guides', '--filter', 'Genealogy', '--json'],
      baseFetch: async () => new Response(SAMPLE_RESEARCH_HTML, { status: 200 }),
      testCases: 10,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(guidesReport.totalityCases).toBe(10);
  });

  it('maintains parser and payload invariants under arbitrary Hegel inputs', async () => {
    await hegel.testAsync(
      async (tc) => {
        const rawJson = tc.draw(corruptedJsonPayloadGen(), 'rawJson');
        const html = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const filter = tc.draw(genealogyQueryGen(), 'filter');
        const years = tc.draw(historicalYearRangeGen(), 'years');
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 15 }), 'limit');

        try {
          const parsed: unknown = JSON.parse(rawJson);
          try {
            const res = parseNhhsCatalogJson(parsed, limit);
            expect(res.results.length).toBeLessThanOrEqual(limit);
            for (const item of res.results) {
              expect(item.url).toMatch(/^https?:\/\//);
            }
          } catch (err) {
            expect(err).toBeInstanceOf(Error);
          }
        } catch {
          // Corrupted JSON fails JSON.parse cleanly.
        }

        const guides = parseNhhsResearchHtml(html, { filter, limit });
        expect(guides.length).toBeLessThanOrEqual(limit);
        for (const guide of guides) {
          expect(guide.url).toMatch(/^https?:\/\//);
        }

        if (filter.trim().length > 0 && years.from >= 1500 && years.to <= 2026 && years.from <= years.to) {
          const body = buildNhhsCatalogRequestBody({
            query: filter,
            startYear: String(years.from),
            endYear: String(years.to),
            limit,
          });
          expect(body['isAdvancedSearch']).toBe(true);
        }
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
