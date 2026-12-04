import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { assertSafeUrl } from '../runtime/http.js';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedPayloadGen,
  netemFaultScheduleGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import { createNetemContext } from '../testing/netem.js';
import {
  CALVIN_BANNER_CANONICAL_URL,
  CALVIN_BANNER_INDEX_URL,
  CALVIN_BANNER_URL_POLICY,
  filterBannerEntries,
  normalizeBannerSurnameKey,
  parseCalvinBannerIndexHtml,
  prefixOverlapsBannerRange,
  runCalvinBannerCommand,
  surnameMatchesBannerRange,
} from './calvin-banner.js';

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

const SAMPLE_BANNER_LIBGUIDES_HTML = `<!DOCTYPE html>
<html>
<head><title>The Banner - Genealogy at Heritage Hall - Calvin University</title></head>
<body>
  <a href="#s-lg-guide-main">Skip to Main Content</a>
  <a href="javascript:void(0)">Ignore JS</a>
  <a href="https://outside.example/1945-1954%20A-Z.pdf">Disallowed Off-Host PDF</a>
  <a href="https://library.calvin.edu/hh/genealogy">Genealogy at Heritage Hall</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037702">1945-1954 A-Hel PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037702">1945-1954 A-Hel PDF Duplicate</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037726">1945-1954 Hem-Schn PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037739">1945-1954 Scho-Z PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037788">1955-1964 A-Hel PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037799">1955-1964 Hem-Sce PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037815">1955-1964 Sch-Z PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037828">1965-1974 A-L PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037853">1965-1974 M-Z PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037868">1975-1984 A-L PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037898">1975-1984 M-Z PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037911">1985-1995 A-L PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037942">1985-1995 M-Z PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037990">1996-2005 PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=71037996">2006-2016 PDF</a>
  <a href="https://library.calvin.edu/ld.php?content_id=99999999">General Guide PDF</a>
</body>
</html>`;

const SAMPLE_BANNER_DIRECT_PDF_HTML = `<!DOCTYPE html>
<html>
<head><title>The Banner Index - Heritage Hall</title></head>
<body>
  <a href="1945-1954%20A-Hel.pdf">1945-1954 A-Hel.pdf</a>
  <a href="1945-1954%20Hem-Schn.pdf"></a>
  <a href="1945-1954%20Scho-Z.pdf">1945-1954 Scho-Z</a>
  <a href="1945-1954%20Z-A.pdf">1945-1954 Z-A</a>
  <a href="1945-1956%20A-L.pdf">1945-1956 A-L</a>
  <a href="1996-2005.pdf">1996-2005 PDF</a>
  <a href="1940.pdf">1940 Single Year</a>
  <a href="bad%E0%A4%A_1939.pdf"></a>
</body>
</html>`;

describe('calvin-banner helpers and parsers', () => {
  it('normalizes surnames with diacritics, ligatures, punctuation, and whitespace', () => {
    expect(normalizeBannerSurnameKey('Alden')).toBe('alden');
    expect(normalizeBannerSurnameKey('Åkerman')).toBe('akerman');
    expect(normalizeBannerSurnameKey('Søren')).toBe('soren');
    expect(normalizeBannerSurnameKey('Müller-Straße')).toBe('mullerstrasse');
    expect(normalizeBannerSurnameKey('Côté')).toBe('cote');
    expect(normalizeBannerSurnameKey("O'Connor")).toBe('oconnor');
    expect(normalizeBannerSurnameKey('De Vries')).toBe('devries');
    expect(normalizeBannerSurnameKey('Łódź')).toBe('lodz');
    expect(normalizeBannerSurnameKey('Đorđe')).toBe('dorde');
    expect(normalizeBannerSurnameKey('12345!!!')).toBe('');
  });

  it('matches exact surnames and prefix letters across multi-letter Banner ranges', () => {
    // 1945-1954 split: A-Hel | Hem-Schn | Scho-Z
    expect(surnameMatchesBannerRange('Bakker', 'A', 'Hel')).toBe(true);
    expect(surnameMatchesBannerRange('Helms', 'A', 'Hel')).toBe(true);
    expect(surnameMatchesBannerRange('He', 'A', 'Hel')).toBe(true);
    expect(surnameMatchesBannerRange('Hemming', 'A', 'Hel')).toBe(false);

    expect(surnameMatchesBannerRange('Hemming', 'Hem', 'Schn')).toBe(true);
    expect(surnameMatchesBannerRange('Mercer', 'Hem', 'Schn')).toBe(true);
    expect(surnameMatchesBannerRange('Sch', 'Hem', 'Schn')).toBe(true);
    expect(surnameMatchesBannerRange('Schneider', 'Hem', 'Schn')).toBe(true);
    expect(surnameMatchesBannerRange('Schoonmaker', 'Hem', 'Schn')).toBe(false);

    expect(surnameMatchesBannerRange('Schoonmaker', 'Scho', 'Z')).toBe(true);
    expect(surnameMatchesBannerRange('Vance', 'Scho', 'Z')).toBe(true);
    expect(surnameMatchesBannerRange('Schneider', 'Scho', 'Z')).toBe(false);

    // 1955-1964 split: Hem-Sce | Sch-Z
    expect(surnameMatchesBannerRange('Scearce', 'Hem', 'Sce')).toBe(true);
    expect(surnameMatchesBannerRange('Schenk', 'Hem', 'Sce')).toBe(false);
    expect(surnameMatchesBannerRange('Schenk', 'Sch', 'Z')).toBe(true);

    // Invalid/inverted inputs
    expect(surnameMatchesBannerRange('', 'A', 'Z')).toBe(false);
    expect(surnameMatchesBannerRange('Mercer', 'Z', 'A')).toBe(false);

    // Prefix overlap (--letter)
    expect(prefixOverlapsBannerRange('H', 'A', 'Hel')).toBe(true);
    expect(prefixOverlapsBannerRange('H', 'Hem', 'Schn')).toBe(true);
    expect(prefixOverlapsBannerRange('H', 'Scho', 'Z')).toBe(false);
    expect(prefixOverlapsBannerRange('S', 'A', 'Hel')).toBe(false);
    expect(prefixOverlapsBannerRange('S', 'Hem', 'Schn')).toBe(true);
    expect(prefixOverlapsBannerRange('S', 'Scho', 'Z')).toBe(true);
    expect(prefixOverlapsBannerRange('', 'A', 'Z')).toBe(false);
    expect(prefixOverlapsBannerRange('M', 'Z', 'A')).toBe(false);
  });

  it('parses both LibGuides ld.php PDF links and direct .pdf Banner links cleanly', () => {
    const libEntries = parseCalvinBannerIndexHtml(SAMPLE_BANNER_LIBGUIDES_HTML, CALVIN_BANNER_CANONICAL_URL);
    expect(libEntries).toHaveLength(14);
    expect(libEntries[0]).toEqual({
      label: '1945-1954 A-Hel PDF',
      url: 'https://library.calvin.edu/ld.php?content_id=71037702',
      year_start: 1945,
      year_end: 1954,
      surname_start: 'A',
      surname_end: 'Hel',
      full_alphabet: false,
    });
    expect(libEntries.at(-1)).toEqual({
      label: '2006-2016 PDF',
      url: 'https://library.calvin.edu/ld.php?content_id=71037996',
      year_start: 2006,
      year_end: 2016,
      surname_start: 'A',
      surname_end: 'Z',
      full_alphabet: true,
    });

    const directEntries = parseCalvinBannerIndexHtml(SAMPLE_BANNER_DIRECT_PDF_HTML, CALVIN_BANNER_INDEX_URL);
    expect(directEntries).toHaveLength(8);
    expect(directEntries[0]).toMatchObject({
      year_start: 1939,
      year_end: 1939,
      full_alphabet: true,
    });
    expect(directEntries[2]).toEqual({
      label: '1945-1954 A-Hel.pdf',
      url: 'https://www.calvin.edu/hh/Banner/1945-1954%20A-Hel.pdf',
      year_start: 1945,
      year_end: 1954,
      surname_start: 'A',
      surname_end: 'Hel',
      full_alphabet: false,
    });
    expect(directEntries[4]?.label).toBe('1945-1954 Hem-Schn.pdf');

    // Empty valid Banner page vs unrecognized HTML vs empty body
    expect(parseCalvinBannerIndexHtml('<html><body><p>Heritage Hall The Banner</p></body></html>')).toEqual(
      []
    );
    expect(() => parseCalvinBannerIndexHtml('   ')).toThrow(/empty response/);
    expect(() => parseCalvinBannerIndexHtml('<html><body>502 Bad Gateway</body></html>')).toThrow(
      /unrecognized HTML/
    );

    // Filtering combinations
    expect(filterBannerEntries(libEntries, { fromYear: 1950, toYear: 1950, surname: 'Mercer' })).toHaveLength(
      1
    );
    expect(filterBannerEntries(libEntries, { fromYear: 1950, toYear: 1950, letter: 'H' })).toHaveLength(2);
    expect(filterBannerEntries(libEntries, { limit: 3 })).toHaveLength(3);
  });
});

describe('kinloom calvin-banner CLI subcommands', () => {
  it('handles root help, subcommand help, unknown subcommand, and validation errors', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('', { status: 200 }));
    expect((await runCalvinBannerCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom calvin-banner');

    stdout.length = 0;
    expect((await runCalvinBannerCommand(['index', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('kinloom calvin-banner index');

    stdout.length = 0;
    expect((await runCalvinBannerCommand(['match-pdfs', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('kinloom calvin-banner match-pdfs');

    expect((await runCalvinBannerCommand(['unknown'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'unknown'");

    expect((await runCalvinBannerCommand(['match-pdfs'], ctx)).exitCode).toBe(2);
    expect(
      (await runCalvinBannerCommand(['match-pdfs', '--surname', '1234', '--year', '1950'], ctx)).exitCode
    ).toBe(2);
    expect((await runCalvinBannerCommand(['match-pdfs', '--surname', 'Mercer'], ctx)).exitCode).toBe(2);
    expect(
      (await runCalvinBannerCommand(['match-pdfs', '--surname', 'Mercer', '--year', 'abc'], ctx)).exitCode
    ).toBe(2);
    expect(
      (await runCalvinBannerCommand(['match-pdfs', '--surname', 'Mercer', '--year', '1750'], ctx)).exitCode
    ).toBe(2);
    expect((await runCalvinBannerCommand(['index', '--from', '1980', '--to', '1960'], ctx)).exitCode).toBe(2);
  });

  it('follows redirect from www.calvin.edu to library.calvin.edu and runs index and match-pdfs', async () => {
    const { ctx, stdout } = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url === CALVIN_BANNER_INDEX_URL) {
        return new Response('', {
          status: 301,
          headers: { location: CALVIN_BANNER_CANONICAL_URL },
        });
      }
      return new Response(SAMPLE_BANNER_LIBGUIDES_HTML, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    });

    // index text + JSON + alias
    expect((await runCalvinBannerCommand(['index', '--year', '1950', '--letter', 'H'], ctx)).exitCode).toBe(
      0
    );
    expect(stdout.join('\n')).toContain('2 of 14 PDF(s)');
    expect(stdout.join('\n')).toContain('1945-1954 [A-Hel]');
    expect(stdout.join('\n')).toContain('1945-1954 [Hem-Schn]');

    stdout.length = 0;
    expect((await runCalvinBannerCommand(['list', '--from', '1996', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      source: 'calvin-banner',
      resolved_url: CALVIN_BANNER_CANONICAL_URL,
      total_indexed: 14,
      count: 2,
    });

    // match-pdfs exact deterministic match (text, JSON, --urls-only, --all-years, range, no-match)
    stdout.length = 0;
    expect(
      (await runCalvinBannerCommand(['match-pdfs', '--surname', 'Mercer', '--year', '1950'], ctx)).exitCode
    ).toBe(0);
    const mercerText = stdout.join('\n');
    expect(mercerText).toContain('1 PDF(s)');
    expect(mercerText).toContain('https://library.calvin.edu/ld.php?content_id=71037726');
    expect(mercerText).toContain('kinloom records pdf-grep');

    stdout.length = 0;
    expect(
      (await runCalvinBannerCommand(['match', 'Bakker', '--year', '1950', '--urls-only'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n').trim()).toBe('https://library.calvin.edu/ld.php?content_id=71037702');

    stdout.length = 0;
    expect(
      (await runCalvinBannerCommand(['pdfs', '--surname', 'Virtanen', '--year', '2001', '--json'], ctx))
        .exitCode
    ).toBe(0);
    const virtanenJson = JSON.parse(stdout.join('\n')) as {
      count: number;
      matches: { url: string; full_alphabet: boolean }[];
      pdf_grep_commands: string[];
    };
    expect(virtanenJson.count).toBe(1);
    expect(virtanenJson.matches[0]).toMatchObject({
      url: 'https://library.calvin.edu/ld.php?content_id=71037990',
      full_alphabet: true,
    });
    expect(virtanenJson.pdf_grep_commands[0]).toContain('--pattern "Virtanen"');

    stdout.length = 0;
    expect(
      (await runCalvinBannerCommand(['match-pdfs', '--surname', 'Vance', '--all-years'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('(all years): 7 PDF(s)');

    stdout.length = 0;
    expect(
      (
        await runCalvinBannerCommand(
          ['match-pdfs', '--surname', 'Vance', '--from', '1965', '--to', '1980'],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('(1965-1980): 2 PDF(s)');

    stdout.length = 0;
    expect((await runCalvinBannerCommand(['index', '--from', '1996'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('1996-2005 [A-Z]');

    stdout.length = 0;
    expect(
      (await runCalvinBannerCommand(['list', '--surname', 'Mercer', '--letter', 'M', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      source: 'calvin-banner',
      resolved_url: CALVIN_BANNER_CANONICAL_URL,
      total_indexed: 14,
    });

    stdout.length = 0;
    expect(
      (await runCalvinBannerCommand(['match-pdfs', '--surname', 'Vance', '--all-years', '--json'], ctx))
        .exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ from_year: null, to_year: null, count: 7 });

    stdout.length = 0;
    expect(
      (await runCalvinBannerCommand(['match-pdfs', '--surname', 'Vance', '--from', '1996'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('(1996-..): 2 PDF(s)');

    const emptyBannerCtx = makeCaptureCtx(
      async () =>
        new Response('<html><body><p>Calvin Heritage Hall The Banner</p></body></html>', { status: 200 })
    );
    expect(
      (
        await runCalvinBannerCommand(
          ['match-pdfs', '--surname', 'Vance', '--year', '1950'],
          emptyBannerCtx.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(emptyBannerCtx.stdout.join('\n')).toContain('0 PDF(s)');

    stdout.length = 0;
    expect(
      (await runCalvinBannerCommand(['match-pdfs', '--surname', 'Lindholm', '--year', '1930'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('No matching Banner PDF found (indexed span: 1945-2016).');
  });

  it('rejects anti-bot challenges and unsafe redirect targets cleanly', async () => {
    const cfEnv = createNetemContext({
      faults: [{ kind: 'cloudflare_challenge', status: 403 }],
      onExhausted: 'repeat_last',
    });
    const cfOut = await runCalvinBannerCommand(
      ['match-pdfs', '--surname', 'Mercer', '--year', '1950'],
      cfEnv.ctx
    );
    expect(cfOut.exitCode).toBe(1);
    expect(cfEnv.calls).toHaveLength(1);
    expect(cfEnv.stderr.join('\n')).toContain('anti-bot challenge');

    const redirEnv = createNetemContext({
      faults: [{ kind: 'redirect', status: 302, location: 'https://evil.example/Banner.htm' }],
    });
    const redirOut = await runCalvinBannerCommand(['index'], redirEnv.ctx);
    expect(redirOut.exitCode).toBe(1);
    expect(redirEnv.stderr.join('\n')).toContain('Refused unsafe URL');
  });

  it('satisfies Hegel + NetEm suite and surname/year partition determinism invariants', async () => {
    const indexReport = await runClientHegelNetemSuite({
      name: 'calvin-banner:index',
      handler: runCalvinBannerCommand,
      buildArgs: (query, years) => [
        'index',
        '--surname',
        query,
        '--from',
        String(years.from),
        '--to',
        String(years.to),
        '--json',
      ],
      probeArgs: ['index', '--year', '1950', '--json'],
      baseFetch: async () =>
        new Response(SAMPLE_BANNER_LIBGUIDES_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(indexReport.totalityCases).toBe(12);

    const matchReport = await runClientHegelNetemSuite({
      name: 'calvin-banner:match-pdfs',
      handler: runCalvinBannerCommand,
      buildArgs: (query, years) => ['match-pdfs', '--surname', query, '--year', String(years.from), '--json'],
      probeArgs: ['match-pdfs', '--surname', 'Alden Mercer', '--year', '1950', '--json'],
      baseFetch: async () =>
        new Response(SAMPLE_BANNER_LIBGUIDES_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(matchReport.totalityCases).toBe(12);

    // Property: deterministic surname/year PDF selection, allowlisted URLs, and secret hygiene under NetEm faults.
    const alphaSurnameGen = gs.text({
      minSize: 1,
      maxSize: 18,
      alphabet: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzÅÄÖåäöÉé -'",
    });

    await hegel.testAsync(
      async (tc) => {
        const rawSurname = tc.draw(alphaSurnameGen, 'surname').trim();
        const surname = normalizeBannerSurnameKey(rawSurname) ? rawSurname : 'Mercer';
        const year = tc.draw(gs.integers({ minValue: 1945, maxValue: 2016 }), 'year');
        const faults = tc.draw(netemFaultScheduleGen({ minSize: 0, maxSize: 2 }), 'faults');
        const corrupt = tc.draw(corruptedPayloadGen(), 'corrupt');
        const secret = `kl_banner_secret_${tc.draw(gs.text({ minSize: 10, maxSize: 16, alphabet: 'abcdef0123456789' }), 'sec')}`;

        // 1. Determinism & allowlist invariant on valid index
        const okEnv1 = createNetemContext({
          baseFetch: async () =>
            new Response(SAMPLE_BANNER_LIBGUIDES_HTML, {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            }),
        });
        const okEnv2 = createNetemContext({
          baseFetch: async () =>
            new Response(SAMPLE_BANNER_LIBGUIDES_HTML, {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            }),
        });
        const out1 = await runCalvinBannerCommand(
          ['match-pdfs', '--surname', surname, '--year', String(year), '--json'],
          okEnv1.ctx
        );
        const out2 = await runCalvinBannerCommand(
          ['match-pdfs', '--surname', surname, '--year', String(year), '--json'],
          okEnv2.ctx
        );
        expect(out1.exitCode).toBe(0);
        expect(out2.exitCode).toBe(0);
        expect(okEnv1.stdout.join('\n')).toBe(okEnv2.stdout.join('\n'));

        const parsed = JSON.parse(okEnv1.stdout.join('\n')) as {
          matches: {
            url: string;
            year_start: number;
            year_end: number;
            surname_start: string;
            surname_end: string;
            full_alphabet: boolean;
          }[];
        };
        for (const m of parsed.matches) {
          expect(m.year_start).toBeLessThanOrEqual(year);
          expect(year).toBeLessThanOrEqual(m.year_end);
          expect(() => assertSafeUrl(m.url, CALVIN_BANNER_URL_POLICY)).not.toThrow();
          if (!m.full_alphabet) {
            expect(surnameMatchesBannerRange(surname, m.surname_start, m.surname_end)).toBe(true);
          }
        }

        // 2. Corrupted payload + NetEm fault totality & secret redaction
        const badEnv = createNetemContext({
          faults,
          env: { KINLOOM_API_KEY: secret },
          baseFetch: async () =>
            new Response(corrupt.body, {
              status: 200,
              headers: { 'content-type': corrupt.contentType },
            }),
        });
        const badOut = await runCalvinBannerCommand(
          ['match-pdfs', '--surname', surname, '--year', String(year), '--json'],
          badEnv.ctx
        );
        expect(Number.isInteger(badOut.exitCode)).toBe(true);
        const combined = `${badEnv.stdout.join('\n')}\n${badEnv.stderr.join('\n')}`;
        expect(combined).not.toContain(secret);
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
