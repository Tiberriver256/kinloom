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
import { collapseWhitespace, loadHtml } from '../runtime/parse.js';
import { handleRecordCommandError, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const IN_IARA_BASE = 'https://researchindiana.iara.in.gov';
export const IN_IARA_SEARCH_URL = `${IN_IARA_BASE}/solr/axaem/Search/`;

export const IN_ARCHIVES_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['researchindiana.iara.in.gov'],
  blockPrivateIps: true,
};

export const IN_COLLECTIONS = {
  all: { label: 'All Collections', solrClause: null },
  land: { label: 'Land Records', solrClause: '(land OR patent OR deed OR tract)' },
  probate: { label: 'Probate & Estate Records', solrClause: '(probate OR estate OR will)' },
  military: {
    label: 'Military Records',
    solrClause: '(military OR "adjutant general" OR "gold star" OR militia OR regiment)',
  },
  vital: {
    label: 'Vital Records (Birth, Death, Marriage)',
    solrClause: '(birth OR death OR marriage OR vital)',
  },
  court: { label: 'Court Records', solrClause: '(court OR circuit OR superior OR supreme)' },
  census: { label: 'Census & Enumeration Records', solrClause: '(census OR enumeration)' },
  naturalization: {
    label: 'Naturalization Records',
    solrClause: '(naturalization OR citizenship)',
  },
} as const;

export type InCollectionKey = keyof typeof IN_COLLECTIONS;

export const IN_COLLECTION_KEYS: readonly InCollectionKey[] = [
  'all',
  'land',
  'probate',
  'military',
  'vital',
  'court',
  'census',
  'naturalization',
];

export const IN_RECORD_TYPE_MAP: Readonly<Record<string, string | null>> = {
  all: null,
  container: 'Container',
  series: 'Series',
  entity: 'Entity',
};

export const IN_RECORD_TYPE_KEYS = ['all', 'container', 'series', 'entity'] as const;
export type InRecordTypeKey = (typeof IN_RECORD_TYPE_KEYS)[number];

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  find: 'search',
  query: 'search',
};

export interface InArchiveRecord {
  readonly id: string | null;
  readonly record_type: string | null;
  readonly title: string;
  readonly series_title: string | null;
  readonly agency: string | null;
  readonly county: string | null;
  readonly date_range: string | null;
  readonly barcode: string | null;
  readonly container_type: string | null;
  readonly url: string;
}

export interface InSearchParsedResult {
  readonly total: number | null;
  readonly start: number;
  readonly results: readonly InArchiveRecord[];
}

export interface InSearchQueryParams {
  readonly surname?: string | undefined;
  readonly given?: string | undefined;
  readonly county?: string | undefined;
  readonly collection: InCollectionKey;
  readonly recordType: InRecordTypeKey;
  readonly limit: number;
  readonly start: number;
  readonly formatJson?: boolean | undefined;
}

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'surname',
    kind: 'string',
    flags: ['--surname', '-s'],
    metavar: 'NAME',
    help: 'Last name / surname or keyword to search.',
  },
  {
    key: 'given',
    kind: 'string',
    flags: ['--given', '-g'],
    metavar: 'NAME',
    help: 'First / given name to combine with the search.',
  },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county'],
    metavar: 'COUNTY',
    help: 'Indiana county filter (e.g. Marion, Wayne, Tippecanoe).',
  },
  {
    key: 'collection',
    kind: 'string',
    flags: ['--collection', '-c'],
    choices: IN_COLLECTION_KEYS,
    default: 'all',
    metavar: 'COLLECTION',
    help: 'Collection filter: all, land, probate, military, vital, court, census, naturalization (default: all).',
  },
  {
    key: 'recordType',
    kind: 'string',
    flags: ['--record-type'],
    choices: IN_RECORD_TYPE_KEYS,
    default: 'all',
    metavar: 'TYPE',
    help: 'IARA record type: all, container, series, entity (default: all).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 20,
    metavar: 'N',
    help: 'Maximum records to return (1..100, default: 20).',
  },
  {
    key: 'start',
    kind: 'integer',
    flags: ['--start'],
    min: 0,
    default: 0,
    metavar: 'OFFSET',
    help: '0-based result offset for pagination (default: 0).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_SPEC: CommandParseSpec = {
  options: SEARCH_OPTIONS,
  allowPositionals: true,
  maxPositionals: 1,
  positionalLabel: 'surname',
};

export function renderInArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom in-archives <command> [options]',
    summary: 'Search Indiana Digital Archives (IARA) land, probate, military, and vital indexes.',
    subcommands: [
      {
        name: 'search',
        summary: 'Search Indiana Archives and Records Administration (IARA) catalog and indexes.',
      },
    ],
  });
}

export function renderInSearchHelp(): string {
  return formatCommandUsage({
    usage:
      'kinloom in-archives search [SURNAME] [--surname NAME] [--given NAME] [--county COUNTY] [--collection COLLECTION] [--record-type TYPE] [--limit N] [--start OFFSET] [--json]',
    summary: 'Search Indiana Digital Archives (IARA) by name, county, and collection.',
    options: SEARCH_OPTIONS,
    notes: [
      'Examples:',
      '  kinloom in-archives search --surname Mercer --collection military --limit 10',
      '  kinloom in-archives search --county Wayne --collection probate --json',
    ],
  });
}

export function sanitizeSolrPhrase(raw: string): string {
  const cleaned = raw
    .replace(/["\\]/g, ' ')
    .replace(/[+\-!(){}[\]^~*?:/&|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

export function normalizeIndianaCounty(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const cleaned = sanitizeSolrPhrase(raw);
  if (!cleaned) {
    return undefined;
  }
  return /\bcounty$/i.test(cleaned) ? cleaned : `${cleaned} County`;
}

export function buildIaraSolrQuery(params: {
  readonly surname?: string | undefined;
  readonly given?: string | undefined;
  readonly county?: string | undefined;
  readonly collection: InCollectionKey;
}): string {
  const clauses: string[] = [];
  const surnameClean = params.surname ? sanitizeSolrPhrase(params.surname) : '';
  const givenClean = params.given ? sanitizeSolrPhrase(params.given) : '';
  const countyNorm = normalizeIndianaCounty(params.county);
  const collectionClause = IN_COLLECTIONS[params.collection].solrClause;

  if (surnameClean) {
    clauses.push(`"${surnameClean}"`);
  }
  if (givenClean) {
    clauses.push(`"${givenClean}"`);
  }
  if (countyNorm) {
    clauses.push(`"${countyNorm}"`);
  }
  if (collectionClause) {
    clauses.push(collectionClause);
  }
  if (clauses.length === 0) {
    throw new CliValidationError(
      'Missing search criteria. Provide --surname, --given, --county, or a specific --collection.'
    );
  }
  return clauses.join(' AND ');
}

export function buildIaraSearchUrl(params: InSearchQueryParams): string {
  const q = buildIaraSolrQuery({
    surname: params.surname,
    given: params.given,
    county: params.county,
    collection: params.collection,
  });
  const rows = Math.max(1, Math.min(100, Math.floor(params.limit)));
  const start = Math.max(0, Math.floor(params.start));
  const searchParams = new URLSearchParams({
    q,
    rows: String(rows),
    start: String(start),
  });
  const solrRecordType = IN_RECORD_TYPE_MAP[params.recordType];
  if (solrRecordType) {
    searchParams.set('fq', `recordType:${solrRecordType}`);
  }
  if (params.formatJson !== false) {
    searchParams.set('wt', 'json');
  }
  return `${IN_IARA_SEARCH_URL}?${searchParams.toString()}`;
}

function readFirstString(val: unknown): string | null {
  if (typeof val === 'string') {
    const cleaned = collapseWhitespace(val);
    return cleaned || null;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(val);
  }
  if (Array.isArray(val)) {
    for (const item of val) {
      const candidate = readFirstString(item);
      if (candidate) {
        return candidate;
      }
    }
  }
  return null;
}

function extractYearFromIso(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const match = /^(\d{4})/.exec(raw);
  return match?.[1] ?? raw;
}

function buildIaraDetailUrl(doc: Record<string, unknown>, recordType: string | null): string {
  const containerRid = readFirstString(doc['containerRid']);
  const seriesRid = readFirstString(doc['seriesRid']);
  const entityNo = readFirstString(doc['entityNo']);
  if (recordType === 'Container' || containerRid) {
    if (containerRid) {
      return `${IN_IARA_BASE}/solrDetailPages/container/INA/Container_detail.html?fq=containerRid:${encodeURIComponent(containerRid)}`;
    }
  }
  if (recordType === 'Series' || seriesRid) {
    if (seriesRid) {
      return `${IN_IARA_BASE}/solrDetailPages/series/INA/Series_detail.html?fq=seriesRid:${encodeURIComponent(seriesRid)}`;
    }
  }
  if (recordType === 'Entity' || entityNo) {
    if (entityNo) {
      return `${IN_IARA_BASE}/solrDetailPages/entity/INA/Entity_detail.html?fq=entityNo:${encodeURIComponent(entityNo)}`;
    }
  }
  return IN_IARA_SEARCH_URL;
}

export function parseIaraSolrJson(payload: unknown, limit: number): InSearchParsedResult {
  if (!isPlainRecord(payload) || !isPlainRecord(payload['response'])) {
    throw new RecordRuntimeError('Unexpected Indiana Digital Archives (IARA) Solr JSON response.');
  }
  const responseObj = payload['response'];
  const docs = responseObj['docs'];
  if (!Array.isArray(docs)) {
    throw new RecordRuntimeError('Unexpected Indiana Digital Archives (IARA) Solr JSON response.');
  }
  const total =
    typeof responseObj['numFound'] === 'number' && Number.isFinite(responseObj['numFound'])
      ? responseObj['numFound']
      : docs.length;
  const start =
    typeof responseObj['start'] === 'number' && Number.isFinite(responseObj['start'])
      ? responseObj['start']
      : 0;

  const results: InArchiveRecord[] = [];
  for (const raw of docs.slice(0, limit)) {
    if (!isPlainRecord(raw)) {
      continue;
    }
    const recordType = readFirstString(raw['recordType']);
    const title =
      readFirstString(raw['containerDesc_display']) ??
      readFirstString(raw['containerDesc']) ??
      readFirstString(raw['seriesTitle']) ??
      readFirstString(raw['entityOfficialName']) ??
      readFirstString(raw['entityShortName']) ??
      '(untitled record)';

    const fromYear =
      readFirstString(raw['containerFromDateDisplay']) ??
      extractYearFromIso(readFirstString(raw['seriesDateFrom']) ?? readFirstString(raw['entityDateCreated']));
    const toYear =
      readFirstString(raw['containerToDateDisplay']) ??
      extractYearFromIso(readFirstString(raw['seriesDateThru']) ?? readFirstString(raw['entityDateEnded']));
    const dateRange =
      readFirstString(raw['containerDateRange']) ??
      readFirstString(raw['seriesDateRange']) ??
      (fromYear && toYear ? `${fromYear} - ${toYear}` : (fromYear ?? toYear));

    results.push({
      id: readFirstString(raw['id']),
      record_type: recordType,
      title,
      series_title: readFirstString(raw['containerSeriesTitle']) ?? readFirstString(raw['seriesTitle']),
      agency:
        readFirstString(raw['containerEntityOfficialName']) ??
        readFirstString(raw['seriesEntityOfficialName']) ??
        readFirstString(raw['entityOfficialName']),
      county:
        readFirstString(raw['containerGeolocation']) ??
        readFirstString(raw['seriesGeolocation']) ??
        readFirstString(raw['seriesParentEntityName']),
      date_range: dateRange,
      barcode: readFirstString(raw['containerBarcode']),
      container_type: readFirstString(raw['containerType']),
      url: buildIaraDetailUrl(raw, recordType),
    });
  }

  return { total, start, results };
}

export function parseIaraSearchHtml(html: string, limit: number, start = 0): InSearchParsedResult {
  const totalMatch = /(\d[\d,]*)\s+results?\s+found/i.exec(html);
  const total = totalMatch?.[1] ? Number.parseInt(totalMatch[1].replace(/,/g, ''), 10) : null;

  const $ = loadHtml(html);
  const results: InArchiveRecord[] = [];
  $('ul.results li.result-document').each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const item = $(el);
    const titleAnchor = item.find('a.result-title').first();
    const title = collapseWhitespace(titleAnchor.text());
    const rawHref = titleAnchor.attr('href')?.trim() ?? '';
    if (!title && !rawHref) {
      return;
    }

    let resolvedUrl = IN_IARA_SEARCH_URL;
    let id: string | null = null;
    let recordType: string | null = null;
    if (rawHref) {
      try {
        const normalizedHref = rawHref.startsWith('//') ? `https:${rawHref}` : rawHref;
        const parsedUrl = new URL(normalizedHref, `${IN_IARA_BASE}/`);
        resolvedUrl = parsedUrl.toString();
        const fq = parsedUrl.searchParams.get('fq') ?? '';
        if (fq.startsWith('containerRid:')) {
          id = `Container-${fq.slice('containerRid:'.length)}`;
          recordType = 'Container';
        } else if (fq.startsWith('seriesRid:')) {
          id = `Series-${fq.slice('seriesRid:'.length)}`;
          recordType = 'Series';
        } else if (fq.startsWith('entityNo:')) {
          id = `Entity-${fq.slice('entityNo:'.length)}`;
          recordType = 'Entity';
        }
      } catch {
        resolvedUrl = IN_IARA_SEARCH_URL;
      }
    }

    const rawDates = collapseWhitespace(item.find('.document-dates').first().text()).replace(/,\s*/g, ' ');
    const dateRange = collapseWhitespace(rawDates.replace(/\s*-\s*/g, ' - ')) || null;
    const barcode = collapseWhitespace(item.find('.containerBarcode span.value').first().text()) || null;
    const containerType = collapseWhitespace(item.find('.containerType .value').first().text()) || null;
    const agency = collapseWhitespace(item.find('a[href*="Entity_detail.html"]').first().text()) || null;
    const seriesTitle = collapseWhitespace(item.find('a[href*="Series_detail.html"]').first().text()) || null;
    const county =
      collapseWhitespace(
        item.find('.containerGeolocation .value, .seriesGeolocation .value').first().text()
      ) || null;

    results.push({
      id,
      record_type: recordType,
      title: title || '(untitled record)',
      series_title: seriesTitle,
      agency,
      county,
      date_range: dateRange,
      barcode,
      container_type: containerType,
      url: resolvedUrl,
    });
  });

  return { total: total ?? (results.length > 0 ? results.length : null), start, results };
}

async function runInSearch(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, SEARCH_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderInSearchHelp()) };
  }

  const surnameOpt = getStringOption(parsed, 'surname')?.trim();
  const positionalSurname = parsed.positionals[0]?.trim();
  const surname = surnameOpt || positionalSurname || undefined;
  const given = getStringOption(parsed, 'given')?.trim() || undefined;
  const county = getStringOption(parsed, 'county')?.trim() || undefined;
  const collection = (getStringOption(parsed, 'collection') ?? 'all') as InCollectionKey;
  const recordType = (getStringOption(parsed, 'recordType') ?? 'all') as InRecordTypeKey;
  const limit = getNumberOption(parsed, 'limit') ?? 20;
  const start = getNumberOption(parsed, 'start') ?? 0;
  const asJson = getBooleanOption(parsed, 'asJson');

  const apiUrl = buildIaraSearchUrl({
    surname,
    given,
    county,
    collection,
    recordType,
    limit,
    start,
    formatJson: true,
  });
  const webUrl = buildIaraSearchUrl({
    surname,
    given,
    county,
    collection,
    recordType,
    limit,
    start,
    formatJson: false,
  });

  const resp = await httpRequest(apiUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/json, text/html;q=0.9' },
    urlPolicy: IN_ARCHIVES_POLICY,
    maxAttempts: 3,
    throwOnHttpError: false,
    rejectAntiBotChallenge: true,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(
      `Indiana Digital Archives (IARA) returned HTTP ${resp.status} for ${apiUrl}`
    );
  }

  const bodyText = resp.bytes.toString('utf8');
  let parsedResults: InSearchParsedResult;
  if (bodyText.trimStart().startsWith('{')) {
    let jsonPayload: unknown;
    try {
      jsonPayload = JSON.parse(bodyText) as unknown;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new RecordRuntimeError(`Indiana Digital Archives (IARA) returned invalid JSON: ${msg}`);
    }
    parsedResults = parseIaraSolrJson(jsonPayload, limit);
  } else {
    parsedResults = parseIaraSearchHtml(bodyText, limit, start);
  }

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source: 'indiana-iara',
        collection,
        collection_label: IN_COLLECTIONS[collection].label,
        record_type: recordType,
        query: {
          surname: surname ?? null,
          given: given ?? null,
          county: normalizeIndianaCounty(county) ?? null,
        },
        start: parsedResults.start,
        total: parsedResults.total,
        count: parsedResults.results.length,
        web_url: webUrl,
        api_url: apiUrl,
        results: parsedResults.results,
      }),
    };
  }

  const queryDesc = [given, surname, normalizeIndianaCounty(county), collection !== 'all' ? collection : null]
    .filter(Boolean)
    .join(' ');
  const lines: string[] = [
    `Indiana Digital Archives (IARA): ${
      parsedResults.total !== null
        ? `${parsedResults.total} total, ${parsedResults.results.length} shown`
        : `${parsedResults.results.length} shown`
    } for "${queryDesc}"`,
  ];
  for (const hit of parsedResults.results) {
    const meta = [hit.record_type, hit.date_range, hit.county, hit.agency, hit.barcode]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- ${hit.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runInArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderInArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runInSearch(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom in-archives --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
