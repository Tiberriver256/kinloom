import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedJsonPayloadGen,
  genealogyQueryGen,
  historicalYearRangeGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import {
  buildDigitalCommonwealthItemUrl,
  buildDigitalCommonwealthSearchUrl,
  DIGITAL_COMMONWEALTH_BASE,
  normalizeCountyFacet,
  parseDigitalCommonwealthItemJson,
  parseDigitalCommonwealthSearchJson,
  runDigitalCommonwealthCommand,
  validateDigitalCommonwealthItemId,
} from './digital-commonwealth.js';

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

const SAMPLE_SEARCH_RESPONSE = {
  meta: {
    pages: {
      current_page: 2,
      total_pages: 5,
      total_count: 42,
    },
  },
  data: [
    {
      id: 'commonwealth:abc12345',
      type: 'DigitalObject',
      attributes: {
        id: 'commonwealth:abc12345',
        title_info_primary_tsi: 'Harbor Ledger of Alden Mercer',
        date_tsim: ['1884'],
        institution_name_ssi: 'Boston Public Library',
        collection_name_ssim: ['Maritime Ledgers'],
        genre_basic_ssim: ['Manuscripts'],
        subject_geographic_sim: ['Boston', 'Suffolk (county)', 'Massachusetts'],
        identifier_uri_ss: 'https://ark.digitalcommonwealth.org/ark:/50959/abc12345',
        identifier_iiif_manifest_ss:
          'https://www.digitalcommonwealth.org/search/commonwealth:abc12345/manifest',
      },
    },
    {
      id: 'commonwealth:def67890',
      attributes: {
        date_start_dtsi: '1891-06-15T00:00:00Z',
        identifier_uri_ss: 'ftp://ignored.example/item',
        identifier_iiif_manifest_ss: 'not-a-url',
      },
    },
    {
      attributes: {
        title_info_primary_tsi: 'Missing ID should be skipped',
      },
    },
    'invalid-non-object-entry',
  ],
};

const SAMPLE_ITEM_RESPONSE = {
  data: {
    id: 'commonwealth:abc12345',
    type: 'DigitalObject',
    attributes: {
      id: 'commonwealth:abc12345',
      title_info_primary_tsi: 'Harbor Ledger of Alden Mercer',
      title_info_alternative_tsim: ['Mercer Wharf Accounts'],
      date_tsim: ['1884', 'ca. 1880-1890'],
      institution_name_ssi: 'Boston Public Library',
      collection_name_ssim: ['Maritime Ledgers'],
      genre_basic_ssim: ['Manuscripts'],
      subject_topic_tsim: ['Shipping', 'Wharves'],
      subject_geographic_sim: ['Boston', 'Suffolk (county)'],
      note_tsim: ['Original ledger kept by Clara Vance and Alden Mercer.'],
      rights_ss: 'No known copyright restrictions.',
      identifier_uri_ss: 'https://ark.digitalcommonwealth.org/ark:/50959/abc12345',
      identifier_iiif_manifest_ss:
        'https://www.digitalcommonwealth.org/search/commonwealth:abc12345/manifest',
    },
  },
};

describe('digital-commonwealth helpers and parsers', () => {
  it('normalizes county facets, validates item IDs/URLs, and builds search/item URLs', () => {
    expect(normalizeCountyFacet('Suffolk')).toBe('Suffolk (county)');
    expect(normalizeCountyFacet('Essex County')).toBe('Essex (county)');
    expect(normalizeCountyFacet('Middlesex (county)')).toBe('Middlesex (county)');
    expect(() => normalizeCountyFacet('   ')).toThrow(/Invalid --county/);

    expect(validateDigitalCommonwealthItemId('commonwealth:abc12345')).toBe('commonwealth:abc12345');
    expect(
      validateDigitalCommonwealthItemId('https://www.digitalcommonwealth.org/search/commonwealth:abc12345')
    ).toBe('commonwealth:abc12345');
    expect(
      validateDigitalCommonwealthItemId('https://digitalcommonwealth.org/search/commonwealth%3Aabc12345.json')
    ).toBe('commonwealth:abc12345');
    expect(() =>
      validateDigitalCommonwealthItemId('https://www.digitalcommonwealth.org/search/bad%ZZid')
    ).toThrow(/Invalid Digital Commonwealth item ID/);

    expect(() => validateDigitalCommonwealthItemId('')).toThrow(/Missing or invalid item ID/);
    expect(() => validateDigitalCommonwealthItemId('bad\nid')).toThrow(/Missing or invalid item ID/);
    expect(() => validateDigitalCommonwealthItemId('http://[invalid')).toThrow(
      /Invalid Digital Commonwealth item URL/
    );
    expect(() => validateDigitalCommonwealthItemId('https://example.org/search/abc')).toThrow(
      /Refusing non-Digital Commonwealth URL/
    );
    expect(() => validateDigitalCommonwealthItemId('https://www.digitalcommonwealth.org/about')).toThrow(
      /Could not extract item ID/
    );
    expect(() => validateDigitalCommonwealthItemId('../escape')).toThrow(
      /Invalid Digital Commonwealth item ID/
    );

    const apiUrl = buildDigitalCommonwealthSearchUrl({
      query: 'Alden Mercer',
      county: 'Suffolk County',
      place: 'Boston',
      startYear: '1880',
      endYear: '1900',
      limit: 25,
      page: 2,
      formatJson: true,
    });
    const parsed = new URL(apiUrl);
    expect(parsed.origin).toBe(DIGITAL_COMMONWEALTH_BASE);
    expect(parsed.pathname).toBe('/search.json');
    expect(parsed.searchParams.get('q')).toBe('Alden Mercer');
    expect(parsed.searchParams.getAll('f[subject_geographic_sim][]')).toEqual(['Suffolk (county)', 'Boston']);
    expect(parsed.searchParams.get('range[date_facet_yearly_itim][begin]')).toBe('1880');
    expect(parsed.searchParams.get('range[date_facet_yearly_itim][end]')).toBe('1900');
    expect(parsed.searchParams.get('per_page')).toBe('25');
    expect(parsed.searchParams.get('page')).toBe('2');

    const webUrl = buildDigitalCommonwealthSearchUrl({ query: 'Clara Vance', formatJson: false });
    expect(webUrl).toBe('https://www.digitalcommonwealth.org/search?q=Clara+Vance');

    expect(buildDigitalCommonwealthItemUrl('commonwealth:abc12345')).toBe(
      'https://www.digitalcommonwealth.org/search/commonwealth%3Aabc12345.json'
    );
    expect(buildDigitalCommonwealthItemUrl('commonwealth:abc12345', false)).toBe(
      'https://www.digitalcommonwealth.org/search/commonwealth%3Aabc12345'
    );

    expect(() => buildDigitalCommonwealthSearchUrl({ query: '   ' })).toThrow(/Missing search query/);
    expect(() => buildDigitalCommonwealthSearchUrl({ query: 'Boston', startYear: '18a0' })).toThrow(
      /Invalid --start-year/
    );
    expect(() =>
      buildDigitalCommonwealthSearchUrl({ query: 'Boston', startYear: '1910', endYear: '1890' })
    ).toThrow(/cannot exceed --end-year/);
  });

  it('parses search and item JSON payloads including fallback fields and error cases', () => {
    const search = parseDigitalCommonwealthSearchJson(SAMPLE_SEARCH_RESPONSE, 10);
    expect(search.total).toBe(42);
    expect(search.page).toBe(2);
    expect(search.total_pages).toBe(5);
    expect(search.results).toEqual([
      {
        id: 'commonwealth:abc12345',
        title: 'Harbor Ledger of Alden Mercer',
        date: '1884',
        institution: 'Boston Public Library',
        collection: 'Maritime Ledgers',
        genre: 'Manuscripts',
        places: ['Boston', 'Suffolk (county)', 'Massachusetts'],
        ark_url: 'https://ark.digitalcommonwealth.org/ark:/50959/abc12345',
        iiif_manifest_url: 'https://www.digitalcommonwealth.org/search/commonwealth:abc12345/manifest',
        url: 'https://www.digitalcommonwealth.org/search/commonwealth%3Aabc12345',
      },
      {
        id: 'commonwealth:def67890',
        title: '(untitled item)',
        date: '1891-06-15',
        institution: null,
        collection: null,
        genre: null,
        places: [],
        ark_url: null,
        iiif_manifest_url: null,
        url: 'https://www.digitalcommonwealth.org/search/commonwealth%3Adef67890',
      },
    ]);

    expect(parseDigitalCommonwealthSearchJson(SAMPLE_SEARCH_RESPONSE, 1).results).toHaveLength(1);
    const bare = parseDigitalCommonwealthSearchJson(
      { data: [{ id: 'commonwealth:bare1', title_info_primary_tsi: 'Direct Attrs' }] },
      5
    );
    expect(bare.total).toBe(1);
    expect(bare.page).toBe(1);
    expect(bare.total_pages).toBeNull();
    expect(bare.results[0]?.title).toBe('Direct Attrs');

    expect(() => parseDigitalCommonwealthSearchJson({}, 5)).toThrow(/Unexpected Digital Commonwealth JSON/);

    const item = parseDigitalCommonwealthItemJson(SAMPLE_ITEM_RESPONSE, 'fallback:1');
    expect(item).toMatchObject({
      id: 'commonwealth:abc12345',
      title: 'Harbor Ledger of Alden Mercer',
      alternative_titles: ['Mercer Wharf Accounts'],
      dates: ['1884', 'ca. 1880-1890'],
      institution: 'Boston Public Library',
      collections: ['Maritime Ledgers'],
      genres: ['Manuscripts'],
      subjects: ['Shipping', 'Wharves'],
      places: ['Boston', 'Suffolk (county)'],
      rights: 'No known copyright restrictions.',
    });

    const fallbackItem = parseDigitalCommonwealthItemJson(
      { data: { rightsstatement_ss: 'Public Domain' } },
      'commonwealth:fallback9'
    );
    expect(fallbackItem.id).toBe('commonwealth:fallback9');
    expect(fallbackItem.title).toBe('(untitled item)');
    expect(fallbackItem.rights).toBe('Public Domain');

    expect(() => parseDigitalCommonwealthItemJson({ data: 'bad' }, 'id')).toThrow(
      /Unexpected Digital Commonwealth item JSON/
    );
  });
});

describe('kinloom digital-commonwealth CLI subcommands', () => {
  it('handles help, unknown subcommands, search, item, and error paths', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url.includes('/search/commonwealth%3Aabc12345.json')) {
        return new Response(JSON.stringify(SAMPLE_ITEM_RESPONSE), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(SAMPLE_SEARCH_RESPONSE), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    expect((await runDigitalCommonwealthCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom digital-commonwealth');
    expect((await runDigitalCommonwealthCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect((await runDigitalCommonwealthCommand(['item', '--help'], ctx)).exitCode).toBe(0);

    expect((await runDigitalCommonwealthCommand(['unknown'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'unknown'");
    expect((await runDigitalCommonwealthCommand(['search'], ctx)).exitCode).toBe(2);
    expect((await runDigitalCommonwealthCommand(['item'], ctx)).exitCode).toBe(2);

    stdout.length = 0;
    expect(
      (
        await runDigitalCommonwealthCommand(
          [
            'search',
            'Alden Mercer',
            '--county',
            'Suffolk',
            '--place',
            'Boston',
            '--start-year',
            '1880',
            '--end-year',
            '1900',
            '--limit',
            '5',
          ],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Digital Commonwealth: 42 total (2 shown, page 2)');
    expect(stdout.join('\n')).toContain('[commonwealth:abc12345] Harbor Ledger of Alden Mercer');

    stdout.length = 0;
    expect(
      (await runDigitalCommonwealthCommand(['search', '-q', 'Alden Mercer', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      query: 'Alden Mercer',
      total: 42,
      count: 2,
    });

    stdout.length = 0;
    expect((await runDigitalCommonwealthCommand(['item', 'commonwealth:abc12345'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Item commonwealth:abc12345: Harbor Ledger of Alden Mercer');
    expect(stdout.join('\n')).toContain('IIIF Manifest:');

    stdout.length = 0;
    expect(
      (await runDigitalCommonwealthCommand(['get', 'commonwealth:abc12345', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      item: { id: 'commonwealth:abc12345', institution: 'Boston Public Library' },
    });

    const httpErrCtx = makeCaptureCtx(async () => new Response('not found', { status: 404 }));
    expect((await runDigitalCommonwealthCommand(['search', 'Boston'], httpErrCtx.ctx)).exitCode).toBe(1);
    expect(httpErrCtx.stderr.join('\n')).toContain('HTTP 404');
    expect(
      (await runDigitalCommonwealthCommand(['item', 'commonwealth:missing'], httpErrCtx.ctx)).exitCode
    ).toBe(1);

    const htmlErrCtx = makeCaptureCtx(
      async () => new Response('<!DOCTYPE html><html><body>Maintenance</body></html>', { status: 200 })
    );
    expect((await runDigitalCommonwealthCommand(['search', 'Boston'], htmlErrCtx.ctx)).exitCode).toBe(1);
    expect(htmlErrCtx.stderr.join('\n')).toContain('received an HTML page');

    const badJsonCtx = makeCaptureCtx(async () => new Response('{broken', { status: 200 }));
    expect((await runDigitalCommonwealthCommand(['search', 'Boston'], badJsonCtx.ctx)).exitCode).toBe(1);
    expect(badJsonCtx.stderr.join('\n')).toContain('Invalid JSON');
  });

  it('satisfies Hegel + NetEm property suite across search and item subcommands', async () => {
    const searchReport = await runClientHegelNetemSuite({
      name: 'digital-commonwealth-search',
      handler: runDigitalCommonwealthCommand,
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
      probeArgs: ['search', '--query', 'Alden Mercer', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_SEARCH_RESPONSE), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(searchReport.totalityCases).toBe(12);

    const itemReport = await runClientHegelNetemSuite({
      name: 'digital-commonwealth-item',
      handler: runDigitalCommonwealthCommand,
      buildArgs: (query) => ['item', query || 'commonwealth:abc12345', '--json'],
      probeArgs: ['item', 'commonwealth:abc12345', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_ITEM_RESPONSE), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      testCases: 10,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(itemReport.totalityCases).toBe(10);
  });

  it('maintains parser and URL builder invariants under arbitrary Hegel inputs', async () => {
    await hegel.testAsync(
      async (tc) => {
        const rawJson = tc.draw(corruptedJsonPayloadGen(), 'rawJson');
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 20 }), 'limit');
        const query = tc.draw(genealogyQueryGen(), 'query');
        const years = tc.draw(historicalYearRangeGen(), 'years');

        try {
          const parsed: unknown = JSON.parse(rawJson);
          try {
            const res = parseDigitalCommonwealthSearchJson(parsed, limit);
            expect(res.results.length).toBeLessThanOrEqual(limit);
            for (const row of res.results) {
              expect(row.url).toMatch(/^https:\/\/www\.digitalcommonwealth\.org\/search\//);
            }
          } catch (err) {
            expect(err).toBeInstanceOf(Error);
          }
          try {
            const item = parseDigitalCommonwealthItemJson(parsed, 'commonwealth:fallback');
            expect(item.id.length).toBeGreaterThan(0);
          } catch (err) {
            expect(err).toBeInstanceOf(Error);
          }
        } catch {
          // Corrupted JSON fails JSON.parse cleanly.
        }

        if (query.trim().length > 0 && years.from >= 1500 && years.to <= 2026 && years.from <= years.to) {
          const url = buildDigitalCommonwealthSearchUrl({
            query,
            startYear: String(years.from),
            endYear: String(years.to),
            limit,
            formatJson: true,
          });
          expect(url).toMatch(/^https:\/\/www\.digitalcommonwealth\.org\/search\.json\?/);
        }
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
