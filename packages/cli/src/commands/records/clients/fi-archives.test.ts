import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { afterEach, describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/index.js';
import {
  buildHegelSettings,
  corruptedPayloadGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import { createNetemContext } from '../testing/netem.js';
import { runFiArchivesCommand } from './fi-archives.js';
import { parseDigiHtmlResponse, parseDigiJsonResponse } from './fiArchives/digi.js';
import {
  DIGI_NEWSPAPERS_URL,
  DIGIHAKEMISTO_SEARCH_URL,
  EMIGRANT_MEMBERSHIP_URL,
  EMIGRANT_SEARCH_API_URL,
  encodeIso88591Form,
  HISKI_ENDPOINT,
} from './fiArchives/domain.js';
import { parseEmigrantSearchHtml, parseEmigrantSearchJson } from './fiArchives/emigrants.js';

const HISKI_PARISHES_BYTES = Buffer.from(
  `
<HTML><BODY><FORM><SELECT NAME=srk>
<OPTION VALUE="0001">Ahlainen
<OPTION VALUE="0012">Anjala
<OPTION VALUE="0565">Turku - Åbo
<OPTION VALUE="24">24 - Penal institutions
</SELECT></FORM></BODY></HTML>
`,
  'latin1'
);

const HISKI_SEARCH_BYTES = Buffer.from(
  `
<HTML><BODY>
<FONT SIZE="+2"><B>Anjala - christened</B></FONT><BR>
<TABLE BORDER=1 CELLSPACING=0>
<TR><TH>Born <TH>Christened <TH>Village <TH>Farm <TH>Father <TH>Mother <TH>Child<BR>
<TR><TD><a href="/hiski?en+0012+kastetut+446"><img src="/historia/sl2.gif"></a>18.1.1800 <TD>19.1.1800 <TD>Korhonen <TD>&nbsp; <TD> Anders  Korhonen <TD> Maria Isaksdr &nbsp; <TD>Anna<BR>
<TR><TD><TD COLSPAN=6>original - ALKUPKOMM: twin
</TABLE>
<P>A total of 1 events found.<P>
</BODY></HTML>
`,
  'latin1'
);

const HISKI_EVENT_BYTES = Buffer.from(
  `
<HTML><BODY>
<H2>Ahlainen</H2>
<H3>Christened</H3>
<P><A HREF="/hiski?en+t149288">Link to this event</A> [ 149288 ]</P>
<TABLE BORDER=4 BGCOLOR="#F5F5F5">
<TR><TD><SMALL>Born / Christened</SMALL> <TD COLSPAN=2>1.1.1750 <TD COLSPAN=3>1.1.1750</TD></TR>
<TR><TD><SMALL>Village / Farm</SMALL> <TD COLSPAN=2>Bocköö <TD COLSPAN=3>&nbsp;</TD></TR>
<TR><TD><SMALL>Father</SMALL> <TD>Tp: <TD>Anders <TD>Johanss: <TD>&nbsp; <TD>&nbsp;</TD></TR>
<TR><TD><SMALL>Mother</SMALL> <TD>&nbsp; <TD>Maria <TD>Eskilsd:r <TD>&nbsp; <TD>&nbsp;</TD></TR>
<TR><TD><SMALL>Child</SMALL> <TD COLSPAN=5>Johan
<TR><TD><SMALL>Links</SMALL> <TD COLSPAN=5><A HREF="http://www.sukuhistoria.fi/sshy/sivut/HisKi-digiarkisto.php?plid=0001&year=1750">SSHY - Digiarkisto</A>
</TABLE>
</BODY></HTML>
`,
  'latin1'
);

const DIGIHAKEMISTO_SEARCH_HTML = `
<html><body><table border>
<tr><th>Arkisto</th><th>Kommentti</th></tr>
<tr class="searchrow arkisto">
  <td class="searchtarget arkisto">
    <a class="aineisto" href="/aineisto/1299923671">
      <span class="searchtarget ">Turun suomalaisen seurakunnan arkisto</span>
    </a>
  <td>
    <span class="searchtarget searchtarget2">1680-1910 // Åbo finska församling</span>
<tr class="searchrow arkisto">
  <td class="searchtarget arkisto">
    <a class="aineisto" href="/aineisto/1299898549">
      <span class="searchtarget nodigi">Turun katolisen seurakunnan arkisto</span>
    </a>
  <td>
    <span class="searchtarget searchtarget2">1930-1934 // ei digitoitu</span>
</table></body></html>
`;

const DIGIHAKEMISTO_ARCHIVE_HTML = `
<html><head><title>Turun suomalaisen seurakunnan arkisto</title></head><body>
<a id="alkup" href="https://astia.narc.fi/uusiastia/kortti_aineisto.html?id=1299923671">Astia</a>
<span class="tieto">Digitized parish church books.</span>
<table border>
<tr class="searchrow">
  <td><a class="aineisto" href="/aineisto/1299937880"><span class="searchtarget ">I VÄESTÖREKISTERIARKISTO</span></a>
  <td><span class="searchtarget searchtarget2">Rippikirjat 1700-1850</span>
<tr class="searchrow">
  <td><a class="aineisto" href="/aineisto/1299937881"><span class="searchtarget nodigi">II HALLINTOARKISTO</span></a>
  <td><span class="searchtarget searchtarget2">ei digitoitu</span>
</table></body></html>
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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-fi-test-'));
  tempDirs.push(dir);
  return dir;
}

async function invokeFi(
  args: readonly string[],
  cacheDir: string,
  fetchImpl?: typeof fetch
): Promise<{ exitCode: number; stdout: string; stderr: string; cacheHit?: boolean | undefined }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env: { KINLOOM_FI_ARCHIVES_CACHE_DIR: cacheDir },
    fetchImpl: fetchImpl ?? (async () => new Response('', { status: 500 })),
    sleepFn: async () => {},
  });
  const outcome = await runFiArchivesCommand(args, ctx);
  return {
    exitCode: outcome.exitCode,
    stdout: stdout.join('\n'),
    stderr: stderr.join('\n'),
    cacheHit: outcome.cacheHit,
  };
}

describe('fi-archives native client', () => {
  it('caches parishes and HisKi search with boolean cache_hit and ISO-8859-1 decoding', async () => {
    const cacheDir = await makeTempDir();
    const calls: (readonly [string, string])[] = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const method = init?.method ?? 'GET';
      const url = String(input);
      calls.push([method, url]);
      if (method === 'GET' && url.includes('en+A00')) {
        return new Response(new Uint8Array(HISKI_PARISHES_BYTES), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (method === 'POST' && url === HISKI_ENDPOINT) {
        return new Response(new Uint8Array(HISKI_SEARCH_BYTES), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    const r1 = await invokeFi(['parishes', '--query', 'Turku', '--json'], cacheDir, fetchImpl);
    const r2 = await invokeFi(['parishes', '--query', 'Anjala', '--json'], cacheDir, fetchImpl);
    const s1 = await invokeFi(
      [
        'hiski',
        '--parish',
        'Anjala',
        '--book',
        'births',
        '--surname',
        'Korhonen',
        '--from-year',
        '1800',
        '--json',
      ],
      cacheDir,
      fetchImpl
    );
    const s2 = await invokeFi(
      [
        'hiski',
        '--parish',
        '0012',
        '--book',
        'christened',
        '--surname',
        'Korhonen',
        '--from-year',
        '1800',
        '--json',
      ],
      cacheDir,
      fetchImpl
    );

    expect([r1.exitCode, r2.exitCode, s1.exitCode, s2.exitCode]).toEqual([0, 0, 0, 0]);
    // 1 GET for parishes (reused for query=Anjala AND parish resolution) + 1 POST for hiski search
    expect(calls).toHaveLength(2);

    const p1 = JSON.parse(r1.stdout) as {
      cache_hit: boolean;
      total: number;
      parishes: { code: string; name: string }[];
    };
    const p2 = JSON.parse(r2.stdout) as { cache_hit: boolean };
    expect(p1.cache_hit).toBe(false);
    expect(p2.cache_hit).toBe(true);
    expect(p1.total).toBe(3);
    expect(p1.parishes[0]!.code).toBe('0565');
    expect(p1.parishes[0]!.name).toBe('Turku - Åbo');

    const h1 = JSON.parse(s1.stdout) as {
      cache_hit: boolean;
      returned: number;
      records: { child: string; father: string; comment: string }[];
    };
    const h2 = JSON.parse(s2.stdout) as { cache_hit: boolean };
    expect(h1.cache_hit).toBe(false);
    expect(h2.cache_hit).toBe(true);
    expect(h1.returned).toBe(1);
    expect(h1.records[0]!.child).toBe('Anna');
    expect(h1.records[0]!.father).toBe('Anders Korhonen');
    expect(h1.records[0]!.comment).toBe('original - ALKUPKOMM: twin');
  });

  it('parses HisKi event detail fields, ISO-8859-1 names, permalink, and SSHY link', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;

    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(new Uint8Array(HISKI_EVENT_BYTES), {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    };

    const r1 = await invokeFi(['event', '0001/kastetut/418', '--json'], cacheDir, fetchImpl);
    const r2 = await invokeFi(
      ['event', 'https://hiski.genealogia.fi/hiski?en+0001+kastetut+418', '--json'],
      cacheDir,
      fetchImpl
    );

    expect([r1.exitCode, r2.exitCode]).toEqual([0, 0]);
    expect(calls).toBe(1);
    const d1 = JSON.parse(r1.stdout) as {
      cache_hit: boolean;
      parish: string;
      permalink_id: string;
      fields: Record<string, string>;
      sshy_url: string;
    };
    const d2 = JSON.parse(r2.stdout) as { cache_hit: boolean };
    expect(d1.cache_hit).toBe(false);
    expect(d2.cache_hit).toBe(true);
    expect(d1.parish).toBe('Ahlainen');
    expect(d1.permalink_id).toBe('t149288');
    expect(d1.fields['Child']).toBe('Johan');
    expect(d1.fields['Village / Farm']).toBe('Bocköö');
    expect(d1.sshy_url).toContain('sukuhistoria.fi');
  });

  it('caches Digihakemisto archives search and archive inspect with --digitized filtering', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;

    const fetchImpl: typeof fetch = async (input) => {
      calls += 1;
      const url = String(input);
      if (url === DIGIHAKEMISTO_SEARCH_URL) {
        return new Response(DIGIHAKEMISTO_SEARCH_HTML, { status: 200 });
      }
      if (url.endsWith('/aineisto/1299923671')) {
        return new Response(DIGIHAKEMISTO_ARCHIVE_HTML, { status: 200 });
      }
      return new Response('missing', { status: 404 });
    };

    const r1 = await invokeFi(['archives', 'Turun seurakun*', '--json'], cacheDir, fetchImpl);
    const r2 = await invokeFi(['archives', 'Turun seurakun*', '--digitized', '--json'], cacheDir, fetchImpl);
    const r3 = await invokeFi(['archive', '1299923671', '--digitized', '--json'], cacheDir, fetchImpl);
    const r4 = await invokeFi(
      ['archive', 'https://digihakemisto.net/aineisto/1299923671', '--json'],
      cacheDir,
      fetchImpl
    );

    expect([r1.exitCode, r2.exitCode, r3.exitCode, r4.exitCode]).toEqual([0, 0, 0, 0]);
    expect(calls).toBe(2);

    const a1 = JSON.parse(r1.stdout) as { cache_hit: boolean; returned: number };
    const a2 = JSON.parse(r2.stdout) as {
      cache_hit: boolean;
      returned: number;
      archives: { id: string }[];
    };
    expect(a1.cache_hit).toBe(false);
    expect(a2.cache_hit).toBe(true);
    expect(a1.returned).toBe(2);
    expect(a2.returned).toBe(1);
    expect(a2.archives[0]!.id).toBe('1299923671');

    const i1 = JSON.parse(r3.stdout) as {
      cache_hit: boolean;
      returned_children: number;
      children: { id: string }[];
    };
    const i2 = JSON.parse(r4.stdout) as { cache_hit: boolean; returned_children: number };
    expect(i1.cache_hit).toBe(false);
    expect(i2.cache_hit).toBe(true);
    expect(i1.returned_children).toBe(1);
    expect(i2.returned_children).toBe(2);
    expect(i1.children[0]!.id).toBe('1299937880');
  });

  it('retries transient 429 and refuses anti-bot challenges without caching', async () => {
    const cacheDir = await makeTempDir();
    let calls = 0;
    let mode: 'retry' | 'challenge' = 'retry';

    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (mode === 'retry') {
        if (calls === 1) {
          return new Response('slow down', { status: 429, headers: { 'Retry-After': '0' } });
        }
        return new Response(new Uint8Array(HISKI_EVENT_BYTES), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('<html><body>Processing JavaScript challenge..</body></html>', {
        status: 200,
      });
    };

    const r1 = await invokeFi(['event', '0001/kastetut/418', '--json'], cacheDir, fetchImpl);
    mode = 'challenge';
    const r2 = await invokeFi(['event', '0001/kastetut/418', '--refresh', '--json'], cacheDir, fetchImpl);

    expect(r1.exitCode).toBe(0);
    expect(calls).toBe(3);
    expect((JSON.parse(r1.stdout) as { parish: string }).parish).toBe('Ahlainen');
    expect(r2.exitCode).toBe(1);
    expect(r2.stderr.toLowerCase()).toContain('challenge');
  });

  it('enforces host allowlist, rejects path traversal, encodes ISO-8859-1 forms, and builds offline URLs', async () => {
    const cacheDir = await makeTempDir();

    const badEvent = await invokeFi(['event', '../etc/passwd'], cacheDir);
    expect(badEvent.exitCode).toBe(2);

    const badArch = await invokeFi(['archive', '../../secret'], cacheDir);
    expect(badArch.exitCode).toBe(2);

    const badHostEvent = await invokeFi(
      ['event', 'https://evil.example/hiski?en+0001+kastetut+418'],
      cacheDir
    );
    expect(badHostEvent.exitCode).toBe(2);
    expect(badHostEvent.stderr).toContain('Refusing host');

    const redirectFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'digihakemisto.net') {
        return new Response(null, { status: 302, headers: { Location: 'https://evil.example/x' } });
      }
      return new Response('evil', { status: 200 });
    };
    const blocked = await invokeFi(['archive', '1299923671'], cacheDir, redirectFetch);
    expect(blocked.exitCode).toBe(2);
    expect(blocked.stderr).toContain('Refusing host');

    // Verify ISO-8859-1 form encoding for Finnish/Swedish diacritics.
    expect(encodeIso88591Form({ isukunimi: 'Mäkinen', ikyla: 'Åbo' })).toBe(
      'isukunimi=M%E4kinen&ikyla=%C5bo'
    );

    const u = await invokeFi(
      ['url', '--finna', 'Turku kirkonkirjat', '--digi', 'Turku 1850', '--hiski', '--sshy'],
      cacheDir
    );
    expect(u.exitCode).toBe(0);
    expect(u.stdout).toContain('https://www.finna.fi/Search/Results?');
    expect(u.stdout).toContain('https://digi.kansalliskirjasto.fi/search?');
    expect(u.stdout).toContain('https://hiski.genealogia.fi/hiski?en');
    expect(u.stdout).toContain('https://www.sukuhistoria.fi/sshy/index_eng.htm');

    const help = await invokeFi(['--help'], cacheDir);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('kinloom fi-archives');
    expect(help.stdout).toContain('emigrants');
    expect(help.stdout).toContain('digi');

    const uEmigrants = await invokeFi(['url', '--emigrants'], cacheDir);
    expect(uEmigrants.exitCode).toBe(0);
    expect(uEmigrants.stdout).toBe('https://siirtolaisrekisteri.siirtolaisuusinstituutti.fi/');
  });

  it('queries Emigrant Register with Nordic diacritics, filters registries, caches, and notes paid membership', async () => {
    const cacheDir = await makeTempDir();
    const seenUrls: string[] = [];

    const samplePayload = {
      passenger_list: [
        {
          id: 16899295,
          last_name: 'Mäkinen',
          first_names: 'Aino Åsa',
          date_of_departure: '15.05.1904',
          destination: 'New York',
          destination_country: 'USA',
        },
        'not-an-object',
        {},
      ],
      passport_list: [
        {
          id: 22987846,
          last_name: 'Mäkinen',
          first_names: 'Matti Östen',
          issued_date: '02.04.1904',
          date_of_birth: '1882',
          home_region: 'Åbo',
          destination_country: 'USA',
        },
      ],
      australian_finns: [],
      ignored_meta: 'not-an-array',
    };

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.startsWith(EMIGRANT_SEARCH_API_URL)) {
        return new Response(JSON.stringify(samplePayload), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    const help = await invokeFi(['emigrants', '--help'], cacheDir, fetchImpl);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('kinloom fi-archives emigrants [options]');
    expect(help.stdout).toContain(EMIGRANT_MEMBERSHIP_URL);

    const r1 = await invokeFi(
      [
        'emigrants',
        '--surname',
        'Mäkinen',
        '--given',
        'Aino',
        '--destination-country',
        'USA',
        '--home-region',
        'Åbo',
        '--birth-date',
        '1882',
        '--destination',
        'New York',
        '--departure-date',
        '15.05.1904',
        '--query',
        'Turku',
        '--json',
      ],
      cacheDir,
      fetchImpl
    );
    expect(r1.exitCode, r1.stderr).toBe(0);
    expect(seenUrls).toHaveLength(1);
    const parsedUrl = new URL(seenUrls[0]!);
    expect(parsedUrl.searchParams.get('last_name')).toBe('Mäkinen');
    expect(parsedUrl.searchParams.get('first_names')).toBe('Aino');
    expect(parsedUrl.searchParams.get('home_region')).toBe('Åbo');
    expect(parsedUrl.searchParams.get('quick_search')).toBe('Turku');

    const j1 = JSON.parse(r1.stdout) as {
      total: number;
      returned: number;
      paid_membership_required_for_full_view: boolean;
      access_note: string;
      membership_url: string;
      cache_hit: boolean;
      records: { id: string; registry: string; last_name: string; first_names: string; detail_url: string }[];
    };
    expect(j1.cache_hit).toBe(false);
    expect(j1.total).toBe(2);
    expect(j1.returned).toBe(2);
    expect(j1.paid_membership_required_for_full_view).toBe(true);
    expect(j1.access_note).toContain('paid Migration Institute of Finland membership');
    expect(j1.membership_url).toBe(EMIGRANT_MEMBERSHIP_URL);
    expect(j1.records[0]!.last_name).toBe('Mäkinen');
    expect(j1.records[0]!.first_names).toBe('Aino Åsa');
    expect(j1.records[0]!.detail_url).toBe(
      'https://siirtolaisrekisteri.siirtolaisuusinstituutti.fi/passenger_list/16899295'
    );

    // Same query params hit cache and apply --registry passports filter and text output.
    const r2 = await invokeFi(
      [
        'emigrants',
        '--surname',
        'Mäkinen',
        '--given',
        'Aino',
        '--destination-country',
        'USA',
        '--home-region',
        'Åbo',
        '--birth-date',
        '1882',
        '--destination',
        'New York',
        '--departure-date',
        '15.05.1904',
        '--query',
        'Turku',
        '--registry',
        'passports',
      ],
      cacheDir,
      fetchImpl
    );
    expect(r2.exitCode).toBe(0);
    expect(seenUrls).toHaveLength(1);
    expect(r2.cacheHit).toBe(true);
    expect(r2.stdout).toContain('[cache]');
    expect(r2.stdout).toContain('Passport lists');
    expect(r2.stdout).toContain('Matti Östen Mäkinen');
    expect(r2.stdout).toContain('paid Migration Institute of Finland membership');
    expect(r2.stdout).toContain(EMIGRANT_MEMBERSHIP_URL);

    // HTML fallback parsing and validation errors.
    const htmlParsed = parseEmigrantSearchHtml(
      '<html><body><h1>Siirtolaisrekisteri</h1><table><tr><td>Virtanen</td><td>Matti</td><td><a href="/passport_list/9001">Details</a></td></tr></table><a href="/passenger_list/9002">Björn Åkerman</a><a href="/passenger_list/9002">Duplicate</a><a href="/kaski_finns/9003">Virtanen</a><a href="/other/1">Skip</a></body></html>'
    );
    expect(htmlParsed.total).toBe(3);
    expect(htmlParsed.records[0]!.last_name).toBe('Virtanen');
    expect(htmlParsed.records[0]!.first_names).toBe('Matti');
    expect(htmlParsed.records[1]!.first_names).toBe('Björn');
    expect(htmlParsed.records[1]!.last_name).toBe('Åkerman');
    expect(htmlParsed.records[2]!.last_name).toBe('Virtanen');
    expect(() => parseEmigrantSearchHtml('<html><body>Unrelated page</body></html>')).toThrow(/unrecognized/);
    expect(() => parseEmigrantSearchJson([])).toThrow(/non-object/);
    expect(() => parseEmigrantSearchJson({ random: 123 })).toThrow(/recognized emigrant registry/);

    // End-to-end HTML response, empty response, invalid JSON, and text output with passenger fields.
    const htmlCmd = await invokeFi(
      ['emigrants', '--surname', 'Virtanen', '--refresh'],
      cacheDir,
      async () => {
        return new Response(
          '<html><body><h1>Siirtolaisrekisteri</h1><a href="/passenger_list/88">Matti Virtanen</a></body></html>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        );
      }
    );
    expect(htmlCmd.exitCode).toBe(0);
    expect(htmlCmd.stdout).toContain('Matti Virtanen (id=88)');

    const passengerText = await invokeFi(
      ['emigrants', '--surname', 'Mäkinen', '--registry', 'passengers', '--refresh'],
      cacheDir,
      fetchImpl
    );
    expect(passengerText.exitCode).toBe(0);
    expect(passengerText.stdout).toContain('departed 15.05.1904');
    expect(passengerText.stdout).toContain('dest New York');

    const emptyResp = await invokeFi(['emigrants', '--surname', 'Empty', '--refresh'], cacheDir, async () => {
      return new Response('   ', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    expect(emptyResp.exitCode).toBe(1);
    expect(emptyResp.stderr).toContain('empty response body');

    const badJsonResp = await invokeFi(['emigrants', '--surname', 'Bad', '--refresh'], cacheDir, async () => {
      return new Response('{broken', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    expect(badJsonResp.exitCode).toBe(1);
    expect(badJsonResp.stderr).toContain('invalid JSON');

    // CLI validation errors
    expect((await invokeFi(['emigrants'], cacheDir, fetchImpl)).exitCode).toBe(2);
    expect((await invokeFi(['emigrants', '--surname', 'Virtanen', '--limit', '0'], cacheDir)).exitCode).toBe(
      2
    );
    expect(
      (await invokeFi(['emigrants', '--surname', 'Virtanen', '--registry', 'unknown'], cacheDir)).exitCode
    ).toBe(2);

    // Anti-bot challenges (Cloudflare 403, WAF 202, CAPTCHA) rejected without retry
    let cfCalls = 0;
    const cfRes = await invokeFi(['emigrants', '--surname', 'Virtanen', '--refresh'], cacheDir, async () => {
      cfCalls += 1;
      return new Response('<html><title>Just a moment...</title></html>', {
        status: 403,
        headers: { 'cf-mitigated': 'challenge', 'content-type': 'text/html' },
      });
    });
    expect(cfRes.exitCode).toBe(1);
    expect(cfCalls).toBe(1);
    expect(cfRes.stderr).toContain('Cloudflare challenge');

    const wafRes = await invokeFi(['emigrants', '--surname', 'Virtanen', '--refresh'], cacheDir, async () => {
      return new Response('', { status: 202, headers: { 'x-amzn-waf-action': 'challenge' } });
    });
    expect(wafRes.exitCode).toBe(1);
    expect(wafRes.stderr).toContain('WAF anti-bot challenge');

    const captchaRes = await invokeFi(
      ['emigrants', '--surname', 'Virtanen', '--refresh'],
      cacheDir,
      async () => {
        return new Response('<html><body><div class="g-recaptcha"></div></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
    );
    expect(captchaRes.exitCode).toBe(1);
    expect(captchaRes.stderr).toContain('CAPTCHA anti-bot challenge');
  });

  it('hardens digi.kansalliskirjasto.fi with bounded timeout/retry via ctx.sleepFn and structured errors', async () => {
    const cacheDir = await makeTempDir();

    const help = await invokeFi(['digi', '--help'], cacheDir);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('kinloom fi-archives digi [QUERY] [options]');

    // 1. Attempt 1 times out, attempt 2 succeeds with Nordic diacritics JSON payload.
    const recoveryNetem = createNetemContext({
      faults: [{ kind: 'timeout' }],
      startTimeMs: Date.now(),
      env: { KINLOOM_FI_ARCHIVES_CACHE_DIR: cacheDir },
      baseFetch: async (input) => {
        const u = new URL(String(input));
        expect(u.origin + u.pathname).toBe(DIGI_NEWSPAPERS_URL);
        expect(u.searchParams.get('query')).toBe('Åbo Tidning');
        expect(u.searchParams.get('startDate')).toBe('1880-01-01');
        expect(u.searchParams.get('endDate')).toBe('1895-12-31');
        expect(u.searchParams.get('formats')).toBe('NEWSPAPER');
        expect(u.searchParams.get('orderBy')).toBe('DATE_ASC');
        return new Response(
          JSON.stringify({
            totalResults: 2,
            rows: [
              'skip',
              {},
              {
                id: '512345',
                title: 'Åbo Underrättelser',
                date: '1884-06-12',
                type: 'NEWSPAPER',
                snippet: '<em>Matti Virtanen</em> anlände från Österbotten',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    const okOutcome = await runFiArchivesCommand(
      [
        'digi',
        'Åbo Tidning',
        '--from-year',
        '1880',
        '--to-year',
        '1895',
        '--format',
        'newspaper',
        '--sort',
        'date-asc',
        '--timeout-ms',
        '4000',
        '--json',
      ],
      recoveryNetem.ctx
    );
    expect(okOutcome.exitCode, recoveryNetem.stderr.join('\n')).toBe(0);
    expect(recoveryNetem.calls).toHaveLength(2);
    expect(recoveryNetem.totalSimulatedDelayMs).toBe(500);
    const digiJson = JSON.parse(recoveryNetem.stdout.join('\n')) as {
      total: number;
      returned: number;
      cache_hit: boolean;
      results: { id: string; title: string; snippet: string; url: string }[];
    };
    expect(digiJson.cache_hit).toBe(false);
    expect(digiJson.total).toBe(2);
    expect(digiJson.returned).toBe(1);
    expect(digiJson.results[0]!.title).toBe('Åbo Underrättelser');
    expect(digiJson.results[0]!.snippet).toBe('Matti Virtanen anlände från Österbotten');
    expect(digiJson.results[0]!.url).toBe('https://digi.kansalliskirjasto.fi/sanomalehti/binding/512345');

    // Cache hit renders text output cleanly without network calls.
    const cachedRes = await invokeFi(
      [
        'digi',
        'Åbo Tidning',
        '--from-year',
        '1880',
        '--to-year',
        '1895',
        '--format',
        'newspaper',
        '--sort',
        'date-asc',
      ],
      cacheDir
    );
    expect(cachedRes.exitCode).toBe(0);
    expect(cachedRes.cacheHit).toBe(true);
    expect(cachedRes.stdout).toContain('[cache]');
    expect(cachedRes.stdout).toContain('Åbo Underrättelser');

    // 2. Perpetual timeout stops after bounded 2 attempts with structured [timeout] report and browser URL.
    const timeoutNetem = createNetemContext({
      faults: [{ kind: 'timeout' }],
      onExhausted: 'repeat_last',
      env: { KINLOOM_FI_ARCHIVES_CACHE_DIR: cacheDir },
    });
    const tOut = await runFiArchivesCommand(
      ['digi', '--query', 'Mäkinen', '--timeout-ms', '2500'],
      timeoutNetem.ctx
    );
    expect(tOut.exitCode).toBe(1);
    expect(timeoutNetem.calls).toHaveLength(2);
    expect(timeoutNetem.totalSimulatedDelayMs).toBe(500);
    const tErr = timeoutNetem.stderr.join('\n');
    expect(tErr).toContain('Digi (digi.kansalliskirjasto.fi) error [timeout]');
    expect(tErr).toContain('after 2 attempt(s) (timeout 2500ms)');
    expect(tErr).toContain('https://digi.kansalliskirjasto.fi/search?query=M%C3%A4kinen');

    // 3. Perpetual TCP reset reports structured [unreachable] after bounded 2 attempts.
    const resetNetem = createNetemContext({
      faults: [{ kind: 'tcp_reset', code: 'ECONNREFUSED' }],
      onExhausted: 'repeat_last',
      env: { KINLOOM_FI_ARCHIVES_CACHE_DIR: cacheDir },
    });
    const rOut = await runFiArchivesCommand(['digi', 'Virtanen'], resetNetem.ctx);
    expect(rOut.exitCode).toBe(1);
    expect(resetNetem.calls).toHaveLength(2);
    expect(resetNetem.stderr.join('\n')).toContain('error [unreachable]');

    // 4. HTTP 503 retries once with Retry-After cap, then reports structured [http_error].
    const statusNetem = createNetemContext({
      faults: [{ kind: 'http_status', status: 503, retryAfter: '999' }],
      onExhausted: 'repeat_last',
      env: { KINLOOM_FI_ARCHIVES_CACHE_DIR: cacheDir },
    });
    const sOut = await runFiArchivesCommand(['digi', 'Virtanen'], statusNetem.ctx);
    expect(sOut.exitCode).toBe(1);
    expect(statusNetem.calls).toHaveLength(2);
    expect(statusNetem.totalSimulatedDelayMs).toBeLessThanOrEqual(5_000);
    expect(statusNetem.stderr.join('\n')).toContain('error [http_error] [HTTP 503]');

    // 5. Cloudflare 403 challenge fails immediately in 1 call with [anti_bot_challenge].
    const cfNetem = createNetemContext({
      faults: [{ kind: 'cloudflare_challenge', status: 403 }],
      onExhausted: 'repeat_last',
      env: { KINLOOM_FI_ARCHIVES_CACHE_DIR: cacheDir },
    });
    const cfOut = await runFiArchivesCommand(['digi', 'Virtanen'], cfNetem.ctx);
    expect(cfOut.exitCode).toBe(1);
    expect(cfNetem.calls).toHaveLength(1);
    expect(cfNetem.stderr.join('\n')).toContain('error [anti_bot_challenge] [HTTP 403]');

    // 6. HTML parser, JSON hits/results shapes, JS challenge, empty body, HTTP 404, redirect SSRF, and validation errors.
    const htmlRes = parseDigiHtmlResponse(
      '<html><body><div class="digi-result"><a href="/sanomalehti/binding/777">Uusi Suometar</a><span class="date">1891-03-04</span><p class="snippet">Kalle Järvinen</p></div><div class="digi-result"><a href="/aikakausi/binding/778">Kyläkirjasto</a><a href="/aikakausi/binding/778">Dup</a></div></body></html>',
      'Järvinen',
      'https://digi.kansalliskirjasto.fi/search?query=J%C3%A4rvinen'
    );
    expect(htmlRes.total).toBe(2);
    expect(htmlRes.results[0]!.format).toBe('NEWSPAPER');
    expect(htmlRes.results[1]!.format).toBe('JOURNAL');
    expect(
      parseDigiJsonResponse(
        { hits: [{ bindingId: 123, name: 'Suometar', url: '/sanomalehti/binding/123' }] },
        'q',
        DIGI_NEWSPAPERS_URL
      ).results[0]!.id
    ).toBe('123');
    expect(
      parseDigiJsonResponse({ results: [{ id: '456' }] }, 'q', DIGI_NEWSPAPERS_URL).results[0]!.title
    ).toBe('Binding 456');
    expect(() => parseDigiJsonResponse([], 'q', DIGI_NEWSPAPERS_URL)).toThrow(/non-object/);
    expect(() => parseDigiJsonResponse({}, 'q', DIGI_NEWSPAPERS_URL)).toThrow(/rows, hits, or results/);
    expect(() => parseDigiHtmlResponse('<html><body>Other</body></html>', 'q', DIGI_NEWSPAPERS_URL)).toThrow(
      /unrecognized/
    );

    const htmlEndToEnd = await invokeFi(
      ['digi', 'Järvinen', '--format', 'all', '--refresh'],
      cacheDir,
      async () =>
        new Response(
          '<html><body><div class="digi-result"><a href="/sanomalehti/binding/777">Uusi Suometar</a></div></body></html>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        )
    );
    expect(htmlEndToEnd.exitCode).toBe(0);
    expect(htmlEndToEnd.stdout).toContain('Uusi Suometar');

    const jsChallenge = await invokeFi(['digi', 'Järvinen', '--refresh'], cacheDir, async () => {
      return new Response('<html><body>Processing JavaScript challenge</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    });
    expect(jsChallenge.exitCode).toBe(1);
    expect(jsChallenge.stderr).toContain('error [anti_bot_challenge]');

    const emptyDigi = await invokeFi(['digi', 'Järvinen', '--refresh'], cacheDir, async () => {
      return new Response('', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    expect(emptyDigi.exitCode).toBe(1);
    expect(emptyDigi.stderr).toContain('error [invalid_response]');

    const notFoundDigi = await invokeFi(['digi', 'Järvinen', '--refresh'], cacheDir, async () => {
      return new Response('missing', { status: 404 });
    });
    expect(notFoundDigi.exitCode).toBe(1);
    expect(notFoundDigi.stderr).toContain('error [http_error] [HTTP 404]');

    const badRedirect = createNetemContext({
      faults: [{ kind: 'redirect', status: 302, location: 'https://evil.example/x' }],
      env: { KINLOOM_FI_ARCHIVES_CACHE_DIR: cacheDir },
    });
    const redirOut = await runFiArchivesCommand(['digi', 'Virtanen'], badRedirect.ctx);
    expect(redirOut.exitCode).toBe(2);
    expect(badRedirect.stderr.join('\n')).toContain('Refusing host');

    expect((await invokeFi(['digi'], cacheDir)).exitCode).toBe(2);
    expect((await invokeFi(['digi', 'q', '--limit', '0'], cacheDir)).exitCode).toBe(2);
    expect((await invokeFi(['digi', 'q', '--timeout-ms', '100'], cacheDir)).exitCode).toBe(2);
    expect((await invokeFi(['digi', 'q', '--format', 'bogus'], cacheDir)).exitCode).toBe(2);
    expect((await invokeFi(['digi', 'q', '--sort', 'bogus'], cacheDir)).exitCode).toBe(2);
  });

  it('satisfies Hegel + NetEm totality, bounded retries, secret hygiene, and anti-bot properties for emigrants and digi', async () => {
    const emigrantReport = await runClientHegelNetemSuite({
      name: 'fi-archives:emigrants',
      handler: runFiArchivesCommand,
      buildArgs: (query) => ['emigrants', '--surname', query, '--refresh', '--json'],
      probeArgs: ['emigrants', '--surname', 'Matti Virtanen', '--refresh', '--json'],
      baseFetch: async () =>
        new Response(
          JSON.stringify({
            passenger_list: [{ id: 1001, last_name: 'Virtanen', first_names: 'Matti' }],
            passport_list: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(emigrantReport.totalityCases).toBe(12);

    const digiReport = await runClientHegelNetemSuite({
      name: 'fi-archives:digi',
      handler: runFiArchivesCommand,
      buildArgs: (query, years) => [
        'digi',
        '--query',
        query,
        '--from-year',
        String(years.from),
        '--to-year',
        String(years.to),
        '--refresh',
        '--json',
      ],
      probeArgs: ['digi', '--query', 'Alden Mercer', '--refresh', '--json'],
      baseFetch: async () =>
        new Response(
          JSON.stringify({
            totalResults: 1,
            rows: [{ id: '900', title: 'Åbo Tidning', date: '1890-01-01', snippet: 'Alden Mercer' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
      testCases: 12,
      maxRetryCalls: 4,
      maxSimulatedDelayMs: 20_000,
      maxAntiBotCalls: 1,
    });
    expect(digiReport.totalityCases).toBe(12);

    // Explicit Nordic diacritics + malformed payloads property check
    const nordicNames = gs.text({
      minSize: 1,
      maxSize: 20,
      alphabet: 'ÅÄÖåäöABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz -',
    });
    const tmpCache = await makeTempDir();
    await hegel.testAsync(
      async (tc) => {
        const rawName = tc.draw(nordicNames, 'nordicName').trim() || 'Åkerman';
        const corrupt = tc.draw(corruptedPayloadGen(), 'corruptPayload');

        const okEnv = createNetemContext({
          env: { KINLOOM_FI_ARCHIVES_CACHE_DIR: tmpCache },
          baseFetch: async (input) => {
            const url = new URL(String(input));
            expect(url.searchParams.get('last_name')).toBe(rawName);
            return new Response(
              JSON.stringify({
                passport_list: [{ id: 42, last_name: rawName, first_names: 'Aino' }],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          },
        });
        const okOut = await runFiArchivesCommand(
          ['emigrants', '--surname', rawName, '--refresh', '--json'],
          okEnv.ctx
        );
        expect(okOut.exitCode).toBe(0);
        const payload = JSON.parse(okEnv.stdout.join('\n')) as { records: { last_name: string }[] };
        expect(payload.records[0]!.last_name).toBe(rawName.replace(/\s+/g, ' ').trim());

        const badEnv = createNetemContext({
          env: { KINLOOM_FI_ARCHIVES_CACHE_DIR: tmpCache },
          baseFetch: async () =>
            new Response(corrupt.body, {
              status: 200,
              headers: { 'content-type': corrupt.contentType },
            }),
        });
        const badOut = await runFiArchivesCommand(
          ['digi', '--query', rawName, '--refresh', '--json'],
          badEnv.ctx
        );
        expect(badOut.exitCode).toBe(1);
        expect(badEnv.stderr.join('\n')).toContain('Digi (digi.kansalliskirjasto.fi) error');
      },
      buildHegelSettings({ testCases: 12 })
    );
  });
});
