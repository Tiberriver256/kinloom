import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  bookPageDetailsUrl,
  bookPageImageUrl,
  buildBooksSearchQuery,
  extractLeafTextFromDjvu,
  extractLeafTextFromHocr,
  parseBooksSearchPayload,
  parseSearchInsidePayload,
  resolveBookMetadata,
  runBooksCommand,
} from './books.js';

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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('books domain helpers', () => {
  it('builds Lucene search queries with creator and year or range filters', () => {
    expect(buildBooksSearchQuery('Arthur Alder', {})).toBe('mediatype:texts AND (Arthur Alder)');
    expect(buildBooksSearchQuery('Clara Mercer', { creator: 'Jane "Editor" Doe', year: '1885' })).toBe(
      'mediatype:texts AND (Clara Mercer) AND creator:("Jane \\"Editor\\" Doe") AND year:1885'
    );
    expect(buildBooksSearchQuery('county history', { year: '1880-1895' })).toBe(
      'mediatype:texts AND (county history) AND year:[1880 TO 1895]'
    );
    expect(() => buildBooksSearchQuery('   ', {})).toThrow(/Missing search query/);
    expect(() => buildBooksSearchQuery('history', { year: '188x' })).toThrow(/Invalid --year/);
  });

  it('parses search, metadata, search-inside, and hOCR/djvu leaf payloads cleanly', () => {
    expect(bookPageImageUrl('alderbook1885', 12)).toBe(
      'https://archive.org/download/alderbook1885/page/n12.jpg'
    );
    expect(bookPageDetailsUrl('alderbook1885', 12)).toBe(
      'https://archive.org/details/alderbook1885/page/n12'
    );

    const parsed = parseBooksSearchPayload({
      response: {
        numFound: 2,
        docs: [
          {
            identifier: 'alderbook1885',
            title: ['History of Alder County'],
            creator: ['Arthur Alder', 'Clara Mercer'],
            year: 1885,
            date: '1885-01-01T00:00:00Z',
          },
          {
            identifier: 'mercer1892',
            date: '1892',
          },
          { title: 'missing-id' },
        ],
      },
    });
    expect(parsed.total).toBe(2);
    expect(parsed.results).toEqual([
      {
        identifier: 'alderbook1885',
        title: 'History of Alder County',
        creator: 'Arthur Alder; Clara Mercer',
        year: 1885,
        date: '1885-01-01T00:00:00Z',
        details_url: 'https://archive.org/details/alderbook1885',
      },
      {
        identifier: 'mercer1892',
        title: '(untitled)',
        creator: null,
        year: 1892,
        date: '1892',
        details_url: 'https://archive.org/details/mercer1892',
      },
    ]);
    expect(() => parseBooksSearchPayload({})).toThrow(/Unexpected Internet Archive search/);

    const meta = resolveBookMetadata('alderbook1885', {
      d2: 'ia800101.us.archive.org',
      dir: '/4/items/alderbook1885',
      metadata: { title: 'History of Alder County' },
      files: [{ name: 'alderbook1885_djvu.txt' }, { size: 12 }],
    });
    expect(meta).toEqual({
      host: 'ia800101.us.archive.org',
      dir: '/4/items/alderbook1885',
      title: 'History of Alder County',
      files: ['alderbook1885_djvu.txt'],
    });
    expect(() => resolveBookMetadata('missing', {})).toThrow(/No Internet Archive item metadata/);

    const inside = parseSearchInsidePayload(
      'alderbook1885',
      {
        indexed: true,
        matches: [
          { text: 'Born near <IA_FTS_MATCH>Springfield</IA_FTS_MATCH> in 1850.', par: [{ page: 15 }] },
          { text: 'Unpaged note', par: [] },
          'ignored',
        ],
      },
      10
    );
    expect(inside.totalMatches).toBe(3);
    expect(inside.matches).toEqual([
      {
        leaf: 15,
        page: 15,
        snippet: 'Born near Springfield in 1850.',
        details_url: 'https://archive.org/details/alderbook1885/page/n15',
        image_url: 'https://archive.org/download/alderbook1885/page/n15.jpg',
      },
      {
        leaf: null,
        page: null,
        snippet: 'Unpaged note',
        details_url: null,
        image_url: null,
      },
    ]);
    expect(() => parseSearchInsidePayload('alderbook1885', 'bad', 5)).toThrow(/Unexpected search-inside/);

    const buf = Buffer.from('Leaf zero text\nLeaf one text', 'utf8');
    expect(
      extractLeafTextFromHocr(
        [
          [0, 14],
          [15, 28],
        ],
        buf,
        1,
        'alderbook1885'
      )
    ).toBe('Leaf one text');
    expect(() => extractLeafTextFromHocr({}, buf, 0, 'alderbook1885')).toThrow(/Invalid hOCR/);
    expect(() => extractLeafTextFromHocr([[0, 5]], buf, 4, 'alderbook1885')).toThrow(/out of range/);

    expect(extractLeafTextFromDjvu('Zero\x0cOne\r\nTwo', 1, 'alderbook1885')).toBe('One\nTwo');
    expect(() => extractLeafTextFromDjvu('OnlyZero', 2, 'alderbook1885')).toThrow(/out of range/);
  });
});

describe('kinloom books CLI subcommands', () => {
  it('renders help and rejects unknown subcommands', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => jsonResponse({}));
    expect((await runBooksCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom books');

    expect((await runBooksCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect((await runBooksCommand(['search-inside', '--help'], ctx)).exitCode).toBe(0);
    expect((await runBooksCommand(['page', '--help'], ctx)).exitCode).toBe(0);

    const bad = await runBooksCommand(['unknown'], ctx);
    expect(bad.exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'unknown'");
  });

  it('runs books search in text and JSON modes and handles non-JSON errors', async () => {
    const requested: string[] = [];
    const { ctx, stdout } = makeCaptureCtx(async (input) => {
      requested.push(String(input));
      return jsonResponse({
        response: {
          numFound: 1,
          docs: [
            {
              identifier: 'alderhistory1888',
              title: 'History of Alder Valley',
              creator: 'Arthur Alder',
              year: 1888,
            },
          ],
        },
      });
    });

    const textRes = await runBooksCommand(
      ['search', 'Alder Valley', '--creator', 'Arthur Alder', '--year', '1888'],
      ctx
    );
    expect(textRes.exitCode).toBe(0);
    expect(requested[0]).toContain('advancedsearch.php');
    expect(stdout.join('\n')).toContain('alderhistory1888 | History of Alder Valley | Arthur Alder | 1888');

    stdout.length = 0;
    const jsonRes = await runBooksCommand(['search', 'Alder Valley', '--limit', '5', '--json'], ctx);
    expect(jsonRes.exitCode).toBe(0);
    const parsed = JSON.parse(stdout.join('\n')) as { total: number; results: Array<{ identifier: string }> };
    expect(parsed.total).toBe(1);
    expect(parsed.results[0]?.identifier).toBe('alderhistory1888');

    const badCtx = makeCaptureCtx(async () => new Response('not-json', { status: 200 }));
    const errRes = await runBooksCommand(['search', 'Alder'], badCtx.ctx);
    expect(errRes.exitCode).toBe(1);
    expect(badCtx.stderr.join('\n')).toContain('non-JSON');
  });

  it('runs books search-inside via metadata host/dir resolution and fulltext/inside.php', async () => {
    const { ctx, stdout } = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url === 'https://archive.org/metadata/alderhistory1888') {
        return jsonResponse({
          d1: 'ia601602.us.archive.org',
          dir: '/6/items/alderhistory1888',
          metadata: { title: 'History of Alder Valley' },
          files: [],
        });
      }
      if (url.startsWith('https://ia601602.us.archive.org/fulltext/inside.php?')) {
        return jsonResponse({
          indexed: true,
          matches: [
            {
              text: 'Settled by <IA_FTS_MATCH>Clara Mercer</IA_FTS_MATCH> in 1854.',
              par: [{ page: 42 }],
            },
          ],
        });
      }
      return new Response('not found', { status: 404 });
    });

    const textRes = await runBooksCommand(['search-inside', 'alderhistory1888', 'Clara Mercer'], ctx);
    expect(textRes.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('leaf n42 (page 42): Settled by Clara Mercer in 1854.');
    expect(stdout.join('\n')).toContain('https://archive.org/download/alderhistory1888/page/n42.jpg');

    stdout.length = 0;
    const jsonRes = await runBooksCommand(['inside', 'alderhistory1888', 'Clara Mercer', '--json'], ctx);
    expect(jsonRes.exitCode).toBe(0);
    const payload = JSON.parse(stdout.join('\n')) as { matches: Array<{ leaf: number; snippet: string }> };
    expect(payload.matches[0]?.leaf).toBe(42);
    expect(payload.matches[0]?.snippet).toBe('Settled by Clara Mercer in 1854.');

    const missingHostCtx = makeCaptureCtx(async () =>
      jsonResponse({ metadata: { title: 'No Host' }, files: [] })
    );
    const missingHostRes = await runBooksCommand(
      ['search-inside', 'alderhistory1888', 'Clara'],
      missingHostCtx.ctx
    );
    expect(missingHostRes.exitCode).toBe(1);
    expect(missingHostCtx.stderr.join('\n')).toContain('missing d1/d2 host or dir');

    const emptyQ = await runBooksCommand(['search-inside', 'alderhistory1888', '   '], ctx);
    expect(emptyQ.exitCode).toBe(2);
  });

  it('runs books page using hOCR pageindex+searchtext and djvu.txt fallback', async () => {
    const searchText = 'Cover leaf\nPage 1 text about Jan Bakker in Rotterdam.';
    const idxGz = gzipSync(
      Buffer.from(
        JSON.stringify([
          [0, 10],
          [11, searchText.length],
        ]),
        'utf8'
      )
    );
    const txtGz = gzipSync(Buffer.from(searchText, 'utf8'));

    const hocrCtx = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url === 'https://archive.org/metadata/alderhistory1888') {
        return jsonResponse({
          metadata: { title: 'History of Alder Valley' },
          files: [
            { name: 'alderhistory1888_hocr_pageindex.json.gz' },
            { name: 'alderhistory1888_hocr_searchtext.txt.gz' },
          ],
        });
      }
      if (url.endsWith('_hocr_pageindex.json.gz')) {
        return new Response(idxGz, { status: 200 });
      }
      if (url.endsWith('_hocr_searchtext.txt.gz')) {
        return new Response(txtGz, { status: 200 });
      }
      return new Response('missing', { status: 404 });
    });

    const hocrRes = await runBooksCommand(['page', 'alderhistory1888', '1', '--json'], hocrCtx.ctx);
    expect(hocrRes.exitCode).toBe(0);
    const parsed = JSON.parse(hocrCtx.stdout.join('\n')) as {
      leaf: number;
      source: string;
      text: string;
      image_url: string;
    };
    expect(parsed.leaf).toBe(1);
    expect(parsed.source).toBe('hocr');
    expect(parsed.text).toBe('Page 1 text about Jan Bakker in Rotterdam.');
    expect(parsed.image_url).toBe('https://archive.org/download/alderhistory1888/page/n1.jpg');

    const djvuCtx = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url === 'https://archive.org/metadata/djvubook1901') {
        return jsonResponse({
          metadata: { title: 'DjVu Book' },
          files: [{ name: 'djvubook1901_djvu.txt' }],
        });
      }
      return new Response('Leaf 0\x0cLeaf 1 from djvu text', { status: 200 });
    });

    const djvuRes = await runBooksCommand(['ocr', 'djvubook1901', 'n1'], djvuCtx.ctx);
    expect(djvuRes.exitCode).toBe(0);
    expect(djvuCtx.stdout.join('\n')).toContain('Leaf 1 from djvu text');
    expect(djvuCtx.stdout.join('\n')).toContain('https://archive.org/download/djvubook1901/page/n1.jpg');

    const negLeaf = await runBooksCommand(['page', 'djvubook1901', '-1'], djvuCtx.ctx);
    expect(negLeaf.exitCode).toBe(2);

    const noOcrCtx = makeCaptureCtx(async () => jsonResponse({ metadata: { title: 'No OCR' }, files: [] }));
    const noOcrRes = await runBooksCommand(['page', 'noocrbook', '0'], noOcrCtx.ctx);
    expect(noOcrRes.exitCode).toBe(1);
    expect(noOcrCtx.stderr.join('\n')).toContain('No OCR text files');
  });

  it('covers minimal metadata, unindexed search-inside, and fallback text formatting', async () => {
    const emptySearch = parseBooksSearchPayload({
      response: { docs: [{ identifier: 'bare1', title: [], creator: 42, year: 'unknown', date: 'n.d.' }] },
    });
    expect(emptySearch.total).toBe(0);
    expect(emptySearch.results[0]).toMatchObject({
      identifier: 'bare1',
      title: '(untitled)',
      creator: null,
      year: null,
    });

    const filesOnly = resolveBookMetadata('f1', {
      d1: 'ia1.us.archive.org',
      files: [{ name: 'f1_djvu.txt' }],
    });
    expect(filesOnly.title).toBeNull();
    expect(filesOnly.dir).toBe('');

    const unindexed = parseSearchInsidePayload(
      'f1',
      { indexed: false, matches: [{ text: 'hit', par: [{ page: -1 }] }] },
      5
    );
    expect(unindexed.indexed).toBe(false);
    expect(unindexed.matches[0]?.leaf).toBeNull();

    const { ctx, stdout } = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url.includes('advancedsearch.php')) {
        return jsonResponse({
          response: { numFound: 1, docs: [{ identifier: 'bare1', title: 'Bare Title' }] },
        });
      }
      if (url.includes('/metadata/')) {
        return jsonResponse({ d1: 'ia1.us.archive.org', dir: '/1/items/bare1', files: [] });
      }
      return jsonResponse({ indexed: true, matches: [{ text: 'Unpaged snippet', par: [] }] });
    });

    expect((await runBooksCommand(['search', 'Bare'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('- bare1 | Bare Title');

    stdout.length = 0;
    expect((await runBooksCommand(['search-inside', 'bare1', 'Unpaged'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('leaf unknown: Unpaged snippet');
  });
});
