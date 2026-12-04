import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  genealogyQueryGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import {
  buildDeColonialFallback,
  DE_ARCHIVES_BASE,
  DE_COPY_REQUEST_URL,
  DE_SYDNEYPLUS_BASE,
  DE_SYDNEYPLUS_PORTAL_URL,
  extractDeSydneyPlusForm,
  parseDeDigitalGuidesHtml,
  parseDeSydneyPlusHtml,
  runDeArchivesCommand,
} from './de-archives.js';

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

const SAMPLE_PORTAL_FORM_HTML = `<!DOCTYPE html>
<html><body>
  <form method="post" action="/archive/final/Portal.aspx?lang=en-US" id="form">
    <input type="hidden" name="__VIEWSTATE" value="abc123" />
    <input type="hidden" name="_csrf" value="token456" />
    <input
      name="hld$comp_AABB$c$sf$ctl02$value0$tbValue"
      type="text"
      onkeypress="return sydneyplus.OnEnterPressed(event, '__doPostBack(\\'hld$comp_AABB$c$returnHandler\\',\\'\\')');"
    />
  </form>
</body></html>`;

const SAMPLE_PORTAL_RESULTS_HTML = `<!DOCTYPE html>
<html><body>
  <div>Showing 1 - 2 of 14</div>
  <div class="lc-record">
    <span class="record-id">RG-2545-001</span>
    <h3 class="record-title"><a href="/archive/final/Portal.aspx?Detail=101&amp;id=RG2545">New Castle Court Docket (Alden Mercer)</a></h3>
    <span class="record-date">1784</span>
    <span class="record-collection">Colonial Judicial Records</span>
    <p class="record-summary">Land partition docket mentioning Alden Mercer.</p>
  </div>
  <div class="lc-record">
    <h3 class="record-title"><a href="/archive/final/Portal.aspx?Detail=101&amp;id=RG2545">New Castle Court Docket (Alden Mercer)</a></h3>
  </div>
  <div class="lc-record">
    <h3 class="record-title"><a href="/archive/final/Portal.aspx?Detail=102">Kent County Road Petition (Clara Vance)</a></h3>
  </div>
  <div class="lc-record"><span class="record-title">   </span></div>
</body></html>`;

const SAMPLE_GUIDES_HTML = `<!DOCTYPE html>
<html><body>
  <main>
    <h2>Document Collections</h2>
    <ul>
      <li><a href="/digital-archives/probate-index/">Delaware Probate Index Guide</a></li>
      <li><a href="/digital-archives/probate-index/">Delaware Probate Index Guide</a></li>
      <li><a href="#top">Skip anchor</a></li>
      <li><a href="javascript:void(0)">Skip JS</a></li>
    </ul>
    <h3>Guides</h3>
    <ul>
      <li><a href="/visiting-researching-at-dpa/">Researching Colonial New Castle Deeds</a></li>
      <li><a href="https://cdm16397.contentdm.oclc.org/digital/collection/p15323coll6">DPA on CONTENTdm</a></li>
    </ul>
  </main>
</body></html>`;

describe('de-archives helpers and parsers', () => {
  it('builds county-aware colonial fallback guidance', () => {
    const nc = buildDeColonialFallback('New Castle');
    expect(nc.copy_request_url).toBe(DE_COPY_REQUEST_URL);
    expect(nc.recommended_for_county).toContain('New Castle County');
    expect(buildDeColonialFallback('Kent').recommended_for_county).toContain('Kent County');
    expect(buildDeColonialFallback('Sussex').recommended_for_county).toContain('Sussex County');
    expect(buildDeColonialFallback().recommended_for_county).toBeNull();
  });

  it('extracts SydneyPlus form state and parses portal and digital archive HTML', () => {
    const form = extractDeSydneyPlusForm(SAMPLE_PORTAL_FORM_HTML);
    expect(form).not.toBeNull();
    expect(form?.actionUrl).toBe(DE_SYDNEYPLUS_PORTAL_URL);
    expect(form?.searchInputName).toBe('hld$comp_AABB$c$sf$ctl02$value0$tbValue');
    expect(form?.postbackTarget).toBe('hld$comp_AABB$c$returnHandler');
    expect(form?.hiddenInputs).toEqual({ __VIEWSTATE: 'abc123', _csrf: 'token456' });

    // Derived postback target when onkeypress is missing, and invalid action URL fallback
    const minimalForm = extractDeSydneyPlusForm(
      '<form action="http://[bad"><input name="hld$box$sf$ctl02$value0$tbValue" /></form>'
    );
    expect(minimalForm?.actionUrl).toBe(DE_SYDNEYPLUS_PORTAL_URL);
    expect(minimalForm?.postbackTarget).toBe('hld$box$returnHandler');
    expect(extractDeSydneyPlusForm('<html><body>No form</body></html>')).toBeNull();

    const parsed = parseDeSydneyPlusHtml(SAMPLE_PORTAL_RESULTS_HTML, 10);
    expect(parsed.total).toBe(14);
    expect(parsed.results).toEqual([
      {
        record_id: 'RG-2545-001',
        title: 'New Castle Court Docket (Alden Mercer)',
        date: '1784',
        collection: 'Colonial Judicial Records',
        summary: 'Land partition docket mentioning Alden Mercer.',
        url: `${DE_SYDNEYPLUS_BASE}/archive/final/Portal.aspx?Detail=101&id=RG2545`,
      },
      {
        record_id: null,
        title: 'Kent County Road Petition (Clara Vance)',
        date: null,
        collection: null,
        summary: null,
        url: `${DE_SYDNEYPLUS_BASE}/archive/final/Portal.aspx?Detail=102`,
      },
    ]);
    expect(parseDeSydneyPlusHtml(SAMPLE_PORTAL_RESULTS_HTML, 1).results).toHaveLength(1);

    // Fallback link scanner when no card classes exist
    const linkOnly = parseDeSydneyPlusHtml(
      '<div>3 records found</div>' +
        '<a href="/archive/final/Detail?id=55">Hendrik Bakker Estate</a>' +
        '<a href="/archive/final/Detail?id=55">Duplicate</a>' +
        '<a href="/about">Ignore nav</a>' +
        '<a href="http://[bad/Detail">Bad URL</a>',
      1
    );
    expect(linkOnly.total).toBe(3);
    expect(linkOnly.results).toEqual([
      {
        record_id: '55',
        title: 'Hendrik Bakker Estate',
        date: null,
        collection: null,
        summary: null,
        url: `${DE_SYDNEYPLUS_BASE}/archive/final/Detail?id=55`,
      },
    ]);

    const guides = parseDeDigitalGuidesHtml(SAMPLE_GUIDES_HTML, { limit: 10 });
    expect(guides).toEqual([
      {
        section: 'Document Collections',
        title: 'Delaware Probate Index Guide',
        url: `${DE_ARCHIVES_BASE}/digital-archives/probate-index/`,
      },
      {
        section: 'Guides',
        title: 'Researching Colonial New Castle Deeds',
        url: `${DE_ARCHIVES_BASE}/visiting-researching-at-dpa/`,
      },
      {
        section: 'Guides',
        title: 'DPA on CONTENTdm',
        url: 'https://cdm16397.contentdm.oclc.org/digital/collection/p15323coll6',
      },
    ]);

    const filteredGuides = parseDeDigitalGuidesHtml(SAMPLE_GUIDES_HTML, { filter: 'probate', limit: 1 });
    expect(filteredGuides).toHaveLength(1);
    expect(filteredGuides[0]?.title).toContain('Probate');

    // Body fallback when <main> absent
    const bodyGuides = parseDeDigitalGuidesHtml(
      '<html><body><h2>Index</h2><a href="/a">Link A</a></body></html>',
      {
        limit: 5,
      }
    );
    expect(bodyGuides).toHaveLength(1);
  });
});

describe('kinloom de-archives CLI subcommands', () => {
  it('handles help, unknown subcommand, search GET+POST, guides, offline mode, and HTTP errors', async () => {
    let seenMethod = '';
    const { ctx, stdout, stderr } = makeCaptureCtx(async (input, init) => {
      const url = String(input);
      if (url.includes('7080.sydneyplus.com')) {
        if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
          seenMethod = 'POST';
          return new Response(SAMPLE_PORTAL_RESULTS_HTML, { status: 200 });
        }
        return new Response(SAMPLE_PORTAL_FORM_HTML, {
          status: 200,
          headers: { 'set-cookie': 'ASP.NET_SessionId=abc; Path=/' },
        });
      }
      return new Response(SAMPLE_GUIDES_HTML, { status: 200 });
    });

    expect((await runDeArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom de-archives');
    expect((await runDeArchivesCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect((await runDeArchivesCommand(['guides', '--help'], ctx)).exitCode).toBe(0);

    expect((await runDeArchivesCommand(['bogus'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'bogus'");
    expect((await runDeArchivesCommand(['search'], ctx)).exitCode).toBe(2);

    // Search text + JSON
    stdout.length = 0;
    expect(
      (await runDeArchivesCommand(['portal', 'Alden Mercer', '--county', 'New Castle'], ctx)).exitCode
    ).toBe(0);
    expect(seenMethod).toBe('POST');
    expect(stdout.join('\n')).toContain('Delaware Public Archives Portal: 14 total (2 shown)');
    expect(stdout.join('\n')).toContain('New Castle County');

    stdout.length = 0;
    expect((await runDeArchivesCommand(['search', '--query', 'New Castle', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      total: 14,
      count: 2,
      colonial_deed_probate_fallback: { copy_request_url: DE_COPY_REQUEST_URL },
    });

    // Search when GET returns direct results without form
    const directCtx = makeCaptureCtx(async () => new Response(SAMPLE_PORTAL_RESULTS_HTML, { status: 200 }));
    expect((await runDeArchivesCommand(['search', 'Mercer'], directCtx.ctx)).exitCode).toBe(0);
    expect(directCtx.stdout.join('\n')).toContain('New Castle Court Docket');

    // Guides live text, JSON, and offline mode
    stdout.length = 0;
    expect(
      (await runDeArchivesCommand(['guides', '--filter', 'Probate', '--county', 'Kent'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Delaware Probate Index Guide');
    expect(stdout.join('\n')).toContain('Kent County');

    stdout.length = 0;
    expect((await runDeArchivesCommand(['digital-archives', '--offline', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ offline: true, count: 3 });

    // Error paths: GET error, POST error, guides error
    const errCtx = makeCaptureCtx(async () => new Response('fail', { status: 404 }));
    expect((await runDeArchivesCommand(['search', 'Mercer'], errCtx.ctx)).exitCode).toBe(1);
    expect((await runDeArchivesCommand(['guides'], errCtx.ctx)).exitCode).toBe(1);

    const postErrCtx = makeCaptureCtx(async (_input, init) =>
      (init?.method ?? 'GET').toUpperCase() === 'POST'
        ? new Response('server error', { status: 400 })
        : new Response(SAMPLE_PORTAL_FORM_HTML, { status: 200 })
    );
    expect((await runDeArchivesCommand(['search', 'Mercer'], postErrCtx.ctx)).exitCode).toBe(1);
    expect(postErrCtx.stderr.join('\n')).toContain('HTTP 400');
  });

  it('satisfies Hegel + NetEm property suite across search and guides', async () => {
    const searchReport = await runClientHegelNetemSuite({
      name: 'de-archives-search',
      handler: runDeArchivesCommand,
      buildArgs: (query) => ['search', '--query', query, '--json'],
      probeArgs: ['search', '--query', 'New Castle', '--json'],
      baseFetch: async (_input, init) =>
        (init?.method ?? 'GET').toUpperCase() === 'POST'
          ? new Response(SAMPLE_PORTAL_RESULTS_HTML, { status: 200 })
          : new Response(SAMPLE_PORTAL_FORM_HTML, { status: 200 }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(searchReport.totalityCases).toBe(12);

    const guidesReport = await runClientHegelNetemSuite({
      name: 'de-archives-guides',
      handler: runDeArchivesCommand,
      buildArgs: (query) => ['guides', '--filter', query, '--json'],
      probeArgs: ['guides', '--filter', 'Probate', '--json'],
      baseFetch: async () => new Response(SAMPLE_GUIDES_HTML, { status: 200 }),
      testCases: 10,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(guidesReport.totalityCases).toBe(10);
  });

  it('maintains SydneyPlus form/HTML and guide parser safety under arbitrary Hegel inputs', async () => {
    await hegel.testAsync(
      async (tc) => {
        const html = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const filter = tc.draw(genealogyQueryGen(), 'filter');
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 15 }), 'limit');

        const form = extractDeSydneyPlusForm(html);
        if (form !== null) {
          expect(form.searchInputName.length).toBeGreaterThan(0);
          expect(form.actionUrl).toMatch(/^https?:\/\//);
        }

        const portal = parseDeSydneyPlusHtml(html, limit);
        expect(portal.results.length).toBeLessThanOrEqual(limit);
        for (const item of portal.results) {
          expect(item.url).toMatch(/^https?:\/\//);
        }

        const guides = parseDeDigitalGuidesHtml(html, { filter, limit });
        expect(guides.length).toBeLessThanOrEqual(limit);
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
