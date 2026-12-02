import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildDelpherCql,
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
});
