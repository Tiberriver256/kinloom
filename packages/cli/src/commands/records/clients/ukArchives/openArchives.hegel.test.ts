import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  netemFaultScheduleGen,
  runClientHegelNetemSuite,
} from '../../testing/hegelArbitraries.js';
import { createNetemContext } from '../../testing/netem.js';
import {
  type FreebmdConcreteEventType,
  type FreebmdQuarter,
  LINCOLNSHIRE_SCAN_ORDER_URL,
  parseFreebmdQuarterHeading,
  parseFreebmdResults,
  parseLincolnshireResults,
  parseNroBrowseResults,
  runUkArchivesCommand,
} from '../uk-archives.js';

const ENGLISH_SURNAMES = [
  'Mercer',
  'Vance',
  'Aldridge',
  'Whitaker',
  'Bramwell',
  'Lindholm',
  'Bakker',
  'Virtanen',
  'Doe',
  'Thornton',
  'Kemp',
  'Fletcher',
] as const;

const ENGLISH_GIVEN_NAMES = [
  'Alden',
  'Clara',
  'Arthur',
  'Eleanor',
  'Jane',
  'Hendrik',
  'Nils',
  'Matti',
  'Mary Ann',
  'William Henry',
] as const;

const ENGLISH_PARISHES_AND_DISTRICTS = [
  'Norwich',
  'Hingham',
  'Wymondham',
  'Swanton Morley',
  'Lincoln',
  'Grantham',
  'Boston',
  'Stamford',
  'Liverpool',
  'Maidstone',
  'St Geo Southk',
  "King's Lynn",
] as const;

const QUARTERS: readonly FreebmdQuarter[] = ['Mar', 'Jun', 'Sep', 'Dec'];
const EVENT_TYPES: readonly FreebmdConcreteEventType[] = ['births', 'marriages', 'deaths'];

const FREEBMD_FORM_STUB =
  '<html><body><form><input type="hidden" name="db" value="bmd_1700000000" />' +
  '<input type="hidden" name="v" value="tok_hegel_stub" />' +
  '<select name="districtid"><option value="70">Norwich</option><option value="120">Liverpool</option></select>' +
  '</form></body></html>';

const FREEBMD_RESULTS_STUB = `
<html><body><table>
  <tr><th>Surname</th><th>First name(s)</th><th>Age</th><th>District</th><th>Vol</th><th>Page</th></tr>
  <tr><th colspan="6">Births Mar1855</th></tr>
  <tr><td>Mercer</td><td>Alden</td><td></td><td>Norwich</td><td>4b</td><td>112</td></tr>
</table></body></html>`;

const NRO_RESULTS_STUB = `
<html><body><h1>Showing 1 result</h1>
  <article><div class="search-result-description">
    <p class="title"><a href="/index.php/norwich-parish-roll">Norwich Parish Roll</a></p>
    <ul class="result-details">
      <li class="reference-code">PD 100/1</li>
      <li class="level-description">Item</li>
      <li class="dates">1650</li>
    </ul>
  </div></article>
</body></html>`;

const LINCOLNSHIRE_HOME_STUB =
  '<html><body><form id="aspnetForm"><input type="hidden" name="__VIEWSTATE" value="vs_hegel_stub" />' +
  '<input name="ctl00$main$search_DSCoverySearch1$ctl00_main_search_DSCoverySearch1_ctl01$SearchText" />' +
  '<input type="submit" name="ctl00$main$search_DSCoverySearch1$ctl00_main_search_DSCoverySearch1_ctl02$discoveryadvanccedsearch" value="Search" />' +
  '</form></body></html>';

const LINCOLNSHIRE_RESULTS_STUB = `
<html><body><div>1 to 1 of 1</div>
  <table id="overviewlist"><tbody>
    <tr class="record">
      <td><a href="./Record.aspx?src=CalmView.Catalog&amp;id=PAR%2f1">PAR/1</a></td>
      <td></td>
      <td>Lincoln Parish Register</td>
      <td>1650</td>
    </tr>
  </tbody></table>
</body></html>`;

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

describe('uk-archives Hegel + NetEm property tests', () => {
  it('satisfies full Hegel + NetEm contract for freebmd', async () => {
    const baseFetch: typeof fetch = async (_input, init) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(FREEBMD_FORM_STUB, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response(FREEBMD_RESULTS_STUB, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };

    const report = await runClientHegelNetemSuite({
      name: 'uk-archives:freebmd',
      handler: runUkArchivesCommand,
      buildArgs: (query, years) => [
        'freebmd',
        '--type',
        'births',
        '--surname',
        query,
        '--start-year',
        String(years.from),
        '--end-year',
        String(years.to),
        '--json',
      ],
      probeArgs: [
        'freebmd',
        '--type',
        'births',
        '--surname',
        'Mercer',
        '--start-year',
        '1850',
        '--end-year',
        '1860',
        '--json',
      ],
      baseFetch,
      testCases: 16,
      maxRetryCalls: 12,
    });

    expect(report.totalityCases).toBe(16);
    expect(report.antiBotCases).toBeGreaterThan(0);
  });

  it('satisfies full Hegel + NetEm contract for nro', async () => {
    const baseFetch: typeof fetch = async () =>
      new Response(NRO_RESULTS_STUB, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });

    const report = await runClientHegelNetemSuite({
      name: 'uk-archives:nro',
      handler: runUkArchivesCommand,
      buildArgs: (query) => ['nro', '--query', query, '--json'],
      probeArgs: ['nro', 'Norwich', '--json'],
      baseFetch,
      testCases: 16,
      maxRetryCalls: 12,
    });

    expect(report.totalityCases).toBe(16);
    expect(report.antiBotCases).toBeGreaterThan(0);
  });

  it('satisfies full Hegel + NetEm contract for lincolnshire', async () => {
    const baseFetch: typeof fetch = async (_input, init) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(LINCOLNSHIRE_HOME_STUB, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response(LINCOLNSHIRE_RESULTS_STUB, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };

    const report = await runClientHegelNetemSuite({
      name: 'uk-archives:lincolnshire',
      handler: runUkArchivesCommand,
      buildArgs: (query) => ['lincolnshire', '--query', query, '--json'],
      probeArgs: ['lincolnshire', 'Lincoln', '--json'],
      baseFetch,
      testCases: 16,
      maxRetryCalls: 12,
    });

    expect(report.totalityCases).toBe(16);
    expect(report.antiBotCases).toBeGreaterThan(0);
  });

  it('round-trips arbitrary FreeBMD quarter headings and rejects malformed headings', () => {
    hegel.test(
      (tc) => {
        const eventType = tc.draw(gs.sampledFrom(EVENT_TYPES), 'eventType');
        const quarter = tc.draw(gs.sampledFrom(QUARTERS), 'quarter');
        const year = tc.draw(gs.integers({ minValue: 1837, maxValue: 2026 }), 'year');
        const spaced = tc.draw(gs.booleans(), 'spaced');
        const upper = tc.draw(gs.booleans(), 'upper');

        const typeLabel = upper
          ? eventType.toUpperCase()
          : `${eventType.slice(0, 1).toUpperCase()}${eventType.slice(1)}`;
        const raw = spaced ? `  ${typeLabel}   ${quarter}  ${year}  ` : `${typeLabel} ${quarter}${year}`;
        const parsed = parseFreebmdQuarterHeading(raw);

        expect(parsed).toEqual({ eventType, quarter, year });
      },
      buildHegelSettings({ testCases: 40 })
    );

    hegel.test(
      (tc) => {
        const garbage = tc.draw(gs.text({ minSize: 0, maxSize: 32, alphabet: 'xyzXYZ0123 !?/-' }), 'garbage');
        expect(parseFreebmdQuarterHeading(garbage)).toBeNull();
      },
      buildHegelSettings({ testCases: 30 })
    );
  });

  it('parses arbitrary synthetic FreeBMD HTML tables and survives corrupted HTML without throwing', () => {
    hegel.test(
      (tc) => {
        const eventType = tc.draw(gs.sampledFrom(EVENT_TYPES), 'eventType');
        const quarter = tc.draw(gs.sampledFrom(QUARTERS), 'quarter');
        const year = tc.draw(gs.integers({ minValue: 1837, maxValue: 2020 }), 'year');
        const includeAgeColumn = tc.draw(gs.booleans(), 'includeAgeColumn');
        const rowCount = tc.draw(gs.integers({ minValue: 1, maxValue: 5 }), 'rowCount');

        const expected = [];
        const rowsHtml: string[] = [];
        for (let i = 0; i < rowCount; i += 1) {
          const surname = tc.draw(gs.sampledFrom(ENGLISH_SURNAMES), `surname_${i}`);
          const given = tc.draw(gs.sampledFrom(ENGLISH_GIVEN_NAMES), `given_${i}`);
          const district = tc.draw(gs.sampledFrom(ENGLISH_PARISHES_AND_DISTRICTS), `district_${i}`);
          const volume = `${tc.draw(gs.integers({ minValue: 1, maxValue: 26 }), `vol_${i}`)}${tc.draw(
            gs.sampledFrom(['', 'a', 'b', 'c']),
            `volSuffix_${i}`
          )}`;
          const page = String(tc.draw(gs.integers({ minValue: 1, maxValue: 1999 }), `page_${i}`));
          const extra = includeAgeColumn ? tc.draw(gs.sampledFrom(['', '28', 'Vance']), `extra_${i}`) : '';

          expected.push({
            event_type: eventType,
            quarter,
            year,
            surname,
            given,
            extra,
            district,
            volume,
            page,
          });
          rowsHtml.push(
            includeAgeColumn
              ? `<tr><td>${escapeHtml(surname)}</td><td>${escapeHtml(given)}</td><td>${escapeHtml(extra)}</td><td>${escapeHtml(district)}</td><td>${escapeHtml(volume)}</td><td>${escapeHtml(page)}</td></tr>`
              : `<tr><td>${escapeHtml(surname)}</td><td>${escapeHtml(given)}</td><td>${escapeHtml(district)}</td><td>${escapeHtml(volume)}</td><td>${escapeHtml(page)}</td></tr>`
          );
        }

        const headerCols = includeAgeColumn
          ? '<th>Surname</th><th>First name(s)</th><th>Age</th><th>District</th><th>Vol</th><th>Page</th>'
          : '<th>Surname</th><th>First name(s)</th><th>District</th><th>Vol</th><th>Page</th>';
        const sectionHeading = `${eventType.slice(0, 1).toUpperCase()}${eventType.slice(1)} ${quarter}${year}`;
        const html = `<html><body><table><tr>${headerCols}</tr><tr><th colspan="6">${sectionHeading}</th></tr>${rowsHtml.join('')}</table></body></html>`;

        const parsed = parseFreebmdResults(html);
        expect(parsed).toHaveLength(rowCount);
        for (let i = 0; i < rowCount; i += 1) {
          expect(parsed[i]).toMatchObject(expected[i]!);
        }
      },
      buildHegelSettings({ testCases: 25 })
    );

    hegel.test(
      (tc) => {
        const html = tc.draw(corruptedHtmlPayloadGen(), 'corruptedHtml');
        expect(Array.isArray(parseFreebmdResults(html))).toBe(true);
        const nro = parseNroBrowseResults(html);
        expect(Array.isArray(nro.records)).toBe(true);
        expect(nro.total).toBeGreaterThanOrEqual(nro.records.length);
        const linc = parseLincolnshireResults(html);
        expect(Array.isArray(linc.records)).toBe(true);
        expect(linc.scan_order_url).toBe(LINCOLNSHIRE_SCAN_ORDER_URL);
      },
      buildHegelSettings({ testCases: 30 })
    );
  });

  it('handles arbitrary English parish/surname inputs under random NetEm faults across all 3 new archives', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-uk-hegel-'));
    let seq = 0;
    try {
      await hegel.testAsync(
        async (tc) => {
          const parish = tc.draw(gs.sampledFrom(ENGLISH_PARISHES_AND_DISTRICTS), 'parish');
          const surname = tc.draw(gs.sampledFrom(ENGLISH_SURNAMES), 'surname');
          const archive = tc.draw(gs.sampledFrom(['freebmd', 'nro', 'lincolnshire'] as const), 'archive');
          const faults = tc.draw(netemFaultScheduleGen({ minSize: 1, maxSize: 3 }), 'faults');

          seq += 1;
          const env = createNetemContext({
            faults,
            env: { KINLOOM_UK_ARCHIVES_CACHE_DIR: path.join(tmpRoot, `case-${seq}`) },
            baseFetch: async (input, init) => {
              const url = String(input);
              if (url.includes('freebmd.org.uk')) {
                return new Response(
                  (init?.method ?? 'GET') === 'GET' ? FREEBMD_FORM_STUB : FREEBMD_RESULTS_STUB,
                  {
                    status: 200,
                  }
                );
              }
              if (url.includes('nrocatalogue.norfolk.gov.uk')) {
                return new Response(NRO_RESULTS_STUB, { status: 200 });
              }
              return new Response(
                (init?.method ?? 'GET') === 'GET' ? LINCOLNSHIRE_HOME_STUB : LINCOLNSHIRE_RESULTS_STUB,
                {
                  status: 200,
                }
              );
            },
            maxCalls: 20,
          });

          const args =
            archive === 'freebmd'
              ? [
                  'freebmd',
                  '--surname',
                  surname,
                  '--district',
                  parish,
                  '--start-year',
                  '1845',
                  '--end-year',
                  '1865',
                  '--json',
                ]
              : archive === 'nro'
                ? ['nro', `${surname} ${parish}`, '--json']
                : ['lincolnshire', `${surname} ${parish}`, '--json'];

          const outcome = await runUkArchivesCommand(args, env.ctx);
          expect([0, 1, 2]).toContain(outcome.exitCode);
          expect(env.callLimitExceeded).toBe(false);
          if (outcome.exitCode === 0) {
            expect(() => JSON.parse(env.stdout.join('\n'))).not.toThrow();
          }
        },
        buildHegelSettings({ testCases: 24 })
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
