import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as hegel from '@hegeldev/hegel';
import { afterEach, describe, expect, it } from 'vitest';
import { createRecordContext } from '../../runtime/index.js';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  genealogyQueryGen,
  netemFaultScheduleGen,
  runClientHegelNetemSuite,
} from '../../testing/hegelArbitraries.js';
import { createNetemContext } from '../../testing/netem.js';
import { runNaraCommand } from '../nara.js';
import {
  AAD_BROWSER_HEADERS,
  type AadNumidentRecord,
  buildAadRecordUrl,
  buildAadSearchUrl,
  buildNumidentCitation,
  extractNumidentTableLink,
  isAadPleaseWaitRefresh,
  isNumidentDatabase,
  isNumidentTable,
  NUMIDENT_TABLES,
  parseAadRecordHtml,
  parseAadSearchHtml,
  parseExtraFields,
  parseNumidentFields,
  resolveAadDatabase,
  validateAadTableId,
  validateAadUrl,
} from './aad.js';
import { formatNumidentDate, resolveNumidentFileUnit } from './numident.js';

const AAD_SEARCH_HTML = `
<html><body>
  <p>Total records found: 2</p>
  <table><tr><th>Single</th></tr></table>
  <table><tr><th>OnlyOneCol</th></tr><tr><td>x</td></tr></table>
  <table>
    <tr><th>Serial Number</th><th>Name</th><th>State</th><th>Details</th></tr>
    <tr><th>HeaderOnly</th></tr>
    <tr>
      <td>36123456</td>
      <td>MERCER ALDEN H</td>
      <td>MICHIGAN</td>
      <td><a href="/aad/record-detail.jsp?dt=893&amp;rid=987654">View</a></td>
    </tr>
    <tr>
      <td>36999999</td>
      <td>MERCER WILLIAM</td>
      <td></td>
      <td><a href="https://other.example.com/x">Other</a></td>
    </tr>
  </table>
</body></html>
`;

const AAD_RECORD_HTML = `
<html><head><title>WWII Army Enlistment Record</title></head><body>
  <h1>WWII Army Enlistment Record</h1>
  <table>
    <tr><th>ARMY SERIAL NUMBER:</th><td>36123456</td></tr>
    <tr><th>NAME:</th><td>MERCER ALDEN H</td></tr>
    <tr><th>STATE OF RESIDENCE:</th><td>MICHIGAN</td></tr>
    <tr><th>EMPTY:</th><td></td></tr>
  </table>
</body></html>
`;

const AAD_PLEASE_WAIT_HTML = `
<html><head><title>Please Wait...</title><meta http-equiv='Refresh' content='0'></head>
<body><div>Searching...Please Wait.</div></body></html>
`;

const NUMIDENT_DEATHS_HTML = `
<html><body>
  <table id="queryResults">
    <thead>
      <tr>
        <th>View Record</th>
        <th>SOCIAL SECURITY NUMBER</th>
        <th>FIRST NAME</th>
        <th>LAST NAME</th>
        <th>DATE OF BIRTH (MONTH)</th>
        <th>DATE OF BIRTH (DAY)</th>
        <th>DATE OF BIRTH (YEAR)</th>
        <th>RESIDENCE ZIP CODE</th>
        <th>DATE OF DEATH (MONTH)</th>
        <th>DATE OF DEATH (DAY)</th>
        <th>DATE OF DEATH (YEAR)</th>
      </tr>
      <tr>
        <td class="sort_column">&nbsp;</td>
        <td class="sort_column"><a href="javascript:alert('no sort')">sort</a></td>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><a href="record-detail.jsp?dt=3405&amp;mtch=42&amp;q=Mercer&amp;rid=633261">View</a></td>
        <td>000112233</td>
        <td>ALDEN</td>
        <td>MERCER</td>
        <td>August</td>
        <td>9</td>
        <td>1920</td>
        <td>48104</td>
        <td>September</td>
        <td>14</td>
        <td>1995</td>
      </tr>
    </tbody>
  </table>
</body></html>
`;

const NUMIDENT_APPS_HTML = `
<html><body>
  <p>Displaying 1-1 of 12</p>
  <table id="queryResults">
    <tr>
      <th>View Record</th>
      <th>SOCIAL SECURITY NUMBER</th>
      <th>FIRST NAME</th>
      <th>MIDDLE NAME</th>
      <th>LAST NAME</th>
      <th>DATE OF BIRTH (MONTH)</th>
      <th>DATE OF BIRTH (DAY)</th>
      <th>DATE OF BIRTH (YEAR)</th>
      <th>PLACE OF BIRTH CITY</th>
      <th>STATE OR FOREIGN COUNTRY OF BIRTH</th>
    </tr>
    <tr>
      <td rowspan="2"><a href="record-detail.jsp?dt=3432&amp;rid=2761625">View</a></td>
      <td>000445566</td>
      <td>CLARA</td>
      <td>VANCE</td>
      <td>MERCER</td>
      <td>January</td>
      <td>29</td>
      <td>1916</td>
      <td>PORTLAND</td>
      <td>Oregon</td>
    </tr>
    <tr>
      <td colspan="9"><b>MOTHER'S FIRST NAME:</b> JANE<br /><b>MOTHER'S LAST NAME:</b> VANCE<br /><b>FATHER'S FIRST NAME:</b> HENDRIK<br /><b>FATHER'S LAST NAME:</b> MERCER</td>
    </tr>
  </table>
</body></html>
`;

const NUMIDENT_FREE_TEXT_SUMMARY_HTML = `
<html><body>
  <table>
    <tr><th>Series and Files</th><th>Records</th></tr>
    <tr>
      <td>Application (SS-5) Files, 1936 - 2007 (Last Names M through N)</td>
      <td><a href="display-partial-records.jsp?f=5138&amp;mtch=12&amp;q=Mercer&amp;dt=3432&amp;tf=F">View Records</a></td>
    </tr>
    <tr>
      <td>Death Files, 1936 - 2007 (Last Names M through O)</td>
      <td><a href="display-partial-records.jsp?f=5058&amp;mtch=42&amp;q=Mercer&amp;dt=3405&amp;tf=F">View Records</a></td>
    </tr>
    <tr>
      <td>Non-NUMIDENT Table</td>
      <td><a href="display-partial-records.jsp?f=9999&amp;dt=893&amp;q=Mercer">View</a></td>
    </tr>
    <tr>
      <td>External Link</td>
      <td><a href="https://evil.example.com/display-partial-records.jsp?dt=3405">Bad</a></td>
    </tr>
  </table>
</body></html>
`;

const NUMIDENT_RECORD_DETAIL_HTML = `
<html><head><title>NUMIDENT Application Record</title></head><body>
  <h1>NUMIDENT Application (SS-5) Record</h1>
  <table>
    <tr><th>Field Title</th><th>Value</th><th>Meaning</th><th>Action</th></tr>
    <tr><td>FIRST NAME</td><td>CLARA</td><td>CLARA</td><td>View</td></tr>
    <tr><td>MIDDLE NAME</td><td>VANCE</td><td>VANCE</td><td>View</td></tr>
    <tr><td>LAST NAME</td><td>MERCER</td><td>MERCER</td><td>View</td></tr>
    <tr><td>DATE OF BIRTH (MONTH)</td><td>01</td><td>January</td><td>View</td></tr>
    <tr><td>DATE OF BIRTH (DAY)</td><td>29</td><td>29</td><td>View</td></tr>
    <tr><td>DATE OF BIRTH (YEAR)</td><td>1916</td><td>1916</td><td>View</td></tr>
    <tr><td>PLACE OF BIRTH CITY</td><td>PORTLAND</td><td>PORTLAND</td><td>View</td></tr>
    <tr><td>STATE OR FOREIGN COUNTRY OF BIRTH</td><td>OR</td><td>Oregon</td><td>View</td></tr>
    <tr><td>MOTHER'S FIRST NAME</td><td>JANE</td><td>JANE</td><td>&nbsp;</td></tr>
    <tr><td>MOTHER'S LAST NAME</td><td>VANCE</td><td>VANCE</td><td>&nbsp;</td></tr>
    <tr><td>FATHER'S FIRST NAME</td><td>HENDRIK</td><td>HENDRIK</td><td>&nbsp;</td></tr>
    <tr><td>FATHER'S LAST NAME</td><td>MERCER</td><td>MERCER</td><td>&nbsp;</td></tr>
    <tr><td>SUFFIX NAME</td><td>&nbsp;</td><td>&nbsp;</td><td>View</td></tr>
  </table>
</body></html>
`;

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-nara-aad-test-'));
  tempDirs.push(dir);
  return dir;
}

async function invokeNara(
  args: readonly string[],
  cacheDir: string,
  fetchImpl?: typeof fetch
): Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly cacheHit?: boolean | undefined;
}> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env: { KINLOOM_NARA_CACHE_DIR: cacheDir },
    cwd: cacheDir,
    fetchImpl: fetchImpl ?? (async () => new Response('not found', { status: 404 })),
    sleepFn: async () => {},
  });
  const outcome = await runNaraCommand(args, ctx);
  return {
    exitCode: outcome.exitCode,
    stdout: stdout.join('\n'),
    stderr: stderr.join('\n'),
    cacheHit: outcome.cacheHit,
  };
}

describe('kinloom nara aad', () => {
  it('renders help with military and NUMIDENT presets and exits 0', async () => {
    const cacheDir = await makeTempDir();
    const res = await invokeNara(['aad', '--help'], cacheDir);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('kinloom nara aad [QUERY...] [options]');
    expect(res.stdout).toContain('wwii-enlistment');
    expect(res.stdout).toContain('numident-apps');
    expect(res.stdout).toContain('numident-claims');
    expect(res.stdout).toContain('numident-deaths');
    expect(res.stdout).toContain('--table');
  });

  it('sends standard browser User-Agent + Accept headers, searches AAD HTML tables, and caches results', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const seenUrls: string[] = [];
    const seenHeaders: Headers[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls += 1;
      seenUrls.push(String(input));
      seenHeaders.push(new Headers(init?.headers));
      return new Response(AAD_SEARCH_HTML, { status: 200, headers: { 'content-type': 'text/html' } });
    };

    const r1 = await invokeNara(
      ['aad', 'Mercer', '--db', 'wwii-enlistment', '--field', 'bc=sl', '--json'],
      cacheDir,
      fetchImpl
    );
    expect(r1.exitCode, r1.stderr).toBe(0);
    expect(calls).toBe(1);
    expect(seenUrls[0]).toContain('cat=WR26');
    expect(seenUrls[0]).toContain('bc=sl');
    expect(seenHeaders[0]?.get('user-agent')).toContain('Mozilla/5.0');
    expect(seenHeaders[0]?.get('accept')).toBe(AAD_BROWSER_HEADERS['Accept']);
    expect(seenHeaders[0]?.get('accept-language')).toBe(AAD_BROWSER_HEADERS['Accept-Language']);

    const p1 = JSON.parse(r1.stdout) as {
      mode: string;
      database: string;
      total: number;
      returned: number;
      cache_hit: boolean;
      records: Array<{ record_id: string | null; detail_url: string | null; fields: Record<string, string> }>;
    };
    expect(p1.mode).toBe('search');
    expect(p1.database).toBe('WR26');
    expect(p1.total).toBe(2);
    expect(p1.returned).toBe(2);
    expect(p1.cache_hit).toBe(false);
    expect(p1.records[0]?.record_id).toBe('987654');
    expect(p1.records[1]?.record_id).toBeNull();
    expect(p1.records[0]?.fields['Name']).toBe('MERCER ALDEN H');

    const r2 = await invokeNara(
      ['aad', '--query', 'Mercer', '--db', 'WR26', '--field', 'bc=sl'],
      cacheDir,
      fetchImpl
    );
    expect(r2.exitCode).toBe(0);
    expect(calls).toBe(1);
    expect(r2.cacheHit).toBe(true);
    expect(r2.stdout).toContain('[cache]');
    expect(r2.stdout).toContain('MERCER ALDEN H');

    const r3 = await invokeNara(
      ['aad', 'Mercer', '--db', 'wwii-enlistment', '--field', 'bc=sl', '--refresh', '--json'],
      cacheDir,
      fetchImpl
    );
    expect(r3.exitCode).toBe(0);
    expect(calls).toBe(2);
    expect((JSON.parse(r3.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
  });

  it('supports NUMIDENT presets, --table <dt>, Please Wait refresh, parent continuation rows, and structured citations', async () => {
    const cacheDir = await makeTempDir();
    const seenUrls: string[] = [];
    const seenCookies: Array<string | null> = [];
    let firstSummaryCall = true;

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      seenUrls.push(url);
      seenCookies.push(new Headers(init?.headers).get('cookie'));

      if (url.includes('free-text-search-results.jsp') && url.includes('f=5058')) {
        if (firstSummaryCall) {
          firstSummaryCall = false;
          return new Response(AAD_PLEASE_WAIT_HTML, {
            status: 200,
            headers: {
              'content-type': 'text/html',
              'set-cookie': 'JSESSIONID=AADTEST123; Path=/aad; HttpOnly',
            },
          });
        }
        return new Response(NUMIDENT_FREE_TEXT_SUMMARY_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url.includes('display-partial-records.jsp') && url.includes('dt=3405')) {
        return new Response(NUMIDENT_DEATHS_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url.includes('display-partial-records.jsp') && url.includes('dt=3432')) {
        return new Response(NUMIDENT_APPS_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url.includes('record-detail.jsp') && url.includes('dt=3432') && url.includes('rid=2761625')) {
        return new Response(NUMIDENT_RECORD_DETAIL_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('<html><body>No records</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    };

    // 1. Free-text NUMIDENT deaths preset follows Please Wait + Series/Files table link to dt=3405
    const rDeaths = await invokeNara(
      ['aad', 'Mercer', '--db', 'numident-deaths', '--json'],
      cacheDir,
      fetchImpl
    );
    expect(rDeaths.exitCode, rDeaths.stderr).toBe(0);
    expect(seenUrls[0]).toContain('free-text-search-results.jsp');
    expect(seenUrls[0]).toContain('f=5058');
    expect(seenCookies[1]).toContain('JSESSIONID=AADTEST123');
    expect(seenUrls[2]).toContain('display-partial-records.jsp');
    expect(seenUrls[2]).toContain('dt=3405');

    const deathsPayload = JSON.parse(rDeaths.stdout) as {
      database: string;
      table: string;
      total: number;
      records: Array<{ record_id: string | null; numident?: AadNumidentRecord }>;
    };
    expect(deathsPayload.database).toBe('numident-deaths');
    expect(deathsPayload.table).toBe('3405');
    expect(deathsPayload.total).toBe(42);
    expect(deathsPayload.records[0]?.numident).toMatchObject({
      name: 'ALDEN MERCER',
      first_name: 'ALDEN',
      last_name: 'MERCER',
      birth_date: '1920-08-09',
      death_date: '1995-09-14',
      residence_zip: '48104',
      parents: null,
      record_group: 'RG 47',
      series: '5057',
      file_unit: '5058',
      table_id: '3405',
      source_url: 'https://aad.archives.gov/aad/record-detail.jsp?dt=3405&mtch=42&q=Mercer&rid=633261',
    });
    expect(deathsPayload.records[0]?.numident?.citation).toContain('RG 47, Series 5057');
    expect(deathsPayload.records[0]?.numident?.citation).toContain('Table dt=3405');

    // 1b. Text output for NUMIDENT deaths with --table only (no --db)
    const rDeathsText = await invokeNara(['aad', 'Mercer', '--table', '3405'], cacheDir, fetchImpl);
    expect(rDeathsText.exitCode).toBe(0);
    expect(rDeathsText.stdout).toContain('[dt=3405]');
    expect(rDeathsText.stdout).toContain('d. 1995-09-14');

    // 1c. NUMIDENT free-text search with no matching table link returns 0 records cleanly
    const rNoLink = await invokeNara(
      ['aad', 'Virtanen', '--db', 'numident-claims', '--json'],
      cacheDir,
      fetchImpl
    );
    expect(rNoLink.exitCode).toBe(0);
    expect((JSON.parse(rNoLink.stdout) as { records: unknown[] }).records).toEqual([]);

    // 2. Direct --table 3432 (NUMIDENT Applications SS-5) parses parents from colspan continuation row + text formatting
    const rApps = await invokeNara(
      ['aad', 'Clara Mercer', '--db', 'numident-apps', '--table', '3432', '--json'],
      cacheDir,
      fetchImpl
    );
    expect(rApps.exitCode, rApps.stderr).toBe(0);
    const appsPayload = JSON.parse(rApps.stdout) as {
      total: number;
      records: Array<{ numident?: AadNumidentRecord }>;
    };
    expect(appsPayload.total).toBe(12);
    expect(appsPayload.records[0]?.numident).toMatchObject({
      name: 'CLARA VANCE MERCER',
      birth_date: '1916-01-29',
      death_date: null,
      birthplace: 'PORTLAND, Oregon',
      parents: {
        father: 'HENDRIK MERCER',
        mother: 'JANE VANCE',
      },
      file_unit: '5138',
      table_id: '3432',
    });

    const rAppsText = await invokeNara(
      ['aad', 'Clara Mercer', '--db', 'numident-apps', '--table', '3432'],
      cacheDir,
      fetchImpl
    );
    expect(rAppsText.exitCode).toBe(0);
    expect(rAppsText.stdout).toContain('CLARA VANCE MERCER');
    expect(rAppsText.stdout).toContain('b. 1916-01-29');
    expect(rAppsText.stdout).toContain('PORTLAND, Oregon');
    expect(rAppsText.stdout).toContain('F: HENDRIK MERCER');
    expect(rAppsText.stdout).toContain('M: JANE VANCE');

    // 3. NUMIDENT record-detail.jsp decodes 3-column Value/Meaning rows and emits structured citation
    const rDetail = await invokeNara(
      ['aad', '--record', '2761625', '--table', '3432', '--json'],
      cacheDir,
      fetchImpl
    );
    expect(rDetail.exitCode, rDetail.stderr).toBe(0);
    const detailPayload = JSON.parse(rDetail.stdout) as {
      table: string;
      numident?: AadNumidentRecord;
    };
    expect(detailPayload.table).toBe('3432');
    expect(detailPayload.numident).toMatchObject({
      name: 'CLARA VANCE MERCER',
      birth_date: '1916-01-29',
      birthplace: 'PORTLAND, Oregon',
      parents: { father: 'HENDRIK MERCER', mother: 'JANE VANCE' },
      record_group: 'RG 47',
      series: '5057',
      file_unit: '5138',
    });

    const rDetailText = await invokeNara(
      ['aad', '--record', '2761625', '--table', '3432'],
      cacheDir,
      fetchImpl
    );
    expect(rDetailText.exitCode).toBe(0);
    expect(rDetailText.stdout).toContain('Citation: Social Security Administration');
  });

  it('builds NUMIDENT URLs for all presets and tables, validates table IDs, and formats partial dates cleanly', () => {
    expect(
      buildAadSearchUrl({ query: 'Mercer', database: 'numident', page: 1, limit: 10, extraFields: {} })
    ).toContain('s=5057');
    expect(
      buildAadSearchUrl({ query: 'Mercer', database: 'numident-apps', page: 1, limit: 10, extraFields: {} })
    ).toContain('f=5138');
    expect(
      buildAadSearchUrl({ query: 'Mercer', database: 'numident-claims', page: 1, limit: 10, extraFields: {} })
    ).toContain('f=5158');
    expect(
      buildAadSearchUrl({ query: 'Mercer', database: 'numident-deaths', page: 1, limit: 10, extraFields: {} })
    ).toContain('f=5058');
    const tableUrl = buildAadSearchUrl({
      query: 'Mercer',
      database: null,
      table: '3443',
      page: 2,
      limit: 15,
      extraFields: {},
    });
    expect(tableUrl).toContain('display-partial-records.jsp');
    expect(tableUrl).toContain('dt=3443');
    expect(tableUrl).toContain('f=5158');

    const nonNumidentTableUrl = buildAadSearchUrl({
      query: 'Mercer',
      database: null,
      table: '893',
      page: 1,
      limit: 10,
      extraFields: {},
    });
    expect(nonNumidentTableUrl).toContain('dt=893');
    expect(nonNumidentTableUrl).not.toContain('&f=');

    // Colspan footnote without bold tags and javascript: links are ignored safely
    const extraHtml = `<table id="queryResults">
      <tr><th>View Record</th><th>FIRST NAME</th><th>LAST NAME</th><th>DATE OF DEATH (YEAR)</th></tr>
      <tr><td><a href="javascript:void(0)">JS</a></td><td>NILS</td><td>LINDHOLM</td><td>1991</td></tr>
      <tr><td colspan="4">Plain footnote without labels</td></tr>
      <tr><td colspan="4"><b>:</b> skip-empty-label<br /><b>NOTES:</b></td></tr>
    </table>`;
    const extraParsed = parseAadSearchHtml(extraHtml, {
      query: 'Lindholm',
      database: 'numident-deaths',
      table: '3404',
      url: 'https://aad.archives.gov/aad/display-partial-records.jsp?dt=3404',
      page: 1,
      limit: 1,
    });
    expect(extraParsed.records).toHaveLength(1);
    expect(extraParsed.records[0]?.record_id).toBeNull();
    expect(extraParsed.records[0]?.numident?.death_date).toBe('1991');

    expect(buildAadRecordUrl('9001', 'numident-deaths').url).toContain('f=5058&rid=9001');
    expect(buildAadRecordUrl('9001', 'numident').url).toContain('s=5057&rid=9001');
    expect(buildAadRecordUrl('9001', null, '3400').url).toContain('dt=3400&rid=9001');
    expect(buildAadRecordUrl('https://aad.archives.gov/aad/record-detail.jsp?id=444', null).recordId).toBe(
      '444'
    );
    expect(buildAadRecordUrl('https://aad.archives.gov/aad/record-detail.jsp', null).recordId).toBe(
      'https://aad.archives.gov/aad/record-detail.jsp'
    );
    expect(() => parseExtraFields(['   =val'])).toThrow(/key must not be empty/);

    // Limit stops scanning extra rows in large tables
    const twoRowHtml = `<table id="queryResults">
      <tr><th>View Record</th><th>FIRST NAME</th><th>LAST NAME</th><th>DATE OF DEATH (YEAR)</th></tr>
      <tr><td><a href="record-detail.jsp?dt=3405&amp;rid=1">View</a></td><td>ALDEN</td><td>MERCER</td><td>1995</td></tr>
      <tr><td><a href="record-detail.jsp?dt=3405&amp;rid=2">View</a></td><td>CLARA</td><td>MERCER</td><td>1998</td></tr>
    </table>`;
    expect(
      parseAadSearchHtml(twoRowHtml, {
        query: 'Mercer',
        database: 'numident-deaths',
        table: '3405',
        url: 'https://aad.archives.gov/aad/display-partial-records.jsp?dt=3405',
        page: 1,
        limit: 1,
      }).records
    ).toHaveLength(1);

    expect(validateAadTableId(undefined)).toBeNull();
    expect(validateAadTableId('   ')).toBeNull();
    expect(validateAadTableId('3400')).toBe('3400');
    expect(() => validateAadTableId('bad-dt')).toThrow(/Invalid AAD table ID/);

    expect(isNumidentDatabase('numident')).toBe(true);
    expect(isNumidentDatabase('5058')).toBe(true);
    expect(isNumidentDatabase('WR26')).toBe(false);
    expect(isNumidentDatabase(null)).toBe(false);
    expect(isNumidentTable('3400')).toBe(true);
    expect(isNumidentTable('893')).toBe(false);
    expect(isNumidentTable(undefined)).toBe(false);
    expect(Object.keys(NUMIDENT_TABLES).length).toBe(24);

    expect(resolveNumidentFileUnit('numident-apps', null)).toBe('5138');
    expect(resolveNumidentFileUnit('numident-claims', null)).toBe('5158');
    expect(resolveNumidentFileUnit('numident-deaths', null)).toBe('5058');
    expect(resolveNumidentFileUnit('numident', null)).toBeNull();
    expect(resolveNumidentFileUnit(null, '3400')).toBe('5058');

    expect(formatNumidentDate({ year: '1920', month: '08', day: '9', fallback: null })).toBe('1920-08-09');
    expect(formatNumidentDate({ year: '1920', month: 'Aug', day: null, fallback: null })).toBe('1920-08');
    expect(formatNumidentDate({ year: '1920', month: 'bad', day: '99', fallback: null })).toBe('1920');
    expect(formatNumidentDate({ year: null, month: null, day: null, fallback: '1920-01-01' })).toBe(
      '1920-01-01'
    );
    expect(formatNumidentDate({ year: null, month: null, day: null, fallback: '  ' })).toBeNull();

    expect(isAadPleaseWaitRefresh(AAD_PLEASE_WAIT_HTML)).toBe(true);
    expect(isAadPleaseWaitRefresh(NUMIDENT_DEATHS_HTML)).toBe(false);
    expect(extractNumidentTableLink(NUMIDENT_FREE_TEXT_SUMMARY_HTML, '5058')?.tableId).toBe('3405');
    expect(extractNumidentTableLink(NUMIDENT_FREE_TEXT_SUMMARY_HTML, null)?.tableId).toBe('3432');
    expect(extractNumidentTableLink('<html><body>No links</body></html>', '5058')).toBeNull();

    const cit = buildNumidentCitation({
      fileUnit: '5158',
      tableId: null,
      recordId: null,
      sourceUrl: 'https://aad.archives.gov/aad/',
    });
    expect(cit).toContain('Claim Files, 1936–2007');
    const parsed = parseNumidentFields(
      { NAME: 'Jane Doe', 'BIRTH DATE': '1900', BIRTHPLACE: 'Ohio' },
      { database: 'numident', tableId: null, recordId: null, sourceUrl: 'https://aad.archives.gov/aad/' }
    );
    expect(parsed.name).toBe('Jane Doe');
    expect(parsed.birth_date).toBe('1900');
    expect(parsed.birthplace).toBe('Ohio');
  });

  it('supports JSON search payloads (records/results) and cached AAD record detail lookups (HTML and JSON)', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const fetchImpl: typeof fetch = async (input) => {
      calls += 1;
      const url = String(input);
      if (url.includes('record-detail.jsp') && url.includes('rid=987654')) {
        return new Response(AAD_RECORD_HTML, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      if (url.includes('record-detail.jsp') && url.includes('rid=555')) {
        return new Response(
          JSON.stringify({ title: 'POW Record', fields: { NAME: 'VANCE', CAMP: 'STALAG' } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('record-detail.jsp') && url.includes('rid=556')) {
        return new Response(JSON.stringify({ NAME: 'FLAT', RANK: 'PVT' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('q=Flat')) {
        return new Response(
          JSON.stringify({
            results: ['skip', { rid: '700', NAME: 'FLAT RES' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          total: 1,
          records: [
            {
              record_id: '555',
              detail_url: 'https://aad.archives.gov/aad/record-detail.jsp?rid=555',
              fields: { NAME: 'VANCE' },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const sJson = await invokeNara(['aad', 'Vance', '--db', 'wwii-pow', '--json'], cacheDir, fetchImpl);
    expect(sJson.exitCode).toBe(0);
    expect(
      (JSON.parse(sJson.stdout) as { records: Array<{ record_id: string }> }).records[0]?.record_id
    ).toBe('555');

    const sFlat = await invokeNara(['aad', 'Flat'], cacheDir, fetchImpl);
    expect(sFlat.exitCode).toBe(0);
    expect(sFlat.stdout).toContain('FLAT RES');

    const d1 = await invokeNara(['aad', '--record', '987654', '--db', 'WR26', '--json'], cacheDir, fetchImpl);
    expect(d1.exitCode).toBe(0);
    const pd1 = JSON.parse(d1.stdout) as {
      mode: string;
      title: string;
      fields: Record<string, string>;
      cache_hit: boolean;
    };
    expect(pd1.mode).toBe('record');
    expect(pd1.title).toBe('WWII Army Enlistment Record');
    expect(pd1.fields['NAME']).toBe('MERCER ALDEN H');
    expect(pd1.cache_hit).toBe(false);

    const d2 = await invokeNara(['aad', '--record', '987654', '--db', 'WR26'], cacheDir, fetchImpl);
    expect(d2.exitCode).toBe(0);
    expect(d2.stdout).toContain('[cache]');

    const d3 = await invokeNara(
      ['aad', '--record', 'https://aad.archives.gov/aad/record-detail.jsp?dt=WR25&rid=555', '--json'],
      cacheDir,
      fetchImpl
    );
    expect(d3.exitCode).toBe(0);
    expect((JSON.parse(d3.stdout) as { fields: Record<string, string> }).fields['CAMP']).toBe('STALAG');

    const d4 = await invokeNara(['aad', '--record', '556', '--json'], cacheDir, fetchImpl);
    expect(d4.exitCode).toBe(0);
    expect((JSON.parse(d4.stdout) as { title: string }).title).toBe('AAD Record 556');
    expect(calls).toBe(5);
  });

  it('rejects invalid inputs, non-AAD URLs, anti-bot challenges, Please Wait loops, malformed JSON, and HTTP/error pages', async () => {
    const cacheDir = await makeTempDir();

    expect((await invokeNara(['aad'], cacheDir)).exitCode).toBe(2);
    expect((await invokeNara(['aad', 'Mercer', '--db', 'bad/db!'], cacheDir)).exitCode).toBe(2);
    expect((await invokeNara(['aad', 'Mercer', '--table', 'abc'], cacheDir)).exitCode).toBe(2);
    expect((await invokeNara(['aad', 'Mercer', '--field', 'noequals'], cacheDir)).exitCode).toBe(2);
    expect((await invokeNara(['aad', '--record', 'https://evil.example.com/aad'], cacheDir)).exitCode).toBe(
      2
    );
    expect((await invokeNara(['aad', '--record', 'bad/rid!'], cacheDir)).exitCode).toBe(2);

    expect(resolveAadDatabase(undefined)).toBeNull();
    expect(resolveAadDatabase('   ')).toBeNull();
    expect(() => validateAadUrl('not-a-url')).toThrow();
    expect(() => validateAadUrl('https://user:pass@aad.archives.gov/aad/')).toThrow();
    expect(() => parseExtraFields(['=val'])).toThrow();
    expect(buildAadRecordUrl('123', null).url).toContain('rid=123');
    expect(
      parseAadRecordHtml('<html><body></body></html>', {
        recordId: '1',
        database: null,
        url: 'https://aad.archives.gov/aad/',
      }).title
    ).toBe('AAD Record 1');
    expect(
      parseAadSearchHtml('<html><body>No tables</body></html>', {
        query: 'x',
        database: null,
        url: 'https://aad.archives.gov/aad/',
        page: 1,
        limit: 5,
      }).total
    ).toBe(0);

    const errHttp = await invokeNara(
      ['aad', 'Mercer'],
      cacheDir,
      async () => new Response('err', { status: 500 })
    );
    expect(errHttp.exitCode).toBe(1);

    const errPage = await invokeNara(
      ['aad', 'Mercer'],
      cacheDir,
      async () => new Response('<html><body>Service Unavailable</body></html>', { status: 200 })
    );
    expect(errPage.exitCode).toBe(1);
    expect(errPage.stderr).toContain('error page');

    const errWait = await invokeNara(
      ['aad', 'Mercer'],
      cacheDir,
      async () =>
        new Response(AAD_PLEASE_WAIT_HTML, { status: 200, headers: { 'content-type': 'text/html' } })
    );
    expect(errWait.exitCode).toBe(1);
    expect(errWait.stderr).toContain('Please Wait');

    const errNet = await invokeNara(['aad', 'Mercer'], cacheDir, async () => {
      throw new Error('ECONNRESET');
    });
    expect(errNet.exitCode).toBe(1);
    expect(errNet.stderr).toContain('ECONNRESET');

    const badJsonSearch = await invokeNara(
      ['aad', 'Mercer', '--json'],
      cacheDir,
      async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
    );
    expect(badJsonSearch.exitCode).toBe(1);

    const corruptJsonSearch = await invokeNara(
      ['aad', 'Mercer', '--json'],
      cacheDir,
      async () => new Response('{"bad', { status: 200, headers: { 'content-type': 'application/json' } })
    );
    expect(corruptJsonSearch.exitCode).toBe(1);
    expect(corruptJsonSearch.stderr).toContain('invalid JSON');

    const badJsonRecord = await invokeNara(
      ['aad', '--record', '999', '--json'],
      cacheDir,
      async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
    );
    expect(badJsonRecord.exitCode).toBe(1);

    // Cloudflare 403 cf-mitigated: challenge stops immediately with 1 call and clear error
    const cfEnv = createNetemContext({
      faults: [{ kind: 'cloudflare_challenge', status: 403 }],
      onExhausted: 'repeat_last',
      env: { KINLOOM_NARA_CACHE_DIR: cacheDir },
    });
    const cfRes = await runNaraCommand(
      ['aad', 'Mercer', '--db', 'numident-deaths', '--table', '3405'],
      cfEnv.ctx
    );
    expect(cfRes.exitCode).toBe(1);
    expect(cfEnv.calls).toHaveLength(1);
    expect(cfEnv.stderr.join('\n')).toMatch(/anti-bot challenge/i);

    // AWS WAF 202 challenge stops immediately with 1 call
    const wafEnv = createNetemContext({
      faults: [{ kind: 'waf_challenge_202' }],
      onExhausted: 'repeat_last',
      env: { KINLOOM_NARA_CACHE_DIR: cacheDir },
    });
    const wafRes = await runNaraCommand(
      ['aad', 'Mercer', '--db', 'numident-apps', '--table', '3432'],
      wafEnv.ctx
    );
    expect(wafRes.exitCode).toBe(1);
    expect(wafEnv.calls).toHaveLength(1);
    expect(wafEnv.stderr.join('\n')).toMatch(/anti-bot challenge/i);
  });

  it('satisfies Hegel + NetEm property suite (totality, bounded retries, secret hygiene, anti-bot compliance)', async () => {
    const report = await runClientHegelNetemSuite({
      name: 'nara-aad-numident',
      handler: runNaraCommand,
      buildArgs: (query) => ['aad', query, '--db', 'numident-deaths', '--table', '3405', '--json'],
      probeArgs: ['aad', 'Alden Mercer', '--db', 'numident-deaths', '--table', '3405', '--json'],
      baseFetch: async () =>
        new Response(NUMIDENT_DEATHS_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 10,
      maxAntiBotCalls: 1,
    });
    expect(report.totalityCases).toBe(12);
    expect(report.antiBotCases).toBeGreaterThan(0);
  });

  it('maintains browser headers and parser totality across arbitrary Hegel HTML and NetEm fault schedules', async () => {
    const cacheDir = await makeTempDir();
    await hegel.testAsync(
      async (tc) => {
        const query = tc.draw(genealogyQueryGen(), 'query');
        const html = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const faults = tc.draw(netemFaultScheduleGen({ minSize: 0, maxSize: 2 }), 'faults');

        const parsed = parseAadSearchHtml(html, {
          query,
          database: 'numident-deaths',
          table: '3405',
          url: 'https://aad.archives.gov/aad/display-partial-records.jsp?dt=3405',
          page: 1,
          limit: 5,
        });
        expect(Array.isArray(parsed.records)).toBe(true);
        expect(parsed.total).toBeGreaterThanOrEqual(0);

        const trimmed = query.trim();
        if (trimmed.length === 0) {
          return;
        }
        const env = createNetemContext({
          faults,
          baseFetch: async () =>
            new Response(NUMIDENT_DEATHS_HTML, {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            }),
          maxCalls: 12,
          env: { KINLOOM_NARA_CACHE_DIR: cacheDir },
        });
        const res = await runNaraCommand(
          ['aad', '--query', trimmed, '--db', 'numident-deaths', '--table', '3405', '--refresh', '--json'],
          env.ctx
        );
        expect(Number.isInteger(res.exitCode)).toBe(true);
        for (const call of env.calls) {
          expect(call.headers['user-agent']).toContain('Mozilla/5.0');
          expect(call.headers['accept']).toContain('text/html');
        }
      },
      buildHegelSettings({ testCases: 12 })
    );
  });
});
