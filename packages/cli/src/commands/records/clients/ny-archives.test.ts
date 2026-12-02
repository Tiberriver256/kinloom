import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildNysNewspapersUrl,
  parseNysedDigitalHtml,
  parseNysNewspapersHtml,
  parseNysNewspapersJson,
  runNyArchivesCommand,
} from './ny-archives.js';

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

const SAMPLE_NYSED_HTML = `<!doctype html>
<html><body>
  <div class="bResultItem">
    <div class="bResultItemImg"><a href="/Detail/objects/1001"><img src="/media/thumbs/1001.jpg" /></a></div>
    <div class="bResultItemText">
      <small><a href="/Detail/objects/1001">NYSA_A1234_001</a></small><br/>
      <a href="/Detail/objects/1001">Albany Canal Map 1882</a>
    </div>
  </div>
  <div class="bResultItem">
    <div class="bResultItemText"><a href="/Detail/objects/1002">Erie Bridge Ledger</a></div>
  </div>
  <div class="bResultItem"><span>No link</span></div>
</body></html>`;

describe('ny-archives helpers', () => {
  it('builds NYS Historic Newspapers URLs and validates year filters', () => {
    const url = buildNysNewspapersUrl({
      query: 'Arthur Alder',
      from: '1880',
      to: '1895',
      county: 'Albany',
      rows: 10,
      page: 2,
      formatJson: true,
    });
    expect(url).toContain('https://nyshistoricnewspapers.org/search/pages/results/?');
    expect(url).toContain('andtext=Arthur+Alder');
    expect(url).toContain('date1=1880');
    expect(url).toContain('date2=1895');
    expect(url).toContain('county=Albany');
    expect(url).toContain('format=json');
    expect(() => buildNysNewspapersUrl({ query: 'Albany', from: 'bad' })).toThrow(/Invalid --from/);
  });

  it('parses ChronAm-compatible JSON, HTML fallback, and NYSED Digital Collections HTML', () => {
    const jsonParsed = parseNysNewspapersJson(
      {
        totalItems: 3,
        items: [
          {
            title: 'Albany Argus',
            date: '18850412',
            county: ['Albany'],
            city: ['Albany'],
            sequence: 4,
            url: 'https://nyshistoricnewspapers.org/lccn/sn83030887/1885-04-12/ed-1/seq-4.json',
          },
          {
            id: '/lccn/sn83030887/1886-01-01/ed-1/seq-2/',
            date: '1886-01-01',
          },
          'skip-me',
        ],
      },
      10
    );
    expect(jsonParsed.total).toBe(3);
    expect(jsonParsed.results).toEqual([
      {
        title: 'Albany Argus',
        date: '1885-04-12',
        county: 'Albany',
        city: 'Albany',
        page: 4,
        url: 'https://nyshistoricnewspapers.org/lccn/sn83030887/1885-04-12/ed-1/seq-4',
      },
      {
        title: '(untitled newspaper)',
        date: '1886-01-01',
        county: null,
        city: null,
        page: null,
        url: 'https://nyshistoricnewspapers.org/lccn/sn83030887/1886-01-01/ed-1/seq-2/',
      },
    ]);
    expect(() => parseNysNewspapersJson({}, 10)).toThrow(/Unexpected NYS Historic Newspapers/);

    const htmlParsed = parseNysNewspapersHtml(
      '<div>12 results found</div><a href="/lccn/sn83030887/1885-04-12/ed-1/seq-4/">Albany Argus (1885)</a><a href="/lccn/empty">   </a>',
      5
    );
    expect(htmlParsed.total).toBe(12);
    expect(htmlParsed.results).toEqual([
      {
        title: 'Albany Argus (1885)',
        date: '1885-04-12',
        county: null,
        city: null,
        page: 4,
        url: 'https://nyshistoricnewspapers.org/lccn/sn83030887/1885-04-12/ed-1/seq-4/',
      },
    ]);

    const nysed = parseNysedDigitalHtml(SAMPLE_NYSED_HTML, 10);
    expect(nysed).toEqual([
      {
        id: 'NYSA_A1234_001',
        title: 'Albany Canal Map 1882',
        url: 'https://digitalcollections.archives.nysed.gov/Detail/objects/1001',
        thumbnail_url: 'https://digitalcollections.archives.nysed.gov/media/thumbs/1001.jpg',
      },
      {
        id: null,
        title: 'Erie Bridge Ledger',
        url: 'https://digitalcollections.archives.nysed.gov/Detail/objects/1002',
        thumbnail_url: null,
      },
    ]);
  });
});

describe('kinloom ny-archives CLI subcommands', () => {
  it('handles help, unknown subcommand, and offline urls', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('', { status: 200 }));
    expect((await runNyArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom ny-archives');

    expect((await runNyArchivesCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect((await runNyArchivesCommand(['newspapers', '--help'], ctx)).exitCode).toBe(0);
    expect((await runNyArchivesCommand(['urls', '--help'], ctx)).exitCode).toBe(0);

    stdout.length = 0;
    expect(
      (await runNyArchivesCommand(['url', 'Clara Mercer', '--from', '1890', '--county', 'Erie'], ctx))
        .exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('https://nyshistoricnewspapers.org/search/pages/results/?');

    stdout.length = 0;
    expect((await runNyArchivesCommand(['urls', '--query', 'Clara Mercer', '--json'], ctx)).exitCode).toBe(0);
    const parsed = JSON.parse(stdout.join('\n')) as { urls: { ny_state_archives_digital: string } };
    expect(parsed.urls.ny_state_archives_digital).toContain('digitalcollections.archives.nysed.gov');

    expect((await runNyArchivesCommand(['badsub'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'badsub'");
  });

  it('runs NY State Archives Digital Collections search in text and JSON modes', async () => {
    const { ctx, stdout } = makeCaptureCtx(async () => new Response(SAMPLE_NYSED_HTML, { status: 200 }));
    const res = await runNyArchivesCommand(['search', 'Albany', '--limit', '2'], ctx);
    expect(res.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('[NYSA_A1234_001] Albany Canal Map 1882');

    stdout.length = 0;
    const jsonRes = await runNyArchivesCommand(['collections', '--query', 'Albany', '--json'], ctx);
    expect(jsonRes.exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ count: 2 });

    const missingQ = await runNyArchivesCommand(['search'], ctx);
    expect(missingQ.exitCode).toBe(2);

    const botCtx = makeCaptureCtx(
      async () =>
        new Response(
          '<html><body><h1>Please confirm that you are not a robot</h1><script>grecaptcha.render()</script></body></html>',
          {
            status: 200,
          }
        )
    );
    expect((await runNyArchivesCommand(['search', 'Albany'], botCtx.ctx)).exitCode).toBe(1);
    expect(botCtx.stderr.join('\n')).toContain('anti-bot verification challenge');

    const httpErrCtx = makeCaptureCtx(async () => new Response('down', { status: 503 }));
    expect((await runNyArchivesCommand(['search', 'Albany'], httpErrCtx.ctx)).exitCode).toBe(1);
    expect(httpErrCtx.stderr.join('\n')).toContain('HTTP 503');
  });

  it('runs newspapers for JSON, HTML fallback, bot-challenge, and HTTP errors', async () => {
    const jsonCtx = makeCaptureCtx(
      async () =>
        new Response(
          JSON.stringify({
            totalItems: 1,
            items: [
              {
                title: 'Buffalo Express',
                date: '18920704',
                county: ['Erie'],
                sequence: 2,
                url: 'https://nyshistoricnewspapers.org/lccn/sn83030001/1892-07-04/ed-1/seq-2.json',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    expect(
      (
        await runNyArchivesCommand(
          ['newspapers', 'Arthur Alder', '--from', '1890', '--to', '1895'],
          jsonCtx.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(jsonCtx.stdout.join('\n')).toContain('Buffalo Express | 1892-07-04 | Erie | p.2');

    const htmlCtx = makeCaptureCtx(
      async () =>
        new Response(
          '<html><body>1 results found <a href="/lccn/sn83030001/1892-07-04/ed-1/seq-2/">Buffalo Express</a></body></html>',
          { status: 200 }
        )
    );
    expect((await runNyArchivesCommand(['news', 'Arthur Alder', '--json'], htmlCtx.ctx)).exitCode).toBe(0);
    expect(JSON.parse(htmlCtx.stdout.join('\n'))).toMatchObject({ total: 1 });

    const cfCtx = makeCaptureCtx(
      async () => new Response('<html><head><title>Just a moment...</title></head></html>', { status: 403 })
    );
    expect((await runNyArchivesCommand(['newspapers', 'Arthur Alder'], cfCtx.ctx)).exitCode).toBe(1);
    expect(cfCtx.stderr.join('\n')).toContain('anti-bot verification challenge');

    const errCtx = makeCaptureCtx(async () => new Response('down', { status: 502 }));
    expect((await runNyArchivesCommand(['newspapers', 'Arthur Alder'], errCtx.ctx)).exitCode).toBe(1);
    expect(errCtx.stderr.join('\n')).toContain('HTTP 502');

    const bareJson = parseNysNewspapersJson(
      { items: [{ title: ['Troy Times'], county: 'Rensselaer', date: '' }] },
      5
    );
    expect(bareJson.total).toBe(1);
    expect(bareJson.results[0]).toMatchObject({
      title: 'Troy Times',
      county: 'Rensselaer',
      url: 'https://nyshistoricnewspapers.org',
    });

    const bareHtml = parseNysNewspapersHtml('<a href="/lccn/sn1/1">A</a><a href="/lccn/sn2/2">B</a>', 1);
    expect(bareHtml.total).toBeNull();
    expect(bareHtml.results).toHaveLength(1);

    const noTotalCtx = makeCaptureCtx(
      async () => new Response('<a href="/lccn/sn1/1">Single</a>', { status: 200 })
    );
    expect((await runNyArchivesCommand(['newspapers', 'Single'], noTotalCtx.ctx)).exitCode).toBe(0);
    expect(noTotalCtx.stdout.join('\n')).toContain('1 shown');

    expect(parseNysedDigitalHtml(SAMPLE_NYSED_HTML, 1)).toHaveLength(1);
  });
});
