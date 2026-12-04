import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedXmlPayloadGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import { createNetemContext } from '../testing/netem.js';
import {
  buildDelpherCql,
  buildDelpherOcrUrl,
  extractDelpherUrn,
  parseDelpherOcrXml,
  parseDelpherSruXml,
  parseGemeenteJson,
  runOpenarchievenCommand,
} from './openarchieven.js';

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

const SAMPLE_DELPHER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <srw:numberOfRecords>2</srw:numberOfRecords>
  <srw:records>
    <srw:record>
      <srw:recordData>
        <dc:date>1903/05/09 00:00:00</dc:date>
        <dc:identifier>http://resolver.kb.nl/resolve?urn=ddd:010990335:mpeg21:a0080:ocr</dc:identifier>
        <dc:publisher>Rotterdamsch Nieuwsblad</dc:publisher>
        <dc:source>Koninklijke Bibliotheek</dc:source>
        <dc:title>Familiebericht Jan Bakker</dc:title>
        <dc:type>familiebericht</dc:type>
      </srw:recordData>
    </srw:record>
    <srw:record>
      <srw:recordData>
        <dc:identifier>https://example.org/direct-item</dc:identifier>
      </srw:recordData>
    </srw:record>
  </srw:records>
</srw:searchRetrieveResponse>`;

describe('openarchieven delpher & gemeente helpers', () => {
  it('builds Delpher CQL queries and validates date bounds', () => {
    expect(buildDelpherCql('Jan Bakker', {})).toBe('Jan Bakker');
    expect(buildDelpherCql('Jan Bakker', { from: '1900', to: '1910' })).toBe(
      '(Jan Bakker) and date within "1900-01-01 1910-12-31"'
    );
    expect(buildDelpherCql('Rotterdam', { from: '1903-05-01' })).toBe(
      '(Rotterdam) and date within "1903-05-01 1995-12-31"'
    );
    expect(buildDelpherCql('Rotterdam', { to: '1912-06-15' })).toBe(
      '(Rotterdam) and date within "1600-01-01 1912-06-15"'
    );
    expect(() => buildDelpherCql('   ', {})).toThrow(/Missing Delpher search query/);
    expect(() => buildDelpherCql('Rotterdam', { from: 'bad-date' })).toThrow(/Invalid --from/);
  });

  it('parses KB Delpher SRU XML and gemeentegeschiedenis JSON cleanly', () => {
    const parsed = parseDelpherSruXml(SAMPLE_DELPHER_XML);
    expect(parsed.total).toBe(2);
    expect(parsed.results).toEqual([
      {
        title: 'Familiebericht Jan Bakker',
        date: '1903-05-09',
        publisher: 'Rotterdamsch Nieuwsblad',
        article_type: 'familiebericht',
        source: 'Koninklijke Bibliotheek',
        identifier: 'http://resolver.kb.nl/resolve?urn=ddd:010990335:mpeg21:a0080:ocr',
        delpher_url:
          'https://www.delpher.nl/nl/kranten/view?coll=ddd&identifier=ddd%3A010990335%3Ampeg21%3Aa0080',
      },
      {
        title: '(untitled)',
        date: null,
        publisher: null,
        article_type: null,
        source: null,
        identifier: 'https://example.org/direct-item',
        delpher_url: 'https://example.org/direct-item',
      },
    ]);
    expect(() => parseDelpherSruXml('<not-sru/>')).toThrow(/Unexpected KB Delpher SRU/);

    const gemeente = parseGemeenteJson(
      {
        uri: 'https://gemeentegeschiedenis.nl/gemeentenaam/Rijsbergen',
        name: 'Rijsbergen',
        inProvince: 'Noord-Brabant',
        cbscode: '0841',
        amsterdamCode: '10866',
        startDate: null,
        endDate: '1997-01-01 00:00:00',
        absorbed: ['https://gemeentegeschiedenis.nl/gemeentenaam/TestHamlet'],
        absorbedBy: 'https://gemeentegeschiedenis.nl/gemeentenaam/Zundert',
        inDepartement: { nl: 'Twee Nethen', fr: 'Deux Nethes' },
      },
      'Rijsbergen'
    );
    expect(gemeente).toEqual({
      name: 'Rijsbergen',
      uri: 'https://gemeentegeschiedenis.nl/gemeentenaam/Rijsbergen',
      province: 'Noord-Brabant',
      cbs_code: '0841',
      amsterdam_code: '10866',
      start_date: null,
      end_date: '1997-01-01',
      absorbed: ['https://gemeentegeschiedenis.nl/gemeentenaam/TestHamlet'],
      absorbed_by: ['https://gemeentegeschiedenis.nl/gemeentenaam/Zundert'],
      departement: 'Twee Nethen',
    });
    expect(() => parseGemeenteJson({}, 'Nowhere')).toThrow(/Unexpected gemeentegeschiedenis/);
  });
});

describe('openarchieven delpher and gemeente subcommands', () => {
  it('supports help, text output, and JSON output for delpher', async () => {
    const requested: string[] = [];
    const { ctx, stdout } = makeCaptureCtx(async (input) => {
      requested.push(String(input));
      return new Response(SAMPLE_DELPHER_XML, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    });

    expect((await runOpenarchievenCommand(['help', 'delpher'], ctx)).exitCode).toBe(0);
    expect((await runOpenarchievenCommand(['delpher', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('open Delpher SRU API');

    stdout.length = 0;
    const textRes = await runOpenarchievenCommand(
      ['delpher', '--query', 'Jan Bakker', '--from', '1900', '--to', '1910', '--limit', '5'],
      ctx
    );
    expect(textRes.exitCode).toBe(0);
    expect(requested[0]).toContain('jsru.kb.nl/sru/sru');
    expect(requested[0]).toContain('x-collection=DDD_artikel');
    expect(stdout.join('\n')).toContain('Familiebericht Jan Bakker | 1903-05-09 | Rotterdamsch Nieuwsblad');

    stdout.length = 0;
    const jsonRes = await runOpenarchievenCommand(['delpher', 'Rotterdam', '--json'], ctx);
    expect(jsonRes.exitCode).toBe(0);
    const parsed = JSON.parse(stdout.join('\n')) as { total: number; results: Array<{ title: string }> };
    expect(parsed.total).toBe(2);
    expect(parsed.results[0]?.title).toBe('Familiebericht Jan Bakker');
  });

  it('supports help, text output, JSON output, 404, and non-JSON errors for gemeente', async () => {
    const { ctx, stdout } = makeCaptureCtx(
      async () =>
        new Response(
          JSON.stringify({
            uri: 'https://gemeentegeschiedenis.nl/gemeentenaam/Zundert',
            name: 'Zundert',
            inProvince: 'Noord-Brabant',
            cbscode: '0879',
            amsterdamCode: '11192',
            startDate: '1812-01-01 00:00:00',
            endDate: null,
            absorbed: 'https://gemeentegeschiedenis.nl/gemeentenaam/Rijsbergen',
            inDepartement: 'Twee Nethen',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );

    expect((await runOpenarchievenCommand(['help', 'gemeente'], ctx)).exitCode).toBe(0);
    expect((await runOpenarchievenCommand(['gemeente', '--help'], ctx)).exitCode).toBe(0);

    stdout.length = 0;
    const textRes = await runOpenarchievenCommand(['gemeente', 'Zundert'], ctx);
    expect(textRes.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Zundert (Noord-Brabant)');
    expect(stdout.join('\n')).toContain('Absorbed: https://gemeentegeschiedenis.nl/gemeentenaam/Rijsbergen');

    stdout.length = 0;
    const jsonRes = await runOpenarchievenCommand(['gemeente', 'Zundert', '--json'], ctx);
    expect(jsonRes.exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ name: 'Zundert', cbs_code: '0879' });

    const notFound = makeCaptureCtx(async () => new Response('missing', { status: 404 }));
    expect((await runOpenarchievenCommand(['gemeente', 'NoSuchPlace'], notFound.ctx)).exitCode).toBe(1);
    expect(notFound.stderr.join('\n')).toContain('was not found');

    const badJson = makeCaptureCtx(async () => new Response('<html>oops</html>', { status: 200 }));
    expect((await runOpenarchievenCommand(['gemeente', 'Zundert'], badJson.ctx)).exitCode).toBe(1);
    expect(badJson.stderr.join('\n')).toContain('returned non-JSON');

    const absorbedByCtx = makeCaptureCtx(
      async () =>
        new Response(
          JSON.stringify({
            uri: 'https://gemeentegeschiedenis.nl/gemeentenaam/Rijsbergen',
            name: 'Rijsbergen',
            inProvince: 'Noord-Brabant',
            endDate: '1997-01-01 00:00:00',
            absorbedBy: 'https://gemeentegeschiedenis.nl/gemeentenaam/Zundert',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    expect((await runOpenarchievenCommand(['gemeente', 'Rijsbergen'], absorbedByCtx.ctx)).exitCode).toBe(0);
    expect(absorbedByCtx.stdout.join('\n')).toContain(
      'Absorbed by: https://gemeentegeschiedenis.nl/gemeentenaam/Zundert'
    );
    expect((await runOpenarchievenCommand(['gemeente', '   '], absorbedByCtx.ctx)).exitCode).toBe(2);

    const minimalGemCtx = makeCaptureCtx(
      async () =>
        new Response(JSON.stringify({ name: 'Barendrecht' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );
    expect((await runOpenarchievenCommand(['gemeente', 'Barendrecht'], minimalGemCtx.ctx)).exitCode).toBe(0);
    expect(minimalGemCtx.stdout.join('\n')).toContain(
      'https://www.gemeentegeschiedenis.nl/gemeentenaam/Barendrecht'
    );

    const errGemCtx = makeCaptureCtx(async () => new Response('fail', { status: 500 }));
    expect((await runOpenarchievenCommand(['gemeente', 'Zundert'], errGemCtx.ctx)).exitCode).toBe(1);

    const singleRecordXml = `<?xml version="1.0" encoding="UTF-8"?>
      <srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <srw:records>
          <srw:record><srw:recordData>
            <dc:title lang="nl">Bericht</dc:title>
            <dc:title>Tweede</dc:title>
          </srw:recordData></srw:record>
        </srw:records>
      </srw:searchRetrieveResponse>`;
    const singleParsed = parseDelpherSruXml(singleRecordXml);
    expect(singleParsed.total).toBe(0);
    expect(singleParsed.results[0]).toMatchObject({ title: 'Bericht', delpher_url: null });

    const emptyXml = `<?xml version="1.0" encoding="UTF-8"?><srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/"><srw:numberOfRecords>0</srw:numberOfRecords><srw:records><srw:record/></srw:records></srw:searchRetrieveResponse>`;
    expect(parseDelpherSruXml(emptyXml)).toEqual({ total: 0, results: [] });

    const minimalDelpherCtx = makeCaptureCtx(async () => new Response(singleRecordXml, { status: 200 }));
    expect((await runOpenarchievenCommand(['delpher', 'Bericht'], minimalDelpherCtx.ctx)).exitCode).toBe(0);
    expect(minimalDelpherCtx.stdout.join('\n')).toContain('- Bericht');
  });

  it('supports books and periodicals collections, resolver.kb.nl OCR XML, and delpher-ocr subcommand', async () => {
    const booksXml = `<?xml version="1.0" encoding="UTF-8"?>
<srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <srw:numberOfRecords>1</srw:numberOfRecords>
  <srw:records>
    <srw:record>
      <srw:recordData>
        <dc:identifier>http://resolver.kb.nl/resolve?urn=MMKB18A:018244000:00396</dc:identifier>
        <dc:title>Genealogiee\u0308n van Hendrik Bakker</dc:title>
        <dc:publisher>Uitgeverij Noord</dc:publisher>
      </srw:recordData>
    </srw:record>
  </srw:records>
</srw:searchRetrieveResponse>`;

    const periodicalsXml = `<?xml version="1.0" encoding="UTF-8"?>
<srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/" xmlns:dcx="http://krait.kb.nl/coop/tel/handbook/telterms.html">
  <srw:numberOfRecords>1</srw:numberOfRecords>
  <srw:records>
    <srw:record>
      <srw:recordData>
        <dcx:pageOcrUrl>http://resolver.kb.nl/resolve?urn=MMKNTB01:001436020:00023:ocr</dcx:pageOcrUrl>
        <dcx:recordIdentifier>001436020</dcx:recordIdentifier>
        <dcx:sequentialPageNumber>23</dcx:sequentialPageNumber>
      </srw:recordData>
    </srw:record>
  </srw:records>
</srw:searchRetrieveResponse>`;

    const sampleOcrXml = `<?xml version="1.0" encoding="UTF-8"?>
<text>
  <title>Familiebericht Coo\u0308rdinatie</title>
  <p>Hendrik Bakker en Clara Vance uit &apos;s-Gravenhage, 1903.</p>
  <p>Geboorte van een zoon met ë, ï, é en ü.</p>
</text>`;

    expect(extractDelpherUrn('ddd:010990335:mpeg21:a0080')).toBe('ddd:010990335:mpeg21:a0080');
    expect(extractDelpherUrn('ddd:010990335:mpeg21:a0080:ocr')).toBe('ddd:010990335:mpeg21:a0080');
    expect(extractDelpherUrn('http://resolver.kb.nl/resolve?urn=MMKB18A:018244000:00396:ocr')).toBe(
      'MMKB18A:018244000:00396'
    );
    expect(
      extractDelpherUrn(
        'https://www.delpher.nl/nl/kranten/view?coll=ddd&identifier=ddd%3A010990335%3Ampeg21%3Aa0080'
      )
    ).toBe('ddd:010990335:mpeg21:a0080');
    expect(extractDelpherUrn('https://example.org/no-urn')).toBeNull();
    expect(extractDelpherUrn('../etc/passwd')).toBeNull();
    expect(extractDelpherUrn('   ')).toBeNull();
    expect(buildDelpherOcrUrl('MMKB18A:018244000:00396')).toEqual({
      urn: 'MMKB18A:018244000:00396',
      url: 'https://resolver.kb.nl/resolve?urn=MMKB18A:018244000:00396:ocr',
    });
    expect(() => buildDelpherOcrUrl('bad-urn')).toThrow(/Invalid Delpher URN/);
    expect(() => buildDelpherCql('Rotterdam', { from: '1920', to: '1850' })).toThrow(/Invalid date range/);

    const ocrDoc = parseDelpherOcrXml(sampleOcrXml);
    expect(ocrDoc.title).toBe('Familiebericht Coördinatie');
    expect(ocrDoc.paragraphs).toEqual([
      "Hendrik Bakker en Clara Vance uit 's-Gravenhage, 1903.",
      'Geboorte van een zoon met ë, ï, é en ü.',
    ]);
    expect(ocrDoc.text).toContain('Familiebericht Coördinatie\n\nHendrik Bakker');

    expect(parseDelpherOcrXml('<text>Enkele regel met e\u0301</text>')).toEqual({
      title: null,
      paragraphs: ['Enkele regel met é'],
      text: 'Enkele regel met é',
    });
    expect(parseDelpherOcrXml('<text/>')).toEqual({ title: null, paragraphs: [], text: '' });
    expect(parseDelpherOcrXml('<text><section>Los blok</section></text>')).toEqual({
      title: null,
      paragraphs: ['Los blok'],
      text: 'Los blok',
    });
    expect(
      parseDelpherOcrXml(
        '<text lang="nl"><title>Kop</title><p><span lang="nl">Eerste</span><span>Tweede</span></p><p> </p><p>Derde\u0007tekst</p></text>'
      )
    ).toEqual({
      title: 'Kop',
      paragraphs: ['Eerste Tweede', 'Derdetekst'],
      text: 'Kop\n\nEerste Tweede\n\nDerdetekst',
    });
    expect(parseDelpherOcrXml('<text lang="nl"><title>Alleen titel</title></text>')).toEqual({
      title: 'Alleen titel',
      paragraphs: [],
      text: 'Alleen titel',
    });
    expect(extractDelpherUrn(null)).toBeNull();
    expect(extractDelpherUrn('http://[::1')).toBeNull();
    expect(() => parseDelpherOcrXml('')).toThrow(/empty OCR XML/);
    expect(() => parseDelpherOcrXml('<!DOCTYPE html><html><body>502</body></html>')).toThrow(/HTML instead/);
    expect(() => parseDelpherOcrXml('<text><p>truncated')).toThrow(/truncated or malformed/);
    expect(() => parseDelpherOcrXml('<other>nope</other>')).toThrow(/truncated or malformed/);
    expect(() => parseDelpherOcrXml('<wrapper><text>nested</text></wrapper>')).toThrow(/missing <text> root/);

    const diagXml = `<?xml version="1.0" encoding="UTF-8"?>
<srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/" xmlns:diag="http://www.loc.gov/zing/srw/diagnostic/">
  <srw:numberOfRecords>0</srw:numberOfRecords>
  <srw:diagnostics>
    <diag:diagnostic><diag:details>Collection UNKNOWN does not exist.</diag:details></diag:diagnostic>
    <diag:diagnostic><diag:message>Fallback</diag:message></diag:diagnostic>
  </srw:diagnostics>
</srw:searchRetrieveResponse>`;
    expect(() => parseDelpherSruXml(diagXml)).toThrow(/Collection UNKNOWN does not exist/);
    const diagMsgXml = `<?xml version="1.0" encoding="UTF-8"?>
<srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/" xmlns:diag="http://www.loc.gov/zing/srw/diagnostic/">
  <srw:diagnostics><diag:diagnostic><diag:message>General system error</diag:message></diag:diagnostic></srw:diagnostics>
</srw:searchRetrieveResponse>`;
    expect(() => parseDelpherSruXml(diagMsgXml)).toThrow(/General system error/);
    const recIdOnlyXml = `<?xml version="1.0" encoding="UTF-8"?>
<srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/" xmlns:dcx="http://krait.kb.nl/coop/tel/handbook/telterms.html">
  <srw:numberOfRecords>1</srw:numberOfRecords>
  <srw:records><srw:record><srw:recordData><dcx:recordIdentifier>998877</dcx:recordIdentifier></srw:recordData></srw:record></srw:records>
</srw:searchRetrieveResponse>`;
    expect(parseDelpherSruXml(recIdOnlyXml, 'periodicals').results[0]?.title).toBe('Record 998877');
    expect(() => parseDelpherSruXml('')).toThrow(/empty body/);
    expect(() => parseDelpherSruXml('<html><body>error</body></html>')).toThrow(/received HTML/);

    const requested: string[] = [];
    const { ctx, stdout } = makeCaptureCtx(async (input) => {
      const url = String(input);
      requested.push(url);
      if (url.includes('x-collection=BOEKEN_pagina')) {
        return new Response(booksXml, { status: 200, headers: { 'content-type': 'application/xml' } });
      }
      if (url.includes('x-collection=DTS_pagina')) {
        return new Response(periodicalsXml, { status: 200, headers: { 'content-type': 'application/xml' } });
      }
      if (url.includes('resolver.kb.nl/resolve?urn=MMKB18A:018244000:00396:ocr')) {
        return new Response(sampleOcrXml, { status: 200, headers: { 'content-type': 'application/xml' } });
      }
      if (url.includes('resolver.kb.nl/resolve?urn=MMKNTB01:001436020:00023:ocr')) {
        return new Response('missing', { status: 404 });
      }
      return new Response(SAMPLE_DELPHER_XML, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    });

    const booksRes = await runOpenarchievenCommand(
      ['delpher', '--query', 'Hendrik Bakker', '--collection', 'books', '--ocr', '--json'],
      ctx
    );
    expect(booksRes.exitCode).toBe(0);
    const booksJson = JSON.parse(stdout.join('\n')) as {
      collection: string;
      sru_collection: string;
      results: Array<{ title: string; delpher_url: string; ocr_text: string }>;
    };
    expect(booksJson.collection).toBe('books');
    expect(booksJson.sru_collection).toBe('BOEKEN_pagina');
    expect(booksJson.results[0]?.title).toBe('Genealogieën van Hendrik Bakker');
    expect(booksJson.results[0]?.delpher_url).toBe(
      'https://www.delpher.nl/nl/boeken/view?coll=boeken&identifier=MMKB18A%3A018244000%3A00396'
    );
    expect(booksJson.results[0]?.ocr_text).toContain('Familiebericht Coördinatie');

    stdout.length = 0;
    const booksTextRes = await runOpenarchievenCommand(
      ['delpher', '--query', 'Hendrik Bakker', '--collection', 'books', '--ocr'],
      ctx
    );
    expect(booksTextRes.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('KB Delpher SRU (BOEKEN_pagina): 1 book pages found');
    expect(stdout.join('\n')).toContain('OCR: Familiebericht Coördinatie');

    stdout.length = 0;
    const perRes = await runOpenarchievenCommand(
      ['delpher', '--query', 'Rotterdam', '--collection', 'periodicals', '--ocr'],
      ctx
    );
    expect(perRes.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Record 001436020 (p. 23)');
    expect(stdout.join('\n')).toContain('https://www.delpher.nl/nl/tijdschriften/view?coll=dts&identifier=');
    expect(stdout.join('\n')).toContain('OCR error:');

    stdout.length = 0;
    expect((await runOpenarchievenCommand(['help', 'delpher-ocr'], ctx)).exitCode).toBe(0);
    expect((await runOpenarchievenCommand(['delpher-ocr', '--help'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('resolver.kb.nl');

    stdout.length = 0;
    const ocrJsonRes = await runOpenarchievenCommand(
      ['delpher-ocr', 'MMKB18A:018244000:00396', '--json'],
      ctx
    );
    expect(ocrJsonRes.exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      urn: 'MMKB18A:018244000:00396',
      ocr_url: 'https://resolver.kb.nl/resolve?urn=MMKB18A:018244000:00396:ocr',
      title: 'Familiebericht Coördinatie',
    });

    stdout.length = 0;
    const ocrTextRes = await runOpenarchievenCommand(['delpher-ocr', 'MMKB18A:018244000:00396'], ctx);
    expect(ocrTextRes.exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Hendrik Bakker en Clara Vance');

    const badUrn = await runOpenarchievenCommand(['delpher-ocr', 'not-a-valid-urn'], ctx);
    expect(badUrn.exitCode).toBe(2);
    expect(requested.some((u) => u.includes('x-collection=DTS_pagina'))).toBe(true);

    // delpher --ocr with mixed hits (one with URN, one direct URL without URN) + empty OCR text branch
    const emptyOcrCtx = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url.includes('resolver.kb.nl')) {
        return new Response('<text/>', { status: 200, headers: { 'content-type': 'application/xml' } });
      }
      return new Response(SAMPLE_DELPHER_XML, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    });
    const mixedOcr = await runOpenarchievenCommand(
      ['delpher', 'Rotterdam', '--ocr', '--json'],
      emptyOcrCtx.ctx
    );
    expect(mixedOcr.exitCode).toBe(0);
    const mixedParsed = JSON.parse(emptyOcrCtx.stdout.join('\n')) as {
      results: Array<{ ocr_text: string | null }>;
    };
    expect(mixedParsed.results[0]?.ocr_text).toBe('');
    expect(mixedParsed.results[1]?.ocr_text).toBeNull();

    emptyOcrCtx.stdout.length = 0;
    const emptyOcrText = await runOpenarchievenCommand(
      ['delpher-ocr', 'ddd:010990335:mpeg21:a0080'],
      emptyOcrCtx.ctx
    );
    expect(emptyOcrText.exitCode).toBe(0);
    expect(emptyOcrCtx.stdout.join('\n')).toBe('(empty OCR text)');

    // AntiBotChallengeError on resolver.kb.nl propagates out of delpher --ocr immediately.
    const cfResolverEnv = createNetemContext({
      baseFetch: async (input) => {
        if (String(input).includes('jsru.kb.nl')) {
          return new Response(SAMPLE_DELPHER_XML, {
            status: 200,
            headers: { 'content-type': 'application/xml' },
          });
        }
        return new Response('<html><head><title>Just a moment...</title></head></html>', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge', 'content-type': 'text/html' },
        });
      },
    });
    const cfOcrAbort = await runOpenarchievenCommand(['delpher', 'Rotterdam', '--ocr'], cfResolverEnv.ctx);
    expect(cfOcrAbort.exitCode).toBe(1);
    expect(cfResolverEnv.calls).toHaveLength(2);
    expect(cfResolverEnv.stderr.join('\n')).toMatch(/cloudflare|anti-bot/i);
  });
});

describe('openarchieven delpher Hegel + NetEm property tests', () => {
  it('passes totality, bounded retries, secret hygiene, and Cloudflare 403 compliance for delpher', async () => {
    const report = await runClientHegelNetemSuite({
      name: 'openarchieven-delpher',
      handler: runOpenarchievenCommand,
      buildArgs: (query, years) => [
        'delpher',
        '--query',
        query,
        '--collection',
        'articles',
        '--from',
        String(years.from),
        '--to',
        String(years.to),
        '--json',
      ],
      probeArgs: ['delpher', '--query', 'Alden Mercer', '--collection', 'books', '--json'],
      baseFetch: async () =>
        new Response(SAMPLE_DELPHER_XML, {
          status: 200,
          headers: { 'content-type': 'application/xml' },
        }),
      testCases: 20,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(report.totalityCases).toBe(20);
    expect(report.antiBotCases).toBe(10);
  });

  it('passes totality, bounded retries, secret hygiene, and Cloudflare 403 compliance for delpher-ocr', async () => {
    const validOcr =
      '<?xml version="1.0" encoding="UTF-8"?><text><title>Alden Mercer</title><p>Bericht voor Hendrik Bakker.</p></text>';
    const report = await runClientHegelNetemSuite({
      name: 'openarchieven-delpher-ocr',
      handler: runOpenarchievenCommand,
      buildArgs: (query) => ['delpher-ocr', query || 'ddd:010990335:mpeg21:a0080', '--json'],
      probeArgs: ['delpher-ocr', 'ddd:010990335:mpeg21:a0080', '--json'],
      baseFetch: async () =>
        new Response(validOcr, {
          status: 200,
          headers: { 'content-type': 'application/xml' },
        }),
      testCases: 20,
      maxRetryCalls: 6,
      maxAntiBotCalls: 1,
    });
    expect(report.totalityCases).toBe(20);
    expect(report.antiBotCases).toBe(10);
  });

  it('handles broken XML, Dutch diacritics, and Cloudflare/WAF challenges cleanly across Hegel samples', async () => {
    const dutchDiacriticGen = gs.text({
      minSize: 1,
      maxSize: 28,
      alphabet: 'HendrikBakkerClaraVanceëïéèöüäáóúijIJ\u0308\u0301 -\'"',
    });

    await hegel.testAsync(
      async (tc) => {
        const brokenXml = tc.draw(corruptedXmlPayloadGen(), 'brokenXml');
        const env = createNetemContext({
          baseFetch: async () =>
            new Response(brokenXml, {
              status: 200,
              headers: { 'content-type': 'application/xml' },
            }),
        });
        const res = await runOpenarchievenCommand(
          ['delpher', '--query', 'Hendrik Bakker', '--json'],
          env.ctx
        );
        expect(res.exitCode === 0 || res.exitCode === 1).toBe(true);

        const ocrEnv = createNetemContext({
          baseFetch: async () =>
            new Response(brokenXml, {
              status: 200,
              headers: { 'content-type': 'application/xml' },
            }),
        });
        const ocrRes = await runOpenarchievenCommand(
          ['delpher-ocr', 'ddd:010990335:mpeg21:a0080', '--json'],
          ocrEnv.ctx
        );
        expect(ocrRes.exitCode === 0 || ocrRes.exitCode === 1).toBe(true);
      },
      buildHegelSettings({ testCases: 20 })
    );

    await hegel.testAsync(
      async (tc) => {
        const name = tc.draw(dutchDiacriticGen, 'dutchName').replace(/[<>&]/g, '');
        const ocrXml = `<?xml version="1.0" encoding="UTF-8"?><text><title>${name}</title><p>${name} te Rotterdam</p></text>`;
        const parsed = parseDelpherOcrXml(ocrXml);
        expect(parsed.text).toBe(parsed.text.normalize('NFC'));
        expect(parsed.text).toContain('Rotterdam');
      },
      buildHegelSettings({ testCases: 20 })
    );

    // Cloudflare 403 on resolver.kb.nl aborts delpher --ocr immediately without retry/bypass.
    const cfOcrEnv = createNetemContext({
      faults: [{ kind: 'cloudflare_challenge', status: 403 }],
      onExhausted: 'repeat_last',
      baseFetch: async (input) => {
        if (String(input).includes('jsru.kb.nl')) {
          return new Response(SAMPLE_DELPHER_XML, {
            status: 200,
            headers: { 'content-type': 'application/xml' },
          });
        }
        return new Response('', { status: 200 });
      },
    });
    const cfSruRes = await runOpenarchievenCommand(['delpher', '--query', 'Hendrik Bakker'], cfOcrEnv.ctx);
    expect(cfSruRes.exitCode).toBe(1);
    expect(cfOcrEnv.calls).toHaveLength(1);
    expect(cfOcrEnv.stderr.join('\n')).toMatch(/cloudflare|anti-bot/i);

    const wafGemEnv = createNetemContext({
      faults: [{ kind: 'waf_challenge_202' }],
      onExhausted: 'repeat_last',
    });
    const wafGemRes = await runOpenarchievenCommand(['gemeente', 'Zundert'], wafGemEnv.ctx);
    expect(wafGemRes.exitCode).toBe(1);
    expect(wafGemEnv.calls).toHaveLength(1);
    expect(wafGemEnv.stderr.join('\n')).toMatch(/waf|anti-bot/i);
  });
});
