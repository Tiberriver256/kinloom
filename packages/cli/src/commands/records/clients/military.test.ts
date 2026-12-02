import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildDanfsLetterUrl,
  buildVaGravesFormBody,
  parseDanfsIaPayload,
  parseVaGravesHtml,
  runMilitaryCommand,
} from './military.js';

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

const SAMPLE_VA_HTML = `<!doctype html>
<html><body>
  <p id="results-content">Displaying 1 to 2 of 14 decedent's name found.</p>
  <table id="searchResults">
    <tbody>
      <tr>
        <th class="item-number" rowspan="8">1</th>
        <th class="row-header">Name:</th>
        <td class="results-info">ALDER, ARTHUR J</td>
      </tr>
      <tr><th class="row-header">Rank &amp; Branch:</th><td class="results-info">CPL US ARMY</td></tr>
      <tr><th class="row-header">War Period:</th><td class="results-info">WORLD WAR II</td></tr>
      <tr><th class="row-header">Date of Birth:</th><td class="results-info">03/14/1920</td></tr>
      <tr><th class="row-header">Date of Death:</th><td class="results-info">11/02/1995</td></tr>
      <tr>
        <th class="row-header">Buried At:</th>
        <td class="results-info">SECTION 12 SITE 404 <a href="/ngl/NGLMap?ID=9001">Map</a></td>
      </tr>
      <tr><th class="row-header">Cemetery:</th><td class="results-info">FORT CUSTER NATIONAL CEMETERY</td></tr>
      <tr><th class="row-header">Cemetery Address:</th><td class="results-info">15501 DICKMAN RD AUGUSTA, MI 49012</td></tr>
      <tr>
        <th class="item-number" rowspan="2">2</th>
        <th class="row-header">Name:</th>
        <td class="results-info">ALDER, CLARA M</td>
      </tr>
      <tr><th class="row-header">Cemetery:</th><td class="results-info">ARLINGTON NATIONAL CEMETERY</td></tr>
    </tbody>
  </table>
</body></html>`;

describe('military domain helpers', () => {
  it('builds VA Nationwide Gravesite Locator POST payloads and validates years', () => {
    const body = buildVaGravesFormBody({
      lastName: 'Alder',
      firstName: 'Arthur',
      middleName: 'J',
      birthYear: '1920',
      deathYear: '1995',
    });
    expect(body).toContain('lastName=Alder');
    expect(body).toContain('firstName=Arthur');
    expect(body).toContain('p_birthYY=1920');
    expect(body).toContain('p_deathYY=1995');
    expect(() => buildVaGravesFormBody({ lastName: '  ' })).toThrow(/Missing veteran surname/);
    expect(() => buildVaGravesFormBody({ lastName: 'Alder', birthYear: '20' })).toThrow(
      /Invalid --birth-year/
    );
  });

  it('parses VA Gravesite Locator HTML tables and DANFS IA payloads', () => {
    const parsed = parseVaGravesHtml(SAMPLE_VA_HTML, 10);
    expect(parsed.total).toBe(14);
    expect(parsed.results).toEqual([
      {
        name: 'ALDER, ARTHUR J',
        rank_branch: 'CPL US ARMY',
        war_period: 'WORLD WAR II',
        birth_date: '03/14/1920',
        death_date: '11/02/1995',
        buried_at: 'SECTION 12 SITE 404 Map',
        cemetery: 'FORT CUSTER NATIONAL CEMETERY',
        cemetery_address: '15501 DICKMAN RD AUGUSTA, MI 49012',
        map_url: 'https://gravelocator.cem.va.gov/ngl/NGLMap?ID=9001',
      },
      {
        name: 'ALDER, CLARA M',
        rank_branch: null,
        war_period: null,
        birth_date: null,
        death_date: null,
        buried_at: null,
        cemetery: 'ARLINGTON NATIONAL CEMETERY',
        cemetery_address: null,
        map_url: null,
      },
    ]);

    expect(buildDanfsLetterUrl('USS Enterprise')).toBe(
      'https://www.history.navy.mil/research/histories/ship-histories/danfs/e.html'
    );
    expect(buildDanfsLetterUrl('12345')).toBe(
      'https://www.history.navy.mil/research/histories/ship-histories/danfs/a.html'
    );

    const ships = parseDanfsIaPayload({
      response: {
        numFound: 1,
        docs: [
          {
            identifier: 'danfs_vol2',
            title: 'Dictionary of American Naval Fighting Ships Vol 2',
            date: '1963-01-01T00:00:00Z',
          },
          { identifier: 'untitled_id' },
          { title: 'missing_id' },
        ],
      },
    });
    expect(ships.total).toBe(1);
    expect(ships.results).toHaveLength(2);
    expect(ships.results[0]).toEqual({
      identifier: 'danfs_vol2',
      title: 'Dictionary of American Naval Fighting Ships Vol 2',
      date: '1963-01-01',
      details_url: 'https://archive.org/details/danfs_vol2',
    });
    expect(() => parseDanfsIaPayload({})).toThrow(/Unexpected Internet Archive DANFS/);
  });
});

describe('kinloom military CLI subcommands', () => {
  it('handles help, aad forwarding help, and unknown subcommand', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('', { status: 200 }));
    expect((await runMilitaryCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom military');

    expect((await runMilitaryCommand(['graves', '--help'], ctx)).exitCode).toBe(0);
    expect((await runMilitaryCommand(['ships', '--help'], ctx)).exitCode).toBe(0);
    expect((await runMilitaryCommand(['aad', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('kinloom nara aad');

    expect((await runMilitaryCommand(['nope'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'nope'");
  });

  it('runs VA Nationwide Gravesite Locator session + POST in text and JSON modes', async () => {
    const calls: string[] = [];
    const { ctx, stdout } = makeCaptureCtx(async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/index.jsp')) {
        return new Response('<html>form</html>', {
          status: 200,
          headers: { 'set-cookie': 'JSESSIONID=test123; path=/' },
        });
      }
      return new Response(SAMPLE_VA_HTML, { status: 200 });
    });

    const textRes = await runMilitaryCommand(
      ['graves', '--last', 'Alder', '--first', 'Arthur', '--limit', '1'],
      ctx
    );
    expect(textRes.exitCode).toBe(0);
    expect(calls).toEqual([
      'GET https://gravelocator.cem.va.gov/ngl/index.jsp',
      'POST https://gravelocator.cem.va.gov/ngl/result',
    ]);
    expect(stdout.join('\n')).toContain('ALDER, ARTHUR J | CPL US ARMY | WORLD WAR II');
    expect(stdout.join('\n')).toContain('FORT CUSTER NATIONAL CEMETERY');

    stdout.length = 0;
    const jsonRes = await runMilitaryCommand(['va', 'Alder', 'Arthur', '--json'], ctx);
    expect(jsonRes.exitCode).toBe(0);
    const parsed = JSON.parse(stdout.join('\n')) as { total: number; results: Array<{ name: string }> };
    expect(parsed.total).toBe(14);
    expect(parsed.results[0]?.name).toBe('ALDER, ARTHUR J');
  });

  it('runs military ships (DANFS) in text and JSON modes and handles errors', async () => {
    const { ctx, stdout } = makeCaptureCtx(
      async () =>
        new Response(
          JSON.stringify({
            response: {
              numFound: 1,
              docs: [{ identifier: 'danfs_enterprise', title: 'USS Enterprise DANFS', date: '1963-01-01' }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );

    const textRes = await runMilitaryCommand(['ships', 'USS Enterprise'], ctx);
    expect(textRes.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain(
      'NHHC DANFS index: https://www.history.navy.mil/research/histories/ship-histories/danfs/e.html'
    );
    expect(stdout.join('\n')).toContain('danfs_enterprise | USS Enterprise DANFS');

    stdout.length = 0;
    const jsonRes = await runMilitaryCommand(['danfs', '--query', 'USS Yorktown', '--json'], ctx);
    expect(jsonRes.exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      query: 'USS Yorktown',
      nhhc_danfs_index_url: 'https://www.history.navy.mil/research/histories/ship-histories/danfs/y.html',
    });

    expect((await runMilitaryCommand(['ships'], ctx)).exitCode).toBe(2);

    const badCtx = makeCaptureCtx(async () => new Response('not-json', { status: 200 }));
    expect((await runMilitaryCommand(['ships', 'USS Enterprise'], badCtx.ctx)).exitCode).toBe(1);
    expect(badCtx.stderr.join('\n')).toContain('non-JSON');

    const minimalVaHtml = `<table id="searchResults"><tbody>
      <tr><td>header-without-row-header</td></tr>
      <tr><th class="row-header">Cemetery:</th><td class="results-info">Orphan Row</td></tr>
      <tr><th class="row-header">Name:</th><td class="results-info">MERCER, CLARA</td></tr>
      <tr><th class="row-header">War Period:</th><td class="results-info">   </td></tr>
      <tr><th class="row-header">Buried At:</th><td class="results-info">PLOT 4</td></tr>
    </tbody></table>`;
    const minimalVa = parseVaGravesHtml(minimalVaHtml, 5);
    expect(minimalVa.total).toBeNull();
    expect(minimalVa.results[0]).toMatchObject({
      name: 'MERCER, CLARA',
      war_period: null,
      buried_at: 'PLOT 4',
      map_url: null,
    });

    const minimalVaCtx = makeCaptureCtx(async (input) =>
      String(input).endsWith('/index.jsp')
        ? new Response('ok', { status: 200 })
        : new Response(minimalVaHtml, { status: 200 })
    );
    expect((await runMilitaryCommand(['graves', 'Mercer'], minimalVaCtx.ctx)).exitCode).toBe(0);
    expect(minimalVaCtx.stdout.join('\n')).toContain('1 shown');
    expect(minimalVaCtx.stdout.join('\n')).toContain('- MERCER, CLARA');

    const bareShipCtx = makeCaptureCtx(
      async () =>
        new Response(JSON.stringify({ response: { docs: [{ identifier: 'ship1', title: 'Ship One' }] } }), {
          status: 200,
        })
    );
    expect((await runMilitaryCommand(['ships', 'Ship One'], bareShipCtx.ctx)).exitCode).toBe(0);
    expect(bareShipCtx.stdout.join('\n')).toContain('- ship1 | Ship One');
  });
});
