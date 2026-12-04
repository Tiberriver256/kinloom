import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { createRecordContext } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  corruptedXmlPayloadGen,
  genealogyQueryGen,
  historicalYearRangeGen,
  runClientHegelNetemSuite,
} from '../testing/hegelArbitraries.js';
import {
  buildNationaalOaiUrl,
  buildRotterdamSearchUrl,
  buildZeelandSearchUrl,
  DEFAULT_ZEELAND_MIADT,
  NL_ACTOREN_OAI_URL,
  NL_ARCHIEVEN_BASE,
  NL_NATIONAAL_OAI_URL,
  NL_ROTTERDAM_BASE,
  NL_ZEEUWS_ARCHIEF_BASE,
  parseMaisFlexisHtml,
  parseOaiPmhXml,
  parseRotterdamSearchHtml,
  runNlArchivesCommand,
} from './nl-archives.js';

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

const SAMPLE_ZEELAND_HTML = `<!DOCTYPE html>
<html><body>
  <script>
    mi_params['miadt']="239";
    mi_params['miq']="5573811305";
    mi_params['mihits']="42";
  </script>
  <div id="mi_hits"><span class="mi_hits_count">42</span></div>
  <div class="mi_resultset">
    <div class="mi_result_item">
      <span class="mi_record_id">ZA-25-1848</span>
      <h3 class="mi_title"><a href="/onderzoek-het-zelf/archief/?mivast=239&amp;mires=101">Huwelijksakte Hendrik Bakker &amp; Clara Vance</a></h3>
      <span class="mi_date">1848-05-12</span>
      <span class="mi_place">Middelburg</span>
      <span class="mi_collection">Burgerlijke Stand Zeeland</span>
      <p class="mi_snippet">Huwelijk te Middelburg tussen Hendrik Bakker en Clara Vance.</p>
    </div>
    <div class="mi_result_item">
      <h3 class="mi_title"><a href="/onderzoek-het-zelf/archief/?mivast=239&amp;mires=101">Huwelijksakte Hendrik Bakker &amp; Clara Vance</a></h3>
    </div>
    <div class="mi_result_item">
      <a href="/onderzoek-het-zelf/archief/?mivast=239&amp;miid=202">Doopregister Alden Mercer</a>
    </div>
    <div class="mi_result_item">
      <a href="javascript:void(0)">Ignore JS link</a>
    </div>
    <div class="mi_result_item">
      <a href="#top">   </a>
    </div>
  </div>
</body></html>`;

const SAMPLE_ARCHIEVEN_LINK_ONLY_HTML = `<!DOCTYPE html>
<html><body>
  <div>1.250 resultaten gevonden</div>
  <nav class="mi_pager"><a href="/nl/zoeken?mivast=0&amp;mires=999">Volgende</a></nav>
  <div class="mi_body">
    <a href="/nl/zoeken?mivast=0&amp;miadt=239&amp;miview=ldt&amp;mires=303">Geboorteakte Hendrik Bakker (Vlissingen)</a>
    <a href="/nl/zoeken?mivast=0&amp;miadt=239&amp;miview=ldt&amp;mires=303">Duplicate</a>
    <a href="/nl/zoeken?mivast=0&amp;mires=304">ab</a>
    <a href="/nl/help">Ignore help</a>
    <a href="mailto:archive@example.org?mires=1">Mail</a>
    <a href="ftp://archive.example.org/?mires=2">FTP</a>
  </div>
</body></html>`;

const SAMPLE_ROTTERDAM_HTML = `<!DOCTYPE html>
<html><body>
  <div class="view__header">
    <div class="search-results__count">1 - 10 van 20 lokale zoekresultaten.</div>
  </div>
  <ul class="search-results__ul">
    <li class="search-results__li" data-entity-uuid="rot-uuid-001">
      <article class="node node--page node--search-result">
        <h3 class="search-result__title"><a href="/collecties/bevolkingsregister-bakker">Bevolkingsregister Rotterdam — Hendrik Bakker</a></h3>
        <span class="search-result__date">1880-1895</span>
        <span class="search-result__type">Bevolkingsregister</span>
        <div class="field field--search-api-excerpt"><p>Gezinskaart Hendrik Bakker en Clara Vance aan de Delfshaven.</p></div>
      </article>
    </li>
    <li class="search-results__li">
      <article class="node node--search-result" data-entity-uuid="rot-uuid-002">
        <h3 class="search-result__title"><a href="/collecties/bevolkingsregister-bakker">Duplicate URL</a></h3>
      </article>
    </li>
    <li class="search-results__li">
      <article class="node node--search-result" data-entity-uuid="rot-uuid-003">
        <h3 class="search-result__title"><a href="/collecties/notarieel-mercer">Notarieel Archief Alden Mercer</a></h3>
      </article>
    </li>
    <li class="search-results__li">
      <article class="node node--search-result">
        <h3 class="search-result__title"><a href="tel:0102675555">Ignore Tel</a></h3>
      </article>
    </li>
  </ul>
</body></html>`;

const SAMPLE_OAI_IDENTIFY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <responseDate>2026-04-01T10:00:00Z</responseDate>
  <request verb="Identify">${NL_NATIONAAL_OAI_URL}</request>
  <Identify>
    <repositoryName>Nationaal Archief</repositoryName>
    <baseURL>${NL_NATIONAAL_OAI_URL}</baseURL>
    <protocolVersion>2.0</protocolVersion>
    <earliestDatestamp>2024-02-26T13:06:19Z</earliestDatestamp>
    <granularity>YYYY-MM-DDThh:mm:ssZ</granularity>
    <description>Dutch National Archives OAI-PMH service</description>
  </Identify>
</OAI-PMH>`;

const SAMPLE_OAI_SETS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <responseDate>2026-04-01T10:00:00Z</responseDate>
  <ListSets>
    <set><setSpec>2.13.04</setSpec><setName>Stamboeken Onderofficieren en Manschappen</setName></set>
    <set><setSpec>2.13.09</setSpec><setName>2.13.09</setName></set>
    <resumptionToken>tok_sets_2</resumptionToken>
  </ListSets>
</OAI-PMH>`;

const SAMPLE_OAI_FORMATS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <responseDate>2026-04-01T10:00:00Z</responseDate>
  <ListMetadataFormats>
    <metadataFormat>
      <metadataPrefix>oai_ead</metadataPrefix>
      <schema>http://www.loc.gov/ead/ead.xsd</schema>
      <metadataNamespace>urn:isbn:1-931666-22-9</metadataNamespace>
    </metadataFormat>
    <metadataFormat>
      <metadataPrefix>oai_dc</metadataPrefix>
      <schema>http://www.openarchives.org/OAI/2.0/oai_dc.xsd</schema>
      <metadataNamespace>http://www.openarchives.org/OAI/2.0/oai_dc/</metadataNamespace>
    </metadataFormat>
  </ListMetadataFormats>
</OAI-PMH>`;

const SAMPLE_OAI_IDENTIFIERS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <responseDate>2026-04-01T10:00:00Z</responseDate>
  <ListIdentifiers>
    <header status="deleted">
      <identifier>3.04.07.89</identifier>
      <datestamp>2024-10-21T12:35:05Z</datestamp>
      <setSpec>EAD_ALL</setSpec>
    </header>
    <header>
      <identifier>2.13.04</identifier>
      <datestamp>2025-01-12T08:00:00Z</datestamp>
      <setSpec>2.13.04</setSpec>
    </header>
    <resumptionToken completeListSize="500">tok_ids_2</resumptionToken>
  </ListIdentifiers>
</OAI-PMH>`;

const SAMPLE_OAI_RECORDS_MIXED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <responseDate>2026-04-01T10:00:00Z</responseDate>
  <ListRecords>
    <record>
      <header>
        <identifier>NL-HaNA_2.13.04_stamboek_001</identifier>
        <datestamp>2025-02-01T10:00:00Z</datestamp>
        <setSpec>2.13.04</setSpec>
      </header>
      <metadata>
        <oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Stamboek Infanterie — Hendrik Bakker</dc:title>
          <dc:creator>Ministerie van Oorlog</dc:creator>
          <dc:date>1865</dc:date>
          <dc:description>Militair stamboek vermeldende Hendrik Bakker.</dc:description>
          <dc:subject>Stamboeken</dc:subject>
          <dc:identifier>https://www.nationaalarchief.nl/onderzoeken/archief/2.13.04</dc:identifier>
        </oai_dc:dc>
      </metadata>
    </record>
    <record>
      <header>
        <identifier>NL-HaNA_2-20-46_rdf_002</identifier>
        <datestamp>2024-02-26T13:06:19Z</datestamp>
        <setSpec>2-20-46ntfoto</setSpec>
      </header>
      <metadata>
        <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dct="http://purl.org/dc/terms/" xmlns:edm="http://www.europeana.eu/schemas/edm/" xmlns:nao="https://archief.nl/def/ontologie/" xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#" xmlns:skos="http://www.w3.org/2004/02/skos/core#">
          <nao:Recordaggregatie rdf:about="https://archief.nl/doc/fotorecord/002">
            <dct:title>Havengezicht Rotterdam (Clara Vance)</dct:title>
            <dct:created>1892</dct:created>
            <dct:creator>
              <nao:Agent>
                <skos:prefLabel>Publiek Domein Fotograaf</skos:prefLabel>
              </nao:Agent>
            </dct:creator>
            <edm:hasView>
              <edm:WebResource rdf:about="https://service.archief.nl/gaf/api/file/v1/thumb/002">
                <rdfs:label>Scan 002</rdfs:label>
                <nao:webserviceIIIF rdf:resource="https://service.archief.nl/iip/002.jp2/info.json"/>
              </edm:WebResource>
            </edm:hasView>
          </nao:Recordaggregatie>
        </rdf:RDF>
      </metadata>
    </record>
    <record>
      <header>
        <identifier>NL-HaNA_ead_003</identifier>
        <datestamp>2025-03-01T00:00:00Z</datestamp>
      </header>
      <metadata>
        <ead>
          <archdesc>
            <did>
              <unittitle>Inventaris Archief Alden Mercer</unittitle>
              <unitdate>1810-1850</unitdate>
              <origination>Alden Mercer</origination>
            </did>
          </archdesc>
        </ead>
      </metadata>
    </record>
    <resumptionToken>tok_rec_2</resumptionToken>
  </ListRecords>
</OAI-PMH>`;

const SAMPLE_OAI_GET_EAC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <responseDate>2026-04-01T10:00:00Z</responseDate>
  <GetRecord>
    <record>
      <header>
        <identifier>actor-001</identifier>
        <datestamp>2025-05-01T10:00:00Z</datestamp>
      </header>
      <metadata>
        <eac-cpf>
          <control>
            <recordId>actor-001</recordId>
            <otherRecordId>https://hdl.handle.net/10648/actor-001</otherRecordId>
          </control>
          <cpfDescription>
            <identity>
              <nameEntry><part>Hendrik</part><part>Bakker</part></nameEntry>
              <nameEntry><part>H. Bakker</part></nameEntry>
            </identity>
            <description>
              <existDates><dateRange><fromDate>1820</fromDate><toDate>1891</toDate></dateRange></existDates>
              <biogHist><p>Archival authority entry for Hendrik Bakker.</p></biogHist>
            </description>
          </cpfDescription>
        </eac-cpf>
      </metadata>
    </record>
  </GetRecord>
</OAI-PMH>`;

const SAMPLE_OAI_NO_RECORDS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <responseDate>2026-04-01T10:00:00Z</responseDate>
  <error code="noRecordsMatch">No matching records for set.</error>
</OAI-PMH>`;

const SAMPLE_OAI_ERROR_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <responseDate>2026-04-01T10:00:00Z</responseDate>
  <error code="cannotDisseminateFormat">Metadata prefix not supported.</error>
</OAI-PMH>`;

describe('nl-archives URL builders and parsers', () => {
  it('builds Zeeland/Archieven, Rotterdam, and Nationaal OAI-PMH URLs accurately', () => {
    const zeeuwsUrl = buildZeelandSearchUrl({
      query: 'Hendrik Bakker',
      source: 'zeeuws',
      place: 'Middelburg',
      from: 1820,
      to: 1890,
      start: 10,
    });
    expect(zeeuwsUrl).toContain(`${NL_ZEEUWS_ARCHIEF_BASE}/onderzoek-het-zelf/archief/`);
    expect(zeeuwsUrl).toContain(`mivast=${DEFAULT_ZEELAND_MIADT}`);
    expect(zeeuwsUrl).toContain('mizk_alle=Hendrik+Bakker');
    expect(zeeuwsUrl).toContain('mizk_plaats=Middelburg');
    expect(zeeuwsUrl).toContain('mibj=1820');
    expect(zeeuwsUrl).toContain('miej=1890');
    expect(zeeuwsUrl).toContain('mistart=10');

    const archievenUrl = buildZeelandSearchUrl({
      query: 'Clara Vance',
      source: 'archieven',
      archiveId: 239,
    });
    expect(archievenUrl).toContain(`${NL_ARCHIEVEN_BASE}/nl/zoeken`);
    expect(archievenUrl).toContain('mivast=0');
    expect(archievenUrl).toContain('miview=tbl');

    expect(buildRotterdamSearchUrl('Hendrik Bakker', 1)).toBe(
      `${NL_ROTTERDAM_BASE}/zoeken?searchtext=Hendrik+Bakker`
    );
    expect(buildRotterdamSearchUrl('Hendrik Bakker', 3)).toBe(
      `${NL_ROTTERDAM_BASE}/zoeken?searchtext=Hendrik+Bakker&page=2`
    );

    expect(
      buildNationaalOaiUrl({
        endpoint: 'archive',
        verb: 'ListRecords',
        set: '2.13.04',
        from: '2024-01-01',
        until: '2025-12-31',
      })
    ).toBe(
      `${NL_NATIONAAL_OAI_URL}?verb=ListRecords&metadataPrefix=oai_dc&set=2.13.04&from=2024-01-01&until=2025-12-31`
    );

    expect(
      buildNationaalOaiUrl({
        endpoint: 'actoren',
        verb: 'GetRecord',
        identifier: 'actor-001',
      })
    ).toBe(`${NL_ACTOREN_OAI_URL}?verb=GetRecord&identifier=actor-001&metadataPrefix=eac-cpf`);

    expect(
      buildNationaalOaiUrl({
        endpoint: 'archive',
        verb: 'ListRecords',
        resumptionToken: 'tok_2',
      })
    ).toBe(`${NL_NATIONAAL_OAI_URL}?verb=ListRecords&resumptionToken=tok_2`);

    expect(() => buildNationaalOaiUrl({ endpoint: 'archive', verb: 'GetRecord' })).toThrow(
      /requires --identifier/
    );
  });

  it('parses Mais-Flexis HTML cards and link fallback accurately', () => {
    const parsed = parseMaisFlexisHtml(SAMPLE_ZEELAND_HTML, NL_ZEEUWS_ARCHIEF_BASE, 10);
    expect(parsed.total).toBe(42);
    expect(parsed.archive_id).toBe('239');
    expect(parsed.query_id).toBe('5573811305');
    expect(parsed.results).toEqual([
      {
        record_id: 'ZA-25-1848',
        title: 'Huwelijksakte Hendrik Bakker & Clara Vance',
        date: '1848-05-12',
        place: 'Middelburg',
        collection: 'Burgerlijke Stand Zeeland',
        snippet: 'Huwelijk te Middelburg tussen Hendrik Bakker en Clara Vance.',
        url: `${NL_ZEEUWS_ARCHIEF_BASE}/onderzoek-het-zelf/archief/?mivast=239&mires=101`,
      },
      {
        record_id: '202',
        title: 'Doopregister Alden Mercer',
        date: null,
        place: null,
        collection: null,
        snippet: null,
        url: `${NL_ZEEUWS_ARCHIEF_BASE}/onderzoek-het-zelf/archief/?mivast=239&miid=202`,
      },
    ]);
    expect(parseMaisFlexisHtml(SAMPLE_ZEELAND_HTML, NL_ZEEUWS_ARCHIEF_BASE, 1).results).toHaveLength(1);

    const fallback = parseMaisFlexisHtml(SAMPLE_ARCHIEVEN_LINK_ONLY_HTML, NL_ARCHIEVEN_BASE, 5);
    expect(fallback.total).toBe(1250);
    expect(fallback.results).toEqual([
      {
        record_id: '303',
        title: 'Geboorteakte Hendrik Bakker (Vlissingen)',
        date: null,
        place: null,
        collection: null,
        snippet: null,
        url: `${NL_ARCHIEVEN_BASE}/nl/zoeken?mivast=0&miadt=239&miview=ldt&mires=303`,
      },
    ]);
    expect(parseMaisFlexisHtml(SAMPLE_ARCHIEVEN_LINK_ONLY_HTML, NL_ARCHIEVEN_BASE, 0).results).toHaveLength(
      0
    );
  });

  it('parses Stadsarchief Rotterdam search HTML', () => {
    const parsed = parseRotterdamSearchHtml(SAMPLE_ROTTERDAM_HTML, 10);
    expect(parsed.total).toBe(20);
    expect(parsed.results).toEqual([
      {
        record_id: 'rot-uuid-001',
        title: 'Bevolkingsregister Rotterdam — Hendrik Bakker',
        date: '1880-1895',
        place: 'Rotterdam',
        collection: 'Bevolkingsregister',
        snippet: 'Gezinskaart Hendrik Bakker en Clara Vance aan de Delfshaven.',
        url: `${NL_ROTTERDAM_BASE}/collecties/bevolkingsregister-bakker`,
      },
      {
        record_id: 'rot-uuid-003',
        title: 'Notarieel Archief Alden Mercer',
        date: null,
        place: 'Rotterdam',
        collection: null,
        snippet: null,
        url: `${NL_ROTTERDAM_BASE}/collecties/notarieel-mercer`,
      },
    ]);
    expect(parseRotterdamSearchHtml(SAMPLE_ROTTERDAM_HTML, 1).results).toHaveLength(1);
    expect(parseRotterdamSearchHtml('<html><body>Geen resultaten</body></html>', 5)).toEqual({
      total: null,
      results: [],
    });
  });

  it('parses OAI-PMH XML across Identify, ListSets, ListMetadataFormats, ListIdentifiers, ListRecords, GetRecord, and errors', () => {
    const id = parseOaiPmhXml(SAMPLE_OAI_IDENTIFY_XML, 'Identify', 10);
    expect(id.identify).toEqual({
      repository_name: 'Nationaal Archief',
      base_url: NL_NATIONAAL_OAI_URL,
      protocol_version: '2.0',
      earliest_datestamp: '2024-02-26T13:06:19Z',
      granularity: 'YYYY-MM-DDThh:mm:ssZ',
      description: 'Dutch National Archives OAI-PMH service',
    });

    const sets = parseOaiPmhXml(SAMPLE_OAI_SETS_XML, 'ListSets', 10);
    expect(sets.resumption_token).toBe('tok_sets_2');
    expect(sets.sets).toEqual([
      { set_spec: '2.13.04', set_name: 'Stamboeken Onderofficieren en Manschappen' },
      { set_spec: '2.13.09', set_name: '2.13.09' },
    ]);

    const formats = parseOaiPmhXml(SAMPLE_OAI_FORMATS_XML, 'ListMetadataFormats', 10);
    expect(formats.formats.map((f) => f.prefix)).toEqual(['oai_ead', 'oai_dc']);

    const ids = parseOaiPmhXml(SAMPLE_OAI_IDENTIFIERS_XML, 'ListIdentifiers', 10);
    expect(ids.resumption_token).toBe('tok_ids_2');
    expect(ids.records[0]).toMatchObject({ identifier: '3.04.07.89', deleted: true, sets: ['EAD_ALL'] });
    expect(ids.records[1]).toMatchObject({ identifier: '2.13.04', deleted: false });

    const records = parseOaiPmhXml(SAMPLE_OAI_RECORDS_MIXED_XML, 'ListRecords', 10);
    expect(records.resumption_token).toBe('tok_rec_2');
    expect(records.records).toEqual([
      {
        identifier: 'NL-HaNA_2.13.04_stamboek_001',
        datestamp: '2025-02-01T10:00:00Z',
        deleted: false,
        sets: ['2.13.04'],
        title: 'Stamboek Infanterie — Hendrik Bakker',
        creators: ['Ministerie van Oorlog'],
        date: '1865',
        description: 'Militair stamboek vermeldende Hendrik Bakker.',
        subjects: ['Stamboeken'],
        url: 'https://www.nationaalarchief.nl/onderzoeken/archief/2.13.04',
        iiif_manifest: null,
      },
      {
        identifier: 'NL-HaNA_2-20-46_rdf_002',
        datestamp: '2024-02-26T13:06:19Z',
        deleted: false,
        sets: ['2-20-46ntfoto'],
        title: 'Havengezicht Rotterdam (Clara Vance)',
        creators: ['Publiek Domein Fotograaf'],
        date: '1892',
        description: 'Scan 002',
        subjects: [],
        url: 'https://archief.nl/doc/fotorecord/002',
        iiif_manifest: 'https://service.archief.nl/iip/002.jp2/info.json',
      },
      {
        identifier: 'NL-HaNA_ead_003',
        datestamp: '2025-03-01T00:00:00Z',
        deleted: false,
        sets: [],
        title: 'Inventaris Archief Alden Mercer',
        creators: ['Alden Mercer'],
        date: '1810-1850',
        description: null,
        subjects: [],
        url: null,
        iiif_manifest: null,
      },
    ]);

    const eac = parseOaiPmhXml(SAMPLE_OAI_GET_EAC_XML, 'GetRecord', 10);
    expect(eac.records).toEqual([
      {
        identifier: 'actor-001',
        datestamp: '2025-05-01T10:00:00Z',
        deleted: false,
        sets: [],
        title: 'Hendrik Bakker',
        creators: ['H. Bakker'],
        date: '1820–1891',
        description: 'Archival authority entry for Hendrik Bakker.',
        subjects: [],
        url: 'https://hdl.handle.net/10648/actor-001',
        iiif_manifest: null,
      },
    ]);

    expect(parseOaiPmhXml(SAMPLE_OAI_SETS_XML, 'ListSets', 1).sets).toHaveLength(1);
    expect(parseOaiPmhXml(SAMPLE_OAI_FORMATS_XML, 'ListMetadataFormats', 1).formats).toHaveLength(1);
    expect(parseOaiPmhXml(SAMPLE_OAI_IDENTIFIERS_XML, 'ListIdentifiers', 1).records).toHaveLength(1);
    expect(parseOaiPmhXml(SAMPLE_OAI_RECORDS_MIXED_XML, 'ListRecords', 1).records).toHaveLength(1);

    // Unknown metadata format, empty dc/eac-cpf, RDF rdfs:label fallback, missing header, and bare error
    const edgeXml = `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListRecords>
    <record><header><identifier>rec-custom</identifier></header><metadata><custom>ignored</custom></metadata></record>
    <record><header><identifier>rec-empty-dc</identifier></header><metadata><oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/"><dc:identifier>local-1</dc:identifier></oai_dc:dc></metadata></record>
    <record><header><identifier>rec-empty-eac</identifier></header><metadata><eac-cpf><control><otherRecordId>local-2</otherRecordId></control></eac-cpf></metadata></record>
    <record><header><identifier>rec-rdf-str</identifier></header><metadata><rdf:RDF><rdf:Description rdf:about=" "><rdfs:label>Label Title</rdfs:label><dct:creator><nao:Agent><rdfs:label>Agent Label</rdfs:label></nao:Agent></dct:creator><dct:creator>String Creator</dct:creator></rdf:Description></rdf:RDF></metadata></record>
    <record><header><datestamp>2025-01-01</datestamp></header></record>
    <record><metadata/></record>
  </ListRecords>
</OAI-PMH>`;
    const edgeParsed = parseOaiPmhXml(edgeXml, 'ListRecords', 10);
    expect(edgeParsed.records).toHaveLength(4);
    expect(edgeParsed.records[0]?.title).toBeNull();
    expect(edgeParsed.records[1]).toMatchObject({ title: null, url: null, date: null, description: null });
    expect(edgeParsed.records[2]).toMatchObject({ title: null, url: null, date: null, description: null });
    expect(edgeParsed.records[3]).toMatchObject({
      title: 'Label Title',
      creators: ['Agent Label', 'String Creator'],
      url: null,
    });

    expect(() => parseOaiPmhXml('<OAI-PMH><error/></OAI-PMH>', 'Identify', 10)).toThrow(/oaiError/);

    const fallbackInv = parseMaisFlexisHtml(
      '<div class="mi_result_item"><a href="">Empty</a></div><a href="/nl/zoeken?mivast=239&amp;miview=inv">Inventaris Zeeland</a>',
      NL_ARCHIEVEN_BASE,
      5
    );
    expect(fallbackInv.results).toEqual([
      {
        record_id: null,
        title: 'Inventaris Zeeland',
        date: null,
        place: null,
        collection: null,
        snippet: null,
        url: `${NL_ARCHIEVEN_BASE}/nl/zoeken?mivast=239&miview=inv`,
      },
    ]);

    const noMatch = parseOaiPmhXml(SAMPLE_OAI_NO_RECORDS_XML, 'ListRecords', 10);
    expect(noMatch.oai_error_code).toBe('noRecordsMatch');
    expect(noMatch.records).toEqual([]);

    expect(() => parseOaiPmhXml(SAMPLE_OAI_ERROR_XML, 'ListRecords', 10)).toThrow(/cannotDisseminateFormat/);
    expect(() => parseOaiPmhXml('', 'Identify', 10)).toThrow(/empty XML/);
    expect(() => parseOaiPmhXml('<html/>', 'Identify', 10)).toThrow(/missing <OAI-PMH>/);
  });
});

describe('kinloom nl-archives CLI subcommands', () => {
  it('handles help, unknown subcommands, missing args, year validation, and happy paths across zeeland, rotterdam, and nationaal', async () => {
    const requestedUrls: string[] = [];
    const { ctx, stdout, stderr } = makeCaptureCtx(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('zeeuwsarchief.nl')) {
        return new Response(SAMPLE_ZEELAND_HTML, { status: 200 });
      }
      if (url.includes('archieven.nl')) {
        return new Response(SAMPLE_ARCHIEVEN_LINK_ONLY_HTML, { status: 200 });
      }
      if (url.includes('stadsarchief.rotterdam.nl')) {
        return new Response(SAMPLE_ROTTERDAM_HTML, { status: 200 });
      }
      if (url.includes('actorenregister.nationaalarchief.nl')) {
        return new Response(SAMPLE_OAI_GET_EAC_XML, { status: 200 });
      }
      if (url.includes('verb=Identify')) {
        return new Response(SAMPLE_OAI_IDENTIFY_XML, { status: 200 });
      }
      if (url.includes('verb=ListSets')) {
        return new Response(SAMPLE_OAI_SETS_XML, { status: 200 });
      }
      if (url.includes('verb=ListMetadataFormats')) {
        return new Response(SAMPLE_OAI_FORMATS_XML, { status: 200 });
      }
      if (url.includes('verb=ListIdentifiers')) {
        return new Response(SAMPLE_OAI_IDENTIFIERS_XML, { status: 200 });
      }
      if (url.includes('set=empty')) {
        return new Response(SAMPLE_OAI_NO_RECORDS_XML, { status: 200 });
      }
      return new Response(SAMPLE_OAI_RECORDS_MIXED_XML, { status: 200 });
    });

    // Root and subcommand help
    expect((await runNlArchivesCommand([], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Usage: kinloom nl-archives');
    expect((await runNlArchivesCommand(['zeeland', '--help'], ctx)).exitCode).toBe(0);
    expect((await runNlArchivesCommand(['rotterdam', '--help'], ctx)).exitCode).toBe(0);
    expect((await runNlArchivesCommand(['nationaal', '--help'], ctx)).exitCode).toBe(0);

    // Validation errors
    expect((await runNlArchivesCommand(['unknown-cmd'], ctx)).exitCode).toBe(2);
    expect(stderr.join('\n')).toContain("No such command 'unknown-cmd'");
    expect((await runNlArchivesCommand(['zeeland'], ctx)).exitCode).toBe(2);
    expect(
      (await runNlArchivesCommand(['zeeland', 'Bakker', '--from', '1900', '--to', '1850'], ctx)).exitCode
    ).toBe(2);
    expect((await runNlArchivesCommand(['rotterdam'], ctx)).exitCode).toBe(2);
    expect((await runNlArchivesCommand(['nationaal', '--verb', 'GetRecord'], ctx)).exitCode).toBe(2);

    // Zeeland (zeeuws + archieven) text and JSON
    stdout.length = 0;
    expect(
      (
        await runNlArchivesCommand(
          ['zeeuws', 'Hendrik Bakker', '--place', 'Middelburg', '--from', '1820', '--to', '1890'],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Zeeuws Archief (miadt=239): 42 total (2 shown)');
    expect(stdout.join('\n')).toContain('Huwelijksakte Hendrik Bakker & Clara Vance');

    stdout.length = 0;
    expect(
      (await runNlArchivesCommand(['archieven', '--source', 'archieven', '--query', 'Bakker'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Archieven.nl (miadt=239): 1250 total (1 shown)');

    stdout.length = 0;
    expect(
      (await runNlArchivesCommand(['archieven', '--source', 'archieven', '--query', 'Bakker', '--json'], ctx))
        .exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      source: 'archieven',
      total: 1250,
      count: 1,
    });

    // Empty zeeland result shows Portal URL in text mode
    const emptyCtx = makeCaptureCtx(
      async () => new Response('<html><body>Geen treffers</body></html>', { status: 200 })
    );
    expect((await runNlArchivesCommand(['zeeland', 'Jane Doe'], emptyCtx.ctx)).exitCode).toBe(0);
    expect(emptyCtx.stdout.join('\n')).toContain('Portal URL: https://www.zeeuwsarchief.nl');
    expect((await runNlArchivesCommand(['rotterdam', 'Jane Doe'], emptyCtx.ctx)).exitCode).toBe(0);
    expect(emptyCtx.stdout.join('\n')).toContain('Stadsarchief Rotterdam: 0 shown');

    // Rotterdam text and JSON
    stdout.length = 0;
    expect(
      (await runNlArchivesCommand(['stadsarchief', 'Hendrik Bakker', '--page', '2'], ctx)).exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Stadsarchief Rotterdam: 20 total (2 shown)');
    expect(stdout.join('\n')).toContain('Gezinskaart Hendrik Bakker');

    stdout.length = 0;
    expect((await runNlArchivesCommand(['rotterdam', '--query', 'Bakker', '--json'], ctx)).exitCode).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ total: 20, count: 2, page: 1 });

    // Nationaal OAI-PMH: Identify, ListSets, ListMetadataFormats, ListIdentifiers, ListRecords (filtered), GetRecord (actoren), noRecordsMatch
    stdout.length = 0;
    expect((await runNlArchivesCommand(['na', '--verb', 'Identify'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Repository: Nationaal Archief');

    stdout.length = 0;
    expect((await runNlArchivesCommand(['nationaal', '--verb', 'ListSets'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('2.13.04 | Stamboeken Onderofficieren en Manschappen');
    expect(stdout.join('\n')).toContain('2.13.09');

    stdout.length = 0;
    expect(
      (
        await runNlArchivesCommand(
          ['nationaal', '--verb', 'ListSets', '--query', 'Stamboeken', '--json'],
          ctx
        )
      ).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ count: 1, resumption_token: 'tok_sets_2' });

    stdout.length = 0;
    expect((await runNlArchivesCommand(['nationaal', '--verb', 'ListMetadataFormats'], ctx)).exitCode).toBe(
      0
    );
    expect(stdout.join('\n')).toContain('oai_ead');
    expect(stdout.join('\n')).toContain('oai_dc');

    stdout.length = 0;
    expect(
      (await runNlArchivesCommand(['nationaal', '--verb', 'ListMetadataFormats', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ count: 2 });

    stdout.length = 0;
    expect((await runNlArchivesCommand(['nationaal', '--verb', 'ListIdentifiers'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('[deleted]');
    expect(stdout.join('\n')).toContain('Resumption token: tok_ids_2');

    stdout.length = 0;
    expect(
      (await runNlArchivesCommand(['stamboeken', 'Bakker', '--set', '2.13.04', '--json'], ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      endpoint: 'archive',
      verb: 'ListRecords',
      count: 1,
    });

    stdout.length = 0;
    expect(
      (await runNlArchivesCommand(['actoren', '--endpoint', 'actoren', '--identifier', 'actor-001'], ctx))
        .exitCode
    ).toBe(0);
    expect(stdout.join('\n')).toContain('Hendrik Bakker');
    expect(stdout.join('\n')).toContain('https://hdl.handle.net/10648/actor-001');

    stdout.length = 0;
    expect((await runNlArchivesCommand(['nationaal', '--set', 'empty'], ctx)).exitCode).toBe(0);
    expect(stdout.join('\n')).toContain('Notice (noRecordsMatch)');

    // Minimal Identify / ListMetadataFormats / ListRecords text formatting
    const minimalOaiCtx = makeCaptureCtx(async (input) => {
      const url = String(input);
      if (url.includes('verb=Identify')) {
        return new Response(
          '<OAI-PMH><Identify><protocolVersion>2.0</protocolVersion></Identify></OAI-PMH>',
          {
            status: 200,
          }
        );
      }
      if (url.includes('verb=ListMetadataFormats')) {
        return new Response(
          '<OAI-PMH><ListMetadataFormats><metadataFormat><metadataPrefix>raw</metadataPrefix></metadataFormat></ListMetadataFormats></OAI-PMH>',
          { status: 200 }
        );
      }
      if (url.includes('verb=ListSets')) {
        return new Response('<OAI-PMH><ListSets><set><setSpec>1.0</setSpec></set></ListSets></OAI-PMH>', {
          status: 200,
        });
      }
      return new Response(
        '<OAI-PMH><ListRecords><record><header><identifier>bare-id</identifier></header></record></ListRecords></OAI-PMH>',
        { status: 200 }
      );
    });
    expect(
      (await runNlArchivesCommand(['nationaal', '--verb', 'Identify'], minimalOaiCtx.ctx)).exitCode
    ).toBe(0);
    expect(
      (await runNlArchivesCommand(['nationaal', '--verb', 'ListMetadataFormats'], minimalOaiCtx.ctx)).exitCode
    ).toBe(0);
    expect(
      (
        await runNlArchivesCommand(
          ['nationaal', '--verb', 'ListSets', '--query', 'missing'],
          minimalOaiCtx.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(
      (await runNlArchivesCommand(['nationaal', '--verb', 'ListRecords'], minimalOaiCtx.ctx)).exitCode
    ).toBe(0);
    expect(minimalOaiCtx.stdout.join('\n')).toContain('Repository: Unknown');
    expect(minimalOaiCtx.stdout.join('\n')).toContain('- raw');
    expect(minimalOaiCtx.stdout.join('\n')).toContain('- bare-id');

    expect(requestedUrls.some((u) => u.includes('page=1'))).toBe(true);
  });

  it('handles HTTP error responses and Cloudflare 403 anti-bot challenges cleanly', async () => {
    const http404 = makeCaptureCtx(async () => new Response('Not Found', { status: 404 }));
    expect((await runNlArchivesCommand(['zeeland', 'Bakker'], http404.ctx)).exitCode).toBe(1);
    expect((await runNlArchivesCommand(['rotterdam', 'Bakker'], http404.ctx)).exitCode).toBe(1);
    expect((await runNlArchivesCommand(['nationaal', '--verb', 'Identify'], http404.ctx)).exitCode).toBe(1);
    expect(http404.stderr.join('\n')).toContain('HTTP 404');

    let calls = 0;
    const cfCtx = makeCaptureCtx(async () => {
      calls += 1;
      return new Response('<html><title>Just a moment...</title></html>', {
        status: 403,
        headers: { 'cf-mitigated': 'challenge', 'content-type': 'text/html' },
      });
    });
    const outcome = await runNlArchivesCommand(['rotterdam', 'Bakker'], cfCtx.ctx);
    expect(outcome.exitCode).toBe(1);
    expect(calls).toBe(1);
    expect(cfCtx.stderr.join('\n')).toContain('anti-bot challenge');
  });

  it('satisfies Hegel + NetEm property suite across zeeland, rotterdam, and nationaal', async () => {
    const zeelandReport = await runClientHegelNetemSuite({
      name: 'nl-archives-zeeland',
      handler: runNlArchivesCommand,
      buildArgs: (query, years) => [
        'zeeland',
        '--query',
        query,
        '--from',
        String(years.from),
        '--to',
        String(years.to),
        '--json',
      ],
      probeArgs: ['zeeland', '--query', 'Hendrik Bakker', '--json'],
      baseFetch: async () => new Response(SAMPLE_ZEELAND_HTML, { status: 200 }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(zeelandReport.totalityCases).toBe(12);

    const rotterdamReport = await runClientHegelNetemSuite({
      name: 'nl-archives-rotterdam',
      handler: runNlArchivesCommand,
      buildArgs: (query) => ['rotterdam', '--query', query, '--json'],
      probeArgs: ['rotterdam', '--query', 'Hendrik Bakker', '--json'],
      baseFetch: async () => new Response(SAMPLE_ROTTERDAM_HTML, { status: 200 }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(rotterdamReport.totalityCases).toBe(12);

    const nationaalReport = await runClientHegelNetemSuite({
      name: 'nl-archives-nationaal',
      handler: runNlArchivesCommand,
      buildArgs: (query) => ['nationaal', '--query', query, '--json'],
      probeArgs: ['nationaal', '--verb', 'ListRecords', '--json'],
      baseFetch: async () =>
        new Response(SAMPLE_OAI_RECORDS_MIXED_XML, {
          status: 200,
          headers: { 'content-type': 'application/xml; charset=utf-8' },
        }),
      testCases: 12,
      maxRetryCalls: 12,
      maxAntiBotCalls: 1,
    });
    expect(nationaalReport.totalityCases).toBe(12);
  });

  it('maintains parser and URL invariants under arbitrary Hegel inputs', async () => {
    await hegel.testAsync(
      async (tc) => {
        const html = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const xml = tc.draw(corruptedXmlPayloadGen(), 'xml');
        const query = tc.draw(genealogyQueryGen(), 'query');
        const years = tc.draw(historicalYearRangeGen(), 'years');
        const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 15 }), 'limit');

        const zeelandUrl = buildZeelandSearchUrl({
          query: query || 'Bakker',
          source: 'zeeuws',
          from: years.from,
          to: years.to,
        });
        expect(new URL(zeelandUrl).hostname).toBe('www.zeeuwsarchief.nl');

        const rotUrl = buildRotterdamSearchUrl(query || 'Bakker', 1);
        expect(new URL(rotUrl).hostname).toBe('stadsarchief.rotterdam.nl');

        const zParsed = parseMaisFlexisHtml(html, NL_ZEEUWS_ARCHIEF_BASE, limit);
        expect(zParsed.results.length).toBeLessThanOrEqual(limit);
        for (const hit of zParsed.results) {
          expect(hit.url).toMatch(/^https?:\/\//);
        }

        const rParsed = parseRotterdamSearchHtml(html, limit);
        expect(rParsed.results.length).toBeLessThanOrEqual(limit);
        for (const hit of rParsed.results) {
          expect(hit.url).toMatch(/^https?:\/\//);
        }

        try {
          const oai = parseOaiPmhXml(xml, 'ListRecords', limit);
          expect(oai.records.length).toBeLessThanOrEqual(limit);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
        }
      },
      buildHegelSettings({ testCases: 15 })
    );
  });
});
