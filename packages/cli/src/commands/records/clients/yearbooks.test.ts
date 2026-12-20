import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OpsIo } from '../../ops/telemetry.js';
import { createRecordContext, type RecordCommandContext } from '../runtime/types.js';
import {
  ancestorHuntStateUrl,
  buildIaYearbookQuery,
  buildTexasYearbookQuery,
  classifyArchiveHost,
  evaluateYearbookCandidate,
  extractFourDigitYear,
  JURISDICTIONS,
  resolveJurisdiction,
  resolveYearBounds,
} from './yearbooks/domain.js';
import {
  filterDirectoryEntries,
  filterFulltextHits,
  parseAncestorHuntIndexHtml,
  parseAncestorHuntStateHtml,
  parseIaFulltextResponse,
  parseIaSearchResponse,
  parseTexasOpenSearchResponse,
  parseYearbookLocation,
  resolveYearbookVolumeYear,
} from './yearbooks/parsers.js';
import { CALIFORNIA_REVEALED_IA_URL } from './yearbooks/types.js';
import { runYearbooksCommand } from './yearbooks.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeCtx(
  options: { cacheDir?: string; fetchImpl?: typeof fetch; nowMs?: () => number; env?: NodeJS.ProcessEnv } = {}
): {
  ctx: RecordCommandContext;
  stdout: string[];
  stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: OpsIo = {
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  };
  const env: NodeJS.ProcessEnv = {
    ...(options.cacheDir ? { KINLOOM_YEARBOOKS_CACHE_DIR: options.cacheDir } : {}),
    ...options.env,
  };
  const ctx = createRecordContext({
    io,
    env,
    fetchImpl:
      options.fetchImpl ??
      (async (input) => {
        throw new Error(`Unexpected live fetch to ${String(input)}`);
      }),
    sleepFn: async () => {},
    nowMs: options.nowMs ?? (() => 1_700_000_000_000),
  });
  return { ctx, stdout, stderr };
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('yearbooks domain helpers', () => {
  it('resolves all 50 U.S. states, DC, and 13 Canadian provinces/territories by code, full name, and aliases', () => {
    const usCount = JURISDICTIONS.filter((j) => j.country === 'US').length;
    const caCount = JURISDICTIONS.filter((j) => j.country === 'CA').length;
    expect(usCount).toBe(51);
    expect(caCount).toBe(13);

    for (const j of JURISDICTIONS) {
      expect(resolveJurisdiction(j.code).code).toBe(j.code);
      expect(resolveJurisdiction(j.name).code).toBe(j.code);
      expect(resolveJurisdiction(j.slug).code).toBe(j.code);
    }

    expect(resolveJurisdiction('Washington, D.C.').code).toBe('DC');
    expect(resolveJurisdiction('Québec').code).toBe('QC');
    expect(resolveJurisdiction('PEI').code).toBe('PE');
    expect(resolveJurisdiction('Newfoundland & Labrador').code).toBe('NL');
    expect(ancestorHuntStateUrl(resolveJurisdiction('NC'))).toBe(
      'https://theancestorhunt.com/blog/free-north-carolina-high-school-and-college-yearbooks-online/'
    );

    expect(() => resolveJurisdiction('Atlantis')).toThrow(/Unknown U\.S\. state or Canadian province/);
    expect(() => resolveJurisdiction('   ')).toThrow(/Unknown U\.S\. state or Canadian province/);
  });

  it('classifies archive hosts and extracts 4-digit years cleanly', () => {
    expect(classifyArchiveHost('https://archive.org/details/lincoln1956')).toBe('Internet Archive');
    expect(classifyArchiveHost('https://californiarevealed.org/do/abc')).toBe('California Revealed');
    expect(classifyArchiveHost('https://calisphere.org/item/123')).toBe('California Revealed');
    expect(classifyArchiveHost('https://www.digitalnc.org/collections/yearbooks/')).toBe('DigitalNC');
    expect(classifyArchiveHost('https://texashistory.unt.edu/ark:/67531/metapth1/')).toBe(
      'Portal to Texas History'
    );
    expect(classifyArchiveHost('https://www.familysearch.org/library/books/')).toBe('FamilySearch');
    expect(classifyArchiveHost('https://babel.hathitrust.org/cgi/pt?id=1')).toBe('HathiTrust');
    expect(classifyArchiveHost('https://springfieldlibrary.example.org/yearbooks')).toBe('Local / Library');
    expect(classifyArchiveHost('not a url')).toBe('Local / Library');

    expect(extractFourDigitYear('1956-06-01')).toBe(1956);
    expect(extractFourDigitYear('Class of 1942 Annual')).toBe(1942);
    expect(extractFourDigitYear('n.d.')).toBeUndefined();
    expect(extractFourDigitYear(undefined)).toBeUndefined();
  });

  it('builds Internet Archive and Texas Portal queries and resolves birth-year bounds', () => {
    const iaQuery = buildIaYearbookQuery({
      query: '"John Smith"',
      school: 'Lincoln High School',
      city: 'Springfield',
      state: resolveJurisdiction('IL'),
      yearFrom: 1952,
      yearTo: 1957,
    });
    expect(iaQuery).toBe(
      'mediatype:texts AND (collection:yearbooks OR collection:pub_yearbooks OR collection:yearbook-archive OR subject:"yearbooks") AND "Lincoln High School" AND "Springfield" AND ("Illinois" OR "IL") AND ("John Smith") AND year:[1952 TO 1957]'
    );

    expect(buildIaYearbookQuery({ yearFrom: 1950 })).toContain('year:[1950 TO *]');
    expect(buildIaYearbookQuery({ yearTo: 1960 })).toContain('year:[* TO 1960]');

    expect(buildTexasYearbookQuery({ school: 'Austin High School', city: 'Austin' })).toBe(
      'Austin High School Austin yearbook'
    );
    expect(buildTexasYearbookQuery({ query: 'Austin High Yearbook' })).toBe('Austin High Yearbook');
    expect(buildTexasYearbookQuery({})).toBe('yearbook');

    expect(resolveYearBounds({ birthYear: 1938 })).toEqual({
      yearFrom: 1952,
      yearTo: 1957,
      expectedGraduationYear: 1956,
      attendanceWindow: { from: 1952, to: 1957 },
    });
    expect(resolveYearBounds({ birthYear: 1938, yearFrom: 1954, yearTo: 1956 })).toEqual({
      yearFrom: 1954,
      yearTo: 1956,
      expectedGraduationYear: 1956,
      attendanceWindow: { from: 1952, to: 1957 },
    });

    expect(() => resolveYearBounds({ yearFrom: 1960, yearTo: 1950 })).toThrow(/must be <=/);
    expect(() => resolveYearBounds({ yearFrom: 1700 })).toThrow(/4-digit year between 1800 and 2100/);
  });
});

describe('yearbooks parsers', () => {
  it('parses Ancestor Hunt state HTML, filters noise, infers city, and classifies hosts', () => {
    const html = `
      <!doctype html>
      <html>
        <body>
          <nav><a href="https://example.org/nav-link">Nav Link</a></nav>
          <article class="entry-content">
            <p><a href="http://news.legacyfamilytree.com/legacy_news/2016/10/using-yearbooks-for-genealogical-research-.html">Using Yearbooks For Genealogical Research</a></p>
            <p><a href="https://www.recordclick.com/a-genealogy-education-school-yearbook-memories/">A Genealogy Education is in School Yearbooks</a></p>
            <p><a href="https://blog.genealogybank.com/genealogy-101-school-yearbooks.html">Genealogy 101: School Yearbooks</a></p>
            <p><a href="https://example.org/tips">Genealogical Tips For Old Annuals</a></p>
            <h2>High School Yearbooks</h2>
            <ul>
              <li>Austin – <a href="https://texashistory.unt.edu/ark:/67531/metapth100/">Austin High School (1950-1960)</a></li>
              <li>Raleigh: <a href="https://www.digitalnc.org/collections/yearbooks/raleigh-high/">Raleigh High School</a></li>
              <li>Springfield - <a href="https://archive.org/details/lincoln_high_1956">Lincoln High School</a></li>
              <li>Springfield - <a href="https://archive.org/details/lincoln_high_1956">Duplicate Link</a></li>
              <li><a href="https://californiarevealed.org/do/oak">Oakland High School</a></li>
              <li><a href="https://www.familysearch.org/library/books/idurl/1">State Annual Collection</a></li>
              <li><a href="https://springfieldlibrary.example.org/local-annuals">Springfield Public Library Annuals</a></li>
              <li><a href="https://theancestorhunt.com/blog/other/">Internal Link</a></li>
              <li><a href="https://www.facebook.com/sharer/sharer.php?u=x">Share on Facebook</a></li>
              <li><a href="https://example.org/noise">here</a></li>
              <li><a href="ftp://files.example.org/yearbook.zip">FTP File</a></li>
              <li><a href="http://[invalid-host">Broken Link</a></li>
              <li><a href="#top">Jump</a></li>
              <li><a href="mailto:info@example.org">Email</a></li>
            </ul>
            <h3>College Yearbooks</h3>
            <p><a href="https://babel.hathitrust.org/cgi/pt?id=demo.1">State Normal College Annual</a></p>
          </article>
          <footer><a href="https://example.org/footer">Footer Link</a></footer>
        </body>
      </html>
    `;

    const entries = parseAncestorHuntStateHtml(html);
    expect(entries).toHaveLength(7);

    // Fallback when page has no <article> or <main> wrapper
    const bareEntries = parseAncestorHuntStateHtml(
      '<html><body><p><a href="https://archive.org/details/bare_1950">Bare Yearbook</a></p></body></html>'
    );
    expect(bareEntries).toHaveLength(1);
    expect(bareEntries[0]?.label).toBe('Bare Yearbook');
    expect(entries[0]).toEqual({
      label: 'Austin High School (1950-1960)',
      url: 'https://texashistory.unt.edu/ark:/67531/metapth100/',
      archive: 'Portal to Texas History',
      city: 'Austin',
      section: 'High School Yearbooks',
      context: 'Austin – Austin High School (1950-1960)',
    });
    expect(entries[1]?.archive).toBe('DigitalNC');
    expect(entries[1]?.city).toBe('Raleigh');
    expect(entries[2]?.archive).toBe('Internet Archive');
    expect(entries[2]?.city).toBe('Springfield');
    expect(entries[3]?.archive).toBe('California Revealed');
    expect(entries[4]?.archive).toBe('FamilySearch');
    expect(entries[5]?.archive).toBe('Local / Library');
    expect(entries[6]?.archive).toBe('HathiTrust');
    expect(entries[6]?.section).toBe('College Yearbooks');
    expect(entries.some((e) => e.url.includes('legacyfamilytree.com'))).toBe(false);
    expect(entries.some((e) => e.url.includes('recordclick.com'))).toBe(false);
    expect(entries.some((e) => e.url.includes('genealogybank.com'))).toBe(false);
    expect(entries.some((e) => e.label === 'Genealogical Tips For Old Annuals')).toBe(false);
  });

  it('filters directory entries with word-boundary city matching and never matches city against url or school name', () => {
    const entries = [
      {
        label: 'Pioneer College Annual',
        url: 'https://archive.org/details/pioneer_college_1956',
        archive: 'Internet Archive' as const,
        city: 'Pioneer',
        context: 'Pioneer – Pioneer College Annual',
      },
      {
        label: 'Oakwood High School',
        url: 'https://archive.org/details/oakwood_high_1956',
        archive: 'Internet Archive' as const,
        city: 'Springfield',
        context: 'Springfield – Oakwood High School',
      },
      {
        label: 'Central High School',
        url: 'https://archive.org/details/central_1958',
        archive: 'Internet Archive' as const,
        context: 'Oakwood – Central High School',
      },
      {
        label: 'Ione Union High School',
        url: 'https://archive.org/details/ione_1960',
        archive: 'Internet Archive' as const,
        city: 'Ione',
        context: 'Ione – Ione Union High School',
      },
      {
        label: 'Valley Academy',
        url: 'https://example.org/oakwood-valley-academy',
        archive: 'Local / Library' as const,
      },
    ];

    expect(filterDirectoryEntries(entries, { city: 'Ione' }).map((e) => e.label)).toEqual([
      'Ione Union High School',
    ]);
    expect(filterDirectoryEntries(entries, { city: 'Oakwood' }).map((e) => e.label)).toEqual([
      'Central High School',
    ]);
    expect(filterDirectoryEntries(entries, { school: 'Oakwood' }).map((e) => e.label)).toEqual([
      'Oakwood High School',
    ]);
    expect(filterDirectoryEntries(entries, {})).toHaveLength(5);
  });

  it('parses yearbook locations from descriptions and creator parentheticals and prefers explicit volume years', () => {
    expect(
      parseYearbookLocation({
        description: 'This is the 1971 yearbook of Douglas High School in Douglas, AZ.',
      })
    ).toEqual({ city: 'Douglas', state: 'AZ', location: 'Douglas, AZ' });

    expect(
      parseYearbookLocation({
        description: 'Annual of Lincoln High School in Springfield, Illinois published in 1956.',
      })
    ).toEqual({ city: 'Springfield', state: 'IL', location: 'Springfield, IL' });

    expect(
      parseYearbookLocation({
        description: 'No city or state here.',
        creator: 'East Lincoln High School (Denver, N.C.)',
      })
    ).toEqual({ city: 'Denver', state: 'NC', location: 'Denver, NC' });

    expect(parseYearbookLocation({ description: 'General notes in the library.' })).toBeUndefined();

    expect(
      resolveYearbookVolumeYear({
        title: 'The Annual',
        identifier: 'annual1969town',
        rawYear: '1967',
        rawDate: '1967',
      })
    ).toBe('1969');

    expect(
      resolveYearbookVolumeYear({
        title: 'Lincoln High Annual 1968-1969',
        identifier: 'lincoln_series',
        rawYear: '1967',
        rawDate: '1967',
      })
    ).toBe('1969');

    expect(
      resolveYearbookVolumeYear({
        title: 'Lincoln High Yearbooks (1950-1960)',
        identifier: 'lincoln_series',
        rawYear: '1955',
        rawDate: '1955',
      })
    ).toBe('1955');

    expect(
      resolveYearbookVolumeYear({
        title: 'Lincoln High School Yearbook',
        identifier: 'classmates-yearbook-1950-1971-lincoln-high-school',
        rawYear: '',
        rawDate: '',
      })
    ).toBe('1971');

    expect(
      resolveYearbookVolumeYear({
        title: '   ',
        identifier: '   ',
        rawYear: '',
        rawDate: 'undated',
      })
    ).toBe('undated');
  });

  it('parses Ancestor Hunt master index HTML and maps state codes', () => {
    const indexHtml = `
      <html><body><main>
        <ul>
          <li><a href="/blog/free-north-carolina-high-school-and-college-yearbooks-online/">North Carolina</a></li>
          <li><a href="https://theancestorhunt.com/blog/free-texas-high-school-and-college-yearbooks-online/">Texas</a></li>
          <li><a href="https://theancestorhunt.com/blog/free-ontario-high-school-and-college-yearbooks-online/">Ontario</a></li>
          <li><a href="https://theancestorhunt.com/blog/free-ohio-high-school-and-college-yearbooks-online/">   </a></li>
          <li><a href="https://theancestorhunt.com/blog/free-texas-high-school-and-college-yearbooks-online/">Texas Duplicate</a></li>
          <li><a href="javascript:void(0)">Ignore Script</a></li>
          <li><a href="https://theancestorhunt.com/about.html">About</a></li>
        </ul>
      </main></body></html>
    `;
    const states = parseAncestorHuntIndexHtml(indexHtml);
    expect(states).toEqual([
      {
        label: 'North Carolina',
        url: 'https://theancestorhunt.com/blog/free-north-carolina-high-school-and-college-yearbooks-online/',
        state_code: 'NC',
      },
      {
        label: 'Texas',
        url: 'https://theancestorhunt.com/blog/free-texas-high-school-and-college-yearbooks-online/',
        state_code: 'TX',
      },
      {
        label: 'Ontario',
        url: 'https://theancestorhunt.com/blog/free-ontario-high-school-and-college-yearbooks-online/',
        state_code: 'ON',
      },
    ]);

    const bareStates = parseAncestorHuntIndexHtml(
      '<html><body><a href="https://theancestorhunt.com/blog/free-custom-region-yearbooks-online/">Custom Region</a></body></html>'
    );
    expect(bareStates).toEqual([
      {
        label: 'Custom Region',
        url: 'https://theancestorhunt.com/blog/free-custom-region-yearbooks-online/',
      },
    ]);
  });

  it('validates malformed IA search, IA fulltext, and Texas OpenSearch payloads', () => {
    expect(() => parseIaSearchResponse('bad', { query: 'x', page: 1, rows: 10 })).toThrow(
      /unexpected JSON shape/
    );
    expect(() =>
      parseIaSearchResponse(
        { responseHeader: { status: 400 }, response: {} },
        { query: 'x', page: 1, rows: 10 }
      )
    ).toThrow(/error status 400/);
    expect(() =>
      parseIaSearchResponse({ responseHeader: { status: 0 } }, { query: 'x', page: 1, rows: 10 })
    ).toThrow(/missing response block/);

    expect(() =>
      parseIaFulltextResponse('bad', {
        query: 'x',
        collection: 'yearbooks',
        metadataFilter: 'collection:yearbooks',
        page: 1,
        rows: 10,
      })
    ).toThrow(/unexpected JSON shape/);
    expect(() =>
      parseIaFulltextResponse(
        {},
        { query: 'x', collection: 'yearbooks', metadataFilter: 'collection:yearbooks', page: 1, rows: 10 }
      )
    ).toThrow(/missing response block/);

    const iaParsed = parseIaSearchResponse(
      {
        responseHeader: { status: 0 },
        response: {
          numFound: 3,
          docs: [
            null,
            { title: 'Missing identifier' },
            { identifier: 'bare_id', title: { nested: true }, creator: ['Lincoln High'], date: 'undated' },
            {
              identifier: 'annual1969town',
              title: 'The Annual',
              creator: 'Oakwood High School',
              year: 1967,
              date: '1967-01-01',
              description: 'This is the 1969 yearbook of Oakwood High School in Springfield, IL.',
            },
          ],
        },
      },
      { query: 'x', page: 1, rows: 10 }
    );
    expect(iaParsed.hits).toHaveLength(2);
    expect(iaParsed.hits[0]?.title).toBe('bare_id');
    expect(iaParsed.hits[0]?.creator).toBe('Lincoln High');
    expect(iaParsed.hits[1]?.year).toBe('1969');
    expect(iaParsed.hits[1]?.date).toBe('1967-01-01');
    expect(iaParsed.hits[1]?.location).toBe('Springfield, IL');
    expect(iaParsed.hits[1]?.city).toBe('Springfield');
    expect(iaParsed.hits[1]?.state).toBe('IL');

    const ftParsed = parseIaFulltextResponse(
      {
        response: {
          body: {
            hits: {
              total: { value: 3 },
              hits: [
                null,
                {
                  fields: {
                    identifier: 'lincoln_1956',
                    title: ['Lincoln High 1956'],
                    creator: ['Lincoln High School'],
                    date: '1956-05-01',
                    description: ['This is the 1956 yearbook of Lincoln High School in Springfield, IL.'],
                  },
                  highlight: { text: [`Senior {{{John Smith}}} ${'A'.repeat(250)}`] },
                },
                {
                  fields: { identifier: 'lincoln_1957' },
                },
                { fields: { title: 'Missing ID' } },
              ],
            },
          },
        },
      },
      {
        query: '"John Smith"',
        collection: 'yearbooks',
        metadataFilter: 'collection:yearbooks',
        page: 1,
        rows: 10,
      }
    );
    expect(ftParsed.total).toBe(3);
    expect(ftParsed.collection).toBe('yearbooks');
    expect(ftParsed.hits).toHaveLength(2);
    expect(ftParsed.hits[0]?.year).toBe('1956');
    expect(ftParsed.hits[0]?.location).toBe('Springfield, IL');
    expect(ftParsed.hits[0]?.snippet.endsWith(' ...')).toBe(true);
    expect(ftParsed.hits[0]?.lookup_hint).toBe('kinloom ia lookup lincoln_1956 --leaf 0');
    expect(ftParsed.hits[1]?.title).toBe('lincoln_1957');
    expect(ftParsed.hits[1]?.year).toBe('1957');
    expect(ftParsed.hits[1]?.snippet).toBe('');

    expect(() => parseTexasOpenSearchResponse('bad', { query: 'x', page: 1 })).toThrow(
      /unexpected JSON shape/
    );
    expect(() => parseTexasOpenSearchResponse({ feed: 'bad' }, { query: 'x', page: 1 })).toThrow(
      /malformed feed/
    );

    const txSingle = parseTexasOpenSearchResponse(
      {
        feed: {
          'opensearch:totalResults': '1',
          entry: {
            id: 'ark:/67531/metapth100',
            title: 'Austin High Yearbook 1950',
            'dc:date': '1950',
            'dc:type': 'text_yearbook',
            link: 'https://texashistory.unt.edu/ark:/67531/metapth100/',
          },
        },
      },
      { query: 'Austin yearbook', page: 1, yearFrom: 1952, yearTo: 1957 }
    );
    expect(txSingle.hits).toHaveLength(0);

    const txParsed = parseTexasOpenSearchResponse(
      {
        feed: {
          'opensearch:totalResults': '3',
          entry: [
            null,
            {
              id: 'ark:/67531/metapth101',
              title: 'The Comet, Yearbook of Austin High School, 1956',
              'dc:creator': 'Austin High School',
              'dc:date': '1956',
              'dc:type': 'text_yearbook',
              'dc:description': 'Annual yearbook for Austin High School.',
              link: 'https://texashistory.unt.edu/ark:/67531/metapth101/',
            },
            {
              id: 'ark:/67531/metapth102',
              title: 'Austin Daily Newspaper',
              'dc:date': '1956',
              'dc:type': 'text_newspaper',
              'dc:description': 'Daily news.',
              link: 'https://texashistory.unt.edu/ark:/67531/metapth102/',
            },
            {
              id: 'ark:/67531/metapth103',
              title: 'Austin High Yearbook 1972',
              'dc:date': '1972',
              'dc:type': 'text_yearbook',
              'dc:description': 'Later edition.',
              link: 'https://texashistory.unt.edu/ark:/67531/metapth103/',
            },
            {
              id: 'ark:/67531/metapth104',
              title: 'Undated Yearbook',
              'dc:date': '',
              'dc:type': 'text_yearbook',
              'dc:description': 'No date.',
              link: 'https://texashistory.unt.edu/ark:/67531/metapth104/',
            },
          ],
        },
      },
      { query: 'Austin yearbook', page: 1, yearFrom: 1952, yearTo: 1957 }
    );
    expect(txParsed.total).toBe(3);
    expect(txParsed.hits).toHaveLength(1);
    expect(txParsed.hits[0]?.id).toBe('ark:/67531/metapth101');
  });
});

describe('yearbooks CLI subcommands', () => {
  it('renders root and subcommand help and rejects unknown subcommands', async () => {
    for (const args of [
      [],
      ['--help'],
      ['directory', '--help'],
      ['search', '--help'],
      ['fulltext', '--help'],
      ['check', '--help'],
      ['urls', '--help'],
    ]) {
      const { ctx, stdout, stderr } = makeCtx();
      const res = await runYearbooksCommand(args, ctx);
      expect(res.exitCode, args.join(' ')).toBe(0);
      expect(stderr).toEqual([]);
      expect(stdout.join('\n')).toContain('Usage: kinloom yearbooks');
    }

    const { ctx, stderr } = makeCtx();
    const bad = await runYearbooksCommand(['bogus'], ctx);
    expect(bad.exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'bogus'");
  });

  it('fetches, filters, caches, and refreshes Ancestor Hunt state and master directory pages', async () => {
    const cacheDir = await makeTempDir('kinloom-yb-dir-');
    const fetchedUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url === 'https://theancestorhunt.com/yearbooks.html') {
        return htmlResponse(`
          <html><body><main>
            <a href="/blog/free-texas-high-school-and-college-yearbooks-online/">Texas Yearbooks</a>
            <a href="/blog/free-north-carolina-high-school-and-college-yearbooks-online/">North Carolina Yearbooks</a>
          </main></body></html>
        `);
      }
      if (url === 'https://theancestorhunt.com/blog/free-texas-high-school-and-college-yearbooks-online/') {
        return htmlResponse(`
          <html><body><article>
            <h2>High Schools</h2>
            <ul>
              <li>Austin – <a href="https://texashistory.unt.edu/ark:/67531/metapth1/">Lincoln High School (1955)</a></li>
              <li>Dallas – <a href="https://archive.org/details/dallas_high_1956">Dallas Central High School</a></li>
            </ul>
          </article></body></html>
        `);
      }
      return htmlResponse('Not found', 404);
    };

    // 1. Master index (no --state)
    const idx1 = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const idxRes1 = await runYearbooksCommand(['directory', '--limit', '10', '--json'], idx1.ctx);
    expect(idxRes1.exitCode).toBe(0);
    expect(idxRes1.cacheHit).toBe(false);
    const idxPayload = JSON.parse(idx1.stdout.join('\n')) as {
      total_states: number;
      cache_hit: boolean;
      states: Array<{ state_code: string }>;
    };
    expect(idxPayload.total_states).toBe(2);
    expect(idxPayload.cache_hit).toBe(false);
    expect(idxPayload.states.map((s) => s.state_code)).toEqual(['TX', 'NC']);

    // 2. Master index cache hit with text output and filter
    const idx2 = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const idxRes2 = await runYearbooksCommand(['dir', '--school', 'North Carolina'], idx2.ctx);
    expect(idxRes2.exitCode).toBe(0);
    expect(idxRes2.cacheHit).toBe(true);
    expect(idx2.stdout.join('\n')).toContain('[NC] North Carolina Yearbooks');
    expect(idx2.stdout.join('\n')).toContain('[cache]');

    // 3. State directory miss -> filter by city & school
    const st1 = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const stRes1 = await runYearbooksCommand(
      ['directory', '--state', 'TX', '--city', 'Austin', '--school', 'Lincoln', '--json'],
      st1.ctx
    );
    expect(stRes1.exitCode).toBe(0);
    expect(stRes1.cacheHit).toBe(false);
    const stPayload = JSON.parse(st1.stdout.join('\n')) as {
      state: string;
      total_indexed: number;
      total_matched: number;
      entries: Array<{ label: string; archive: string }>;
      cache_hit: boolean;
    };
    expect(stPayload.state).toBe('TX');
    expect(stPayload.total_indexed).toBe(2);
    expect(stPayload.total_matched).toBe(1);
    expect(stPayload.entries[0]?.archive).toBe('Portal to Texas History');

    // 4. State directory cache hit with zero matches (text output)
    const st2 = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const stRes2 = await runYearbooksCommand(['directory', '--state', 'Texas', '--city', 'El Paso'], st2.ctx);
    expect(stRes2.exitCode).toBe(0);
    expect(stRes2.cacheHit).toBe(true);
    expect(st2.stdout.join('\n')).toContain('No matching yearbook links found');

    // 5. State directory text output with matches + --refresh forces network call
    const st3 = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const stRes3 = await runYearbooksCommand(['directory', '--state', 'TX', '--refresh'], st3.ctx);
    expect(stRes3.exitCode).toBe(0);
    expect(stRes3.cacheHit).toBe(false);
    expect(st3.stdout.join('\n')).toContain('Austin — Lincoln High School (1955) [Portal to Texas History]');

    expect(fetchedUrls).toEqual([
      'https://theancestorhunt.com/yearbooks.html',
      'https://theancestorhunt.com/blog/free-texas-high-school-and-college-yearbooks-online/',
      'https://theancestorhunt.com/blog/free-texas-high-school-and-college-yearbooks-online/',
    ]);
  });

  it('searches IA and Portal to Texas History with --birth-year auto-window, NC WAF note, and caching', async () => {
    const cacheDir = await makeTempDir('kinloom-yb-search-');
    const seenUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.startsWith('https://archive.org/advancedsearch.php')) {
        const parsedUrl = new URL(url);
        expect(parsedUrl.searchParams.getAll('fl[]')).toContain('description');
        return jsonResponse({
          responseHeader: { status: 0 },
          response: {
            numFound: 2,
            docs: [
              {
                identifier: 'austin_lincoln_1956',
                title: 'Lincoln High School Annual 1956',
                creator: 'Lincoln High School',
                date: '1956',
                year: 1956,
                description: 'This is the 1956 yearbook of Lincoln High School in Austin, TX.',
              },
              {
                identifier: 'other_lincoln_1956',
                title: 'Lincoln High School Annual 1956',
                creator: 'Lincoln High School',
                date: '1956',
                year: 1956,
                description: 'This is the 1956 yearbook of Lincoln High School in Denver, CO.',
              },
            ],
          },
        });
      }
      if (url.startsWith('https://texashistory.unt.edu/search/opensearch/')) {
        return jsonResponse({
          feed: {
            'opensearch:totalResults': '1',
            entry: [
              {
                id: 'ark:/67531/metapth555',
                title: 'Austin Lincoln High Yearbook 1957',
                'dc:creator': 'Lincoln High School',
                'dc:date': '1957',
                'dc:type': 'text_yearbook',
                'dc:description': 'Austin yearbook',
                link: 'https://texashistory.unt.edu/ark:/67531/metapth555/',
              },
            ],
          },
        });
      }
      return jsonResponse({}, 404);
    };

    // Validation error when no criteria provided
    const empty = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const emptyRes = await runYearbooksCommand(['search'], empty.ctx);
    expect(emptyRes.exitCode).toBe(2);
    expect(empty.stderr.join('\n')).toContain('Provide a search query');

    // --source all with --state TX queries BOTH IA and Portal to Texas History, with --birth-year window
    const tx1 = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const txRes1 = await runYearbooksCommand(
      [
        'search',
        '--school',
        'Lincoln High School',
        '--city',
        'Austin',
        '--state',
        'TX',
        '--birth-year',
        '1938',
        '--json',
      ],
      tx1.ctx
    );
    expect(txRes1.exitCode).toBe(0);
    expect(txRes1.cacheHit).toBe(false);
    const txJson = JSON.parse(tx1.stdout.join('\n')) as {
      sources_queried: string[];
      expected_graduation_year: number;
      attendance_window: { from: number; to: number };
      year_from: number;
      year_to: number;
      returned: number;
      hits: Array<{ source: string; id: string }>;
      cache_hit: boolean;
    };
    expect(txJson.sources_queried).toEqual(['internet-archive', 'portal-to-texas-history']);
    expect(txJson.expected_graduation_year).toBe(1956);
    expect(txJson.attendance_window).toEqual({ from: 1952, to: 1957 });
    expect(txJson.year_from).toBe(1952);
    expect(txJson.year_to).toBe(1957);
    expect(txJson.returned).toBe(2);
    expect(txJson.hits.map((h) => h.source)).toEqual(['internet-archive', 'portal-to-texas-history']);
    expect(seenUrls[0]).toContain('year%3A%5B1952+TO+1957%5D');

    // Repeat identical call hits disk cache (zero new HTTP requests), displays [City, ST], and notes excluded state
    const tx2 = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const txRes2 = await runYearbooksCommand(
      [
        'search',
        '--school',
        'Lincoln High School',
        '--city',
        'Austin',
        '--state',
        'TX',
        '--birth-year',
        '1938',
      ],
      tx2.ctx
    );
    expect(txRes2.exitCode).toBe(0);
    expect(txRes2.cacheHit).toBe(true);
    expect(tx2.stdout.join('\n')).toContain('[Austin, TX]');
    expect(tx2.stdout.join('\n')).toContain(
      'Excluded 1 Internet Archive hit(s) whose parsed location did not match TX.'
    );
    expect(tx2.stdout.join('\n')).toContain('expected_graduation_year: 1956');
    expect(tx2.stdout.join('\n')).toContain('[cache]');
    expect(seenUrls).toHaveLength(2);

    // --state NC emits DigitalNC WAF note and never touches lib.digitalnc.org
    const nc1 = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const ncRes = await runYearbooksCommand(['search', '--school', 'Raleigh High', '--state', 'NC'], nc1.ctx);
    expect(ncRes.exitCode).toBe(0);
    expect(nc1.stdout.join('\n')).toContain('DigitalNC (lib.digitalnc.org) is WAF-protected');
    expect(seenUrls.some((u) => u.includes('digitalnc.org'))).toBe(false);

    // --source texas only
    const txOnly = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const txOnlyRes = await runYearbooksCommand(
      ['search', 'Austin', '--source', 'texas', '--page', '2', '--json'],
      txOnly.ctx
    );
    expect(txOnlyRes.exitCode).toBe(0);
    const txOnlyPayload = JSON.parse(txOnly.stdout.join('\n')) as { sources_queried: string[] };
    expect(txOnlyPayload.sources_queried).toEqual(['portal-to-texas-history']);

    // --source ia with --page 2 and zero hits in text mode
    const iaEmpty = makeCtx({
      cacheDir,
      fetchImpl: async () =>
        jsonResponse({ responseHeader: { status: 0 }, response: { numFound: 0, docs: [] } }),
    });
    const iaEmptyRes = await runYearbooksCommand(
      ['search', 'Nonexistent School', '--source', 'ia', '--page', '2', '--cache-ttl-hours', '0'],
      iaEmpty.ctx
    );
    expect(iaEmptyRes.exitCode).toBe(0);
    expect(iaEmpty.stdout.join('\n')).toContain('No yearbook records matched');
  });

  it('runs Internet Archive yearbook fulltext OCR search with filter_map, local filtering, and caching', async () => {
    const cacheDir = await makeTempDir('kinloom-yb-ft-');
    let calls = 0;
    const seenUrls: URL[] = [];

    const mockFetch: typeof fetch = async (input) => {
      calls += 1;
      const url = new URL(String(input));
      seenUrls.push(url);
      expect(url.pathname).toBe('/services/search/beta/page_production/');
      expect(url.searchParams.get('service_backend')).toBe('fts');
      expect(url.searchParams.get('q')).toBeNull();
      const filterMap = JSON.parse(url.searchParams.get('filter_map') ?? '{}') as {
        collection?: Record<string, string>;
      };
      expect(filterMap.collection).toBeDefined();
      return jsonResponse({
        response: {
          body: {
            hits: {
              total: 3,
              hits: [
                {
                  fields: {
                    identifier: 'springfield_lincoln_1956',
                    title: 'Lincoln High School 1956',
                    creator: ['Lincoln High School'],
                    year: 1956,
                    description: ['This is the 1956 yearbook of Lincoln High School in Springfield, IL.'],
                  },
                  highlight: {
                    text: ['Senior Class: {{{John Smith}}}, Debate Club'],
                  },
                },
                {
                  fields: {
                    identifier: 'douglas_az_1971',
                    title: 'Douglas High School 1971',
                    creator: ['Douglas High School'],
                    year: 1971,
                    description: ['This is the 1971 yearbook of Douglas High School in Douglas, AZ.'],
                  },
                  highlight: {
                    text: ['Junior Class: {{{John Smith}}}'],
                  },
                },
                {
                  fields: {
                    identifier: 'springfield_lincoln_1965',
                    title: 'Lincoln High School 1965',
                    creator: ['Lincoln High School'],
                    year: 1965,
                    description: ['This is the 1965 yearbook of Lincoln High School in Springfield, IL.'],
                  },
                  highlight: {
                    text: ['Faculty: {{{John Smith}}}'],
                  },
                },
              ],
            },
          },
        },
      });
    };

    const ft1 = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const res1 = await runYearbooksCommand(
      [
        'fulltext',
        '"John Smith"',
        '--school',
        'Lincoln High School',
        '--city',
        'Springfield',
        '--state',
        'IL',
        '--birth-year',
        '1938',
        '--json',
      ],
      ft1.ctx
    );
    expect(res1.exitCode).toBe(0);
    expect(res1.cacheHit).toBe(false);
    expect(seenUrls[0]?.searchParams.get('filter_map')).toBe('{"collection":{"yearbooks":"inc"}}');
    const payload = JSON.parse(ft1.stdout.join('\n')) as {
      total: number;
      collection: string;
      returned: number;
      expected_graduation_year: number;
      hits: Array<{
        identifier: string;
        location?: string;
        snippet: string;
        lookup_hint: string;
        page_hint: string;
      }>;
    };
    expect(payload.total).toBe(3);
    expect(payload.collection).toBe('yearbooks');
    expect(payload.returned).toBe(1);
    expect(payload.expected_graduation_year).toBe(1956);
    expect(payload.hits[0]?.identifier).toBe('springfield_lincoln_1956');
    expect(payload.hits[0]?.location).toBe('Springfield, IL');
    expect(payload.hits[0]?.snippet).toBe('Senior Class: John Smith, Debate Club');
    expect(payload.hits[0]?.lookup_hint).toBe('kinloom ia lookup springfield_lincoln_1956 --leaf 0');
    expect(payload.hits[0]?.page_hint).toContain('kinloom ia page springfield_lincoln_1956');

    // Text output on cache hit includes [City, ST]
    const ft2 = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const res2 = await runYearbooksCommand(
      [
        'ft',
        '"John Smith"',
        '--school',
        'Lincoln High School',
        '--city',
        'Springfield',
        '--state',
        'IL',
        '--birth-year',
        '1938',
      ],
      ft2.ctx
    );
    expect(res2.exitCode).toBe(0);
    expect(res2.cacheHit).toBe(true);
    expect(calls).toBe(1);
    expect(ft2.stdout.join('\n')).toContain('[Springfield, IL]');
    expect(ft2.stdout.join('\n')).toContain('OCR: Senior Class: John Smith, Debate Club');
    expect(ft2.stdout.join('\n')).toContain('kinloom ia lookup springfield_lincoln_1956');
    expect(ft2.stdout.join('\n')).toContain('[cache]');

    // Custom --collection yearbook-archive passes collection filter_map
    const ftCol = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const resCol = await runYearbooksCommand(
      ['fulltext', '"John Smith"', '--collection', 'yearbook-archive', '--rows', '3', '--json'],
      ftCol.ctx
    );
    expect(resCol.exitCode).toBe(0);
    expect(seenUrls[1]?.searchParams.get('filter_map')).toBe('{"collection":{"yearbook-archive":"inc"}}');

    // Invalid --collection fails with exit code 2
    const ftBadCol = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const resBadCol = await runYearbooksCommand(
      ['fulltext', '"John Smith"', '--collection', 'bad collection!'],
      ftBadCol.ctx
    );
    expect(resBadCol.exitCode).toBe(2);

    // Direct local filter edge cases (missing year, fallback text city/state matching)
    const fallbackHits = [
      {
        identifier: 'plain_il_1955',
        title: 'Springfield Central 1955, Illinois',
        year: '1955',
        snippet: 'Senior list',
        url: 'https://archive.org/details/plain_il_1955',
        lookup_hint: 'kinloom ia lookup plain_il_1955 --leaf 0',
        page_hint: 'kinloom ia page plain_il_1955 --leaf 0 --scale 2 --out ./yearbook-page.jpg',
      },
      {
        identifier: 'undated_item',
        title: 'Undated Book',
        year: '',
        snippet: '',
        url: 'https://archive.org/details/undated_item',
        lookup_hint: 'kinloom ia lookup undated_item --leaf 0',
        page_hint: 'kinloom ia page undated_item --leaf 0 --scale 2 --out ./yearbook-page.jpg',
      },
    ];
    expect(
      filterFulltextHits(fallbackHits, {
        city: 'Springfield',
        state: resolveJurisdiction('IL'),
        yearFrom: 1954,
        yearTo: 1956,
      }).map((h) => h.identifier)
    ).toEqual(['plain_il_1955']);
    expect(filterFulltextHits(fallbackHits, { city: 'Austin' })).toEqual([]);
    expect(filterFulltextHits(fallbackHits, { state: resolveJurisdiction('TX') })).toEqual([]);
    expect(filterFulltextHits(fallbackHits, { yearFrom: 1956 })).toEqual([]);
    expect(filterFulltextHits(fallbackHits, { school: 'Oakwood' })).toEqual([]);

    const locatedHits = [
      {
        identifier: 'douglas_az_1971',
        title: 'Douglas High School 1971',
        year: '1971',
        city: 'Douglas',
        state: 'AZ',
        location: 'Douglas, AZ',
        snippet: 'Senior list',
        url: 'https://archive.org/details/douglas_az_1971',
        lookup_hint: 'kinloom ia lookup douglas_az_1971 --leaf 0',
        page_hint: 'kinloom ia page douglas_az_1971 --leaf 0 --scale 2 --out ./yearbook-page.jpg',
      },
    ];
    expect(filterFulltextHits(locatedHits, { city: 'Minden' })).toEqual([]);
    expect(filterFulltextHits(locatedHits, { state: resolveJurisdiction('NV') })).toEqual([]);
    expect(
      filterFulltextHits(locatedHits, { state: resolveJurisdiction('AZ'), city: 'Douglas' })
    ).toHaveLength(1);

    // Missing or blank query fails with exit code 2
    const ftEmpty = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const resEmpty = await runYearbooksCommand(['fulltext'], ftEmpty.ctx);
    expect(resEmpty.exitCode).toBe(2);
    const ftBlank = makeCtx({ cacheDir, fetchImpl: mockFetch });
    const resBlank = await runYearbooksCommand(['fulltext', '   '], ftBlank.ctx);
    expect(resBlank.exitCode).toBe(2);

    // Zero OCR hits in text mode
    const ftZero = makeCtx({
      cacheDir,
      fetchImpl: async () => jsonResponse({ response: { body: { hits: { total: 0, hits: [] } } } }),
    });
    const resZero = await runYearbooksCommand(
      ['fulltext', '"No Such Name"', '--cache-ttl-hours', '0'],
      ftZero.ctx
    );
    expect(resZero.exitCode).toBe(0);
    expect(ftZero.stdout.join('\n')).toContain('No OCR full-text matches found');
  });

  it('evaluates GPS anti-conflation check verdicts PASS, WARN, and CONFLICT across roles and geography', async () => {
    // PASS: high-school senior with matching state (code vs full name), county ("Sangamon" vs "Sangamon County"), city
    const passCtx = makeCtx();
    const passRes = await runYearbooksCommand(
      [
        'check',
        '--birth-year',
        '1938',
        '--year',
        '1956',
        '--expected-state',
        'IL',
        '--candidate-state',
        'Illinois',
        '--expected-county',
        'Sangamon',
        '--candidate-county',
        'Sangamon County',
        '--expected-city',
        'Springfield',
        '--candidate-city',
        'Springfield',
        '--school',
        'Lincoln High School',
        '--json',
      ],
      passCtx.ctx
    );
    expect(passRes.exitCode).toBe(0);
    expect(JSON.parse(passCtx.stdout.join('\n'))).toEqual({
      verdict: 'PASS',
      role: 'student',
      birth_year: 1938,
      yearbook_year: 1956,
      age_in_year: 18,
      expected_graduation_year: 1956,
      expected_high_school_window: { from: 1952, to: 1957 },
      implied_class_standing: 'Senior',
      school: 'Lincoln High School',
      findings: [],
    });

    // Class standing progression: Freshman, Sophomore, Junior, Senior
    expect(
      evaluateYearbookCandidate({ birthYear: 1938, year: 1952, role: 'student' }).implied_class_standing
    ).toBe('Freshman');
    expect(
      evaluateYearbookCandidate({ birthYear: 1938, year: 1954, role: 'student' }).implied_class_standing
    ).toBe('Sophomore');
    expect(
      evaluateYearbookCandidate({ birthYear: 1938, year: 1955, role: 'student' }).implied_class_standing
    ).toBe('Junior');

    // WARN: city mismatch (neighboring town) + borderline age 20
    const warnCtx = makeCtx();
    const warnRes = await runYearbooksCommand(
      [
        'validate',
        '--birth-year',
        '1938',
        '--year',
        '1958',
        '--expected-city',
        'Springfield',
        '--candidate-city',
        'Chatham',
      ],
      warnCtx.ctx
    );
    expect(warnRes.exitCode).toBe(0);
    const warnOut = warnCtx.stdout.join('\n');
    expect(warnOut).toContain('Verdict: WARN (role: student)');
    expect(warnOut).toContain('AGE_OUT_OF_RANGE');
    expect(warnOut).toContain('CITY_MISMATCH');

    // CONFLICT: state mismatch + county mismatch + impossible student age
    const conflictCtx = makeCtx();
    const conflictRes = await runYearbooksCommand(
      [
        'check',
        '--birth-year',
        '1938',
        '--year',
        '1965',
        '--expected-state',
        'NC',
        '--candidate-state',
        'TX',
        '--expected-county',
        'Wake',
        '--candidate-county',
        'Travis',
        '--json',
      ],
      conflictCtx.ctx
    );
    expect(conflictRes.exitCode).toBe(0);
    const conflictJson = JSON.parse(conflictCtx.stdout.join('\n')) as {
      verdict: string;
      findings: Array<{ code: string; severity: string }>;
    };
    expect(conflictJson.verdict).toBe('CONFLICT');
    expect(conflictJson.findings.map((f) => `${f.code}:${f.severity}`)).toEqual([
      'AGE_OUT_OF_RANGE:conflict',
      'STATE_MISMATCH:conflict',
      'COUNTY_MISMATCH:conflict',
    ]);

    // --fail-on-conflict exits 1 on CONFLICT (both JSON and text), exits 0 on PASS and WARN
    const failConflictJson = makeCtx();
    const failConflictJsonRes = await runYearbooksCommand(
      [
        'check',
        '--birth-year',
        '1938',
        '--year',
        '1965',
        '--expected-state',
        'NC',
        '--candidate-state',
        'TX',
        '--fail-on-conflict',
        '--json',
      ],
      failConflictJson.ctx
    );
    expect(failConflictJsonRes.exitCode).toBe(1);
    expect(JSON.parse(failConflictJson.stdout.join('\n')).verdict).toBe('CONFLICT');

    const failConflictText = makeCtx();
    const failConflictTextRes = await runYearbooksCommand(
      ['check', '--birth-year', '1938', '--year', '1965', '--fail-on-conflict'],
      failConflictText.ctx
    );
    expect(failConflictTextRes.exitCode).toBe(1);
    expect(failConflictText.stdout.join('\n')).toContain('Verdict: CONFLICT');

    const failOnPass = makeCtx();
    const failOnPassRes = await runYearbooksCommand(
      ['check', '--birth-year', '1938', '--year', '1956', '--fail-on-conflict'],
      failOnPass.ctx
    );
    expect(failOnPassRes.exitCode).toBe(0);

    const failOnWarn = makeCtx();
    const failOnWarnRes = await runYearbooksCommand(
      ['check', '--birth-year', '1938', '--year', '1958', '--fail-on-conflict'],
      failOnWarn.ctx
    );
    expect(failOnWarnRes.exitCode).toBe(0);

    // College and faculty roles across PASS, WARN, CONFLICT
    expect(evaluateYearbookCandidate({ birthYear: 1938, year: 1959, role: 'college' })).toMatchObject({
      verdict: 'PASS',
      implied_class_standing: 'College',
    });
    expect(evaluateYearbookCandidate({ birthYear: 1938, year: 1964, role: 'college' }).verdict).toBe('WARN');
    expect(evaluateYearbookCandidate({ birthYear: 1938, year: 1950, role: 'college' }).verdict).toBe(
      'CONFLICT'
    );

    expect(evaluateYearbookCandidate({ birthYear: 1915, year: 1956, role: 'faculty' })).toMatchObject({
      verdict: 'PASS',
      implied_class_standing: 'Faculty',
    });
    expect(evaluateYearbookCandidate({ birthYear: 1936, year: 1956, role: 'faculty' }).verdict).toBe('WARN');
    expect(evaluateYearbookCandidate({ birthYear: 1945, year: 1956, role: 'faculty' }).verdict).toBe(
      'CONFLICT'
    );

    // Text output for PASS (student + college + faculty via CLI flags)
    const passTextCtx = makeCtx();
    const passTextRes = await runYearbooksCommand(
      ['check', '--birth-year', '1938', '--year', '1956'],
      passTextCtx.ctx
    );
    expect(passTextRes.exitCode).toBe(0);
    expect(passTextCtx.stdout.join('\n')).toContain('Findings: none');

    const collegeCliCtx = makeCtx();
    const collegeCliRes = await runYearbooksCommand(
      ['check', '--birth-year', '1938', '--year', '1959', '--role', 'college', '--school', 'State College'],
      collegeCliCtx.ctx
    );
    expect(collegeCliRes.exitCode).toBe(0);
    expect(collegeCliCtx.stdout.join('\n')).toContain('Candidate school: State College');
    expect(collegeCliCtx.stdout.join('\n')).toContain('Implied class standing: College');

    const facultyCliCtx = makeCtx();
    const facultyCliRes = await runYearbooksCommand(
      ['check', '--birth-year', '1915', '--year', '1956', '--role', 'faculty'],
      facultyCliCtx.ctx
    );
    expect(facultyCliRes.exitCode).toBe(0);
    expect(facultyCliCtx.stdout.join('\n')).toContain('Verdict: PASS (role: faculty)');

    // Missing required flags fails with exit code 2
    const badCheck = makeCtx();
    const badCheckRes = await runYearbooksCommand(['check', '--birth-year', '1938'], badCheck.ctx);
    expect(badCheckRes.exitCode).toBe(2);
  });

  it('builds categorized offline URLs with state highlights and commercial/open-access separation', async () => {
    const ncCtx = makeCtx();
    const ncRes = await runYearbooksCommand(
      [
        'urls',
        '--school',
        'Lincoln High School',
        '--city',
        'Raleigh',
        '--state',
        'NC',
        '--name',
        'John Smith',
        '--year-from',
        '1952',
        '--year-to',
        '1957',
        '--json',
      ],
      ncCtx.ctx
    );
    expect(ncRes.exitCode).toBe(0);
    const ncPayload = JSON.parse(ncCtx.stdout.join('\n')) as {
      national_open_access: Array<{ name: string; url: string; highlighted?: boolean }>;
      state_regional_open_access: Array<{ name: string; url: string; highlighted?: boolean }>;
      open_source_datasets: Array<{ name: string; url: string; access: string }>;
      commercial_closed_note: Array<{ name: string; url: string; access: string }>;
    };

    expect(ncPayload.national_open_access[0]?.url).toBe(
      'https://theancestorhunt.com/blog/free-north-carolina-high-school-and-college-yearbooks-online/'
    );
    expect(ncPayload.national_open_access[0]?.highlighted).toBe(true);
    expect(
      ncPayload.national_open_access.some((r) => r.url === 'https://theancestorhunt.com/yearbooks.html')
    ).toBe(true);
    expect(ncPayload.national_open_access.some((r) => r.url.includes('archive.org/advancedsearch.php'))).toBe(
      true
    );
    expect(
      ncPayload.national_open_access.some((r) => r.url.includes('familysearch.org/library/books/'))
    ).toBe(true);
    expect(
      ncPayload.national_open_access.some((r) => r.url === 'https://www.cyndislist.com/schools/yearbooks/')
    ).toBe(true);

    const digitalNc = ncPayload.state_regional_open_access.find((r) => r.name.includes('DigitalNC'));
    expect(digitalNc?.highlighted).toBe(true);
    expect(ncPayload.state_regional_open_access.some((r) => r.name.includes('Portal to Texas History'))).toBe(
      false
    );
    expect(ncPayload.state_regional_open_access.some((r) => r.url === CALIFORNIA_REVEALED_IA_URL)).toBe(
      false
    );
    expect(ncPayload.open_source_datasets[0]?.access).toBe('open-source-dataset');
    expect(ncPayload.open_source_datasets[0]?.name).toContain('A Century of Portraits');
    expect(ncPayload.commercial_closed_note[0]?.access).toBe('commercial-closed');
    expect(ncPayload.commercial_closed_note[0]?.name).toContain('Classmates.com');

    // Text output & CA / TX highlights + California Revealed IA mirror
    const caCtx = makeCtx();
    const caRes = await runYearbooksCommand(['url', '--state', 'CA', '--school', 'Lincoln High'], caCtx.ctx);
    expect(caRes.exitCode).toBe(0);
    const caOut = caCtx.stdout.join('\n');
    expect(caOut).toContain('National Open-Access Archives & Indexes:');
    expect(caOut).toContain('California Revealed [highlighted]');
    expect(caOut).toContain('California Revealed (Internet Archive Mirror) [highlighted]');
    expect(caOut).toContain(CALIFORNIA_REVEALED_IA_URL);
    expect(caOut).toContain('bot verification check');
    expect(caOut).toContain('Calisphere (University of California) [highlighted]');
    expect(caOut).toContain('Commercial / Closed Platforms (Separate Category):');

    // --state NV does NOT emit Texas Portal or California portals filled with Nevada terms
    const nvCtx = makeCtx();
    const nvRes = await runYearbooksCommand(
      ['urls', '--state', 'NV', '--city', 'Reno', '--school', 'Lincoln High', '--json'],
      nvCtx.ctx
    );
    expect(nvRes.exitCode).toBe(0);
    const nvPayload = JSON.parse(nvCtx.stdout.join('\n')) as {
      state_regional_open_access: Array<{ name: string; url: string }>;
    };
    expect(nvPayload.state_regional_open_access).toHaveLength(1);
    expect(nvPayload.state_regional_open_access[0]?.name).toContain('WorldCat');
    expect(nvPayload.state_regional_open_access.some((r) => r.url.includes('texashistory.unt.edu'))).toBe(
      false
    );
    expect(nvPayload.state_regional_open_access.some((r) => r.url.includes('calisphere.org'))).toBe(false);

    // Omitted --state includes all regional portals + California Revealed IA mirror and prefills query terms
    const allCtx = makeCtx();
    const allRes = await runYearbooksCommand(['urls', '--city', 'Austin', '--json'], allCtx.ctx);
    expect(allRes.exitCode).toBe(0);
    const allPayload = JSON.parse(allCtx.stdout.join('\n')) as {
      state_regional_open_access: Array<{ name: string; url: string }>;
    };
    expect(allPayload.state_regional_open_access.some((r) => r.url === CALIFORNIA_REVEALED_IA_URL)).toBe(
      true
    );
    expect(
      allPayload.state_regional_open_access.some((r) =>
        r.url.includes('texashistory.unt.edu/search/?q=Austin')
      )
    ).toBe(true);
    expect(
      allPayload.state_regional_open_access.some((r) => r.url.includes('calisphere.org/search/?q=Austin'))
    ).toBe(true);

    const txCtx = makeCtx();
    const txRes = await runYearbooksCommand(['urls', '--state', 'TX', '--json'], txCtx.ctx);
    expect(txRes.exitCode).toBe(0);
    const txPayload = JSON.parse(txCtx.stdout.join('\n')) as {
      state_regional_open_access: Array<{ name: string; url: string; highlighted?: boolean }>;
    };
    const txPortal = txPayload.state_regional_open_access.find((r) =>
      r.name.includes('Portal to Texas History')
    );
    expect(txPortal?.highlighted).toBe(true);
    expect(txPortal?.url).toBe('https://texashistory.unt.edu/');

    // Invalid year range fails with exit code 2
    const badUrls = makeCtx();
    const badUrlsRes = await runYearbooksCommand(
      ['urls', '--year-from', '1960', '--year-to', '1950'],
      badUrls.ctx
    );
    expect(badUrlsRes.exitCode).toBe(2);
  });

  it('handles HTTP failures and broken pipe cleanly', async () => {
    const cacheDir = await makeTempDir('kinloom-yb-err-');
    const errCtx = makeCtx({
      cacheDir,
      fetchImpl: async () => htmlResponse('Server Error', 500),
    });
    const res = await runYearbooksCommand(['directory', '--state', 'TX'], errCtx.ctx);
    expect(res.exitCode).toBe(1);
    expect(errCtx.stderr.join('\n')).toContain('HTTP 500');

    // EPIPE exits cleanly with code 0
    const epipeCtx = createRecordContext({
      io: {
        stdout: () => {
          const err = new Error('write EPIPE') as NodeJS.ErrnoException;
          err.code = 'EPIPE';
          throw err;
        },
        stderr: () => {},
      },
      env: {},
      fetchImpl: async () => htmlResponse('', 200),
      sleepFn: async () => {},
    });
    const pipeRes = await runYearbooksCommand(['urls'], epipeCtx);
    expect(pipeRes.exitCode).toBe(0);
  });
});
