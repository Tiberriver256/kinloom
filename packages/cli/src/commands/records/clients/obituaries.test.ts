import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import { parseObituaryPageHtml, parseObituarySearchPayload, runObituariesCommand } from './obituaries.js';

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

const SAMPLE_MEMORIAL_HTML = `<!doctype html>
<html>
<head>
  <title>Arthur Alder Obituary - Example Funeral Home</title>
  <meta property="og:title" content="Arthur Alder (1920-1998)" />
  <meta property="og:description" content="Arthur Alder passed away peacefully in Springfield." />
  <meta property="og:image" content="/portraits/arthur-alder.jpg" />
  <script type="application/ld+json">{
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Person",
        "name": "Arthur Alder",
        "birthDate": "1920-04-02",
        "deathDate": "1998-09-14",
        "image": { "url": "https://memorial.example.org/photos/arthur-ld.jpg" }
      }
    ]
  }</script>
</head>
<body><h1>Arthur Alder</h1><article><p>Body text.</p></article></body>
</html>`;

describe('obituaries parsers', () => {
  it('extracts JSON-LD Person, OpenGraph, and portrait URLs from public memorial HTML', () => {
    const parsed = parseObituaryPageHtml(
      SAMPLE_MEMORIAL_HTML,
      'https://memorial.example.org/obituaries/arthur-alder'
    );
    expect(parsed).toEqual({
      url: 'https://memorial.example.org/obituaries/arthur-alder',
      title: 'Arthur Alder (1920-1998)',
      person_name: 'Arthur Alder',
      birth_date: '1920-04-02',
      death_date: '1998-09-14',
      excerpt: 'Arthur Alder passed away peacefully in Springfield.',
      image_urls: [
        'https://memorial.example.org/photos/arthur-ld.jpg',
        'https://memorial.example.org/portraits/arthur-alder.jpg',
      ],
    });
  });

  it('falls back to h1, body paragraph, lifespan regex, and ignores malformed JSON-LD', () => {
    const html = `<html><head><script type="application/ld+json">{invalid</script>
      <script type="application/ld+json">{"@type":"ProfilePage","mainEntity":{"@type":"Person","image":["/img1.jpg"]}}</script>
      </head><body><h1>Clara Mercer (1912-1994)</h1><main><p>${'A'.repeat(520)}</p></main></body></html>`;
    const parsed = parseObituaryPageHtml(html, 'https://memorial.example.org/clara');
    expect(parsed.person_name).toBe('Clara Mercer (1912-1994)');
    expect(parsed.birth_date).toBe('1912');
    expect(parsed.death_date).toBe('1994');
    expect(parsed.excerpt?.endsWith('...')).toBe(true);
    expect(parsed.image_urls).toEqual(['https://memorial.example.org/img1.jpg']);

    const searchParsed = parseObituarySearchPayload({
      response: {
        numFound: 1,
        docs: [
          {
            identifier: 'alder_memorial_1901',
            title: 'In Memoriam Arthur Alder',
            date: '1901-05-01',
            creator: 'Alder Society',
          },
          { identifier: 'bare_id' },
          { title: 'no_id' },
        ],
      },
    });
    expect(searchParsed.total).toBe(1);
    expect(searchParsed.results).toHaveLength(2);
    expect(() => parseObituarySearchPayload({})).toThrow(/Unexpected Internet Archive obituary/);
  });
});

describe('kinloom obituaries CLI subcommands', () => {
  it('handles help, unknown subcommand, and offline urls', async () => {
    const { ctx, stdout, stderr } = makeCaptureCtx(async () => new Response('', { status: 200 }));
    expect((await runObituariesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom obituaries');

    expect((await runObituariesCommand(['inspect', '--help'], ctx)).exitCode).toBe(0);
    expect((await runObituariesCommand(['search', '--help'], ctx)).exitCode).toBe(0);
    expect((await runObituariesCommand(['urls', '--help'], ctx)).exitCode).toBe(0);

    stdout.length = 0;
    expect(
      (
        await runObituariesCommand(
          ['url', 'Arthur Alder', '--city', 'Springfield', '--state', 'IL', '--year', '1998'],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Heritage Life Story:');
    expect(stdout.join('\n')).toContain('Dignity Memorial:');

    stdout.length = 0;
    expect((await runObituariesCommand(['urls', 'Arthur Alder', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ name: 'Arthur Alder' });

    expect((await runObituariesCommand(['bad'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'bad'");
  });

  it('runs inspect in text, JSON, bot-challenge, and HTTP error modes', async () => {
    const { ctx, stdout } = makeCaptureCtx(async () => new Response(SAMPLE_MEMORIAL_HTML, { status: 200 }));
    expect(
      (await runObituariesCommand(['inspect', 'https://memorial.example.org/obituaries/arthur-alder'], ctx))
        .exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Person: Arthur Alder');
    expect(stdout.join('\n')).toContain('Dates: 1920-04-02 .. 1998-09-14');
    expect(stdout.join('\n')).toContain('Image: https://memorial.example.org/photos/arthur-ld.jpg');

    stdout.length = 0;
    expect(
      (
        await runObituariesCommand(
          ['fetch', 'https://memorial.example.org/obituaries/arthur-alder', '--json'],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ person_name: 'Arthur Alder' });

    const cfCtx = makeCaptureCtx(
      async () =>
        new Response('<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>', {
          status: 403,
        })
    );
    expect(
      (await runObituariesCommand(['inspect', 'https://memorial.example.org/blocked'], cfCtx.ctx)).exitCode
    ).toBe(1);
    expect(cfCtx.stderr.join('\n')).toContain('will not bypass it');

    const errCtx = makeCaptureCtx(async () => new Response('gone', { status: 410 }));
    expect(
      (await runObituariesCommand(['inspect', 'https://memorial.example.org/gone'], errCtx.ctx)).exitCode
    ).toBe(1);
    expect(errCtx.stderr.join('\n')).toContain('HTTP 410');
  });

  it('runs open obituary search in text, JSON, validation error, and non-JSON error modes', async () => {
    const { ctx, stdout } = makeCaptureCtx(
      async () =>
        new Response(
          JSON.stringify({
            response: {
              numFound: 1,
              docs: [
                {
                  identifier: 'mercer_obit_1912',
                  title: 'Clara Mercer Memorial',
                  date: '1912-03-04',
                  creator: 'Press',
                },
              ],
            },
          }),
          { status: 200 }
        )
    );
    expect((await runObituariesCommand(['search', 'Clara Mercer', '--year', '1912'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('mercer_obit_1912 | Clara Mercer Memorial');

    stdout.length = 0;
    expect((await runObituariesCommand(['search', '--query', 'Clara Mercer', '--json'], ctx)).exitCode).toBe(
      0
    );
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ total: 1 });

    expect((await runObituariesCommand(['search'], ctx)).exitCode).toBe(2);
    expect((await runObituariesCommand(['search', 'Clara', '--year', '99'], ctx)).exitCode).toBe(2);

    const badCtx = makeCaptureCtx(async () => new Response('oops', { status: 200 }));
    expect((await runObituariesCommand(['search', 'Clara'], badCtx.ctx)).exitCode).toBe(1);
    expect(badCtx.stderr.join('\n')).toContain('non-JSON');

    const minimalHtml = `<html><head><title>Plain Memorial</title>
      <meta name="description" content="Plain description text." />
      <meta name="twitter:image" content="http://[::1" />
      <script type="application/ld+json">   </script>
      <script type="application/ld+json">[{"@type":"Article","description":"LD summary","image":"http://[::1"},42]</script>
    </head><body></body></html>`;
    const minimalParsed = parseObituaryPageHtml(minimalHtml, 'https://memorial.example.org/plain');
    expect(minimalParsed.title).toBe('Plain Memorial');
    expect(minimalParsed.excerpt).toBe('LD summary');
    expect(minimalParsed.image_urls).toEqual([]);

    const emptyPageCtx = makeCaptureCtx(
      async () => new Response('<html><body></body></html>', { status: 200 })
    );
    expect(
      (await runObituariesCommand(['inspect', 'https://memorial.example.org/empty'], emptyPageCtx.ctx))
        .exitCode
    ).toBe(0);
    expect(emptyPageCtx.stdout.join('\n')).toContain('Title: (unknown)');

    const bareSearchCtx = makeCaptureCtx(
      async () =>
        new Response(JSON.stringify({ response: { docs: [{ identifier: 'obit1', title: 'Notice' }] } }), {
          status: 200,
        })
    );
    expect((await runObituariesCommand(['search', 'Notice'], bareSearchCtx.ctx)).exitCode).toBe(0);
    expect(bareSearchCtx.stdout.join('\n')).toContain('- obit1 | Notice');
  });
});
