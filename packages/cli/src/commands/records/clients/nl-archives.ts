import { CliValidationError } from '../../../errors.js';
import {
  type CommandParseSpec,
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  type OptionSpec,
  parseCommandArgs,
  resolveSubcommandAlias,
} from '../runtime/args.js';
import { DEFAULT_USER_AGENT, httpRequest, type UrlSecurityPolicy } from '../runtime/http.js';
import { collapseWhitespace, loadHtml, parseXml } from '../runtime/parse.js';
import { handleRecordCommandError, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const NL_ZEEUWS_ARCHIEF_BASE = 'https://www.zeeuwsarchief.nl';
export const NL_ZEEUWS_ARCHIEF_SEARCH_URL = `${NL_ZEEUWS_ARCHIEF_BASE}/onderzoek-het-zelf/archief/`;
export const NL_ARCHIEVEN_BASE = 'https://www.archieven.nl';
export const NL_ARCHIEVEN_SEARCH_URL = `${NL_ARCHIEVEN_BASE}/nl/zoeken`;
export const NL_ROTTERDAM_BASE = 'https://stadsarchief.rotterdam.nl';
export const NL_ROTTERDAM_SEARCH_URL = `${NL_ROTTERDAM_BASE}/zoeken`;
export const NL_NATIONAAL_OAI_URL = 'https://service.archief.nl/gaf/oai/!open_oai.OAIHandler';
export const NL_ACTOREN_OAI_URL = 'https://actorenregister.nationaalarchief.nl/oai-pmh';

export const DEFAULT_ZEELAND_MIADT = 239;

const NL_ZEELAND_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['www.zeeuwsarchief.nl', 'zeeuwsarchief.nl', 'www.archieven.nl', 'archieven.nl'],
  blockPrivateIps: true,
};

const NL_ROTTERDAM_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['stadsarchief.rotterdam.nl', 'www.stadsarchief.rotterdam.nl'],
  blockPrivateIps: true,
};

const NL_NATIONAAL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['service.archief.nl', 'actorenregister.nationaalarchief.nl'],
  blockPrivateIps: true,
};

export type NlZeelandSource = 'zeeuws' | 'archieven';
export type NlNationaalEndpoint = 'archive' | 'actoren';
export type NlOaiVerb =
  | 'Identify'
  | 'ListSets'
  | 'ListMetadataFormats'
  | 'ListIdentifiers'
  | 'ListRecords'
  | 'GetRecord';

export interface NlArchiveHit {
  readonly record_id: string | null;
  readonly title: string;
  readonly date: string | null;
  readonly place: string | null;
  readonly collection: string | null;
  readonly snippet: string | null;
  readonly url: string;
}

export interface NlZeelandParseResult {
  readonly total: number | null;
  readonly archive_id: string | null;
  readonly query_id: string | null;
  readonly results: readonly NlArchiveHit[];
}

export interface NlRotterdamParseResult {
  readonly total: number | null;
  readonly results: readonly NlArchiveHit[];
}

export interface NlOaiIdentify {
  readonly repository_name: string | null;
  readonly base_url: string | null;
  readonly protocol_version: string | null;
  readonly earliest_datestamp: string | null;
  readonly granularity: string | null;
  readonly description: string | null;
}

export interface NlOaiSet {
  readonly set_spec: string;
  readonly set_name: string | null;
}

export interface NlOaiFormat {
  readonly prefix: string;
  readonly schema: string | null;
  readonly namespace: string | null;
}

export interface NlOaiRecord {
  readonly identifier: string;
  readonly datestamp: string | null;
  readonly deleted: boolean;
  readonly sets: readonly string[];
  readonly title: string | null;
  readonly creators: readonly string[];
  readonly date: string | null;
  readonly description: string | null;
  readonly subjects: readonly string[];
  readonly url: string | null;
  readonly iiif_manifest: string | null;
}

export interface NlOaiParsedResponse {
  readonly verb: NlOaiVerb;
  readonly response_date: string | null;
  readonly resumption_token: string | null;
  readonly oai_error_code: string | null;
  readonly oai_error_message: string | null;
  readonly identify: NlOaiIdentify | null;
  readonly sets: readonly NlOaiSet[];
  readonly formats: readonly NlOaiFormat[];
  readonly records: readonly NlOaiRecord[];
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  zeeuws: 'zeeland',
  zeeuwen: 'zeeland',
  archieven: 'zeeland',
  stadsarchief: 'rotterdam',
  sr: 'rotterdam',
  na: 'nationaal',
  oai: 'nationaal',
  stamboeken: 'nationaal',
  actoren: 'nationaal',
};

const ZEELAND_SOURCES: readonly NlZeelandSource[] = ['zeeuws', 'archieven'];
const NATIONAAL_ENDPOINTS: readonly NlNationaalEndpoint[] = ['archive', 'actoren'];
const OAI_VERBS: readonly NlOaiVerb[] = [
  'Identify',
  'ListSets',
  'ListMetadataFormats',
  'ListIdentifiers',
  'ListRecords',
  'GetRecord',
];

const ZEELAND_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'source',
    kind: 'string',
    flags: ['--source', '-s'],
    choices: ZEELAND_SOURCES,
    default: 'zeeuws',
    metavar: 'SOURCE',
    help: 'Portal source: zeeuws (Zeeuws Archief) or archieven (Archieven.nl) (default: zeeuws).',
  },
  {
    key: 'archiveId',
    kind: 'integer',
    flags: ['--archive-id', '--miadt'],
    min: 0,
    max: 99_999,
    default: DEFAULT_ZEELAND_MIADT,
    metavar: 'ID',
    help: 'Mais-Flexis archive institution ID (miadt, default: 239 for Zeeuws Archief).',
  },
  {
    key: 'place',
    kind: 'string',
    flags: ['--place'],
    metavar: 'PLACE',
    help: 'Optional municipality or place filter (mizk_plaats).',
  },
  {
    key: 'from',
    kind: 'integer',
    flags: ['--from'],
    min: 1000,
    max: 2100,
    metavar: 'YEAR',
    help: 'Optional start year filter (mibj, 1000..2100).',
  },
  {
    key: 'to',
    kind: 'integer',
    flags: ['--to'],
    min: 1000,
    max: 2100,
    metavar: 'YEAR',
    help: 'Optional end year filter (miej, 1000..2100).',
  },
  {
    key: 'start',
    kind: 'integer',
    flags: ['--start'],
    min: 0,
    max: 100_000,
    default: 0,
    metavar: 'OFFSET',
    help: '0-based Mais-Flexis result offset (mistart, default: 0).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum records to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const ROTTERDAM_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 1,
    max: 500,
    default: 1,
    metavar: 'N',
    help: '1-based page number (default: 1).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum records to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const NATIONAAL_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'endpoint',
    kind: 'string',
    flags: ['--endpoint', '-e'],
    choices: NATIONAAL_ENDPOINTS,
    default: 'archive',
    metavar: 'ENDPOINT',
    help: 'OAI-PMH endpoint: archive (service.archief.nl) or actoren (actorenregister) (default: archive).',
  },
  {
    key: 'verb',
    kind: 'string',
    flags: ['--verb', '-v'],
    choices: OAI_VERBS,
    metavar: 'VERB',
    help: 'OAI-PMH verb: Identify, ListSets, ListMetadataFormats, ListIdentifiers, ListRecords, GetRecord.',
  },
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'TEXT',
    help: 'Optional client-side keyword filter across returned OAI-PMH items.',
  },
  {
    key: 'prefix',
    kind: 'string',
    flags: ['--prefix', '--metadata-prefix'],
    metavar: 'PREFIX',
    help: 'OAI-PMH metadataPrefix (default: oai_dc for archive, eac-cpf for actoren).',
  },
  {
    key: 'set',
    kind: 'string',
    flags: ['--set'],
    metavar: 'SPEC',
    help: 'Optional OAI-PMH setSpec (for example a Nationaal Archief inventory or Stamboeken set).',
  },
  {
    key: 'identifier',
    kind: 'string',
    flags: ['--identifier', '--id'],
    metavar: 'ID',
    help: 'OAI-PMH record identifier (implies verb=GetRecord if --verb is omitted).',
  },
  {
    key: 'from',
    kind: 'string',
    flags: ['--from'],
    metavar: 'DATE',
    help: 'Optional OAI-PMH datestamp lower bound (YYYY-MM-DD or YYYY-MM-DDThh:mm:ssZ).',
  },
  {
    key: 'until',
    kind: 'string',
    flags: ['--until'],
    metavar: 'DATE',
    help: 'Optional OAI-PMH datestamp upper bound (YYYY-MM-DD or YYYY-MM-DDThh:mm:ssZ).',
  },
  {
    key: 'resumptionToken',
    kind: 'string',
    flags: ['--resumption-token'],
    metavar: 'TOKEN',
    help: 'Optional OAI-PMH resumptionToken for paginating subsequent batches.',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 20,
    metavar: 'N',
    help: 'Maximum items to return (1..100, default: 20).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const ZEELAND_SPEC: CommandParseSpec = { options: ZEELAND_OPTIONS, allowPositionals: true };
const ROTTERDAM_SPEC: CommandParseSpec = { options: ROTTERDAM_OPTIONS, allowPositionals: true };
const NATIONAAL_SPEC: CommandParseSpec = { options: NATIONAAL_OPTIONS, allowPositionals: true };

export function renderNlArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom nl-archives <command> [options]',
    summary:
      'Query Dutch open archives directly: Zeeuws Archief / Archieven.nl, Stadsarchief Rotterdam, and Nationaal Archief OAI-PMH.',
    subcommands: [
      {
        name: 'zeeland',
        summary:
          'Search Zeeuws Archief / Zeeuwen Gezocht or Archieven.nl Mais-Flexis (aliases: zeeuws, zeeuwen, archieven).',
      },
      {
        name: 'rotterdam',
        summary: 'Search Stadsarchief Rotterdam collections and archive pages (aliases: stadsarchief, sr).',
      },
      {
        name: 'nationaal',
        summary:
          'Query Nationaal Archief and Actorenregister OAI-PMH XML endpoints for Stamboeken and inventories (aliases: na, oai, stamboeken, actoren).',
      },
    ],
  });
}

function resolveUrlAgainst(href: string | undefined, base: string): string | null {
  const trimmed = href?.trim() ?? '';
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.toLowerCase().startsWith('javascript:') ||
    trimmed.toLowerCase().startsWith('mailto:') ||
    trimmed.toLowerCase().startsWith('tel:')
  ) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, `${base}/`);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

function collectQueryText(positionals: readonly string[], queryOpt: string | undefined): string {
  const parts = positionals.map((p) => p.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  return parts.join(' ').trim();
}

function validateYearRange(from: number | undefined, to: number | undefined): void {
  if (from !== undefined && to !== undefined && from > to) {
    throw new CliValidationError(`--from (${from}) must be <= --to (${to}).`);
  }
}

export function buildZeelandSearchUrl(options: {
  readonly query: string;
  readonly source: NlZeelandSource;
  readonly archiveId?: number | undefined;
  readonly place?: string | undefined;
  readonly from?: number | undefined;
  readonly to?: number | undefined;
  readonly start?: number | undefined;
}): string {
  const archiveId = options.archiveId ?? DEFAULT_ZEELAND_MIADT;
  const isZeeuws = options.source === 'zeeuws';
  const url = new URL(isZeeuws ? NL_ZEEUWS_ARCHIEF_SEARCH_URL : NL_ARCHIEVEN_SEARCH_URL);
  url.searchParams.set('mivast', isZeeuws ? String(archiveId) : '0');
  url.searchParams.set('mizig', isZeeuws ? '210' : '0');
  url.searchParams.set('miadt', String(archiveId));
  url.searchParams.set('milang', 'nl');
  url.searchParams.set('miview', isZeeuws ? 'ldt' : 'tbl');
  url.searchParams.set('mizk_alle', options.query);
  if (options.place?.trim()) {
    url.searchParams.set('mizk_plaats', options.place.trim());
  }
  if (options.from !== undefined) {
    url.searchParams.set('mibj', String(options.from));
  }
  if (options.to !== undefined) {
    url.searchParams.set('miej', String(options.to));
  }
  if (options.start !== undefined && options.start > 0) {
    url.searchParams.set('mistart', String(options.start));
  }
  return url.toString();
}

export function parseMaisFlexisHtml(html: string, baseUrl: string, limit: number): NlZeelandParseResult {
  const archiveIdMatch = /mi_params\[['"]miadt['"]\]\s*=\s*['"]([^'"]+)['"]/.exec(html);
  const queryIdMatch = /mi_params\[['"]miq['"]\]\s*=\s*['"]([^'"]+)['"]/.exec(html);
  const $ = loadHtml(html);

  const hitsText = collapseWhitespace($('.mi_hits_count, #mi_hits .mi_hits_count').first().text());
  const countFromDom = /^([\d.,]+)$/.exec(hitsText)?.[1];
  const countFromText =
    countFromDom ??
    /([\d.,]+)\s+(?:resultaten|treffers|gevonden|records?)\b/i.exec(html)?.[1] ??
    /mi_params\[['"]mihits['"]\]\s*=\s*['"](\d+)['"]/.exec(html)?.[1];
  const parsedTotal = countFromText ? Number.parseInt(countFromText.replace(/[.,]/g, ''), 10) : Number.NaN;
  const total = Number.isFinite(parsedTotal) ? parsedTotal : null;

  const results: NlArchiveHit[] = [];
  const seen = new Set<string>();

  const cardSelectors =
    '.mi_result_item, .mi_result_row, .mi_record, article.mi_result, .mi_resultset tr.mi_row, table.mi_resulttable tbody tr';
  $(cardSelectors).each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const container = $(el);
    const linkEl = container.find('a[href]').first();
    const url = resolveUrlAgainst(linkEl.attr('href'), baseUrl);
    const title = collapseWhitespace(
      container.find('.mi_title, .mi_result_title, h2, h3, h4').first().text() || linkEl.text()
    );
    if (!title || !url) {
      return;
    }
    const recordId =
      collapseWhitespace(container.find('.mi_record_id, .mi_toegang, .mi_invnr').first().text()) ||
      /[?&](?:mires|miid|misysid)=([^&]+)/i.exec(url)?.[1] ||
      null;
    const date = collapseWhitespace(container.find('.mi_date, .mi_datering, time').first().text()) || null;
    const place = collapseWhitespace(container.find('.mi_place, .mi_plaats').first().text()) || null;
    const collection =
      collapseWhitespace(container.find('.mi_collection, .mi_archief, .mi_bron').first().text()) || null;
    const snippet =
      collapseWhitespace(container.find('.mi_snippet, .mi_beschrijving, .mi_summary, p').first().text()) ||
      null;

    const dedupeKey = `${title}|${url}`;
    if (seen.has(dedupeKey)) {
      return;
    }
    seen.add(dedupeKey);
    results.push({
      record_id: recordId,
      title,
      date,
      place,
      collection,
      snippet,
      url,
    });
  });

  if (results.length === 0) {
    $('a[href]').each((_idx, el) => {
      if (results.length >= limit) {
        return;
      }
      const anchor = $(el);
      if (anchor.closest('nav.mi_pager, .mi_view_links, .mi_user_links').length > 0) {
        return;
      }
      const href = anchor.attr('href') ?? '';
      if (!/[?&](?:mires|misysid|miid|mivast=\d+&[^#]*miview=(?:inv|ldt|det))/i.test(href)) {
        return;
      }
      const url = resolveUrlAgainst(href, baseUrl);
      const title = collapseWhitespace(anchor.text());
      if (!url || !title || title.length < 3 || seen.has(url)) {
        return;
      }
      seen.add(url);
      results.push({
        record_id: /[?&](?:mires|miid|misysid)=([^&]+)/i.exec(url)?.[1] ?? null,
        title,
        date: null,
        place: null,
        collection: null,
        snippet: null,
        url,
      });
    });
  }

  return {
    total,
    archive_id: archiveIdMatch?.[1] ?? null,
    query_id: queryIdMatch?.[1] ?? null,
    results,
  };
}

export function buildRotterdamSearchUrl(query: string, page = 1): string {
  const url = new URL(NL_ROTTERDAM_SEARCH_URL);
  url.searchParams.set('searchtext', query);
  if (page > 1) {
    url.searchParams.set('page', String(page - 1));
  }
  return url.toString();
}

export function parseRotterdamSearchHtml(html: string, limit: number): NlRotterdamParseResult {
  const $ = loadHtml(html);
  const countText = collapseWhitespace($('.search-results__count').first().text());
  const countMatch =
    /(?:van\s+([\d.,]+)|([\d.,]+)\s+(?:lokale\s+)?zoekresultaten?)/i.exec(countText) ??
    /([\d.,]+)\s+(?:lokale\s+)?zoekresultaten?/i.exec(html);
  const rawCount = countMatch?.[1] ?? countMatch?.[2];
  const parsedTotal = rawCount ? Number.parseInt(rawCount.replace(/[.,]/g, ''), 10) : Number.NaN;
  const total = Number.isFinite(parsedTotal) ? parsedTotal : null;

  const results: NlArchiveHit[] = [];
  const seen = new Set<string>();

  $('li.search-results__li, article.node--search-result, .views-row').each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const container = $(el);
    const titleLink = container.find('h3.search-result__title a[href], h2 a[href], h3 a[href]').first();
    const url = resolveUrlAgainst(titleLink.attr('href'), NL_ROTTERDAM_BASE);
    const title = collapseWhitespace(titleLink.text());
    if (!title || !url || seen.has(url)) {
      return;
    }
    seen.add(url);
    const snippet =
      collapseWhitespace(
        container.find('.field--search-api-excerpt, .search-result__snippet, p').first().text()
      ) || null;
    const date = collapseWhitespace(container.find('.search-result__date, time').first().text()) || null;
    const collection =
      collapseWhitespace(container.find('.search-result__type, .search-result__category').first().text()) ||
      null;
    const recordId =
      container.attr('data-entity-uuid')?.trim() ||
      container.find('[data-entity-uuid]').first().attr('data-entity-uuid')?.trim() ||
      null;

    results.push({
      record_id: recordId,
      title,
      date,
      place: 'Rotterdam',
      collection,
      snippet,
      url,
    });
  });

  return { total, results };
}

export function buildNationaalOaiUrl(options: {
  readonly endpoint: NlNationaalEndpoint;
  readonly verb: NlOaiVerb;
  readonly prefix?: string | undefined;
  readonly set?: string | undefined;
  readonly identifier?: string | undefined;
  readonly from?: string | undefined;
  readonly until?: string | undefined;
  readonly resumptionToken?: string | undefined;
}): string {
  const baseUrl = options.endpoint === 'actoren' ? NL_ACTOREN_OAI_URL : NL_NATIONAAL_OAI_URL;
  const url = new URL(baseUrl);
  url.searchParams.set('verb', options.verb);

  if (options.resumptionToken?.trim()) {
    url.searchParams.set('resumptionToken', options.resumptionToken.trim());
    return url.toString();
  }

  if (options.verb === 'GetRecord') {
    const id = options.identifier?.trim();
    if (!id) {
      throw new CliValidationError("OAI-PMH verb 'GetRecord' requires --identifier <ID>.");
    }
    url.searchParams.set('identifier', id);
    url.searchParams.set('metadataPrefix', options.prefix?.trim() || defaultPrefixFor(options.endpoint));
    return url.toString();
  }

  if (options.verb === 'ListRecords' || options.verb === 'ListIdentifiers') {
    url.searchParams.set('metadataPrefix', options.prefix?.trim() || defaultPrefixFor(options.endpoint));
    if (options.set?.trim()) {
      url.searchParams.set('set', options.set.trim());
    }
    if (options.from?.trim()) {
      url.searchParams.set('from', options.from.trim());
    }
    if (options.until?.trim()) {
      url.searchParams.set('until', options.until.trim());
    }
  }

  return url.toString();
}

function defaultPrefixFor(endpoint: NlNationaalEndpoint): string {
  return endpoint === 'actoren' ? 'eac-cpf' : 'oai_dc';
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isPlainRecord(value) ? value : undefined;
}

function prop(rec: Record<string, unknown> | undefined, key: string): unknown {
  return rec ? rec[key] : undefined;
}

function readAttr(node: Record<string, unknown> | undefined, attr: string): string | null {
  const val = prop(node, attr);
  return typeof val === 'string' ? val.trim() || null : null;
}

function toArray(value: unknown): unknown[] {
  if (value === undefined || value === null) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function extractXmlText(value: unknown): string | null {
  if (typeof value === 'string') {
    return collapseWhitespace(value) || null;
  }
  const rec = asRecord(value);
  const direct = prop(rec, '#text');
  if (typeof direct === 'string') {
    return collapseWhitespace(direct) || null;
  }
  return null;
}

function extractXmlTextList(value: unknown): string[] {
  const out: string[] = [];
  for (const item of toArray(value)) {
    const text = extractXmlText(item);
    if (text && !out.includes(text)) {
      out.push(text);
    }
  }
  return out;
}

const EMPTY_OAI_META = {
  title: null,
  creators: [] as readonly string[],
  date: null,
  description: null,
  subjects: [] as readonly string[],
  url: null,
  iiif_manifest: null,
} as const;

function extractMetadataFields(metadata: unknown): {
  readonly title: string | null;
  readonly creators: readonly string[];
  readonly date: string | null;
  readonly description: string | null;
  readonly subjects: readonly string[];
  readonly url: string | null;
  readonly iiif_manifest: string | null;
} {
  const metaRec = asRecord(metadata);
  if (!metaRec) {
    return EMPTY_OAI_META;
  }

  // Dublin Core (oai_dc:dc or dc)
  const dcNode = asRecord(prop(metaRec, 'oai_dc:dc') ?? prop(metaRec, 'dc'));
  if (dcNode) {
    const titles = extractXmlTextList(prop(dcNode, 'dc:title'));
    const creators = extractXmlTextList(prop(dcNode, 'dc:creator'));
    const dates = extractXmlTextList(prop(dcNode, 'dc:date'));
    const descriptions = extractXmlTextList(prop(dcNode, 'dc:description'));
    const subjects = extractXmlTextList(prop(dcNode, 'dc:subject'));
    const identifiers = extractXmlTextList(prop(dcNode, 'dc:identifier'));
    const url = identifiers.find((id) => /^https?:\/\//i.test(id)) ?? null;
    return {
      title: titles[0] ?? null,
      creators,
      date: dates[0] ?? null,
      description: descriptions.join(' ') || null,
      subjects,
      url,
      iiif_manifest: null,
    };
  }

  // Nationaal Archief RDF/NAO (rdf:RDF)
  const rdfNode = asRecord(prop(metaRec, 'rdf:RDF'));
  if (rdfNode) {
    const agg =
      prop(rdfNode, 'nao:Recordaggregatie') ??
      prop(rdfNode, 'ore:Aggregation') ??
      prop(rdfNode, 'rdf:Description');
    const aggRec = toArray(agg).find(isPlainRecord);
    if (aggRec) {
      const title =
        extractXmlText(prop(aggRec, 'dct:title')) ??
        extractXmlText(prop(aggRec, 'dc:title')) ??
        extractXmlText(prop(aggRec, 'rdfs:label'));
      const creators: string[] = [];
      for (const entry of toArray(prop(aggRec, 'dct:creator'))) {
        const entryRec = asRecord(entry);
        const agent = asRecord(prop(entryRec, 'nao:Agent')) ?? entryRec;
        const label = agent
          ? (extractXmlText(prop(agent, 'skos:prefLabel')) ?? extractXmlText(prop(agent, 'rdfs:label')))
          : extractXmlText(entry);
        if (label) {
          creators.push(label);
        }
      }
      const webRes = asRecord(prop(asRecord(prop(aggRec, 'edm:hasView')), 'edm:WebResource'));
      const iiif = readAttr(asRecord(prop(webRes, 'nao:webserviceIIIF')), '@_rdf:resource');
      const aboutUrl = readAttr(aggRec, '@_rdf:about');
      return {
        title,
        creators,
        date: extractXmlText(prop(aggRec, 'dct:created')) ?? extractXmlText(prop(aggRec, 'dc:date')),
        description:
          extractXmlText(prop(aggRec, 'dct:description')) ??
          extractXmlText(prop(aggRec, 'dc:description')) ??
          extractXmlText(prop(webRes, 'rdfs:label')),
        subjects: extractXmlTextList(prop(aggRec, 'dc:subject')),
        url: aboutUrl,
        iiif_manifest: iiif,
      };
    }
  }

  // EAC-CPF (Actorenregister)
  const eacNode = asRecord(prop(metaRec, 'eac-cpf'));
  if (eacNode) {
    const control = asRecord(prop(eacNode, 'control'));
    const cpf = asRecord(prop(eacNode, 'cpfDescription'));
    const identity = asRecord(prop(cpf, 'identity'));
    const names: string[] = [];
    for (const entry of toArray(prop(identity, 'nameEntry'))) {
      const parts = extractXmlTextList(prop(asRecord(entry), 'part'));
      if (parts.length > 0) {
        names.push(parts.join(' '));
      }
    }
    const desc = asRecord(prop(cpf, 'description'));
    const dateRange = asRecord(prop(asRecord(prop(desc, 'existDates')), 'dateRange'));
    const dateParts = [
      extractXmlText(prop(dateRange, 'fromDate')),
      extractXmlText(prop(dateRange, 'toDate')),
    ].filter(Boolean);
    const description = extractXmlTextList(prop(asRecord(prop(desc, 'biogHist')), 'p')).join(' ') || null;
    const url =
      extractXmlTextList(prop(control, 'otherRecordId')).find((id) => /^https?:\/\//i.test(id)) ?? null;
    return {
      title: names[0] ?? null,
      creators: names.slice(1),
      date: dateParts.join('–') || null,
      description,
      subjects: [],
      url,
      iiif_manifest: null,
    };
  }

  // EAD (oai_ead)
  const eadNode = asRecord(prop(metaRec, 'ead'));
  if (eadNode) {
    const did = asRecord(prop(asRecord(prop(eadNode, 'archdesc')), 'did'));
    return {
      title: extractXmlText(prop(did, 'unittitle')),
      creators: extractXmlTextList(prop(did, 'origination')),
      date: extractXmlText(prop(did, 'unitdate')),
      description: null,
      subjects: [],
      url: null,
      iiif_manifest: null,
    };
  }

  return EMPTY_OAI_META;
}

function parseOaiHeaderRecord(header: unknown, metadata?: unknown): NlOaiRecord | null {
  const headerRec = asRecord(header);
  if (!headerRec) {
    return null;
  }
  const identifier = extractXmlText(prop(headerRec, 'identifier'));
  if (!identifier) {
    return null;
  }
  const datestamp = extractXmlText(prop(headerRec, 'datestamp'));
  const deleted = prop(headerRec, '@_status') === 'deleted';
  const sets = extractXmlTextList(prop(headerRec, 'setSpec'));
  const meta = extractMetadataFields(metadata);
  return {
    identifier,
    datestamp,
    deleted,
    sets,
    title: meta.title,
    creators: meta.creators,
    date: meta.date,
    description: meta.description,
    subjects: meta.subjects,
    url: meta.url,
    iiif_manifest: meta.iiif_manifest,
  };
}

export function parseOaiPmhXml(xml: string, verb: NlOaiVerb, limit: number): NlOaiParsedResponse {
  if (!xml.trim()) {
    throw new RecordRuntimeError('Nationaal Archief OAI-PMH returned an empty XML response.');
  }
  let parsed: unknown;
  try {
    parsed = parseXml(xml);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Failed to parse Nationaal Archief OAI-PMH XML: ${message}`);
  }

  const root = asRecord(prop(asRecord(parsed), 'OAI-PMH'));
  if (!root) {
    throw new RecordRuntimeError('Nationaal Archief OAI-PMH response is missing <OAI-PMH> root element.');
  }

  const responseDate = extractXmlText(prop(root, 'responseDate'));
  const rawError = prop(root, 'error');
  if (rawError !== undefined) {
    const errNode = toArray(rawError)[0];
    const code = readAttr(asRecord(errNode), '@_code') ?? 'oaiError';
    const message = extractXmlText(errNode) ?? `OAI-PMH error: ${code}`;
    if (code === 'noRecordsMatch') {
      return {
        verb,
        response_date: responseDate,
        resumption_token: null,
        oai_error_code: code,
        oai_error_message: message,
        identify: null,
        sets: [],
        formats: [],
        records: [],
      };
    }
    throw new RecordRuntimeError(`Nationaal Archief OAI-PMH error (${code}): ${message}`);
  }

  let identify: NlOaiIdentify | null = null;
  const sets: NlOaiSet[] = [];
  const formats: NlOaiFormat[] = [];
  const records: NlOaiRecord[] = [];
  let resumptionToken: string | null = null;

  const idNode = asRecord(prop(root, 'Identify'));
  if (idNode) {
    identify = {
      repository_name: extractXmlText(prop(idNode, 'repositoryName')),
      base_url: extractXmlText(prop(idNode, 'baseURL')),
      protocol_version: extractXmlText(prop(idNode, 'protocolVersion')),
      earliest_datestamp: extractXmlText(prop(idNode, 'earliestDatestamp')),
      granularity: extractXmlText(prop(idNode, 'granularity')),
      description: extractXmlText(prop(idNode, 'description')),
    };
  }

  const setsNode = asRecord(prop(root, 'ListSets'));
  if (setsNode) {
    resumptionToken = extractXmlText(prop(setsNode, 'resumptionToken'));
    for (const entry of toArray(prop(setsNode, 'set'))) {
      if (sets.length >= limit) break;
      const rec = asRecord(entry);
      const setSpec = extractXmlText(prop(rec, 'setSpec'));
      if (setSpec) {
        sets.push({ set_spec: setSpec, set_name: extractXmlText(prop(rec, 'setName')) });
      }
    }
  }

  const formatsNode = asRecord(prop(root, 'ListMetadataFormats'));
  if (formatsNode) {
    for (const entry of toArray(prop(formatsNode, 'metadataFormat'))) {
      if (formats.length >= limit) break;
      const rec = asRecord(entry);
      const prefix = extractXmlText(prop(rec, 'metadataPrefix'));
      if (prefix) {
        formats.push({
          prefix,
          schema: extractXmlText(prop(rec, 'schema')),
          namespace: extractXmlText(prop(rec, 'metadataNamespace')),
        });
      }
    }
  }

  const idsNode = asRecord(prop(root, 'ListIdentifiers'));
  if (idsNode) {
    resumptionToken = extractXmlText(prop(idsNode, 'resumptionToken'));
    for (const hdr of toArray(prop(idsNode, 'header'))) {
      if (records.length >= limit) break;
      const rec = parseOaiHeaderRecord(hdr);
      if (rec) {
        records.push(rec);
      }
    }
  }

  const recsNode = asRecord(prop(root, 'ListRecords'));
  if (recsNode) {
    resumptionToken = extractXmlText(prop(recsNode, 'resumptionToken'));
    for (const entry of toArray(prop(recsNode, 'record'))) {
      if (records.length >= limit) break;
      const entryRec = asRecord(entry);
      const rec = parseOaiHeaderRecord(prop(entryRec, 'header'), prop(entryRec, 'metadata'));
      if (rec) {
        records.push(rec);
      }
    }
  }

  const getNode = asRecord(prop(root, 'GetRecord'));
  const singleEntry = asRecord(prop(getNode, 'record'));
  if (singleEntry) {
    const rec = parseOaiHeaderRecord(prop(singleEntry, 'header'), prop(singleEntry, 'metadata'));
    if (rec) {
      records.push(rec);
    }
  }

  return {
    verb,
    response_date: responseDate,
    resumption_token: resumptionToken,
    oai_error_code: null,
    oai_error_message: null,
    identify,
    sets,
    formats,
    records,
  };
}

function filterOaiResponse(parsed: NlOaiParsedResponse, filter: string | undefined): NlOaiParsedResponse {
  const needle = filter?.trim().toLowerCase();
  if (!needle) {
    return parsed;
  }
  const sets = parsed.sets.filter(
    (s) => s.set_spec.toLowerCase().includes(needle) || (s.set_name?.toLowerCase().includes(needle) ?? false)
  );
  const records = parsed.records.filter((r) => {
    const haystack = [r.identifier, r.title, r.description, r.date, ...r.creators, ...r.subjects, ...r.sets]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(needle);
  });
  return { ...parsed, sets, records };
}

async function runNlZeeland(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, ZEELAND_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom nl-archives zeeland [QUERY...] [--query Q] [--source zeeuws|archieven] [--archive-id ID] [--place PLACE] [--from YEAR] [--to YEAR] [--start N] [--limit N] [--json]',
          summary: 'Search Zeeuws Archief / Zeeuwen Gezocht or Archieven.nl Mais-Flexis open HTML portal.',
          options: ZEELAND_OPTIONS,
        })
      ),
    };
  }

  const query = collectQueryText(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  if (!query) {
    throw new CliValidationError(
      'Missing search query. Example: kinloom nl-archives zeeland "Hendrik Bakker"'
    );
  }
  const source = getStringOption(parsed, 'source') as NlZeelandSource;
  const archiveId = getNumberOption(parsed, 'archiveId') as number;
  const place = getStringOption(parsed, 'place');
  const from = getNumberOption(parsed, 'from');
  const to = getNumberOption(parsed, 'to');
  const start = getNumberOption(parsed, 'start') as number;
  const limit = getNumberOption(parsed, 'limit') as number;
  const asJson = getBooleanOption(parsed, 'asJson');
  validateYearRange(from, to);

  const searchUrl = buildZeelandSearchUrl({ query, source, archiveId, place, from, to, start });
  const resp = await httpRequest(searchUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    urlPolicy: NL_ZEELAND_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Zeeland Mais-Flexis portal returned HTTP ${resp.status} for ${searchUrl}`);
  }

  const baseOrigin = source === 'zeeuws' ? NL_ZEEUWS_ARCHIEF_BASE : NL_ARCHIEVEN_BASE;
  const parsedHtml = parseMaisFlexisHtml(resp.bytes.toString('utf8'), baseOrigin, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source,
        archive_id: parsedHtml.archive_id ?? String(archiveId),
        query_id: parsedHtml.query_id,
        query,
        place: place ?? null,
        from: from ?? null,
        to: to ?? null,
        start,
        search_url: searchUrl,
        total: parsedHtml.total,
        count: parsedHtml.results.length,
        results: parsedHtml.results,
      }),
    };
  }

  const label = source === 'zeeuws' ? 'Zeeuws Archief' : 'Archieven.nl';
  const totalLabel =
    parsedHtml.total !== null
      ? `${parsedHtml.total} total (${parsedHtml.results.length} shown)`
      : `${parsedHtml.results.length} shown`;
  const lines: string[] = [`${label} (miadt=${archiveId}): ${totalLabel} for "${query}"`];
  for (const hit of parsedHtml.results) {
    const meta = [hit.record_id, hit.date, hit.place, hit.collection].filter(Boolean).join(' | ');
    lines.push(`- ${hit.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  if (parsedHtml.results.length === 0) {
    lines.push(`Portal URL: ${searchUrl}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runNlRotterdam(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, ROTTERDAM_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom nl-archives rotterdam [QUERY...] [--query Q] [--page N] [--limit N] [--json]',
          summary: 'Search Stadsarchief Rotterdam open HTML search portal.',
          options: ROTTERDAM_OPTIONS,
        })
      ),
    };
  }

  const query = collectQueryText(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  if (!query) {
    throw new CliValidationError(
      'Missing search query. Example: kinloom nl-archives rotterdam "Hendrik Bakker"'
    );
  }
  const page = getNumberOption(parsed, 'page') as number;
  const limit = getNumberOption(parsed, 'limit') as number;
  const asJson = getBooleanOption(parsed, 'asJson');

  const searchUrl = buildRotterdamSearchUrl(query, page);
  const resp = await httpRequest(searchUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    urlPolicy: NL_ROTTERDAM_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Stadsarchief Rotterdam returned HTTP ${resp.status} for ${searchUrl}`);
  }

  const parsedHtml = parseRotterdamSearchHtml(resp.bytes.toString('utf8'), limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        page,
        search_url: searchUrl,
        total: parsedHtml.total,
        count: parsedHtml.results.length,
        results: parsedHtml.results,
      }),
    };
  }

  const totalLabel =
    parsedHtml.total !== null
      ? `${parsedHtml.total} total (${parsedHtml.results.length} shown)`
      : `${parsedHtml.results.length} shown`;
  const lines: string[] = [`Stadsarchief Rotterdam: ${totalLabel} for "${query}" (page ${page})`];
  for (const hit of parsedHtml.results) {
    const meta = [hit.date, hit.collection].filter(Boolean).join(' | ');
    lines.push(`- ${hit.title}${meta ? ` | ${meta}` : ''}`);
    if (hit.snippet) {
      lines.push(`  ${hit.snippet}`);
    }
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runNlNationaal(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, NATIONAAL_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom nl-archives nationaal [FILTER...] [--endpoint archive|actoren] [--verb VERB] [--prefix PREFIX] [--set SPEC] [--identifier ID] [--from DATE] [--until DATE] [--resumption-token TOKEN] [--limit N] [--json]',
          summary:
            'Harvest or inspect Nationaal Archief Netherlands and Actorenregister OAI-PMH XML feeds (Stamboeken, inventories, and authorities).',
          options: NATIONAAL_OPTIONS,
        })
      ),
    };
  }

  const endpoint = getStringOption(parsed, 'endpoint') as NlNationaalEndpoint;
  const identifier = getStringOption(parsed, 'identifier');
  const explicitVerb = getStringOption(parsed, 'verb') as NlOaiVerb | undefined;
  const verb: NlOaiVerb = explicitVerb ?? (identifier?.trim() ? 'GetRecord' : 'ListRecords');
  const query = collectQueryText(parsed.positionals, getStringOption(parsed, 'queryOpt')) || undefined;
  const prefix = getStringOption(parsed, 'prefix');
  const set = getStringOption(parsed, 'set');
  const from = getStringOption(parsed, 'from');
  const until = getStringOption(parsed, 'until');
  const resumptionToken = getStringOption(parsed, 'resumptionToken');
  const limit = getNumberOption(parsed, 'limit') as number;
  const asJson = getBooleanOption(parsed, 'asJson');

  const requestUrl = buildNationaalOaiUrl({
    endpoint,
    verb,
    prefix,
    set,
    identifier,
    from,
    until,
    resumptionToken,
  });

  const resp = await httpRequest(requestUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/xml, text/xml;q=0.9, */*;q=0.8' },
    urlPolicy: NL_NATIONAAL_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Nationaal Archief OAI-PMH returned HTTP ${resp.status} for ${requestUrl}`);
  }

  const parsedXml = parseOaiPmhXml(resp.bytes.toString('utf8'), verb, query ? 200 : limit);
  const filtered = filterOaiResponse(parsedXml, query);
  const boundedSets = filtered.sets.slice(0, limit);
  const boundedFormats = filtered.formats.slice(0, limit);
  const boundedRecords = filtered.records.slice(0, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        endpoint,
        verb,
        query: query ?? null,
        request_url: requestUrl,
        response_date: filtered.response_date,
        resumption_token: filtered.resumption_token,
        oai_error_code: filtered.oai_error_code,
        oai_error_message: filtered.oai_error_message,
        identify: filtered.identify,
        sets: boundedSets,
        formats: boundedFormats,
        count:
          verb === 'ListSets'
            ? boundedSets.length
            : verb === 'ListMetadataFormats'
              ? boundedFormats.length
              : boundedRecords.length,
        records: boundedRecords,
      }),
    };
  }

  const lines: string[] = [`Nationaal Archief OAI-PMH (${endpoint}, ${verb})`];
  if (filtered.oai_error_code) {
    lines.push(
      `Notice (${filtered.oai_error_code}): ${filtered.oai_error_message ?? 'No matching records.'}`
    );
  }
  if (filtered.identify) {
    lines.push(`Repository: ${filtered.identify.repository_name ?? 'Unknown'}`);
    if (filtered.identify.base_url) lines.push(`Base URL: ${filtered.identify.base_url}`);
    if (filtered.identify.earliest_datestamp) {
      lines.push(`Earliest datestamp: ${filtered.identify.earliest_datestamp}`);
    }
  }
  for (const s of boundedSets) {
    lines.push(`- ${s.set_spec}${s.set_name && s.set_name !== s.set_spec ? ` | ${s.set_name}` : ''}`);
  }
  for (const f of boundedFormats) {
    lines.push(`- ${f.prefix}${f.namespace ? ` | ${f.namespace}` : ''}`);
  }
  for (const r of boundedRecords) {
    const status = r.deleted ? '[deleted]' : '';
    const meta = [r.datestamp, r.date, r.sets.join(',')].filter(Boolean).join(' | ');
    lines.push(`- ${r.title ?? r.identifier} ${status}`.trim() + (meta ? ` | ${meta}` : ''));
    if (r.url) lines.push(`  ${r.url}`);
  }
  if (filtered.resumption_token) {
    lines.push(`Resumption token: ${filtered.resumption_token}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runNlArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderNlArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'zeeland':
        return await runNlZeeland(rest, ctx);
      case 'rotterdam':
        return await runNlRotterdam(rest, ctx);
      case 'nationaal':
        return await runNlNationaal(rest, ctx);
      default:
        throw new CliValidationError(`No such command '${rawSubcmd}'. Run 'kinloom nl-archives --help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
