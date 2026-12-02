import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import { buildDigMichNewsUrl, parseDigMichNewsHtml, runMichiganologyCommand } from './michiganology.js';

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

const SAMPLE_VERIDIAN_HTML = `<!doctype html>
<html><body>
  <div>Showing 1 to 2 of 24 results</div>
  <ul>
    <li class="result">
      <a href="/?a=d&d=LANS19020510.1.2">Arthur Alder Farm Auction</a>
      <span class="publication">Lansing State Journal</span>
      <time>10 May 1902</time>
      <p class="snippet">Notice of auction on the Alder farmstead.</p>
    </li>
    <li class="result">
      <a href="/?a=d&d=LANS19040702.1.4">Clara Mercer Honored</a>
    </li>
    <li class="result"><span>No anchor here</span></li>
  </ul>
</body></html>`;

describe('michiganology digmichnews helpers & CLI', () => {
  it('builds Veridian search URLs and validates year filters', () => {
    const url = buildDigMichNewsUrl({ query: 'Arthur Alder', from: '1895', to: '1910', limit: 15 });
    expect(url).toContain('https://digmichnews.cmich.edu/?');
    expect(url).toContain('txq=Arthur+Alder');
    expect(url).toContain('dafdq=01%2F01%2F1895');
    expect(url).toContain('datdq=12%2F31%2F1910');
    expect(() => buildDigMichNewsUrl({ query: '  ', limit: 10 })).toThrow(
      /Missing Digital Michigan Newspapers query/
    );
    expect(() => buildDigMichNewsUrl({ query: 'Lansing', from: '19xx', limit: 10 })).toThrow(
      /Invalid --from/
    );
  });

  it('parses Veridian HTML search results cleanly', () => {
    const parsed = parseDigMichNewsHtml(SAMPLE_VERIDIAN_HTML, 1);
    expect(parsed.total).toBe(24);
    expect(parsed.results).toEqual([
      {
        title: 'Arthur Alder Farm Auction',
        publication: 'Lansing State Journal',
        date: '10 May 1902',
        snippet: 'Notice of auction on the Alder farmstead.',
        url: 'https://digmichnews.cmich.edu/?a=d&d=LANS19020510.1.2',
      },
    ]);
  });

  it('runs digmichnews help, text, JSON, bot-challenge, and HTTP error paths', async () => {
    const { ctx, stdout } = makeCaptureCtx(async () => new Response(SAMPLE_VERIDIAN_HTML, { status: 200 }));

    expect((await runMichiganologyCommand(['digmichnews', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('digmichnews.cmich.edu');

    stdout.length = 0;
    const textRes = await runMichiganologyCommand(
      ['digmichnews', '--query', 'Arthur Alder', '--from', '1900', '--to', '1910'],
      ctx
    );
    expect(textRes.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Arthur Alder Farm Auction | Lansing State Journal | 10 May 1902');
    expect(stdout.join('\n')).toContain('Notice of auction on the Alder farmstead.');

    stdout.length = 0;
    const jsonRes = await runMichiganologyCommand(
      ['digmichnews', 'Arthur Alder', '--limit', '2', '--json'],
      ctx
    );
    expect(jsonRes.exitCode).toBe(0);
    const payload = JSON.parse(stdout.join('\n')) as { total: number; results: Array<{ title: string }> };
    expect(payload.total).toBe(24);
    expect(payload.results).toHaveLength(2);

    const cfCtx = makeCaptureCtx(
      async () =>
        new Response(
          '<html><head><title>Just a moment...</title><script src="https://challenges.cloudflare.com/turnstile.js"></script></head></html>',
          {
            status: 403,
          }
        )
    );
    const cfRes = await runMichiganologyCommand(['digmichnews', 'Lansing'], cfCtx.ctx);
    expect(cfRes.exitCode).toBe(1);
    expect(cfCtx.stderr.join('\n')).toContain('anti-bot verification challenge');
    expect(cfCtx.stderr.join('\n')).toContain('https://digmichnews.cmich.edu/?');

    const errCtx = makeCaptureCtx(async () => new Response('Server error', { status: 503 }));
    const errRes = await runMichiganologyCommand(['digmichnews', 'Lansing'], errCtx.ctx);
    expect(errRes.exitCode).toBe(1);
    expect(errCtx.stderr.join('\n')).toContain('HTTP 503');
  });
});
