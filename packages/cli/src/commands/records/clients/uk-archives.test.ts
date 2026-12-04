import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRecordContext, RecordRuntimeError } from '../runtime/index.js';
import { createNetemContext } from '../testing/netem.js';
import {
  ALLOWED_FREEBMD_HOSTS,
  ALLOWED_LINCOLNSHIRE_HOSTS,
  ALLOWED_NRO_HOSTS,
  ALLOWED_TNA_HOSTS,
  LINCOLNSHIRE_OFFLINE_SCAN_NOTE,
  LINCOLNSHIRE_SCAN_ORDER_URL,
  parseFreebmdQuarterHeading,
  parseFreebmdResults,
  parseLincolnshireResults,
  parseNroBrowseResults,
  runUkArchivesCommand,
  validateUkArchivesUrl,
} from './uk-archives.js';
import {
  extractFreebmdFormMeta,
  extractLincolnshireFormMeta,
  normalizeFreebmdType,
  resolveFreebmdDistrictIds,
} from './ukArchives/openArchivesDomain.js';

const DISCOVERY_SEARCH_PAYLOAD = {
  count: 1,
  records: [
    {
      id: 'D123456',
      reference: 'PROB 11/200/15',
      title: 'Will of Thomas Lincoln of Hingham, Norfolk',
      description: 'Probate copy of will.',
      coveringDates: '1638',
      department: 'PROB',
      places: ['Hingham, Norfolk'],
      heldBy: ['The National Archives, Kew'],
    },
  ],
};

const DISCOVERY_DETAIL_PAYLOAD = {
  id: 'D123456',
  citableReference: 'PROB 11/200/15',
  coveringDates: '1638',
  scopeContent: { description: '<p>Will of Thomas Lincoln of Hingham, Norfolk.</p>' },
  heldBy: [{ xReferenceName: 'The National Archives, Kew' }],
  digitised: true,
  legalStatus: 'Public Record',
  catalogueLevel: 7,
};

const FREEREG_HOME_HTML =
  '<html><body><form><input name="authenticity_token" value="csrf-test-token-123" /></form></body></html>';

const FREEREG_RESULTS_HTML = `
<html><body><table><tbody>
  <tr id="fr_row_1">
    <td><a href="/search_records/fr_row_1">View 1</a></td>
    <td>Samuel LINCOLN</td>
    <td>Baptism</td>
    <td>24 Aug 1622</td>
    <td>Norfolk</td>
    <td>Hingham : St Andrew : Parish Register</td>
  </tr>
  <tr id="fr_row_2">
    <td><a href="/search_records/fr_row_2">View 2</a></td>
    <td>Edward LINCOLN</td>
    <td>Burial</td>
    <td>11 Feb 1639</td>
    <td>Norfolk</td>
    <td>Swanton Morley : All Saints : Parish Register</td>
  </tr>
</tbody></table></body></html>
`;

const FREEBMD_FORM_HTML = `
<html><body>
<form action="/cgi/search.pl" method="POST">
  <input type="hidden" name="db" value="bmd_1700000000" />
  <input type="hidden" name="v" value="tok_synthetic_freebmd_v1" />
  <select name="districtid">
    <option value="all">All Districts</option>
    <option value="70">Norwich</option>
    <option value="71">Norwich Outer (1939-Mar1991)</option>
    <option value="120">Liverpool</option>
    <option value="205">Maidstone (to Mar1974)</option>
  </select>
</form>
</body></html>
`;

const FREEBMD_RESULTS_HTML = `
<html><body>
<table>
  <tr><td>Search for</td><td>Type: Births Surname: Mercer</td></tr>
</table>
<table>
  <tr><th>Surname</th><th>First name(s)</th><th>Age</th><th>District</th><th>Vol</th><th>Page</th></tr>
  <tr><th colspan="6">Births Mar1850</th></tr>
  <tr>
    <td>Mercer</td>
    <td>Alden</td>
    <td></td>
    <td><a href="districts.pl?r=15401388:5807&amp;d=bmd_1700000000">Norwich</a></td>
    <td>13</td>
    <td><a href="/cgi/search.pl?vol=13&amp;pgno=269">269</a></td>
    <td><a href="information.pl?r=15401388:5807&amp;d=bmd_1700000000">Info</a></td>
  </tr>
  <tr><th colspan="6">Births Jun 1850</th></tr>
  <tr>
    <td>MERCER</td>
    <td>Clara Vance</td>
    <td>Vance</td>
    <td><a href="districts.pl?r=15733380:4025&amp;d=bmd_1700000000">Liverpool</a></td>
    <td>20</td>
    <td>434</td>
    <td><a href="information.pl?r=15733380:4025&amp;d=bmd_1700000000">Info</a></td>
  </tr>
</table>
</body></html>
`;

const FREEBMD_SEARCHDATA_JS_HTML = `
<html><head><script type="text/javascript">
var searchData = new Array (
" ;2;2;1851",
"43;Mercer;Alden;;0;Norwich;13;410;15945660:7550",
"41;;Alden%20Henry; ;; ;13;412;15945661:7777",
" ;1;4;1852",
"42;Vance;Clara;34;0;Maidstone;5;88;16609125:2562")
//-->
</script></head><body></body></html>
`;

const NRO_BROWSE_HTML = `
<html><body>
  <h1>Showing 2,410 results</h1>
  <article class="search-result">
    <div class="search-result-description">
      <p class="title"><a href="/index.php/hingham-parish-registers">Hingham Parish Registers (Baptisms, Marriages, Burials)</a></p>
      <button class="clipboard" data-clipboard-slug="hingham-parish-registers">Add</button>
      <ul class="result-details">
        <li class="reference-code">PD 575/1</li>
        <li class="level-description">Series</li>
        <li class="dates">1600-1837</li>
      </ul>
      <div class="scope-and-content"><p>Parish register volumes for St Andrew, Hingham, Norfolk.</p></div>
      <p class="creation-details">Hingham Parish, Norfolk</p>
    </div>
  </article>
  <article class="search-result">
    <div class="search-result-description">
      <p class="title"><a href="/index.php/wymondham-manor-court-rolls">Manor of Wymondham Court Rolls and Probate Copies</a></p>
      <ul class="result-details">
        <li class="reference-code">MC 2104/12</li>
        <li class="level-description">Fonds</li>
        <li class="dates">1642-1715</li>
      </ul>
      <div class="scope-and-content"><p>Manorial admissions, surrenders, and probate entries.</p></div>
    </div>
  </article>
</body></html>
`;

const LINCOLNSHIRE_HOME_HTML = `
<html><body>
<form name="aspnetForm" method="post" action="./" id="aspnetForm">
  <input type="hidden" name="__VIEWSTATE" value="synthetic_viewstate_token" />
  <input type="hidden" name="__VIEWSTATEGENERATOR" value="ABCD1234" />
  <input type="hidden" name="__EVENTVALIDATION" value="synthetic_eventvalidation" />
  <input name="ctl00$main$search_DSCoverySearch1$ctl00_main_search_DSCoverySearch1_ctl01$SearchText" type="text" />
  <input name="ctl00$main$search_DSCoverySearch1$ctl00_main_search_DSCoverySearch1_ctl02$discoveryadvanccedsearch" type="submit" value="Search" />
</form>
</body></html>
`;

const LINCOLNSHIRE_OVERVIEW_HTML = `
<html><body>
  <div class="pager">1 to 2 of 482</div>
  <table id="overviewlist" class="overview">
    <thead>
      <tr class="overviewheading"><th>Ref No</th><th>Alternative Reference</th><th>Title</th><th>Date</th></tr>
    </thead>
    <tbody>
      <tr class="record">
        <td><p><a href="./Record.aspx?src=CalmView.Catalog&amp;id=PAR%2fGRANTHAM%2f1&amp;pos=1">PAR/GRANTHAM/1</a></p></td>
        <td><p>&nbsp;</p></td>
        <td><p>Grantham St Wulfram Parish Register</p></td>
        <td><p>1562-1653</p></td>
      </tr>
      <tr class="record">
        <td><p><a href="./Record.aspx?src=CalmView.Catalog&amp;id=LCC%2fWILLS%2f1640&amp;pos=2">LCC/WILLS/1640</a></p></td>
        <td><p>ALT-40</p></td>
        <td><p>Lincoln Consistory Court Will of Alden Mercer</p></td>
        <td><p>14 Apr 1640</p></td>
      </tr>
    </tbody>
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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-uk-test-'));
  tempDirs.push(dir);
  return dir;
}

async function invokeUk(
  args: readonly string[],
  cacheDir: string,
  fetchImpl: typeof fetch
): Promise<{ exitCode: number; stdout: string; stderr: string; cacheHit?: boolean | undefined }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env: { KINLOOM_UK_ARCHIVES_CACHE_DIR: cacheDir },
    fetchImpl,
    sleepFn: async () => {},
  });
  const outcome = await runUkArchivesCommand(args, ctx);
  return {
    exitCode: outcome.exitCode,
    stdout: stdout.join('\n'),
    stderr: stderr.join('\n'),
    cacheHit: outcome.cacheHit,
  };
}

describe('uk-archives native client', () => {
  it('caches discovery search and detail with zero repeat HTTP calls', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const fetchImpl: typeof fetch = async (input) => {
      calls += 1;
      if (String(input).includes('/details/')) {
        return new Response(JSON.stringify(DISCOVERY_DETAIL_PAYLOAD), { status: 200 });
      }
      return new Response(JSON.stringify(DISCOVERY_SEARCH_PAYLOAD), { status: 200 });
    };

    const rs1 = await invokeUk(
      ['discovery', 'search', 'Lincoln', '--collection', 'PROB 11', '--json'],
      cacheDir,
      fetchImpl
    );
    const rs2 = await invokeUk(
      ['discovery', 'search', 'Lincoln', '--collection', 'PROB 11', '--json'],
      cacheDir,
      fetchImpl
    );
    const rs3 = await invokeUk(
      ['discovery', 'search', 'Lincoln', '--collection', 'PROB 11'],
      cacheDir,
      fetchImpl
    );
    const rd1 = await invokeUk(['discovery', 'detail', 'D123456', '--json'], cacheDir, fetchImpl);
    const rd2 = await invokeUk(['discovery', 'inspect', 'D123456'], cacheDir, fetchImpl);

    expect(rs1.exitCode).toBe(0);
    expect(rs2.exitCode).toBe(0);
    expect(rs3.exitCode).toBe(0);
    expect(rd1.exitCode).toBe(0);
    expect(rd2.exitCode).toBe(0);
    expect(calls).toBe(2);
    expect((JSON.parse(rs1.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect((JSON.parse(rs2.stdout) as { cache_hit: boolean }).cache_hit).toBe(true);
    expect(rs3.stdout).toContain('[cache]');
    expect((JSON.parse(rd1.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect(rd2.stdout).toContain('[cache]');
    expect(rd2.stdout).toContain('PROB 11/200/15');
  });

  it('caches FreeREG results and filters --place-contains locally', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1;
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(FREEREG_HOME_HTML, { status: 200 });
      }
      return new Response(FREEREG_RESULTS_HTML, { status: 200 });
    };

    const r1 = await invokeUk(
      ['freereg', 'search', '--surname', 'Lincoln', '--county', 'NFK', '--json'],
      cacheDir,
      fetchImpl
    );
    const r2 = await invokeUk(
      [
        'freereg',
        'search',
        '--surname',
        'Lincoln',
        '--county',
        'NFK',
        '--place-contains',
        'Hingham',
        '--json',
      ],
      cacheDir,
      fetchImpl
    );
    const r3 = await invokeUk(
      ['freereg', 'search', '--surname', 'Lincoln', '--county', 'NFK'],
      cacheDir,
      fetchImpl
    );

    expect(r1.exitCode).toBe(0);
    expect(r2.exitCode).toBe(0);
    expect(r3.exitCode).toBe(0);
    expect(calls).toBe(2);
    expect((JSON.parse(r1.stdout) as { returned: number }).returned).toBe(2);
    const d2 = JSON.parse(r2.stdout) as {
      cache_hit: boolean;
      returned: number;
      records: { persons: string }[];
    };
    expect(d2.cache_hit).toBe(true);
    expect(d2.returned).toBe(1);
    expect(d2.records[0]!.persons).toBe('Samuel LINCOLN');
    expect(r3.stdout).toContain('[cache]');
  });

  it('slices FreeREG --limit after --place-contains and reuses cache without limit in cache key', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1;
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(FREEREG_HOME_HTML, { status: 200 });
      }
      return new Response(FREEREG_RESULTS_HTML, { status: 200 });
    };

    const rAll = await invokeUk(
      ['freereg', 'search', '--surname', 'Lincoln', '--county', 'NFK', '--json'],
      cacheDir,
      fetchImpl
    );
    const rLimit = await invokeUk(
      ['freereg', 'search', '--surname', 'Lincoln', '--county', 'NFK', '--limit', '1', '--json'],
      cacheDir,
      fetchImpl
    );
    const rPlace = await invokeUk(
      [
        'freereg',
        'search',
        '--surname',
        'Lincoln',
        '--county',
        'NFK',
        '--place-contains',
        'Swanton',
        '--limit',
        '1',
        '--json',
      ],
      cacheDir,
      fetchImpl
    );
    const rBad = await invokeUk(
      ['freereg', 'search', '--surname', 'Lincoln', '--county', 'NFK', '--limit', '0'],
      cacheDir,
      fetchImpl
    );

    expect(rAll.exitCode).toBe(0);
    expect(rLimit.exitCode).toBe(0);
    expect(rPlace.exitCode).toBe(0);
    expect(calls).toBe(2);
    expect((JSON.parse(rAll.stdout) as { returned: number; cache_hit: boolean }).returned).toBe(2);
    expect((JSON.parse(rAll.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);

    const limited = JSON.parse(rLimit.stdout) as {
      cache_hit: boolean;
      returned: number;
      records: { persons: string }[];
    };
    expect(limited.cache_hit).toBe(true);
    expect(limited.returned).toBe(1);
    expect(limited.records[0]!.persons).toBe('Samuel LINCOLN');

    const placed = JSON.parse(rPlace.stdout) as {
      cache_hit: boolean;
      returned: number;
      records: { persons: string }[];
    };
    expect(placed.cache_hit).toBe(true);
    expect(placed.returned).toBe(1);
    expect(placed.records[0]!.persons).toBe('Edward LINCOLN');

    expect(rBad.exitCode).toBe(2);
    const cacheFiles = fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'));
    expect(cacheFiles).toHaveLength(1);
    const stored = JSON.parse(fs.readFileSync(path.join(cacheDir, cacheFiles[0]!), 'utf8')) as {
      query: Record<string, unknown>;
      result: Record<string, unknown>;
    };
    expect('limit' in stored.query).toBe(false);
    expect('cache_hit' in stored.result).toBe(false);
  });

  it('bypasses cache on --refresh and --cache-ttl-hours 0', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(JSON.stringify(DISCOVERY_SEARCH_PAYLOAD), { status: 200 });
    };

    await invokeUk(['discovery', 'search', 'Lincoln', '--json'], cacheDir, fetchImpl);
    const rRef = await invokeUk(
      ['discovery', 'search', 'Lincoln', '--refresh', '--json'],
      cacheDir,
      fetchImpl
    );
    const rTtl = await invokeUk(
      ['discovery', 'search', 'Lincoln', '--cache-ttl-hours', '0', '--json'],
      cacheDir,
      fetchImpl
    );

    expect(calls).toBe(3);
    expect((JSON.parse(rRef.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect((JSON.parse(rTtl.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
  });

  it('never caches HTTP errors, missing CSRF token, or empty payloads', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    let step: 'http500' | 'freereg_no_token' | 'empty' | 'ok' = 'http500';

    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (step === 'http500') {
        return new Response('server error', { status: 500 });
      }
      if (step === 'freereg_no_token') {
        return new Response('<html>no token here</html>', { status: 200 });
      }
      if (step === 'empty') {
        return new Response(JSON.stringify({ count: 0, records: [] }), { status: 200 });
      }
      return new Response(JSON.stringify(DISCOVERY_SEARCH_PAYLOAD), { status: 200 });
    };

    const r1 = await invokeUk(['discovery', 'search', 'Smith'], cacheDir, fetchImpl);
    step = 'freereg_no_token';
    const r2 = await invokeUk(['freereg', 'search', '--surname', 'Smith'], cacheDir, fetchImpl);
    step = 'empty';
    const r3 = await invokeUk(['discovery', 'search', 'Smith', '--json'], cacheDir, fetchImpl);
    expect(fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'))).toEqual([]);
    step = 'ok';
    const r4 = await invokeUk(['discovery', 'search', 'Smith', '--json'], cacheDir, fetchImpl);

    expect(r1.exitCode).toBe(1);
    expect(r1.stderr).not.toContain('Traceback');
    expect(r2.exitCode).toBe(1);
    expect(r2.stderr).not.toContain('Traceback');
    expect(r3.exitCode).toBe(0);
    expect((JSON.parse(r3.stdout) as { cache_hit: boolean }).cache_hit).toBe(false);
    expect(r4.exitCode).toBe(0);
    // 3 attempts on persistent 500 + 1 FreeREG GET + 1 empty + 1 ok = 6
    expect(calls).toBe(6);
    expect(fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'))).toHaveLength(1);
  });

  it('handles tna search/get caching, date expansion, department param, and collection filter', async () => {
    const cacheDir = await makeTempDir();
    const seenUrls: URL[] = [];
    const multiPayload = {
      count: 2,
      records: [
        {
          id: 'D980036',
          reference: 'PROB 11/44/39',
          title: 'Will of Richard Smith of Norfolk',
          description: 'Probate copy of will.',
          coveringDates: '04 February 1561',
          department: 'PROB',
          places: ['Norfolk'],
          heldBy: ['The National Archives, Kew'],
        },
        {
          id: 'C999999',
          reference: 'WARD 7/29/17',
          title: 'Inquisition post mortem',
          description: 'Non-PROB record that should be filtered out.',
          coveringDates: '1590',
          department: 'WARD',
          places: ['Norfolk'],
          heldBy: ['The National Archives, Kew'],
        },
      ],
    };
    const detailPayload = {
      id: 'D980036',
      citableReference: 'PROB 11/44/39',
      coveringDates: '04 February 1561',
      coveringFromDate: 15610204,
      coveringToDate: 15610204,
      scopeContent: {
        description:
          '<emph altrender="doctype">W</emph><persname>Richard Smith</persname><geogname>Norfolk</geogname>',
      },
      heldBy: [{ xReferenceName: 'The National Archives, Kew' }],
      digitised: true,
      legalStatus: 'Public Record(s)',
      catalogueLevel: 7,
      parentId: 'C1903347',
    };

    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      seenUrls.push(url);
      if (url.pathname.includes('/API/records/v1/details/D980036')) {
        return new Response(JSON.stringify(detailPayload), { status: 200 });
      }
      return new Response(JSON.stringify(multiPayload), { status: 200 });
    };

    const searchArgs = [
      'tna',
      'search',
      '--query',
      'Smith Norfolk',
      '--collection',
      'PROB 11',
      '--start-date',
      '1550',
      '--end-date',
      '1620',
      '--limit',
      '5',
      '--json',
    ];
    const s1 = await invokeUk(searchArgs, cacheDir, fetchImpl);
    const s2 = await invokeUk(searchArgs, cacheDir, fetchImpl);
    const g1 = await invokeUk(['tna', 'get', 'D980036', '--json'], cacheDir, fetchImpl);
    const g2 = await invokeUk(['tna', 'get', 'D980036', '--json'], cacheDir, fetchImpl);

    expect(s1.exitCode).toBe(0);
    expect(s2.exitCode).toBe(0);
    expect(g1.exitCode).toBe(0);
    expect(g2.exitCode).toBe(0);
    expect(seenUrls).toHaveLength(2);
    expect(seenUrls[0]!.searchParams.get('sps.dateFrom')).toBe('1550-01-01');
    expect(seenUrls[0]!.searchParams.get('sps.dateTo')).toBe('1620-12-31');
    expect(seenUrls[0]!.searchParams.get('sps.departments')).toBe('PROB');

    const body1 = JSON.parse(s1.stdout) as {
      cache_hit: boolean;
      returned: number;
      records: { reference: string; iaid: string }[];
    };
    const body2 = JSON.parse(s2.stdout) as { cache_hit: boolean };
    expect(body1.cache_hit).toBe(false);
    expect(body2.cache_hit).toBe(true);
    expect(body1.returned).toBe(1);
    expect(body1.records[0]!.reference).toBe('PROB 11/44/39');
    expect(body1.records[0]!.iaid).toBe('D980036');

    const det1 = JSON.parse(g1.stdout) as {
      cache_hit: boolean;
      citable_reference: string;
      description: string;
      parent_id: string;
    };
    const det2 = JSON.parse(g2.stdout) as { cache_hit: boolean };
    expect(det1.cache_hit).toBe(false);
    expect(det2.cache_hit).toBe(true);
    expect(det1.citable_reference).toBe('PROB 11/44/39');
    expect(det1.description).toBe('W Richard Smith Norfolk');
    expect(det1.parent_id).toBe('C1903347');
  });

  it('retries transient 429 with Retry-After and 503 responses', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('rate limited', { status: 429, headers: { 'Retry-After': '0' } });
      }
      if (calls === 2) {
        return new Response('temporarily unavailable', { status: 503 });
      }
      return new Response(JSON.stringify(DISCOVERY_SEARCH_PAYLOAD), { status: 200 });
    };

    const res = await invokeUk(['tna', 'search', '--query', 'Smith', '--json'], cacheDir, fetchImpl);
    expect(res.exitCode).toBe(0);
    expect(calls).toBe(3);
    const payload = JSON.parse(res.stdout) as { cache_hit: boolean; returned: number };
    expect(payload.cache_hit).toBe(false);
    expect(payload.returned).toBe(1);
  });

  it('enforces TNA host allowlist, IAID validation, date ordering, and blocks off-host redirects', async () => {
    const cacheDir = await makeTempDir();
    const dummyFetch: typeof fetch = async () => new Response('', { status: 500 });

    const badIaid = await invokeUk(['tna', 'get', '../etc/passwd'], cacheDir, dummyFetch);
    expect(badIaid.exitCode).toBe(2);

    const badDates = await invokeUk(
      ['tna', 'search', '--query', 'Smith', '--start-date', '1620', '--end-date', '1550'],
      cacheDir,
      dummyFetch
    );
    expect(badDates.exitCode).toBe(2);

    expect(() =>
      validateUkArchivesUrl(
        'http://discovery.nationalarchives.gov.uk/API/search/v1/records',
        ALLOWED_TNA_HOSTS
      )
    ).toThrow(RecordRuntimeError);
    expect(() =>
      validateUkArchivesUrl('https://evil.example/API/search/v1/records', ALLOWED_TNA_HOSTS)
    ).toThrow(RecordRuntimeError);
    expect(() =>
      validateUkArchivesUrl(
        'https://user:pass@discovery.nationalarchives.gov.uk/API/search/v1/records',
        ALLOWED_TNA_HOSTS
      )
    ).toThrow(RecordRuntimeError);

    const redirectFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'discovery.nationalarchives.gov.uk') {
        return new Response(null, { status: 302, headers: { Location: 'https://evil.example/leak' } });
      }
      return new Response(JSON.stringify(DISCOVERY_SEARCH_PAYLOAD), { status: 200 });
    };

    const blocked = await invokeUk(['tna', 'search', '--query', 'Smith'], cacheDir, redirectFetch);
    expect(blocked.exitCode).toBe(1);
    expect(blocked.stderr).toContain('Refusing host');
  });

  it('prints portal URLs and help offline', async () => {
    const cacheDir = await makeTempDir();
    const dummyFetch: typeof fetch = async () => new Response('', { status: 500 });

    const u = await invokeUk(
      [
        'url',
        '--discovery',
        'Mercer',
        '--freereg',
        '--freebmd',
        '--nro',
        'Hingham',
        '--lincolnshire',
        '--bho',
        'Norfolk',
        '--genuki',
        'kent',
      ],
      cacheDir,
      dummyFetch
    );
    expect(u.exitCode).toBe(0);
    expect(u.stdout).toContain('https://discovery.nationalarchives.gov.uk/results/r?_q=Mercer&_p=100');
    expect(u.stdout).toContain('https://www.freereg.org.uk/');
    expect(u.stdout).toContain('https://www.freebmd.org.uk/cgi/search.pl');
    expect(u.stdout).toContain(
      'https://nrocatalogue.norfolk.gov.uk/index.php/informationobject/browse?query=Hingham'
    );
    expect(u.stdout).toContain('https://www.lincolnshirearchives.org.uk/');
    expect(u.stdout).toContain(LINCOLNSHIRE_SCAN_ORDER_URL);
    expect(u.stdout).toContain('https://www.british-history.ac.uk/search?query=Norfolk');
    expect(u.stdout).toContain('https://www.genuki.org.uk/big/eng/KEN');

    const defaultUrls = await invokeUk(['url'], cacheDir, dummyFetch);
    expect(defaultUrls.exitCode).toBe(0);
    expect(defaultUrls.stdout).toContain('https://www.freebmd.org.uk/cgi/search.pl');
    expect(defaultUrls.stdout).toContain(
      'https://nrocatalogue.norfolk.gov.uk/index.php/informationobject/browse'
    );
    expect(defaultUrls.stdout).toContain('https://www.lincolnshirearchives.org.uk/');

    const help = await invokeUk(['--help'], cacheDir, dummyFetch);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('kinloom uk-archives');
    expect(help.stdout).toContain('freebmd');
    expect(help.stdout).toContain('nro');
    expect(help.stdout).toContain('lincolnshire');
  });

  it('queries FreeBMD, maps district IDs, parses structured rows, caches results, and slices --limit', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    let lastPostBody = '';

    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1;
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(FREEBMD_FORM_HTML, { status: 200 });
      }
      lastPostBody = typeof init?.body === 'string' ? init.body : '';
      return new Response(FREEBMD_RESULTS_HTML, { status: 200 });
    };

    const r1 = await invokeUk(
      [
        'freebmd',
        '--type',
        'births',
        '--surname',
        'Mercer',
        '--given',
        'Alden',
        '--district',
        'Norwich',
        '--start-year',
        '1837',
        '--end-year',
        '1850',
        '--json',
      ],
      cacheDir,
      fetchImpl
    );
    expect(r1.exitCode).toBe(0);
    expect(calls).toBe(2);

    const posted = new URLSearchParams(lastPostBody);
    expect(posted.get('type')).toBe('Births');
    expect(posted.get('surname')).toBe('Mercer');
    expect(posted.get('given')).toBe('Alden');
    expect(posted.get('districtid')).toBe('70');
    expect(posted.get('start')).toBe('1837');
    expect(posted.get('sq')).toBe('3');
    expect(posted.get('end')).toBe('1850');
    expect(posted.get('eq')).toBe('4');
    expect(posted.get('js')).toBe('0');
    expect(posted.get('jsexec')).toBe('0');
    expect(posted.get('db')).toBe('bmd_1700000000');
    expect(posted.get('v')).toBe('tok_synthetic_freebmd_v1');

    const payload1 = JSON.parse(r1.stdout) as {
      type: string;
      surname: string;
      returned: number;
      cache_hit: boolean;
      records: {
        event_type: string;
        quarter: string;
        year: number;
        surname: string;
        given: string;
        extra: string;
        district: string;
        volume: string;
        page: string;
        info_url: string;
      }[];
    };
    expect(payload1.cache_hit).toBe(false);
    expect(payload1.returned).toBe(2);
    expect(payload1.records[0]).toEqual({
      event_type: 'births',
      quarter: 'Mar',
      year: 1850,
      surname: 'Mercer',
      given: 'Alden',
      extra: '',
      district: 'Norwich',
      volume: '13',
      page: '269',
      info_url: 'https://www.freebmd.org.uk/cgi/information.pl?r=15401388:5807&d=bmd_1700000000',
    });
    expect(payload1.records[1]!.quarter).toBe('Jun');
    expect(payload1.records[1]!.extra).toBe('Vance');

    // Second call with `search` subcommand alias + --limit reuses cache with zero extra HTTP calls.
    const r2 = await invokeUk(
      [
        'freebmd',
        'search',
        '--type',
        'births',
        '--surname',
        'Mercer',
        '--given',
        'Alden',
        '--district',
        'Norwich',
        '--start-year',
        '1837',
        '--end-year',
        '1850',
        '--limit',
        '1',
      ],
      cacheDir,
      fetchImpl
    );
    expect(r2.exitCode).toBe(0);
    expect(calls).toBe(2);
    expect(r2.stdout).toContain('[cache]');
    expect(r2.stdout).toContain('Mar 1850  births  Mercer, Alden  Norwich  Vol 13 p.269');
    expect(r2.stdout).not.toContain('Liverpool');
  });

  it('validates FreeBMD flags, parses JS searchData fallback, and filters unmatched district locally', async () => {
    const cacheDir = await makeTempDir();
    const dummyFetch: typeof fetch = async () => new Response('', { status: 500 });

    const pre1837 = await invokeUk(
      ['freebmd', '--surname', 'Mercer', '--start-year', '1836'],
      cacheDir,
      dummyFetch
    );
    expect(pre1837.exitCode).toBe(2);
    expect(pre1837.stderr).toContain('1837');

    const badOrder = await invokeUk(
      ['freebmd', '--surname', 'Mercer', '--start-year', '1890', '--end-year', '1850'],
      cacheDir,
      dummyFetch
    );
    expect(badOrder.exitCode).toBe(2);

    const badType = await invokeUk(
      ['freebmd', '--surname', 'Mercer', '--type', 'baptisms'],
      cacheDir,
      dummyFetch
    );
    expect(badType.exitCode).toBe(2);

    const blankSurname = await invokeUk(['freebmd', '--surname', '   '], cacheDir, dummyFetch);
    expect(blankSurname.exitCode).toBe(2);

    const badYear = await invokeUk(
      ['freebmd', '--surname', 'Mercer', '--end-year', '185x'],
      cacheDir,
      dummyFetch
    );
    expect(badYear.exitCode).toBe(2);

    const futureYear = await invokeUk(
      ['freebmd', '--surname', 'Mercer', '--end-year', '2099'],
      cacheDir,
      dummyFetch
    );
    expect(futureYear.exitCode).toBe(2);

    // JS searchData fallback + unmatched district local filter.
    const jsFetch: typeof fetch = async (_input, init) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(FREEBMD_FORM_HTML, { status: 200 });
      }
      return new Response(FREEBMD_SEARCHDATA_JS_HTML, { status: 200 });
    };
    const rJs = await invokeUk(
      ['freebmd', '--type', 'all', '--surname', 'Mercer', '--district', 'Maidst', '--json'],
      cacheDir,
      jsFetch
    );
    expect(rJs.exitCode).toBe(0);
    const parsedJs = JSON.parse(rJs.stdout) as {
      returned: number;
      records: { district: string; year: number }[];
    };
    expect(parsedJs.returned).toBe(3);

    const rUnmatchedDistrict = await invokeUk(
      ['freebmd', '--type', 'deaths', '--surname', 'Vance', '--district', 'UnlistedParish', '--json'],
      cacheDir,
      jsFetch
    );
    expect(rUnmatchedDistrict.exitCode).toBe(0);
    expect((JSON.parse(rUnmatchedDistrict.stdout) as { returned: number }).returned).toBe(0);

    // Direct parser unit checks for quarter headings & JS searchData.
    expect(parseFreebmdQuarterHeading('Births Mar1850')).toEqual({
      eventType: 'births',
      quarter: 'Mar',
      year: 1850,
    });
    expect(parseFreebmdQuarterHeading('Marriages  Sep 1912')).toEqual({
      eventType: 'marriages',
      quarter: 'Sep',
      year: 1912,
    });
    expect(parseFreebmdQuarterHeading('Deaths Dec1881')).toEqual({
      eventType: 'deaths',
      quarter: 'Dec',
      year: 1881,
    });
    expect(parseFreebmdQuarterHeading('Invalid Q5 1850')).toBeNull();

    const jsRows = parseFreebmdResults(FREEBMD_SEARCHDATA_JS_HTML);
    expect(jsRows).toHaveLength(3);
    expect(jsRows[0]).toMatchObject({
      event_type: 'marriages',
      quarter: 'Jun',
      year: 1851,
      surname: 'Mercer',
      given: 'Alden',
      district: 'Norwich',
      volume: '13',
      page: '410',
    });
    expect(jsRows[1]).toMatchObject({
      surname: 'Mercer',
      given: 'Alden Henry',
      district: '',
      volume: '13',
      page: '412',
    });
    expect(jsRows[2]).toMatchObject({
      event_type: 'deaths',
      quarter: 'Dec',
      year: 1852,
      surname: 'Vance',
      given: 'Clara',
      extra: '34',
      district: 'Maidstone',
      volume: '5',
      page: '88',
    });
  });

  it('queries Norfolk Record Office AtoM catalogue, filters --level, caches, and prints text output', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    const seenUrls: URL[] = [];

    const fetchImpl: typeof fetch = async (input) => {
      calls += 1;
      seenUrls.push(new URL(String(input)));
      return new Response(NRO_BROWSE_HTML, { status: 200 });
    };

    const r1 = await invokeUk(['nro', 'Hingham', '--page', '2', '--json'], cacheDir, fetchImpl);
    expect(r1.exitCode).toBe(0);
    expect(calls).toBe(1);
    expect(seenUrls[0]!.hostname).toBe('nrocatalogue.norfolk.gov.uk');
    expect(seenUrls[0]!.pathname).toBe('/index.php/informationobject/browse');
    expect(seenUrls[0]!.searchParams.get('query')).toBe('Hingham');
    expect(seenUrls[0]!.searchParams.get('page')).toBe('2');

    const body1 = JSON.parse(r1.stdout) as {
      total: number;
      returned: number;
      cache_hit: boolean;
      records: {
        reference_code: string;
        title: string;
        level_description: string;
        dates: string;
        slug: string;
        record_url: string;
      }[];
    };
    expect(body1.cache_hit).toBe(false);
    expect(body1.total).toBe(2410);
    expect(body1.returned).toBe(2);
    expect(body1.records[0]).toMatchObject({
      reference_code: 'PD 575/1',
      level_description: 'Series',
      dates: '1600-1837',
      slug: 'hingham-parish-registers',
      record_url: 'https://nrocatalogue.norfolk.gov.uk/index.php/hingham-parish-registers',
    });
    expect(body1.records[1]!.slug).toBe('wymondham-manor-court-rolls');

    // Second call with `search` alias + --level filters locally from cache.
    const r2 = await invokeUk(
      ['nro', 'search', '--query', 'Hingham', '--page', '2', '--level', 'Fonds'],
      cacheDir,
      fetchImpl
    );
    expect(r2.exitCode).toBe(0);
    expect(calls).toBe(1);
    expect(r2.stdout).toContain('[cache]');
    expect(r2.stdout).toContain('MC 2104/12  Fonds  1642-1715');
    expect(r2.stdout).not.toContain('PD 575/1');

    // Empty query validation & zero-results parsing.
    const badQuery = await invokeUk(['nro', 'search', '   '], cacheDir, fetchImpl);
    expect(badQuery.exitCode).toBe(2);
    expect(parseNroBrowseResults('<html><body><h1>No results found</h1></body></html>')).toEqual({
      total: 0,
      records: [],
    });
  });

  it('queries Lincolnshire Archives CalmView, notes offline scan ordering, and caches results', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    let postedQuery = '';

    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1;
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(LINCOLNSHIRE_HOME_HTML, {
          status: 200,
          headers: { 'set-cookie': 'ASP.NET_SessionId=synthetic123; Path=/' },
        });
      }
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      postedQuery =
        new URLSearchParams(bodyStr).get(
          'ctl00$main$search_DSCoverySearch1$ctl00_main_search_DSCoverySearch1_ctl01$SearchText'
        ) ?? '';
      return new Response(LINCOLNSHIRE_OVERVIEW_HTML, { status: 200 });
    };

    const r1 = await invokeUk(['lincolnshire', 'Grantham', '--json'], cacheDir, fetchImpl);
    expect(r1.exitCode).toBe(0);
    expect(calls).toBe(2);
    expect(postedQuery).toBe('Grantham');

    const body1 = JSON.parse(r1.stdout) as {
      total: number;
      returned: number;
      offline_scan_note: string;
      scan_order_url: string;
      cache_hit: boolean;
      records: {
        reference: string;
        alt_reference: string;
        title: string;
        date: string;
        record_url: string;
        scan_availability: string;
        scan_order_url: string;
      }[];
    };
    expect(body1.cache_hit).toBe(false);
    expect(body1.total).toBe(482);
    expect(body1.returned).toBe(2);
    expect(body1.offline_scan_note).toBe(LINCOLNSHIRE_OFFLINE_SCAN_NOTE);
    expect(body1.scan_order_url).toBe(LINCOLNSHIRE_SCAN_ORDER_URL);
    expect(body1.records[0]).toEqual({
      reference: 'PAR/GRANTHAM/1',
      alt_reference: '',
      title: 'Grantham St Wulfram Parish Register',
      date: '1562-1653',
      record_url:
        'https://www.lincolnshirearchives.org.uk/Record.aspx?src=CalmView.Catalog&id=PAR%2fGRANTHAM%2f1&pos=1',
      scan_availability: 'offline_order_required',
      scan_order_url: LINCOLNSHIRE_SCAN_ORDER_URL,
    });
    expect(body1.records[1]!.alt_reference).toBe('ALT-40');

    // Text mode + `search` alias + --limit reuses cache.
    const r2 = await invokeUk(['lincolnshire', 'search', 'Grantham', '--limit', '1'], cacheDir, fetchImpl);
    expect(r2.exitCode).toBe(0);
    expect(calls).toBe(2);
    expect(r2.stdout).toContain('[cache]');
    expect(r2.stdout).toContain(LINCOLNSHIRE_OFFLINE_SCAN_NOTE);
    expect(r2.stdout).toContain(LINCOLNSHIRE_SCAN_ORDER_URL);
    expect(r2.stdout).toContain('PAR/GRANTHAM/1');
    expect(r2.stdout).not.toContain('LCC/WILLS/1640');

    // Missing VIEWSTATE error & zero-results parsing.
    const missingTokenFetch: typeof fetch = async () =>
      new Response('<html><body>no form</body></html>', { status: 200 });
    const badForm = await invokeUk(['lincolnshire', 'Boston'], cacheDir, missingTokenFetch);
    expect(badForm.exitCode).toBe(1);
    expect(badForm.stderr).toContain('__VIEWSTATE');
    expect(parseLincolnshireResults('<html><body>No results found</body></html>').records).toEqual([]);
  });

  it('detects Cloudflare 403 and WAF 202 anti-bot challenges cleanly without retrying or bypassing', async () => {
    const cacheDir = await makeTempDir();

    for (const [label, args] of [
      ['freebmd', ['freebmd', '--surname', 'Mercer', '--start-year', '1850', '--end-year', '1860']],
      ['nro', ['nro', 'Norwich']],
      ['lincolnshire', ['lincolnshire', 'Lincoln']],
    ] as const) {
      const cfNetem = createNetemContext({
        faults: [{ kind: 'cloudflare_challenge', status: 403 }],
        onExhausted: 'repeat_last',
        env: { KINLOOM_UK_ARCHIVES_CACHE_DIR: cacheDir },
      });
      const cfOutcome = await runUkArchivesCommand(args, cfNetem.ctx);
      expect(cfOutcome.exitCode, `${label} CF 403 exitCode`).toBe(1);
      expect(cfNetem.calls, `${label} CF 403 call count`).toHaveLength(1);
      expect(cfNetem.stderr.join('\n').toLowerCase()).toContain('anti-bot challenge');

      const wafNetem = createNetemContext({
        faults: [{ kind: 'waf_challenge_202' }],
        onExhausted: 'repeat_last',
        env: { KINLOOM_UK_ARCHIVES_CACHE_DIR: cacheDir },
      });
      const wafOutcome = await runUkArchivesCommand(args, wafNetem.ctx);
      expect(wafOutcome.exitCode, `${label} WAF 202 exitCode`).toBe(1);
      expect(wafNetem.calls, `${label} WAF 202 call count`).toHaveLength(1);
      expect(wafNetem.stderr.join('\n').toLowerCase()).toContain('anti-bot challenge');
    }

    expect(() => validateUkArchivesUrl('https://evil.example/cgi/search.pl', ALLOWED_FREEBMD_HOSTS)).toThrow(
      RecordRuntimeError
    );
    expect(() =>
      validateUkArchivesUrl('https://evil.example/index.php/informationobject/browse', ALLOWED_NRO_HOSTS)
    ).toThrow(RecordRuntimeError);
    expect(() => validateUkArchivesUrl('https://evil.example/', ALLOWED_LINCOLNSHIRE_HOSTS)).toThrow(
      RecordRuntimeError
    );
  });

  it('renders subcommand help and validates unknown subcommands cleanly', async () => {
    const cacheDir = await makeTempDir();
    const dummyFetch: typeof fetch = async () => new Response('', { status: 500 });

    for (const args of [
      ['freebmd', '--help'],
      ['freebmd', 'search', '--help'],
      ['freebmd'],
      ['nro', '--help'],
      ['nro', 'search', '--help'],
      ['nro'],
      ['lincolnshire', '--help'],
      ['lincolnshire', 'search', '--help'],
      ['lincolnshire'],
      ['tna', '--help'],
      ['tna', 'search', '--help'],
      ['tna', 'get', '--help'],
      ['freereg', '--help'],
      ['freereg', 'search', '--help'],
      ['url', '--help'],
    ]) {
      const r = await invokeUk(args, cacheDir, dummyFetch);
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toContain('Usage:');
    }

    const badRoot = await invokeUk(['unknown-archive'], cacheDir, dummyFetch);
    expect(badRoot.exitCode).toBe(2);
    const badTna = await invokeUk(['tna', 'unknown'], cacheDir, dummyFetch);
    expect(badTna.exitCode).toBe(2);
    const badFreereg = await invokeUk(['freereg', 'unknown'], cacheDir, dummyFetch);
    expect(badFreereg.exitCode).toBe(2);
  });

  it('covers parser edge cases, transport JSON errors, and remaining CLI flags', async () => {
    const cacheDir = await makeTempDir();

    // FreeBMD helper edge cases: default type, numeric district, empty district, missing form tokens.
    expect(normalizeFreebmdType(undefined)).toBe('births');
    expect(resolveFreebmdDistrictIds('   ', [])).toEqual([]);
    expect(resolveFreebmdDistrictIds('70', [])).toEqual(['70']);
    expect(() => extractFreebmdFormMeta('<html><body><form></form></body></html>')).toThrow(
      RecordRuntimeError
    );

    // FreeBMD table edge cases: row before section heading, empty data row, Mother/Spouse header,
    // table with no rows falling back to searchData, invalid percent-encoding, and empty searchData row.
    const edgeFreebmdHtml = `
      <html><body>
        <table>
          <tr><th>Surname</th><th>Given</th><th>Mother</th><th>District</th><th>Volume</th><th>Page</th></tr>
          <tr><td>BeforeSection</td><td>Ignored</td><td></td><td>Norwich</td><td>1</td><td>2</td></tr>
          <tr><th colspan="6">Births Sep1912</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>
          <tr><td>Mercer</td><td>Clara</td><td>Vance</td><td>Norwich</td><td>4b</td><td>12</td></tr>
        </table>
      </body></html>`;
    const parsedEdgeFb = parseFreebmdResults(edgeFreebmdHtml);
    expect(parsedEdgeFb).toHaveLength(1);
    expect(parsedEdgeFb[0]).toMatchObject({
      quarter: 'Sep',
      year: 1912,
      surname: 'Mercer',
      given: 'Clara',
      extra: 'Vance',
      info_url: '',
    });

    const emptyTableFallbackHtml = `
      <html><head><script>
        var searchData = new Array (
          " ;9;9;bad",
          "41;IgnoredBeforeSection;A;;0;Norwich;1;2;ref",
          " ;0;1;1855",
          "short;row",
          "41; ; ; ;; ;1;2;",
          "41;Mercer%ZZ;Alden;;0;Norwich;4b;99;"
        );
      </script></head><body>
        <table><tr><th>Surname</th><th>District</th><th>Vol</th><th>Page</th></tr></table>
      </body></html>`;
    const parsedFallback = parseFreebmdResults(emptyTableFallbackHtml);
    expect(parsedFallback).toHaveLength(1);
    expect(parsedFallback[0]).toMatchObject({
      event_type: 'births',
      quarter: 'Mar',
      year: 1855,
      surname: 'Mercer%ZZ',
      given: 'Alden',
      info_url: '',
    });

    // NRO edge cases: `.search-result` without `<article>`, missing title/ref skipped, missing href.
    const nroEdge = parseNroBrowseResults(`
      <html><body>
        <div class="search-result"></div>
        <div class="search-result">
          <span class="reference-code">MC 99</span>
        </div>
        <div class="search-result">
          <h3><a href="http://[invalid">Bad Link Title</a></h3>
          <span class="reference-code">MC 100</span>
        </div>
      </body></html>`);
    expect(nroEdge.total).toBe(2);
    expect(nroEdge.records[0]).toMatchObject({ reference_code: 'MC 99', slug: '', record_url: '' });
    expect(nroEdge.records[1]).toMatchObject({
      reference_code: 'MC 100',
      title: 'Bad Link Title',
      record_url: '',
    });

    // Lincolnshire edge cases: default input names fallback, tbody tr without `.record`, short & empty rows.
    const lincMeta = extractLincolnshireFormMeta(
      '<html><body><form id="aspnetForm"><input type="hidden" name="__VIEWSTATE" value="tok" /></form></body></html>'
    );
    expect(lincMeta.submitButtonValue).toBe('Search');
    const lincEdge = parseLincolnshireResults(`
      <html><body>
        <table class="overview"><tbody>
          <tr class="overviewheading"><td>Ref</td><td>Alt</td><td>Title</td><td>Date</td></tr>
          <tr><td>too</td><td>short</td></tr>
          <tr><td></td><td></td><td></td><td>1800</td></tr>
          <tr><td>PAR/2</td><td></td><td>Boston Parish</td><td>1700</td></tr>
        </tbody></table>
      </body></html>`);
    expect(lincEdge.total).toBe(1);
    expect(lincEdge.records[0]).toMatchObject({ reference: 'PAR/2', title: 'Boston Parish', record_url: '' });

    // Transport error paths: non-JSON, non-object JSON, network error.
    const nonJsonFetch: typeof fetch = async () => new Response('not json', { status: 200 });
    const rNonJson = await invokeUk(['tna', 'search', 'Mercer'], cacheDir, nonJsonFetch);
    expect(rNonJson.exitCode).toBe(1);
    expect(rNonJson.stderr).toContain('non-JSON');

    const arrayJsonFetch: typeof fetch = async () => new Response('[]', { status: 200 });
    const rArrayJson = await invokeUk(['tna', 'search', 'Mercer'], cacheDir, arrayJsonFetch);
    expect(rArrayJson.exitCode).toBe(1);
    expect(rArrayJson.stderr).toContain('unexpected JSON shape');

    // Additional CLI branches: TNA held-by/page/missing query, FreeREG extra params & invalid record-type,
    // NRO/Lincolnshire non-JSON fresh render, URL --notts, FreeBMD fresh non-JSON render with extra field.
    const missingTnaQuery = await invokeUk(['tna', 'search', '   '], cacheDir, nonJsonFetch);
    expect(missingTnaQuery.exitCode).toBe(2);

    const missingLincQuery = await invokeUk(['lincolnshire', '   '], cacheDir, nonJsonFetch);
    expect(missingLincQuery.exitCode).toBe(2);

    const badFreeregType = await invokeUk(
      ['freereg', 'search', '--surname', 'Mercer', '--record-type', 'invalid'],
      cacheDir,
      nonJsonFetch
    );
    expect(badFreeregType.exitCode).toBe(2);

    const nottsUrl = await invokeUk(['url', '--notts', 'Grantham'], cacheDir, nonJsonFetch);
    expect(nottsUrl.exitCode).toBe(0);
    expect(nottsUrl.stdout).toContain('Grantham');

    const nottsUrlDefault = await invokeUk(['url', '--notts', ''], cacheDir, nonJsonFetch);
    expect(nottsUrlDefault.exitCode).toBe(0);
    expect(nottsUrlDefault.stdout).toContain('CalmView');

    const okTnaFetch: typeof fetch = async () =>
      new Response(JSON.stringify(DISCOVERY_SEARCH_PAYLOAD), { status: 200 });
    const tnaText = await invokeUk(
      [
        'tna',
        'search',
        'Mercer',
        '--held-by',
        'Norfolk',
        '--page',
        '2',
        '--start-date',
        '1600-01-01',
        '--end-date',
        '1650-12-31',
      ],
      cacheDir,
      okTnaFetch
    );
    expect(tnaText.exitCode).toBe(0);
    expect(tnaText.stdout).toContain('Places: Hingham, Norfolk');

    const okFreeregFetch: typeof fetch = async (_u, init) =>
      new Response((init?.method ?? 'GET') === 'GET' ? FREEREG_HOME_HTML : FREEREG_RESULTS_HTML, {
        status: 200,
      });
    const frText = await invokeUk(
      [
        'freereg',
        'search',
        '--surname',
        'Mercer',
        '--given',
        'Alden',
        '--from-year',
        '1600',
        '--to-year',
        '1650',
        '--record-type',
        'baptism',
      ],
      cacheDir,
      okFreeregFetch
    );
    expect(frText.exitCode).toBe(0);
    expect(frText.stdout).toContain('FreeREG hit(s)');

    const okFreebmdFetch: typeof fetch = async (_u, init) =>
      new Response((init?.method ?? 'GET') === 'GET' ? FREEBMD_FORM_HTML : FREEBMD_RESULTS_HTML, {
        status: 200,
      });
    const fbText = await invokeUk(
      ['freebmd', '--surname', 'Mercer', '--start-year', '1850'],
      cacheDir,
      okFreebmdFetch
    );
    expect(fbText.exitCode).toBe(0);
    expect(fbText.stdout).toContain('[Vance]');

    const okNroFetch: typeof fetch = async () => new Response(NRO_BROWSE_HTML, { status: 200 });
    const nroText = await invokeUk(['nro', 'Wymondham'], cacheDir, okNroFetch);
    expect(nroText.exitCode).toBe(0);
    expect(nroText.stdout).toContain('Creator: Hingham Parish, Norfolk');

    const okLincFetch: typeof fetch = async (_u, init) =>
      new Response((init?.method ?? 'GET') === 'GET' ? LINCOLNSHIRE_HOME_HTML : LINCOLNSHIRE_OVERVIEW_HTML, {
        status: 200,
      });
    const lincText = await invokeUk(['lincolnshire', 'Boston'], cacheDir, okLincFetch);
    expect(lincText.exitCode).toBe(0);
    expect(lincText.stdout).toContain('ALT-40');

    // Sparse-record text rendering for TNA, FreeREG, FreeBMD, NRO, and Lincolnshire.
    const sparseTnaFetch: typeof fetch = async (input) => {
      if (String(input).includes('/details/')) {
        return new Response(JSON.stringify({ id: 'D555555' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ records: [{ id: 'D555555', reference: 'PROB 11/1/1', title: 'Minimal Will' }] }),
        { status: 200 }
      );
    };
    const sparseTnaSearch = await invokeUk(['tna', 'search', 'Sparse'], cacheDir, sparseTnaFetch);
    expect(sparseTnaSearch.exitCode).toBe(0);
    expect(sparseTnaSearch.stdout).not.toContain('Places:');
    const sparseTnaGet = await invokeUk(['tna', 'get', 'D555555'], cacheDir, sparseTnaFetch);
    expect(sparseTnaGet.exitCode).toBe(0);
    expect(sparseTnaGet.stdout).toContain('Legal status: n/a');

    const sparseFreebmdFetch: typeof fetch = async (_u, init) =>
      new Response(
        (init?.method ?? 'GET') === 'GET'
          ? FREEBMD_FORM_HTML
          : '<html><body><table><tr><th>Surname</th><th>First name(s)</th><th>District</th><th>Vol</th><th>Page</th></tr><tr><th colspan="5">Births Mar1851</th></tr><tr><td>Mercer</td><td>Alden</td><td>Norwich</td><td>13</td><td>10</td></tr></table></body></html>',
        { status: 200 }
      );
    const sparseFb = await invokeUk(['freebmd', '--surname', 'Mercer'], cacheDir, sparseFreebmdFetch);
    expect(sparseFb.exitCode).toBe(0);
    expect(sparseFb.stdout).not.toContain('information.pl');

    const sparseNroFetch: typeof fetch = async () =>
      new Response(
        '<html><body><article><p class="title"><a>Minimal Norfolk Entry</a></p></article></body></html>',
        { status: 200 }
      );
    const sparseNro = await invokeUk(['nro', 'Minimal'], cacheDir, sparseNroFetch);
    expect(sparseNro.exitCode).toBe(0);
    expect(sparseNro.stdout).toContain('Minimal Norfolk Entry');

    const sparseLincFetch: typeof fetch = async (_u, init) =>
      new Response(
        (init?.method ?? 'GET') === 'GET'
          ? LINCOLNSHIRE_HOME_HTML
          : '<html><body><table id="overviewlist"><tbody><tr class="record"><td></td><td></td><td>Minimal Lincoln Entry</td><td></td></tr></tbody></table></body></html>',
        { status: 200 }
      );
    const sparseLinc = await invokeUk(['lincolnshire', 'Minimal'], cacheDir, sparseLincFetch);
    expect(sparseLinc.exitCode).toBe(0);
    expect(sparseLinc.stdout).toContain('Minimal Lincoln Entry');
  });
});
