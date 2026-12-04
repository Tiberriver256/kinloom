import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { assertSafeUrl } from '../runtime/http.js';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedPayloadGen,
  genealogyQueryGen,
  netemFaultScheduleGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import { createNetemContext } from '../testing/netem.js';
import {
  buildKdlArchiveUrl,
  buildMiGenWebFreeFindUrl,
  buildMiGenWebKentUrl,
  buildOcphsSearchUrl,
  buildWmgsMarriagesFormBody,
  buildWmgsNewspapersFormBody,
  KDL_ARCHIVES_BASE,
  KDL_URL_POLICY,
  MIGENWEB_KENT_BASE,
  MIGENWEB_URL_POLICY,
  MILFORD_LIBRARY_BASE,
  OAKLAND_URL_POLICY,
  OCPHS_BASE,
  parseKdlArchiveHtml,
  parseMiGenWebHtml,
  parseMilfordLibraryHtml,
  parseOcphsHtml,
  parseWmgsMarriagesHtml,
  parseWmgsNewspapersHtml,
  resolveWmgsRecordType,
  runWmgsCommand,
  validateFourDigitYear,
  validateSoundex,
  WMGS_MARRIAGES_FMPRO_URL,
  WMGS_NEWSPAPERS_FMPRO_URL,
  WMGS_URL_POLICY,
} from './wmgs.js';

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

const SAMPLE_WMGS_NEWSPAPERS_HTML = `<!DOCTYPE html>
<html>
<head><title>WMGS West Michigan Newspapers - Search Results</title></head>
<body>
  <p><span class="subsubhead">Displaying records 1 through 2 of 14 records found.</span></p>
  <table class="table">
    <tr>
      <td><strong>Soundex</strong></td>
      <td><strong>Surname</strong></td>
      <td><strong>First Name</strong></td>
      <td><strong>Published Date</strong></td>
      <td><strong>Record Type</strong></td>
      <td><strong>Page No</strong></td>
      <td><strong>Click to Order</strong></td>
      <td><strong>Extras</strong></td>
    </tr>
    <tr>
      <td>&nbsp;M626</td>
      <td>&nbsp;<a href="FMPro?-db=Newspapers&amp;-recid=1001&amp;-format=detail.htm&amp;-find">Mercer</a></td>
      <td>&nbsp;Alden</td>
      <td>Fri, 14 May 1948&nbsp;</td>
      <td>&nbsp;GR Press Obituary</td>
      <td>&nbsp;B4</td>
      <td><form action="FMPro" method="post"></form></td>
      <td>&nbsp;Photo</td>
    </tr>
    <tr>
      <td>&nbsp;V520</td>
      <td>&nbsp;<a href="https://evil.example/phish">Vance</a></td>
      <td>&nbsp;Clara</td>
      <td>Tue, 3 Nov 1953&nbsp;</td>
      <td>&nbsp;GR Press Wedding</td>
      <td>&nbsp;A7</td>
      <td></td>
      <td>&nbsp;</td>
    </tr>
    <tr>
      <td></td>
      <td></td>
      <td></td>
      <td></td>
      <td></td>
      <td></td>
    </tr>
    <tr>
      <td></td>
      <td><form></form></td>
      <td><a href="FMPro?-db=Newspapers&amp;-skip=25&amp;-find">Next 25</a></td>
    </tr>
  </table>
</body>
</html>`;

const SAMPLE_WMGS_NEWSPAPERS_NONE_HTML = `<!DOCTYPE html>
<html>
<head><title>WMGS West Michigan Newspapers - Search Error</title></head>
<body><p>West Michigan Newspapers: No records found matching your request.</p></body>
</html>`;

const SAMPLE_WMGS_MARRIAGES_HTML = `<!DOCTYPE html>
<html>
<head><title>WMGS Kent County Marriages - Search Results</title></head>
<body>
  <p>Displaying records 1 through 2 of 8 records found.</p>
  <table>
    <tr>
      <td><b>Surname</b></td>
      <td><b>First Name</b></td>
      <td><b>Surname</b></td>
      <td><b>First Name</b></td>
      <td><b>Book Number</b></td>
      <td><b>Page Number</b></td>
      <td><b>Year</b></td>
    </tr>
    <tr>
      <td>&nbsp;Bakker</td>
      <td>&nbsp;Hendrik</td>
      <td>&nbsp;Vance</td>
      <td>&nbsp;Clara</td>
      <td>&nbsp;11</td>
      <td>&nbsp;204</td>
      <td>&nbsp;1895-1899</td>
    </tr>
    <tr>
      <td>&nbsp;Lindholm</td>
      <td>&nbsp;Nils</td>
      <td>&nbsp;Virtanen</td>
      <td>&nbsp;</td>
      <td>&nbsp;14</td>
      <td>&nbsp;</td>
      <td>&nbsp;1905-1909</td>
    </tr>
    <tr>
      <td></td>
      <td></td>
      <td><a href="FMPro?-db=Marriages&amp;-skip=20&amp;-find">Next</a></td>
    </tr>
  </table>
</body>
</html>`;

const SAMPLE_WMGS_MARRIAGES_NONE_HTML = `<!DOCTYPE html>
<html>
<head><title>WMGS Kent County Marriages - Search Error</title></head>
<body><p>Kent County Marriages did not match any records.</p></body>
</html>`;

const SAMPLE_KDL_ROOT_HTML = `<!DOCTYPE html>
<html>
<body>
  <a href="#wp--skip-link--target">Skip to content</a>
  <a href="https://archives.kdl.org">KDL Archives</a>
  <a href="https://archives.kdl.org/Lowell%20Weekly%20Journal%201870-1873/">The Lowell Weekly Journal</a>
  <a href="https://archives.kdl.org/Lowell%20Journal%201873-1896/">The Lowell Journal</a>
  <a href="http://archives.kdl.org/Suburban/">1955-1968, with Scrapbooks 1 and 2</a>
  <a href="https://archives.kdl.org/Special%20Collection/">Undated Local Collection</a>
  <a href="https://www.lowellledger.org/">www.lowellledger.org</a>
</body>
</html>`;

const SAMPLE_KDL_DIR_HTML = `<!DOCTYPE html>
<html>
<head><title>Index of /Lowell Weekly Journal 1870-1873</title></head>
<body>
  <a href="?C=N;O=D">Name</a>
  <a href="/">Parent Directory</a>
  <a href="1870/">1870/</a>
  <a href="1871/">1871/</a>
  <a href="1871/1871-04-12.pdf">Lowell Weekly Journal 1871-04-12.pdf</a>
</body>
</html>`;

const SAMPLE_MIGENWEB_HTML = `<!DOCTYPE html>
<html>
<body>
  <a href="index.html">Home</a>
  <a href="vitals.html">Vital Records</a>
  <a href="http://www.migenweb.org/kent/births/1867-1870/index.html">Birth Records 1867-1870</a>
  <a href="http://www.migenweb.org/kent/births/1867-1870/index.html">Birth Records 1867-1870</a>
  <a href="http://kent.migenweb.org/baxter1891/paragraphs.html">1891 Baxter Special Personal Paragraphs</a>
  <a href="https://external.example/skip">External</a>
</body>
</html>`;

const SAMPLE_OCPHS_SEARCH_HTML = `<!DOCTYPE html>
<html>
<body>
  <article>
    <h2><a href="https://www.ocphs.org/the-pontiac-documents-project/">The Pontiac Documents Project</a></h2>
    <div class="entry-summary"><p>Indexed historical records for Oakland County towns and cemeteries.</p></div>
  </article>
  <article>
    <h2><a href="https://www.ocphs.org/the-pontiac-daily-press-bound-volumes/">The Pontiac Daily Press Bound Volumes</a></h2>
    <p></p>
  </article>
  <article><h2><span>Missing Link</span></h2></article>
</body>
</html>`;

const SAMPLE_OCPHS_GENEALOGY_HTML = `<!DOCTYPE html>
<html>
<body>
  <a href="https://www.ocphs.org/">Home</a>
  <a href="https://www.ocphs.org/ok">OK</a>
  <a href="https://www.ocphs.org/newspapers/">Newspapers</a>
  <a href="https://www.ocphs.org/oakhill/">Oak Hill Cemetery</a>
  <a href="https://www.ocphs.org/random-shop-item/">Shop Item</a>
  <a href="https://outside.example/link">Outside</a>
</body>
</html>`;

const SAMPLE_MILFORD_HTML = `<!DOCTYPE html>
<html>
<body>
  <a href="https://www.milfordlibrary.info/">Home</a>
  <a href="ok.php">OK</a>
  <a href="about/local_history.php">Local History &amp; Genealogy Collection</a>
  <a href="news_detail_1.php">Milford Library Historical Newspapers Update</a>
  <a href="shop/merch.php">Tote Bag Promotion</a>
  <a href="javascript:void(0)">Ignore JS</a>
  <a href="https://outside.example/x">External Link</a>
</body>
</html>`;

describe('wmgs helpers and parsers', () => {
  it('validates years, soundex codes, record types, and builds FMPro form bodies', () => {
    expect(validateFourDigitYear(undefined, '--year')).toBeUndefined();
    expect(validateFourDigitYear('1948', '--year')).toBe('1948');
    expect(() => validateFourDigitYear('99', '--year')).toThrow(/Invalid --year/);
    expect(() => validateFourDigitYear('1600', '--year')).toThrow(/expected 1700\.\.2100/);

    expect(validateSoundex(undefined)).toBeUndefined();
    expect(validateSoundex('m626')).toBe('M626');
    expect(() => validateSoundex('BAD')).toThrow(/Invalid --soundex/);

    expect(resolveWmgsRecordType(undefined)).toBeUndefined();
    expect(resolveWmgsRecordType('obit')).toBe('Obit');
    expect(() => resolveWmgsRecordType('INVALID')).toThrow(/Invalid --type/);

    const newsForm = buildWmgsNewspapersFormBody({
      surname: 'Mercer',
      firstName: 'Alden',
      soundex: 'M626',
      year: '1948',
      recordType: 'Obit',
      match: 'eq',
      limit: 15,
      skip: 15,
    });
    expect(newsForm).toContain('-db=Newspapers');
    expect(newsForm).toContain('Surname=Mercer');
    expect(newsForm).toContain('FirstName=Alden');
    expect(newsForm).toContain('Soundex=M626');
    expect(newsForm).toContain('Year=1948');
    expect(newsForm).toContain('RecordTypeCode=Obit');
    expect(newsForm).toContain('-max=15');
    expect(newsForm).toContain('-skip=15');

    const marrForm = buildWmgsMarriagesFormBody({
      surname: 'Bakker',
      firstName: 'Hendrik',
      soundex: 'B260',
      limit: 10,
      skip: 20,
    });
    expect(marrForm).toContain('-db=Marriages');
    expect(marrForm).toContain('Surname=Bakker');
    expect(marrForm).toContain('FirstName=Hendrik');
    expect(marrForm).toContain('Soundex=B260');
    expect(marrForm).toContain('-skip=20');
  });

  it('enforces plain-HTTP allowlisting strictly for WMGS and HTTPS-only for partners', () => {
    expect(assertSafeUrl(WMGS_NEWSPAPERS_FMPRO_URL, WMGS_URL_POLICY).protocol).toBe('http:');
    expect(assertSafeUrl(WMGS_MARRIAGES_FMPRO_URL, WMGS_URL_POLICY).hostname).toBe('data.wmgs.org');
    expect(() => assertSafeUrl('http://evil.example/Newspapers/', WMGS_URL_POLICY)).toThrow(/allowlist/);
    expect(() => assertSafeUrl('http://127.0.0.1/Newspapers/', WMGS_URL_POLICY)).toThrow(
      /private or reserved/
    );
    expect(() => assertSafeUrl('http://archives.kdl.org/', KDL_URL_POLICY)).toThrow(/disallowed scheme/);
    expect(() => assertSafeUrl('http://www.migenweb.org/kent/', MIGENWEB_URL_POLICY)).toThrow(
      /disallowed scheme/
    );
    expect(() => assertSafeUrl('http://www.ocphs.org/', OAKLAND_URL_POLICY)).toThrow(/disallowed scheme/);
  });

  it('parses WMGS newspaper and marriage tables, zero-hit pages, and rejects corrupted payloads', () => {
    const news = parseWmgsNewspapersHtml(SAMPLE_WMGS_NEWSPAPERS_HTML, 10);
    expect(news.total).toBe(14);
    expect(news.showing_from).toBe(1);
    expect(news.showing_to).toBe(2);
    expect(news.next_skip).toBe(25);
    expect(news.records).toHaveLength(2);
    expect(news.records[0]).toEqual({
      soundex: 'M626',
      surname: 'Mercer',
      first_name: 'Alden',
      published_date: 'Fri, 14 May 1948',
      record_type: 'GR Press Obituary',
      page: 'B4',
      extras: 'Photo',
      detail_url: 'http://data.wmgs.org/Newspapers/FMPro?-db=Newspapers&-recid=1001&-format=detail.htm&-find',
    });
    // Disallowed off-host detail URL must be stripped safely
    expect(news.records[1]?.detail_url).toBeNull();

    expect(parseWmgsNewspapersHtml(SAMPLE_WMGS_NEWSPAPERS_HTML, 1).records).toHaveLength(1);
    expect(parseWmgsNewspapersHtml(SAMPLE_WMGS_NEWSPAPERS_NONE_HTML, 10)).toEqual({
      total: 0,
      showing_from: null,
      showing_to: null,
      next_skip: null,
      records: [],
    });
    expect(() => parseWmgsNewspapersHtml('   ', 10)).toThrow(/empty response/);
    expect(() => parseWmgsNewspapersHtml('<html><body>Unrelated 502 error</body></html>', 10)).toThrow(
      /unrecognized HTML/
    );

    const marr = parseWmgsMarriagesHtml(SAMPLE_WMGS_MARRIAGES_HTML, 10);
    expect(marr.total).toBe(8);
    expect(marr.next_skip).toBe(20);
    expect(marr.records).toEqual([
      {
        party1_surname: 'Bakker',
        party1_first_name: 'Hendrik',
        party2_surname: 'Vance',
        party2_first_name: 'Clara',
        book_number: '11',
        page_number: '204',
        year: '1895-1899',
      },
      {
        party1_surname: 'Lindholm',
        party1_first_name: 'Nils',
        party2_surname: 'Virtanen',
        party2_first_name: null,
        book_number: '14',
        page_number: null,
        year: '1905-1909',
      },
    ]);
    expect(parseWmgsMarriagesHtml(SAMPLE_WMGS_MARRIAGES_HTML, 1).records).toHaveLength(1);
    expect(parseWmgsMarriagesHtml(SAMPLE_WMGS_MARRIAGES_NONE_HTML, 10).total).toBe(0);
    expect(() => parseWmgsMarriagesHtml('', 10)).toThrow(/empty response/);
    expect(() => parseWmgsMarriagesHtml('<html><body>502 Bad Gateway</body></html>', 10)).toThrow(
      /unrecognized HTML/
    );
  });

  it('parses KDL, MIGenWeb Kent, OCPHS, and Milford partner archives and validates paths/sections', () => {
    expect(buildKdlArchiveUrl()).toBe(KDL_ARCHIVES_BASE);
    expect(buildKdlArchiveUrl('Lowell Weekly Journal 1870-1873')).toBe(
      'https://archives.kdl.org/Lowell%20Weekly%20Journal%201870-1873/'
    );
    expect(buildKdlArchiveUrl('Lowell/1870/issue.pdf')).toBe(
      'https://archives.kdl.org/Lowell/1870/issue.pdf'
    );
    expect(() => buildKdlArchiveUrl('../etc/passwd')).toThrow(/Invalid --path/);
    expect(() => buildKdlArchiveUrl('https://evil.example/x')).toThrow(/Invalid --path/);

    const kdlRoot = parseKdlArchiveHtml(SAMPLE_KDL_ROOT_HTML, KDL_ARCHIVES_BASE, { limit: 10 });
    expect(kdlRoot).toHaveLength(4);
    expect(kdlRoot[0]).toMatchObject({
      title: 'The Lowell Weekly Journal',
      kind: 'collection',
      year_start: 1870,
      year_end: 1873,
    });
    // http://archives.kdl.org/Suburban/ upgraded to https://
    expect(kdlRoot[2]?.url).toBe('https://archives.kdl.org/Suburban/');
    expect(
      parseKdlArchiveHtml(SAMPLE_KDL_ROOT_HTML, KDL_ARCHIVES_BASE, { year: 1880, limit: 10 })
    ).toHaveLength(1);
    expect(
      parseKdlArchiveHtml(SAMPLE_KDL_ROOT_HTML, KDL_ARCHIVES_BASE, { query: 'suburban', limit: 10 })
    ).toHaveLength(1);
    expect(parseKdlArchiveHtml(SAMPLE_KDL_ROOT_HTML, KDL_ARCHIVES_BASE, { limit: 2 })).toHaveLength(2);
    expect(() => parseKdlArchiveHtml('', KDL_ARCHIVES_BASE, { limit: 10 })).toThrow(/empty response/);

    const kdlSub = parseKdlArchiveHtml(
      SAMPLE_KDL_DIR_HTML,
      'https://archives.kdl.org/Lowell%20Weekly%20Journal%201870-1873/',
      { limit: 10 }
    );
    expect(kdlSub.map((e) => e.kind)).toEqual(['directory', 'directory', 'file']);

    expect(buildMiGenWebKentUrl('vitals')).toBe('https://www.migenweb.org/kent/vitals.html');
    expect(() => buildMiGenWebKentUrl('unknown')).toThrow(/Invalid --section/);
    expect(buildMiGenWebFreeFindUrl('Mercer')).toContain('query=Mercer');
    const miLinks = parseMiGenWebHtml(SAMPLE_MIGENWEB_HTML, MIGENWEB_KENT_BASE, { limit: 10 });
    expect(miLinks).toHaveLength(3);
    expect(parseMiGenWebHtml(SAMPLE_MIGENWEB_HTML, MIGENWEB_KENT_BASE, { limit: 1 })).toHaveLength(1);
    expect(
      parseMiGenWebHtml(SAMPLE_MIGENWEB_HTML, MIGENWEB_KENT_BASE, { query: 'baxter', limit: 10 })
    ).toHaveLength(1);
    expect(() => parseMiGenWebHtml(' ', MIGENWEB_KENT_BASE, { limit: 10 })).toThrow(/empty response/);

    expect(buildOcphsSearchUrl('Pontiac')).toBe('https://www.ocphs.org/?s=Pontiac');
    expect(buildOcphsSearchUrl()).toBe('https://www.ocphs.org/genealogy/');
    const ocphsArticles = parseOcphsHtml(
      `${SAMPLE_OCPHS_SEARCH_HTML}<article><h2><a href="https://outside.example/x">Bad</a></h2></article>`,
      OCPHS_BASE,
      { query: 'Pontiac', limit: 10 }
    );
    expect(ocphsArticles).toHaveLength(2);
    expect(parseOcphsHtml(SAMPLE_OCPHS_SEARCH_HTML, OCPHS_BASE, { limit: 1 })).toHaveLength(1);
    expect(ocphsArticles[0]?.excerpt).toContain('Oakland County');
    const ocphsFallback = parseOcphsHtml(SAMPLE_OCPHS_GENEALOGY_HTML, `${OCPHS_BASE}genealogy/`, {
      limit: 10,
    });
    expect(ocphsFallback.map((x) => x.title)).toEqual(['Newspapers', 'Oak Hill Cemetery']);
    expect(parseOcphsHtml(SAMPLE_OCPHS_GENEALOGY_HTML, `${OCPHS_BASE}genealogy/`, { limit: 1 })).toHaveLength(
      1
    );
    const ocphsFallbackQuery = parseOcphsHtml(SAMPLE_OCPHS_GENEALOGY_HTML, `${OCPHS_BASE}genealogy/`, {
      query: 'oak hill',
      limit: 10,
    });
    expect(ocphsFallbackQuery).toHaveLength(1);
    expect(() => parseOcphsHtml('', OCPHS_BASE, { limit: 10 })).toThrow(/empty response/);

    const milfordAll = parseMilfordLibraryHtml(SAMPLE_MILFORD_HTML, MILFORD_LIBRARY_BASE, { limit: 10 });
    expect(milfordAll).toHaveLength(2);
    expect(parseMilfordLibraryHtml(SAMPLE_MILFORD_HTML, MILFORD_LIBRARY_BASE, { limit: 1 })).toHaveLength(1);
    const milfordFiltered = parseMilfordLibraryHtml(SAMPLE_MILFORD_HTML, MILFORD_LIBRARY_BASE, {
      query: 'genealogy',
      limit: 10,
    });
    expect(milfordFiltered).toHaveLength(1);
    expect(() => parseMilfordLibraryHtml('', MILFORD_LIBRARY_BASE, { limit: 10 })).toThrow(/empty response/);
  });
});

describe('kinloom wmgs CLI subcommands', () => {
  it('handles root help, subcommand help, and unknown subcommand errors', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('', { status: 200 }));
    expect((await runWmgsCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom wmgs');

    for (const sub of ['newspapers', 'marriages', 'kdl', 'migenweb', 'oakland']) {
      stdout.length = 0;
      expect((await runWmgsCommand([sub, '--help'], ctx)).exitCode).toBe(0);
      expect(stdout.join('\n')).toContain(`kinloom wmgs ${sub}`);
    }

    expect((await runWmgsCommand(['bogus'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'bogus'");
  });

  it('runs newspapers and marriages against plain-HTTP FMPro endpoints in text and JSON modes', async () => {
    const seenUrls: string[] = [];
    const seenBodies: string[] = [];
    const { ctx, stdout, stderr } = makeCaptureCtx(async (input, init) => {
      const url = String(input);
      seenUrls.push(url);
      seenBodies.push(String(init?.body ?? ''));
      if (url.includes('/Marriages/')) {
        return new Response(SAMPLE_WMGS_MARRIAGES_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response(SAMPLE_WMGS_NEWSPAPERS_HTML, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    });

    const newsText = await runWmgsCommand(
      ['newspapers', 'Mercer', '--year', '1948', '--type', 'Obit', '--limit', '10'],
      ctx
    );
    expect(newsText.exitCode).toBe(0);
    expect(seenUrls[0]).toBe(WMGS_NEWSPAPERS_FMPRO_URL);
    expect(seenBodies[0]).toContain('Surname=Mercer');
    expect(stdout.join('\n')).toContain('Mercer, Alden | Fri, 14 May 1948 | GR Press Obituary | p.B4');
    expect(stdout.join('\n')).toContain('Next page: --skip 25');

    stdout.length = 0;
    const newsJson = await runWmgsCommand(['news', '--surname', 'Mercer', '--json'], ctx);
    expect(newsJson.exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ source: 'wmgs-newspapers', total: 14 });

    expect((await runWmgsCommand(['newspapers'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain('Provide at least one search filter');

    stdout.length = 0;
    const marrText = await runWmgsCommand(['marriages', '--surname', 'Bakker'], ctx);
    expect(marrText.exitCode).toBe(0);
    expect(seenUrls.at(-1)).toBe(WMGS_MARRIAGES_FMPRO_URL);
    expect(stdout.join('\n')).toContain('Bakker, Hendrik & Vance, Clara | 1895-1899 | Book 11 | p.204');
    expect(stdout.join('\n')).toContain('Next page: --skip 20');

    stdout.length = 0;
    const marrJson = await runWmgsCommand(['marriage', 'Bakker', '--json'], ctx);
    expect(marrJson.exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ source: 'wmgs-marriages', total: 8 });

    expect((await runWmgsCommand(['marriages'], ctx)).exitCode).toBe(2);

    // Sparse rows without optional fields (first_name/page/book/next_skip) + filter by --year/--first
    const sparseCtx = makeCaptureCtx(async (input) => {
      if (String(input).includes('/Marriages/')) {
        return new Response(
          '<html><body><table><tr><td>Mercer</td><td></td><td>Vance</td><td></td><td></td><td></td><td></td></tr></table></body></html>',
          { status: 200 }
        );
      }
      return new Response(
        '<html><body><table><tr><td>M626</td><td>Mercer</td><td></td><td></td><td></td><td></td></tr></table></body></html>',
        { status: 200 }
      );
    });
    expect((await runWmgsCommand(['newspapers', '--year', '1948'], sparseCtx.ctx)).exitCode).toBe(0);
    expect(sparseCtx.stdout.join('\n')).toContain('- Mercer');
    sparseCtx.stdout.length = 0;
    expect((await runWmgsCommand(['marriages', '--first', 'Alden'], sparseCtx.ctx)).exitCode).toBe(0);
    expect(sparseCtx.stdout.join('\n')).toContain('- Mercer & Vance');
  });

  it('runs kdl, migenweb, and oakland subcommands in text and JSON modes', async () => {
    const { ctx, stdout } = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url.startsWith('https://archives.kdl.org/Lowell')) {
        return new Response(SAMPLE_KDL_DIR_HTML, { status: 200 });
      }
      if (url.startsWith('https://archives.kdl.org/')) {
        return new Response(SAMPLE_KDL_ROOT_HTML, { status: 200 });
      }
      if (url.startsWith('https://www.migenweb.org/')) {
        return new Response(SAMPLE_MIGENWEB_HTML, { status: 200 });
      }
      if (url.startsWith('https://www.ocphs.org/?s=')) {
        return new Response(SAMPLE_OCPHS_SEARCH_HTML, { status: 200 });
      }
      if (url.startsWith('https://www.ocphs.org/')) {
        return new Response(SAMPLE_OCPHS_GENEALOGY_HTML, { status: 200 });
      }
      return new Response(SAMPLE_MILFORD_HTML, { status: 200 });
    });

    expect((await runWmgsCommand(['kdl', '--year', '1872'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('[collection] The Lowell Weekly Journal (1870-1873)');

    stdout.length = 0;
    expect(
      (await runWmgsCommand(['kdl', '--path', 'Lowell Weekly Journal 1870-1873', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ source: 'kdl-archives', count: 3 });

    stdout.length = 0;
    expect((await runWmgsCommand(['kdl', '--path', 'Lowell Weekly Journal 1870-1873'], ctx)).exitCode).toBe(
      0
    );
    expect(stdout.join('\n')).toContain('(1870)');

    stdout.length = 0;
    expect((await runWmgsCommand(['migenweb', 'Birth', '--section', 'vitals'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Birth Records 1867-1870');
    expect(stdout.join('\n')).toContain('Site search: https://search.freefind.com/find.html?');

    stdout.length = 0;
    expect((await runWmgsCommand(['kent', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ source: 'migenweb-kent', count: 3 });

    stdout.length = 0;
    expect((await runWmgsCommand(['oakland', 'Pontiac', '--source', 'all'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('[ocphs] The Pontiac Documents Project');

    stdout.length = 0;
    expect((await runWmgsCommand(['oakland', '--source', 'milford', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ source: 'oakland-milford', count: 2 });

    stdout.length = 0;
    expect((await runWmgsCommand(['kdl'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Undated Local Collection');

    stdout.length = 0;
    expect((await runWmgsCommand(['migenweb'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).not.toContain('Site search:');

    stdout.length = 0;
    expect(
      (await runWmgsCommand(['oakland', 'Pontiac', '--source', 'all', '--limit', '1'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('1 result(s)');

    stdout.length = 0;
    expect((await runWmgsCommand(['oakland', '--source', 'ocphs'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Oak Hill Cemetery');
  });

  it('fails cleanly on Cloudflare 403 challenge, WAF 202 challenge, and disallowed redirects', async () => {
    const cfEnv = createNetemContext({
      faults: [{ kind: 'cloudflare_challenge', status: 403 }],
      onExhausted: 'repeat_last',
    });
    const cfOut = await runWmgsCommand(['newspapers', '--surname', 'Mercer'], cfEnv.ctx);
    expect(cfOut.exitCode).toBe(1);
    expect(cfEnv.calls).toHaveLength(1);
    expect(cfEnv.stderr.join('\n')).toContain('anti-bot challenge');

    const wafEnv = createNetemContext({
      faults: [{ kind: 'waf_challenge_202' }],
      onExhausted: 'repeat_last',
    });
    const wafOut = await runWmgsCommand(['oakland', 'Pontiac'], wafEnv.ctx);
    expect(wafOut.exitCode).toBe(1);
    expect(wafEnv.calls).toHaveLength(1);
    expect(wafEnv.stderr.join('\n')).toContain('anti-bot challenge');

    const redirectEnv = createNetemContext({
      faults: [{ kind: 'redirect', status: 302, location: 'https://127.0.0.1/internal' }],
    });
    const redirOut = await runWmgsCommand(['kdl'], redirectEnv.ctx);
    expect(redirOut.exitCode).toBe(1);
    expect(redirectEnv.stderr.join('\n')).toContain('Refused unsafe URL');
  });

  it('satisfies Hegel + NetEm suite and client-specific parser/URL/secret invariants', async () => {
    const newsReport = await runClientHegelNetemSuite({
      name: 'wmgs:newspapers',
      handler: runWmgsCommand,
      buildArgs: (query, years) => ['newspapers', '--surname', query, '--year', String(years.from), '--json'],
      probeArgs: ['newspapers', '--surname', 'Alden Mercer', '--json'],
      baseFetch: async () =>
        new Response(SAMPLE_WMGS_NEWSPAPERS_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(newsReport.totalityCases).toBe(12);

    const marrReport = await runClientHegelNetemSuite({
      name: 'wmgs:marriages',
      handler: runWmgsCommand,
      buildArgs: (query) => ['marriages', '--surname', query, '--json'],
      probeArgs: ['marriages', '--surname', 'Hendrik Bakker', '--json'],
      baseFetch: async () =>
        new Response(SAMPLE_WMGS_MARRIAGES_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(marrReport.totalityCases).toBe(12);

    const kdlReport = await runClientHegelNetemSuite({
      name: 'wmgs:kdl',
      handler: runWmgsCommand,
      buildArgs: (query, years) => ['kdl', '--query', query, '--year', String(years.from), '--json'],
      probeArgs: ['kdl', '--query', 'Lowell', '--json'],
      baseFetch: async () =>
        new Response(SAMPLE_KDL_ROOT_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(kdlReport.totalityCases).toBe(12);

    const miReport = await runClientHegelNetemSuite({
      name: 'wmgs:migenweb',
      handler: runWmgsCommand,
      buildArgs: (query) => ['migenweb', '--query', query, '--json'],
      probeArgs: ['migenweb', '--query', 'Birth', '--json'],
      baseFetch: async () =>
        new Response(SAMPLE_MIGENWEB_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(miReport.totalityCases).toBe(12);

    const oaklandReport = await runClientHegelNetemSuite({
      name: 'wmgs:oakland',
      handler: runWmgsCommand,
      buildArgs: (query) => ['oakland', '--query', query, '--source', 'all', '--json'],
      probeArgs: ['oakland', '--query', 'Pontiac', '--source', 'all', '--json'],
      baseFetch: async (input) =>
        new Response(String(input).includes('ocphs.org') ? SAMPLE_OCPHS_SEARCH_HTML : SAMPLE_MILFORD_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(oaklandReport.totalityCases).toBe(12);

    // Client-specific property: URL policy & parser invariants under Hegel queries + NetEm fault schedules.
    await hegel.testAsync(
      async (tc) => {
        const rawQuery = tc.draw(genealogyQueryGen(), 'query').trim() || 'Alden Mercer';
        const faults = tc.draw(netemFaultScheduleGen({ minSize: 0, maxSize: 2 }), 'faults');
        const corrupt = tc.draw(corruptedPayloadGen(), 'corrupt');
        const secret = `kl_wmgs_secret_${tc.draw(gs.text({ minSize: 10, maxSize: 16, alphabet: 'abcdef0123456789' }), 'sec')}`;

        const formBody = buildWmgsNewspapersFormBody({ surname: rawQuery, limit: 10 });
        const decodedParams = new URLSearchParams(formBody);
        expect(decodedParams.get('Surname')).toBe(rawQuery);
        expect(decodedParams.get('-db')).toBe('Newspapers');

        const netem = createNetemContext({
          faults,
          env: { KINLOOM_API_KEY: secret },
          baseFetch: async () =>
            new Response(corrupt.body, {
              status: 200,
              headers: { 'content-type': corrupt.contentType },
            }),
        });
        const outcome = await runWmgsCommand(['newspapers', '--surname', rawQuery, '--json'], netem.ctx);
        expect(Number.isInteger(outcome.exitCode)).toBe(true);
        const combined = `${netem.stdout.join('\n')}\n${netem.stderr.join('\n')}`;
        expect(combined).not.toContain(secret);
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
