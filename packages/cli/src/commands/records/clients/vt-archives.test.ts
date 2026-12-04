import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  genealogyQueryGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import {
  buildVtPreservicaSearchUrl,
  buildVtVhsSearchUrl,
  parseVtPreservicaItemHtml,
  parseVtPreservicaSearchHtml,
  parseVtVhsSearchHtml,
  resolveVtPreservicaItemRef,
  runVtArchivesCommand,
  VT_PRESERVICA_BASE,
  VT_VHS_BASE,
} from './vt-archives.js';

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

const SAMPLE_PRESERVICA_SEARCH_HTML = `<!DOCTYPE html>
<html><body>
  <h1 class="page-title">24 total results</h1>
  <div class="one_sixth result-item" onclick="window.location='https://vermont.access.preservica.com/IO_aaaa1111-bbbb-2222/'" title="Town Meeting Minutes - Alden Mercer">
    <img class="thumbnail" src="/download/thumbnail/IO_aaaa1111-bbbb-2222" />
    <a href="https://vermont.access.preservica.com/IO_aaaa1111-bbbb-2222/">Town Meeting Minutes - Alden Mercer</a>
  </div>
  <div class="result-item" onclick="window.location='https://vermont.access.preservica.com/IO_aaaa1111-bbbb-2222/'">
    <a href="https://vermont.access.preservica.com/IO_aaaa1111-bbbb-2222/">Duplicate Item</a>
  </div>
  <div class="result-item" onclick="window.location='/SO_cccc3333-dddd-4444/'" title="Burlington Vital Ledger">
    <img class="thumbnail" src="javascript:void(0)" />
  </div>
  <div class="result-item" onclick="window.location='https://vermont.access.preservica.com/uncategorized/item-9/'">
  </div>
  <div class="result-item"><span>No URL here</span></div>
</body></html>`;

const SAMPLE_PRESERVICA_ITEM_HTML = `<!DOCTYPE html>
<html><body>
  <h1>Town Meeting Minutes - Alden Mercer</h1>
  <span class="metadata-title">Agency:</span>
  <span class="metadata-content">Vermont Secretary of State</span>
  <span class="metadata-title">Date:</span>
  <span class="metadata-content">1874</span>
  <span class="metadata-title">EmptyField:</span>
  <span class="metadata-content">   </span>
  <a href="/download/file/IO_aaaa1111-bbbb-2222">Download PDF</a>
  <a href="/download/file/IO_second">Second Download</a>
</body></html>`;

const SAMPLE_VHS_SEARCH_HTML = `<!DOCTYPE html>
<html><body>
  <p class="simplesearch-results">182 Results found for "Burlington"</p>
  <div class="simplesearch-results-list">
    <div class="simplesearch-result">
      <div class="type">Article</div>
      <div class="info">
        <div class="title"><a href="research/burlington-mill-records" title="Burlington Mill Records">Burlington Mill Records (Clara Vance)</a></div>
        <div class="extract"><p>Account books kept in Burlington from 1860 to 1885.</p></div>
      </div>
    </div>
    <div class="simplesearch-result">
      <div class="type">Article</div>
      <div class="info">
        <div class="title"><a href="research/burlington-mill-records">Duplicate</a></div>
      </div>
    </div>
    <div class="simplesearch-result">
      <a href="/digital-resources/genealogy-guide" title="Vermont Genealogy Guide"></a>
    </div>
    <div class="simplesearch-result">
      <a href="#skip">Anchor only</a>
    </div>
    <div class="simplesearch-result">
      <a href="ftp://ignored.example/doc">Non-HTTP scheme</a>
    </div>
  </div>
</body></html>`;

describe('vt-archives helpers and parsers', () => {
  it('builds URLs and validates Preservica item references', () => {
    expect(buildVtPreservicaSearchUrl('Alden Mercer')).toBe(`${VT_PRESERVICA_BASE}/?s=Alden+Mercer`);
    expect(() => buildVtPreservicaSearchUrl('   ')).toThrow(/Missing search query/);

    expect(buildVtVhsSearchUrl('Clara Vance')).toBe(`${VT_VHS_BASE}/search-results?search=Clara+Vance&id=7`);
    expect(() => buildVtVhsSearchUrl('')).toThrow(/Missing search query/);

    expect(resolveVtPreservicaItemRef('IO_aaaa1111-bbbb')).toEqual([
      'IO_aaaa1111-bbbb',
      `${VT_PRESERVICA_BASE}/IO_aaaa1111-bbbb/`,
    ]);
    expect(resolveVtPreservicaItemRef('https://vermont.access.preservica.com/SO_9999/')).toEqual([
      'SO_9999',
      `${VT_PRESERVICA_BASE}/SO_9999/`,
    ]);
    expect(
      resolveVtPreservicaItemRef('https://vermont.access.preservica.com/collections/vital-ledger/')
    ).toEqual(['vital-ledger', `${VT_PRESERVICA_BASE}/collections/vital-ledger/`]);

    expect(() => resolveVtPreservicaItemRef('')).toThrow(/Vermont Preservica item URL/);
    expect(() => resolveVtPreservicaItemRef('bad\nid')).toThrow(/Vermont Preservica item URL/);
    expect(() => resolveVtPreservicaItemRef('https://[bad')).toThrow(/Invalid Vermont Preservica URL/);
    expect(() => resolveVtPreservicaItemRef('https://example.org/IO_123')).toThrow(
      /Refusing disallowed Vermont Preservica URL/
    );
    expect(() => resolveVtPreservicaItemRef('https://vermont.access.preservica.com/')).toThrow(
      /Vermont Preservica item URL/
    );
    expect(() => resolveVtPreservicaItemRef('not-an-id')).toThrow(/Vermont Preservica item URL/);
  });

  it('parses Vermont Preservica search/item HTML and VHS SimpleSearch HTML', () => {
    const pSearch = parseVtPreservicaSearchHtml(SAMPLE_PRESERVICA_SEARCH_HTML, 10);
    expect(pSearch.total).toBe(24);
    expect(pSearch.results).toEqual([
      {
        id: 'IO_aaaa1111-bbbb-2222',
        title: 'Town Meeting Minutes - Alden Mercer',
        url: `${VT_PRESERVICA_BASE}/IO_aaaa1111-bbbb-2222/`,
        thumbnail_url: `${VT_PRESERVICA_BASE}/download/thumbnail/IO_aaaa1111-bbbb-2222`,
      },
      {
        id: 'SO_cccc3333-dddd-4444',
        title: 'Burlington Vital Ledger',
        url: `${VT_PRESERVICA_BASE}/SO_cccc3333-dddd-4444/`,
        thumbnail_url: null,
      },
      {
        id: null,
        title: '(no title)',
        url: `${VT_PRESERVICA_BASE}/uncategorized/item-9/`,
        thumbnail_url: null,
      },
    ]);
    expect(parseVtPreservicaSearchHtml(SAMPLE_PRESERVICA_SEARCH_HTML, 1).results).toHaveLength(1);

    const pItem = parseVtPreservicaItemHtml(
      SAMPLE_PRESERVICA_ITEM_HTML,
      'IO_aaaa1111-bbbb-2222',
      `${VT_PRESERVICA_BASE}/IO_aaaa1111-bbbb-2222/`
    );
    expect(pItem).toEqual({
      id: 'IO_aaaa1111-bbbb-2222',
      title: 'Town Meeting Minutes - Alden Mercer',
      url: `${VT_PRESERVICA_BASE}/IO_aaaa1111-bbbb-2222/`,
      download_url: `${VT_PRESERVICA_BASE}/download/file/IO_aaaa1111-bbbb-2222`,
      fields: [
        ['Agency', 'Vermont Secretary of State'],
        ['Date', '1874'],
      ],
    });

    const pItemFallback = parseVtPreservicaItemHtml(
      '<html><body></body></html>',
      'IO_fallback9',
      `${VT_PRESERVICA_BASE}/IO_fallback9/`
    );
    expect(pItemFallback.title).toBe('IO_fallback9');
    expect(pItemFallback.download_url).toBe(`${VT_PRESERVICA_BASE}/download/file/IO_fallback9`);

    const pFolder = parseVtPreservicaItemHtml(
      '<html><body><h1>Folder</h1></body></html>',
      'SO_folder1',
      `${VT_PRESERVICA_BASE}/SO_folder1/`
    );
    expect(pFolder.download_url).toBeNull();

    const vhs = parseVtVhsSearchHtml(SAMPLE_VHS_SEARCH_HTML, 10);
    expect(vhs.total).toBe(182);
    expect(vhs.results).toEqual([
      {
        title: 'Burlington Mill Records (Clara Vance)',
        type: 'Article',
        excerpt: 'Account books kept in Burlington from 1860 to 1885.',
        url: `${VT_VHS_BASE}/research/burlington-mill-records`,
      },
      {
        title: 'Vermont Genealogy Guide',
        type: null,
        excerpt: null,
        url: `${VT_VHS_BASE}/digital-resources/genealogy-guide`,
      },
    ]);
    expect(parseVtVhsSearchHtml(SAMPLE_VHS_SEARCH_HTML, 1).results).toHaveLength(1);
    expect(
      parseVtVhsSearchHtml('<div class="simplesearch-result"><a href="http://[bad">x</a></div>', 5).results
    ).toEqual([]);
  });
});

describe('kinloom vt-archives CLI subcommands', () => {
  it('handles help, unknown subcommands, preservica search/item, vhs search, and HTTP errors', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url.includes('vermonthistory.org')) {
        return new Response(SAMPLE_VHS_SEARCH_HTML, { status: 200 });
      }
      if (url.includes('/IO_aaaa1111-bbbb-2222/')) {
        return new Response(SAMPLE_PRESERVICA_ITEM_HTML, { status: 200 });
      }
      return new Response(SAMPLE_PRESERVICA_SEARCH_HTML, { status: 200 });
    });

    expect((await runVtArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom vt-archives');
    expect((await runVtArchivesCommand(['preservica', '--help'], ctx)).exitCode).toBe(0);
    expect((await runVtArchivesCommand(['vhs', '--help'], ctx)).exitCode).toBe(0);

    expect((await runVtArchivesCommand(['badsub'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'badsub'");
    expect((await runVtArchivesCommand(['preservica'], ctx)).exitCode).toBe(2);
    expect((await runVtArchivesCommand(['vhs'], ctx)).exitCode).toBe(2);

    stdout.length = 0;
    expect((await runVtArchivesCommand(['preservica', 'Alden Mercer', '--limit', '2'], ctx)).exitCode).toBe(
      0
    );
    expect(stdout.join('\n')).toContain('Vermont State Archives Preservica: 24 total (2 shown)');
    expect(stdout.join('\n')).toContain('[IO_aaaa1111-bbbb-2222] Town Meeting Minutes - Alden Mercer');

    stdout.length = 0;
    expect((await runVtArchivesCommand(['vsara', '--query', 'Alden Mercer', '--json'], ctx)).exitCode).toBe(
      0
    );
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ total: 24, count: 3 });

    stdout.length = 0;
    expect(
      (await runVtArchivesCommand(['preservica', '--item', 'IO_aaaa1111-bbbb-2222'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Item IO_aaaa1111-bbbb-2222: Town Meeting Minutes - Alden Mercer');
    expect(stdout.join('\n')).toContain('Agency: Vermont Secretary of State');

    stdout.length = 0;
    expect(
      (await runVtArchivesCommand(['preservica', '--item', 'IO_aaaa1111-bbbb-2222', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      item: { id: 'IO_aaaa1111-bbbb-2222' },
    });

    stdout.length = 0;
    expect((await runVtArchivesCommand(['vhs', 'Burlington'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Vermont Historical Society: 182 total (2 shown)');
    expect(stdout.join('\n')).toContain('[Article] Burlington Mill Records (Clara Vance)');

    stdout.length = 0;
    expect((await runVtArchivesCommand(['history', '--query', 'Burlington', '--json'], ctx)).exitCode).toBe(
      0
    );
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ total: 182, count: 2 });

    const noTotalCtx = makeCaptureCtx(
      async () => new Response('<html><body></body></html>', { status: 200 })
    );
    expect((await runVtArchivesCommand(['preservica', 'Empty'], noTotalCtx.ctx)).exitCode).toBe(0);
    expect(noTotalCtx.stdout.join('\n')).toContain('0 shown');
    noTotalCtx.stdout.length = 0;
    expect((await runVtArchivesCommand(['vhs', 'Empty'], noTotalCtx.ctx)).exitCode).toBe(0);
    expect(noTotalCtx.stdout.join('\n')).toContain('0 shown');

    stdout.length = 0;
    expect(
      (await runVtArchivesCommand(['preservica', '--item', 'SO_cccc3333'], noTotalCtx.ctx)).exitCode
    ).toBe(0);
    expect(noTotalCtx.stdout.join('\n')).toContain('Item SO_cccc3333: SO_cccc3333');
    expect(noTotalCtx.stdout.join('\n')).not.toContain('Download:');

    const errCtx = makeCaptureCtx(async () => new Response('unavailable', { status: 404 }));
    expect((await runVtArchivesCommand(['preservica', 'Burlington'], errCtx.ctx)).exitCode).toBe(1);
    expect(
      (await runVtArchivesCommand(['preservica', '--item', 'IO_aaaa1111-bbbb-2222'], errCtx.ctx)).exitCode
    ).toBe(1);
    expect((await runVtArchivesCommand(['vhs', 'Burlington'], errCtx.ctx)).exitCode).toBe(1);
  });

  it('satisfies Hegel + NetEm property suite across preservica and vhs subcommands', async () => {
    const preservicaReport = await runClientHegelNetemSuite({
      name: 'vt-archives-preservica',
      handler: runVtArchivesCommand,
      buildArgs: (query) => ['preservica', '--query', query, '--json'],
      probeArgs: ['preservica', '--query', 'Burlington', '--json'],
      baseFetch: async () => new Response(SAMPLE_PRESERVICA_SEARCH_HTML, { status: 200 }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(preservicaReport.totalityCases).toBe(12);

    const vhsReport = await runClientHegelNetemSuite({
      name: 'vt-archives-vhs',
      handler: runVtArchivesCommand,
      buildArgs: (query) => ['vhs', '--query', query, '--json'],
      probeArgs: ['vhs', '--query', 'Burlington', '--json'],
      baseFetch: async () => new Response(SAMPLE_VHS_SEARCH_HTML, { status: 200 }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(vhsReport.totalityCases).toBe(12);
  });

  it('maintains HTML parser and URL invariants under arbitrary Hegel inputs', async () => {
    await hegel.testAsync(
      async (tc) => {
        const html = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 15 }), 'limit');
        const query = tc.draw(genealogyQueryGen(), 'query');

        const pSearch = parseVtPreservicaSearchHtml(html, limit);
        expect(pSearch.results.length).toBeLessThanOrEqual(limit);
        for (const hit of pSearch.results) {
          expect(hit.url).toMatch(/^https?:\/\//);
        }

        const pItem = parseVtPreservicaItemHtml(html, 'IO_test1', `${VT_PRESERVICA_BASE}/IO_test1/`);
        expect(pItem.id).toBe('IO_test1');

        const vhs = parseVtVhsSearchHtml(html, limit);
        expect(vhs.results.length).toBeLessThanOrEqual(limit);
        for (const hit of vhs.results) {
          expect(hit.url).toMatch(/^https?:\/\//);
        }

        if (query.trim().length > 0) {
          expect(buildVtPreservicaSearchUrl(query)).toMatch(
            /^https:\/\/vermont\.access\.preservica\.com\/\?/
          );
          expect(buildVtVhsSearchUrl(query)).toMatch(/^https:\/\/vermonthistory\.org\/search-results\?/);
        }
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
