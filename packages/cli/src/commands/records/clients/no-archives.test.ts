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
  buildDigitalarkivetPersonsUrl,
  buildNbSearchUrl,
  NO_DIGITALARKIVET_BASE,
  NO_NB_ITEMS_URL,
  NO_NB_WEB_BASE,
  parseDigitalarkivetPersonsHtml,
  parseNbCatalogJson,
  runNoArchivesCommand,
} from './no-archives.js';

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

const SAMPLE_NB_HAL_JSON = {
  _links: {
    self: { href: `${NO_NB_ITEMS_URL}?q=Nils+Lindholm&page=0&size=2` },
    next: { href: `${NO_NB_ITEMS_URL}?q=Nils+Lindholm&page=1&size=2` },
  },
  page: {
    number: 0,
    size: 2,
    totalElements: 128,
    totalPages: 64,
  },
  _embedded: {
    items: [
      {
        id: 'nb-item-001',
        _links: {
          self: { href: 'https://api.nb.no:443/catalog/v1/items/nb-item-001' },
          presentation: { href: 'https://api.nb.no:443/catalog/v1/iiif/nb-item-001/manifest' },
        },
        accessInfo: {
          isDigital: true,
          isPublicDomain: true,
          viewability: 'ALL',
        },
        metadata: {
          identifiers: { urn: 'URN:NBN:no-nb_digibok_2020010100001' },
          title: 'Bygdebok for Fjordvik — Nils Lindholm',
          mediaTypes: ['bøker'],
          creators: ['Lindholm, Nils', 'Vance, Clara'],
          originInfo: { publisher: 'Nordisk Forlag', issued: '1898' },
          languages: [{ code: 'nob' }, 'nno'],
        },
      },
      {
        id: 'nb-item-002',
        _links: {
          self: { href: 'https://api.nb.no:443/catalog/v1/items/nb-item-002' },
        },
        accessInfo: {
          isDigital: false,
          isPublicDomain: false,
          viewability: 'NONE',
        },
        metadata: {
          titleInfos: [{ title: 'Fjordvik Tidende 1905' }],
          mediaTypes: ['aviser'],
          creators: [],
          originInfo: { issued: '19050412' },
        },
      },
      {
        // Missing both id and title -> skipped cleanly
        metadata: {},
      },
      'not-an-object',
    ],
  },
};

const SAMPLE_DIGITALARKIVET_HTML = `<!DOCTYPE html>
<html lang="en"><body>
  <div class="result-title">
    <span class="pull-left" data-hits="142">Your search resulted in 142 hits</span>
  </div>
  <ul class="pagination">
    <li class="active"><span>1</span></li>
    <li><a href="/en/search/persons/advanced?firstname=Nils&amp;lastname=Lindholm&amp;page=2" title="Next">Next</a></li>
  </ul>
  <div id="searchResultList" class="result-list clearfix">
    <div class="unit">
      <div class="name">
        <a href="/en/view/person/pf01036392000101" class="block-link">
          Nils Lindholm
          <div class="born">(b. 1854, Bergen)</div>
        </a>
      </div>
      <div class="gender"><span class="sr-only">(male) </span></div>
      <div class="place"><span>Domicile:</span> Solbakken</div>
      <div class="action"><span>H:</span> 1891-01-01</div>
      <div class="stilling-stand"><span>Pos./Status:</span> Fisker</div>
      <div class="role"><span>Role:</span> husfar</div>
      <div class="source"><span>Source:</span> <a href="/en/source/52700">1891 census for Bergen</a></div>
    </div>
    <div class="unit">
      <div class="name">
        <a href="/en/view/person/pf01036392000101" class="block-link">Nils Lindholm</a>
      </div>
    </div>
    <div class="unit">
      <div class="name">
        <a href="https://www.digitalarkivet.no/en/view/255/pd000000000202" class="block-link">
          Clara Vance
          <div class="born">(b. 1858)</div>
        </a>
      </div>
      <div class="gender"><i class="fa fa-venus"></i></div>
      <div class="place"><span>Bosted:</span> Fjordvik</div>
      <div class="action"><span>Event:</span> 1882-06-14</div>
      <div class="stilling-stand"><span>Stilling/stand:</span> Hustru</div>
      <div class="role"><span>Rolle:</span> brud</div>
      <div class="source"><span>Source:</span> <a href="/en/source/52701">Parish register for Fjordvik 1875-1890</a></div>
    </div>
    <div class="unit">
      <div class="name">
        <a href="/en/view/person/pf01036392000303" class="block-link">Alden Mercer</a>
      </div>
      <div class="gender"><i class="fa fa-mars"></i></div>
    </div>
    <div class="unit">
      <div class="name"><a href="javascript:void(0)">Skip JS</a></div>
    </div>
    <div class="unit">
      <div class="name"><a href="/en/view/person/empty"><div class="born">(b. 1800)</div></a></div>
    </div>
  </div>
</body></html>`;

describe('no-archives URL builders and parsers', () => {
  it('builds NB HAL+JSON and Digitalarkivet advanced search URLs accurately', () => {
    const nbUrl = buildNbSearchUrl({
      query: 'Nils Lindholm',
      mediaType: 'books',
      from: 1850,
      to: 1920,
      digitalOnly: true,
      page: 2,
      size: 15,
    });
    expect(nbUrl).toContain(NO_NB_ITEMS_URL);
    expect(nbUrl).toContain('q=Nils+Lindholm');
    expect(nbUrl).toContain('filter=mediatype%3Ab%C3%B8ker');
    expect(nbUrl).toContain('filter=date%3A%5B18500101+TO+19201231%5D');
    expect(nbUrl).toContain('digitalAccessibleOnly=true');
    expect(nbUrl).toContain('page=2');
    expect(nbUrl).toContain('size=15');

    const nbAllUrl = buildNbSearchUrl({ query: 'Oslo', mediaType: 'all', from: 1900 });
    expect(nbAllUrl).not.toContain('mediatype');
    expect(nbAllUrl).toContain('filter=date%3A%5B19000101+TO+*%5D');

    const nbToOnlyUrl = buildNbSearchUrl({ query: 'Oslo', to: 1910 });
    expect(nbToOnlyUrl).toContain('filter=date%3A%5B*+TO+19101231%5D');

    const daUrl = buildDigitalarkivetPersonsUrl({
      firstName: 'Nils',
      lastName: 'Lindholm',
      birthFrom: 1850,
      birthTo: 1860,
      birthPlace: 'Bergen',
      domicile: 'Solbakken',
      from: 1880,
      to: 1910,
      page: 3,
    });
    expect(daUrl).toContain('firstname=Nils');
    expect(daUrl).toContain('lastname=Lindholm');
    expect(daUrl).toContain('birth_year_from=1850');
    expect(daUrl).toContain('birth_year_to=1860');
    expect(daUrl).toContain('birth_place=Bergen');
    expect(daUrl).toContain('domicile=Solbakken');
    expect(daUrl).toContain('event_year_from=1880');
    expect(daUrl).toContain('event_year_to=1910');
    expect(daUrl).toContain('page=3');
  });

  it('parses NB HAL+JSON catalog responses and rejects non-object payloads', () => {
    const parsed = parseNbCatalogJson(SAMPLE_NB_HAL_JSON, 10);
    expect(parsed.page).toBe(0);
    expect(parsed.size).toBe(2);
    expect(parsed.total).toBe(128);
    expect(parsed.total_pages).toBe(64);
    expect(parsed.next_url).toBe(`${NO_NB_ITEMS_URL}?q=Nils+Lindholm&page=1&size=2`);
    expect(parsed.results).toEqual([
      {
        id: 'nb-item-001',
        title: 'Bygdebok for Fjordvik — Nils Lindholm',
        creators: ['Lindholm, Nils', 'Vance, Clara'],
        media_types: ['bøker'],
        issued: '1898',
        publisher: 'Nordisk Forlag',
        languages: ['nob', 'nno'],
        is_digital: true,
        is_public_domain: true,
        viewability: 'ALL',
        url: `${NO_NB_WEB_BASE}/items/${encodeURIComponent('URN:NBN:no-nb_digibok_2020010100001')}`,
        iiif_manifest: 'https://api.nb.no/catalog/v1/iiif/nb-item-001/manifest',
      },
      {
        id: 'nb-item-002',
        title: 'Fjordvik Tidende 1905',
        creators: [],
        media_types: ['aviser'],
        issued: '19050412',
        publisher: null,
        languages: [],
        is_digital: false,
        is_public_domain: false,
        viewability: 'NONE',
        url: `${NO_NB_WEB_BASE}/items/nb-item-002`,
        iiif_manifest: null,
      },
    ]);

    expect(parseNbCatalogJson(SAMPLE_NB_HAL_JSON, 1).results).toHaveLength(1);
    expect(parseNbCatalogJson({}, 5)).toEqual({
      page: 0,
      size: 5,
      total: null,
      total_pages: null,
      next_url: null,
      results: [],
    });

    // Edge items: title-only with self link, id-only without title, invalid href
    const edgeCatalog = parseNbCatalogJson(
      {
        _embedded: {
          items: [
            {
              _links: { self: { href: 'https://api.nb.no/catalog/v1/items/self-only' } },
              metadata: { title: 'Title Only Item' },
            },
            {
              id: 'id-only-item',
              _links: { presentation: { href: 'not a url' } },
              metadata: {},
            },
          ],
        },
      },
      5
    );
    expect(edgeCatalog.results[0]).toMatchObject({
      id: 'https://api.nb.no/catalog/v1/items/self-only',
      title: 'Title Only Item',
      url: 'https://api.nb.no/catalog/v1/items/self-only',
    });
    expect(edgeCatalog.results[1]).toMatchObject({
      id: 'id-only-item',
      title: 'id-only-item',
      iiif_manifest: 'not a url',
    });
    expect(() => parseNbCatalogJson(['not-an-object'], 5)).toThrow(/non-object JSON/);
  });

  it('parses Digitalarkivet person result cards with deduplication and icon gender fallback', () => {
    const parsed = parseDigitalarkivetPersonsHtml(SAMPLE_DIGITALARKIVET_HTML, 10);
    expect(parsed.total).toBe(142);
    expect(parsed.next_url).toBe(
      `${NO_DIGITALARKIVET_BASE}/en/search/persons/advanced?firstname=Nils&lastname=Lindholm&page=2`
    );
    expect(parsed.results).toEqual([
      {
        record_id: 'person/pf01036392000101',
        name: 'Nils Lindholm',
        born: '(b. 1854, Bergen)',
        gender: 'male',
        domicile: 'Solbakken',
        event_date: '1891-01-01',
        position: 'Fisker',
        role: 'husfar',
        source_title: '1891 census for Bergen',
        source_url: `${NO_DIGITALARKIVET_BASE}/en/source/52700`,
        url: `${NO_DIGITALARKIVET_BASE}/en/view/person/pf01036392000101`,
      },
      {
        record_id: '255/pd000000000202',
        name: 'Clara Vance',
        born: '(b. 1858)',
        gender: 'female',
        domicile: 'Fjordvik',
        event_date: '1882-06-14',
        position: 'Hustru',
        role: 'brud',
        source_title: 'Parish register for Fjordvik 1875-1890',
        source_url: `${NO_DIGITALARKIVET_BASE}/en/source/52701`,
        url: `${NO_DIGITALARKIVET_BASE}/en/view/255/pd000000000202`,
      },
      {
        record_id: 'person/pf01036392000303',
        name: 'Alden Mercer',
        born: null,
        gender: 'male',
        domicile: null,
        event_date: null,
        position: null,
        role: null,
        source_title: null,
        source_url: null,
        url: `${NO_DIGITALARKIVET_BASE}/en/view/person/pf01036392000303`,
      },
    ]);
    expect(parseDigitalarkivetPersonsHtml(SAMPLE_DIGITALARKIVET_HTML, 1).results).toHaveLength(1);
    expect(parseDigitalarkivetPersonsHtml('<div>Your search resulted in 3,400 hits</div>', 5).total).toBe(
      3400
    );
    expect(
      parseDigitalarkivetPersonsHtml(
        '<div id="searchResultList"><div class="unit"><div class="name"><a href="ftp://example.org/x">FTP</a></div></div><div class="unit"><div class="name"><a href="http://[bad">Bad</a></div></div></div>',
        5
      ).results
    ).toEqual([]);
  });
});

describe('kinloom no-archives CLI subcommands', () => {
  it('handles help, unknown subcommands, validation errors, nb HAL+JSON, and Digitalarkivet persons', async () => {
    const requestedUrls: string[] = [];
    const { ctx, stdout, stderr } = makeCaptureCtx(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('api.nb.no')) {
        return new Response(JSON.stringify(SAMPLE_NB_HAL_JSON), {
          status: 200,
          headers: { 'content-type': 'application/hal+json; charset=utf-8' },
        });
      }
      return new Response(SAMPLE_DIGITALARKIVET_HTML, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    });

    // Root and subcommand help
    expect((await runNoArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom no-archives');
    expect((await runNoArchivesCommand(['nb', '--help'], ctx)).exitCode).toBe(0);
    expect((await runNoArchivesCommand(['persons', '--help'], ctx)).exitCode).toBe(0);

    // Validation errors
    expect((await runNoArchivesCommand(['invalid-cmd'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'invalid-cmd'");
    expect((await runNoArchivesCommand(['nb'], ctx)).exitCode).toBe(2);
    expect(
      (await runNoArchivesCommand(['nb', 'Lindholm', '--from', '1920', '--to', '1850'], ctx)).exitCode
    ).toBe(2);
    expect((await runNoArchivesCommand(['persons'], ctx)).exitCode).toBe(2);
    expect(
      (
        await runNoArchivesCommand(
          ['persons', '--last', 'Lindholm', '--birth-from', '1900', '--birth-to', '1850'],
          ctx
        )
      ).exitCode
    ).toBe(2);
    expect(
      (await runNoArchivesCommand(['persons', '--last', 'Lindholm', '--from', '1910', '--to', '1890'], ctx))
        .exitCode
    ).toBe(2);

    // NB text + JSON + alias
    stdout.length = 0;
    expect(
      (
        await runNoArchivesCommand(
          ['books', '--query', 'Nils Lindholm', '--media-type', 'books', '--digital-only'],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('National Library of Norway (NB): 128 total (2 shown)');
    expect(stdout.join('\n')).toContain('Bygdebok for Fjordvik — Nils Lindholm');

    stdout.length = 0;
    expect(
      (await runNoArchivesCommand(['nb', 'Lindholm', '--from', '1850', '--to', '1920', '--json'], ctx))
        .exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      total: 128,
      count: 2,
      page: 0,
    });

    // Persons text + JSON + single-token surname + multi-token name split
    stdout.length = 0;
    expect(
      (await runNoArchivesCommand(['persons', 'Nils Lindholm', '--domicile', 'Solbakken'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Digitalarkivet Persons: 142 total (3 shown)');
    expect(stdout.join('\n')).toContain('Nils Lindholm');
    expect(requestedUrls.some((u) => u.includes('firstname=Nils') && u.includes('lastname=Lindholm'))).toBe(
      true
    );

    stdout.length = 0;
    expect(
      (await runNoArchivesCommand(['da', '--query', 'Lindholm', '--page', '2', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      first_name: null,
      last_name: 'Lindholm',
      total: 142,
      count: 3,
      page: 2,
    });

    // Empty / null-total text responses for both nb and persons
    const emptyNbCtx = makeCaptureCtx(
      async () => new Response(JSON.stringify({ _embedded: { items: [] } }), { status: 200 })
    );
    expect((await runNoArchivesCommand(['nb', 'Jane Doe'], emptyNbCtx.ctx)).exitCode).toBe(0);
    expect(emptyNbCtx.stdout.join('\n')).toContain('National Library of Norway (NB): 0 shown');

    const emptyDaCtx = makeCaptureCtx(
      async () => new Response('<html><body>No hits</body></html>', { status: 200 })
    );
    expect(
      (await runNoArchivesCommand(['persons', '--birth-place', 'Bergen'], emptyDaCtx.ctx)).exitCode
    ).toBe(0);
    expect(emptyDaCtx.stdout.join('\n')).toContain('Digitalarkivet Persons: 0 shown');
  });

  it('handles HTTP errors, malformed JSON/HTML from NB, and anti-bot challenges cleanly', async () => {
    const http500 = makeCaptureCtx(async () => new Response('Server Error', { status: 404 }));
    expect((await runNoArchivesCommand(['nb', 'Lindholm'], http500.ctx)).exitCode).toBe(1);
    expect((await runNoArchivesCommand(['persons', 'Lindholm'], http500.ctx)).exitCode).toBe(1);

    const htmlForNb = makeCaptureCtx(
      async () => new Response('<!DOCTYPE html><html><body>Error</body></html>', { status: 200 })
    );
    expect((await runNoArchivesCommand(['nb', 'Lindholm'], htmlForNb.ctx)).exitCode).toBe(1);
    expect(htmlForNb.stderr.join('\n')).toContain('received an HTML page');

    const badJsonNb = makeCaptureCtx(async () => new Response('{bad json', { status: 200 }));
    expect((await runNoArchivesCommand(['nb', 'Lindholm'], badJsonNb.ctx)).exitCode).toBe(1);
    expect(badJsonNb.stderr.join('\n')).toContain('Invalid JSON');

    let calls = 0;
    const cfCtx = makeCaptureCtx(async () => {
      calls += 1;
      return new Response('<html><title>Just a moment...</title></html>', {
        status: 403,
        headers: { 'cf-mitigated': 'challenge', 'content-type': 'text/html' },
      });
    });
    const outcome = await runNoArchivesCommand(['persons', 'Nils Lindholm'], cfCtx.ctx);
    expect(outcome.exitCode).toBe(1);
    expect(calls).toBe(1);
    expect(cfCtx.stderr.join('\n')).toContain('anti-bot challenge');
  });

  it('satisfies Hegel + NetEm property suite across nb and persons', async () => {
    const nbReport = await runClientHegelNetemSuite({
      name: 'no-archives-nb',
      handler: runNoArchivesCommand,
      buildArgs: (query, years) => [
        'nb',
        '--query',
        query,
        '--from',
        String(years.from),
        '--to',
        String(years.to),
        '--json',
      ],
      probeArgs: ['nb', '--query', 'Nils Lindholm', '--json'],
      baseFetch: async () =>
        new Response(JSON.stringify(SAMPLE_NB_HAL_JSON), {
          status: 200,
          headers: { 'content-type': 'application/hal+json; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(nbReport.totalityCases).toBe(12);

    const personsReport = await runClientHegelNetemSuite({
      name: 'no-archives-persons',
      handler: runNoArchivesCommand,
      buildArgs: (query, years) => [
        'persons',
        '--query',
        query,
        '--from',
        String(years.from),
        '--to',
        String(years.to),
        '--json',
      ],
      probeArgs: ['persons', '--first', 'Nils', '--last', 'Lindholm', '--json'],
      baseFetch: async () => new Response(SAMPLE_DIGITALARKIVET_HTML, { status: 200 }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(personsReport.totalityCases).toBe(12);
  });

  it('maintains NB JSON, Digitalarkivet HTML, and URL invariants under arbitrary Hegel inputs', async () => {
    await hegel.testAsync(
      async (tc) => {
        const html = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const jsonBody = tc.draw(corruptedJsonPayloadGen(), 'jsonBody');
        const query = tc.draw(genealogyQueryGen(), 'query');
        const years = tc.draw(historicalYearRangeGen(), 'years');
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 15 }), 'limit');

        const nbUrl = buildNbSearchUrl({
          query: query || 'Lindholm',
          mediaType: 'books',
          from: years.from,
          to: years.to,
          size: limit,
        });
        expect(new URL(nbUrl).hostname).toBe('api.nb.no');

        const daUrl = buildDigitalarkivetPersonsUrl({
          lastName: query || 'Lindholm',
          birthFrom: years.from,
          birthTo: years.to,
        });
        expect(new URL(daUrl).hostname).toBe('www.digitalarkivet.no');

        const persons = parseDigitalarkivetPersonsHtml(html, limit);
        expect(persons.results.length).toBeLessThanOrEqual(limit);
        for (const hit of persons.results) {
          expect(hit.url).toMatch(/^https?:\/\//);
        }

        try {
          const parsedRaw: unknown = JSON.parse(jsonBody);
          const catalog = parseNbCatalogJson(parsedRaw, limit);
          expect(catalog.results.length).toBeLessThanOrEqual(limit);
          for (const item of catalog.results) {
            expect(item.url).toMatch(/^https?:\/\//);
          }
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
