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

export const OK_GATEWAY_BASE = 'https://gateway.okhistory.org';
export const OK2EXPLORE_BASE = 'https://ok2explore.health.ok.gov';

const OK_GATEWAY_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['gateway.okhistory.org'],
  blockPrivateIps: true,
};

const OK2EXPLORE_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['ok2explore.health.ok.gov'],
  blockPrivateIps: true,
};

export type OkOaiVerb = 'Identify' | 'ListSets' | 'ListRecords' | 'GetRecord';
export type OkVitalType = 'birth' | 'death';

export interface OkGatewayEntry {
  readonly id: string | null;
  readonly title: string;
  readonly date: string | null;
  readonly creator: string | null;
  readonly type: string | null;
  readonly description: string | null;
  readonly url: string;
  readonly thumbnail_url: string | null;
}

export interface OkOaiRecord {
  readonly identifier: string;
  readonly datestamp: string | null;
  readonly sets: readonly string[];
  readonly title: string;
  readonly creators: readonly string[];
  readonly date: string | null;
  readonly type: string | null;
  readonly description: string | null;
  readonly url: string | null;
}

export interface OkOaiSet {
  readonly spec: string;
  readonly name: string;
}

export interface OkOaiIdentity {
  readonly repository_name: string | null;
  readonly base_url: string | null;
  readonly earliest_datestamp: string | null;
  readonly granularity: string | null;
}

export interface OkVitalRecord {
  readonly record_type: OkVitalType;
  readonly last_name: string;
  readonly first_name: string;
  readonly middle_name: string | null;
  readonly date: string | null;
  readonly year: number | null;
  readonly month: number | null;
  readonly day: number | null;
  readonly county: string | null;
  readonly gender: string | null;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  gateway: 'search',
  opensearch: 'search',
  'oai-pmh': 'oai',
  harvest: 'oai',
  ok2explore: 'vitals',
  vital: 'vitals',
};

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'type',
    kind: 'string',
    flags: ['--type'],
    metavar: 'TYPE',
    help: 'Optional dc:type substring filter (e.g. text_newspaper, image_photo).',
  },
  { key: 'from', kind: 'string', flags: ['--from'], metavar: 'YYYY', help: 'Start year filter (4 digits).' },
  { key: 'to', kind: 'string', flags: ['--to'], metavar: 'YYYY', help: 'End year filter (4 digits).' },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 1,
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
    help: 'Maximum results to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const OAI_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'verb',
    kind: 'string',
    flags: ['--verb'],
    choices: ['Identify', 'ListSets', 'ListRecords', 'GetRecord'],
    default: 'ListRecords',
    metavar: 'VERB',
    help: 'OAI-PMH verb: Identify, ListSets, ListRecords, GetRecord (default: ListRecords).',
  },
  { key: 'set', kind: 'string', flags: ['--set'], metavar: 'SPEC', help: 'OAI setSpec filter.' },
  {
    key: 'from',
    kind: 'string',
    flags: ['--from'],
    metavar: 'DATE',
    help: 'Datestamp start (YYYY or YYYY-MM-DD).',
  },
  {
    key: 'until',
    kind: 'string',
    flags: ['--until'],
    metavar: 'DATE',
    help: 'Datestamp end (YYYY or YYYY-MM-DD).',
  },
  {
    key: 'identifier',
    kind: 'string',
    flags: ['--identifier', '--id'],
    metavar: 'ID',
    help: 'OAI record identifier (required for GetRecord).',
  },
  {
    key: 'resumptionToken',
    kind: 'string',
    flags: ['--resumption-token'],
    metavar: 'TOKEN',
    help: 'OAI-PMH resumption token for next page.',
  },
  {
    key: 'prefix',
    kind: 'string',
    flags: ['--prefix'],
    default: 'oai_dc',
    metavar: 'PREFIX',
    help: 'Metadata prefix (default: oai_dc).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum records or sets to emit (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const VITALS_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'type',
    kind: 'string',
    flags: ['--type', '-t'],
    choices: ['birth', 'death'],
    default: 'death',
    metavar: 'TYPE',
    help: 'Vital record type: birth or death (default: death).',
  },
  { key: 'surname', kind: 'string', flags: ['--surname', '--last', '-s'], metavar: 'NAME', help: 'Surname.' },
  { key: 'given', kind: 'string', flags: ['--given', '--first', '-g'], metavar: 'NAME', help: 'Given name.' },
  { key: 'middle', kind: 'string', flags: ['--middle'], metavar: 'NAME', help: 'Middle name or initial.' },
  { key: 'county', kind: 'string', flags: ['--county', '-c'], metavar: 'COUNTY', help: 'Oklahoma county.' },
  { key: 'year', kind: 'string', flags: ['--year', '-y'], metavar: 'YYYY', help: '4-digit event year.' },
  {
    key: 'month',
    kind: 'integer',
    flags: ['--month'],
    min: 1,
    max: 12,
    metavar: 'M',
    help: 'Event month (1..12).',
  },
  {
    key: 'day',
    kind: 'integer',
    flags: ['--day'],
    min: 1,
    max: 31,
    metavar: 'D',
    help: 'Event day (1..31).',
  },
  {
    key: 'variance',
    kind: 'integer',
    flags: ['--variance'],
    min: 0,
    max: 5,
    metavar: 'N',
    help: 'Year +/- variance (0..5).',
  },
  {
    key: 'gender',
    kind: 'string',
    flags: ['--gender'],
    choices: ['M', 'F'],
    metavar: 'M|F',
    help: 'Gender filter (M or F).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 15,
    metavar: 'N',
    help: 'Maximum vital hits to return (1..50, default: 15).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const OAI_SPEC: CommandParseSpec = { options: OAI_OPTIONS, allowPositionals: false };
const VITALS_SPEC: CommandParseSpec = { options: VITALS_OPTIONS, allowPositionals: true };

export function renderOkArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom ok-archives <command> [options]',
    summary: 'Search Gateway to Oklahoma History (OpenSearch JSON, OAI-PMH) and OK2Explore vital records.',
    subcommands: [
      {
        name: 'search',
        summary: 'Search Gateway to Oklahoma History via OpenSearch JSON API (aliases: gateway, opensearch).',
      },
      {
        name: 'oai',
        summary: 'Query Gateway to Oklahoma History OAI-PMH endpoint (aliases: oai-pmh, harvest).',
      },
      {
        name: 'vitals',
        summary: 'Search OK2Explore Oklahoma birth and death indexes (aliases: ok2explore, vital).',
      },
    ],
  });
}

function validateFourDigitYear(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid ${flag} value '${raw}' (expected 4-digit YYYY).`);
  }
  return Number.parseInt(trimmed, 10);
}

function validateOaiDate(raw: string | undefined, flag: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (/^\d{4}$/.test(trimmed)) {
    return flag === '--from' ? `${trimmed}-01-01` : `${trimmed}-12-31`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  throw new CliValidationError(`Invalid ${flag} value '${raw}' (expected YYYY or YYYY-MM-DD).`);
}

function asArray<T>(val: T | readonly T[] | undefined | null): readonly T[] {
  if (val === undefined || val === null) {
    return [];
  }
  return Array.isArray(val) ? val : [val as T];
}

function extractXmlText(val: unknown): string | null {
  if (typeof val === 'string') {
    const trimmed = collapseWhitespace(val);
    return trimmed.length > 0 ? trimmed : null;
  }
  if (isPlainRecord(val) && typeof val['#text'] === 'string') {
    const trimmed = collapseWhitespace(val['#text']);
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function extractXmlTextList(val: unknown): string[] {
  const out: string[] = [];
  for (const item of asArray(val)) {
    const text = extractXmlText(item);
    if (text) {
      out.push(text);
    }
  }
  return out;
}

export function buildOkOpenSearchUrl(options: {
  readonly query: string;
  readonly page?: number | undefined;
}): string {
  const trimmed = options.query.trim();
  if (!trimmed) {
    throw new CliValidationError('Missing search query. Example: kinloom ok-archives search "Tulsa"');
  }
  const params = new URLSearchParams({
    q: trimmed,
    format: 'json',
  });
  if (options.page !== undefined && options.page > 1) {
    params.set('page', String(options.page));
  }
  return `${OK_GATEWAY_BASE}/search/opensearch/?${params.toString()}`;
}

export function parseOkOpenSearchJson(
  payload: unknown,
  options: {
    readonly limit: number;
    readonly typeFilter?: string | undefined;
    readonly fromYear?: number | undefined;
    readonly toYear?: number | undefined;
  }
): {
  readonly total: number | null;
  readonly results: readonly OkGatewayEntry[];
} {
  if (!isPlainRecord(payload) || !isPlainRecord(payload['feed'])) {
    throw new RecordRuntimeError('Unexpected Gateway to Oklahoma History OpenSearch JSON payload.');
  }
  const feed = payload['feed'];
  const rawTotal = feed['opensearch:totalResults'] ?? feed['totalResults'];
  const total =
    typeof rawTotal === 'number'
      ? rawTotal
      : typeof rawTotal === 'string' && /^\d+$/.test(rawTotal.trim())
        ? Number.parseInt(rawTotal.trim(), 10)
        : null;

  const rawEntries = asArray<unknown>(feed['entry']);
  const typeFilterLower = options.typeFilter?.trim().toLowerCase() ?? '';
  const results: OkGatewayEntry[] = [];

  for (const raw of rawEntries) {
    if (results.length >= options.limit) {
      break;
    }
    if (!isPlainRecord(raw)) {
      continue;
    }
    const strField = (key: string): string | null => {
      const v = raw[key];
      if (typeof v === 'string') {
        const t = collapseWhitespace(v);
        return t.length > 0 ? t : null;
      }
      return null;
    };
    const date = strField('dc:date');
    const type = strField('dc:type');

    if (typeFilterLower && !(type ?? '').toLowerCase().includes(typeFilterLower)) {
      continue;
    }
    if (options.fromYear !== undefined || options.toYear !== undefined) {
      const yearMatch = /\b(\d{4})\b/.exec(date ?? '');
      const yearNum = yearMatch?.[1] ? Number.parseInt(yearMatch[1], 10) : null;
      if (yearNum === null) {
        continue;
      }
      if (options.fromYear !== undefined && yearNum < options.fromYear) {
        continue;
      }
      if (options.toYear !== undefined && yearNum > options.toYear) {
        continue;
      }
    }

    const id = strField('id');
    const rawLink = strField('link');
    const url = rawLink
      ? new URL(rawLink, `${OK_GATEWAY_BASE}/`).toString()
      : id
        ? `${OK_GATEWAY_BASE}/${id}/`
        : OK_GATEWAY_BASE;
    const rawThumb = strField('thumbnail');
    const thumbnailUrl = rawThumb ? new URL(rawThumb, `${OK_GATEWAY_BASE}/`).toString() : null;

    results.push({
      id,
      title: strField('title') ?? '(untitled)',
      date,
      creator: strField('dc:creator'),
      type,
      description: strField('dc:description'),
      url,
      thumbnail_url: thumbnailUrl,
    });
  }

  return { total, results };
}

export function buildOkOaiUrl(options: {
  readonly verb: OkOaiVerb;
  readonly set?: string | undefined;
  readonly from?: string | undefined;
  readonly until?: string | undefined;
  readonly identifier?: string | undefined;
  readonly resumptionToken?: string | undefined;
  readonly prefix?: string | undefined;
}): string {
  const params = new URLSearchParams({ verb: options.verb });
  const token = options.resumptionToken?.trim();
  if (token) {
    params.set('resumptionToken', token);
    return `${OK_GATEWAY_BASE}/oai/?${params.toString()}`;
  }
  if (options.verb === 'GetRecord') {
    const id = options.identifier?.trim();
    if (!id) {
      throw new CliValidationError('OAI-PMH GetRecord requires --identifier.');
    }
    params.set('identifier', id);
    params.set('metadataPrefix', options.prefix?.trim() || 'oai_dc');
  } else if (options.verb === 'ListRecords') {
    params.set('metadataPrefix', options.prefix?.trim() || 'oai_dc');
    if (options.set?.trim()) {
      params.set('set', options.set.trim());
    }
    const fromDate = validateOaiDate(options.from, '--from');
    const untilDate = validateOaiDate(options.until, '--until');
    if (fromDate) {
      params.set('from', fromDate);
    }
    if (untilDate) {
      params.set('until', untilDate);
    }
  }
  return `${OK_GATEWAY_BASE}/oai/?${params.toString()}`;
}

export function parseOkOaiXml(
  xml: string,
  verb: OkOaiVerb,
  limit: number
): {
  readonly verb: OkOaiVerb;
  readonly identity: OkOaiIdentity | null;
  readonly sets: readonly OkOaiSet[];
  readonly records: readonly OkOaiRecord[];
  readonly resumption_token: string | null;
} {
  let doc: unknown;
  try {
    doc = parseXml(xml);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Failed to parse Gateway to Oklahoma History OAI-PMH XML: ${msg}`);
  }
  if (!isPlainRecord(doc) || !isPlainRecord(doc['OAI-PMH'])) {
    throw new RecordRuntimeError('Unexpected OAI-PMH XML envelope from Gateway to Oklahoma History.');
  }
  const root = doc['OAI-PMH'];
  if (root['error'] !== undefined) {
    const errNode = asArray<unknown>(root['error'])[0];
    const code =
      isPlainRecord(errNode) && typeof errNode['@_code'] === 'string' ? errNode['@_code'] : 'error';
    const detail = extractXmlText(errNode) ?? 'Unknown OAI-PMH error';
    throw new RecordRuntimeError(`Gateway to Oklahoma History OAI-PMH error (${code}): ${detail}`);
  }

  if (verb === 'Identify') {
    const idNode = isPlainRecord(root['Identify']) ? root['Identify'] : {};
    return {
      verb,
      identity: {
        repository_name: extractXmlText(idNode['repositoryName']),
        base_url: extractXmlText(idNode['baseURL']),
        earliest_datestamp: extractXmlText(idNode['earliestDatestamp']),
        granularity: extractXmlText(idNode['granularity']),
      },
      sets: [],
      records: [],
      resumption_token: null,
    };
  }

  if (verb === 'ListSets') {
    const listNode = isPlainRecord(root['ListSets']) ? root['ListSets'] : {};
    const rawSets = asArray<unknown>(listNode['set']);
    const sets: OkOaiSet[] = [];
    for (const raw of rawSets) {
      if (sets.length >= limit) {
        break;
      }
      if (!isPlainRecord(raw)) {
        continue;
      }
      const spec = extractXmlText(raw['setSpec']);
      if (!spec) {
        continue;
      }
      sets.push({ spec, name: extractXmlText(raw['setName']) ?? spec });
    }
    return {
      verb,
      identity: null,
      sets,
      records: [],
      resumption_token: extractXmlText(listNode['resumptionToken']),
    };
  }

  const container =
    verb === 'GetRecord'
      ? isPlainRecord(root['GetRecord'])
        ? root['GetRecord']
        : {}
      : isPlainRecord(root['ListRecords'])
        ? root['ListRecords']
        : {};
  const rawRecords = asArray<unknown>(container['record']);
  const records: OkOaiRecord[] = [];
  for (const raw of rawRecords) {
    if (records.length >= limit) {
      break;
    }
    if (!isPlainRecord(raw)) {
      continue;
    }
    const header = isPlainRecord(raw['header']) ? raw['header'] : {};
    const identifier = extractXmlText(header['identifier']);
    if (!identifier) {
      continue;
    }
    const metadata = isPlainRecord(raw['metadata']) ? raw['metadata'] : {};
    const dc = isPlainRecord(metadata['oai_dc:dc']) ? metadata['oai_dc:dc'] : {};
    const titles = extractXmlTextList(dc['dc:title']);
    const identifiers = extractXmlTextList(dc['dc:identifier']);
    const httpUrl = identifiers.find((item) => /^https?:\/\//i.test(item)) ?? null;
    records.push({
      identifier,
      datestamp: extractXmlText(header['datestamp']),
      sets: extractXmlTextList(header['setSpec']),
      title: titles[0] ?? '(untitled)',
      creators: extractXmlTextList(dc['dc:creator']),
      date: extractXmlTextList(dc['dc:date'])[0] ?? null,
      type: extractXmlTextList(dc['dc:type'])[0] ?? null,
      description: extractXmlTextList(dc['dc:description'])[0] ?? null,
      url: httpUrl,
    });
  }

  return {
    verb,
    identity: null,
    sets: [],
    records,
    resumption_token: extractXmlText(container['resumptionToken']),
  };
}

export function buildOk2ExploreRequest(options: {
  readonly recordType: OkVitalType;
  readonly surname?: string | undefined;
  readonly given?: string | undefined;
  readonly middle?: string | undefined;
  readonly county?: string | undefined;
  readonly year?: string | undefined;
  readonly month?: number | undefined;
  readonly day?: number | undefined;
  readonly variance?: number | undefined;
  readonly gender?: string | undefined;
}): {
  readonly apiUrl: string;
  readonly webUrl: string;
  readonly payload: Readonly<Record<string, string | number>>;
} {
  const surname = options.surname?.trim() ?? '';
  const given = options.given?.trim() ?? '';
  const middle = options.middle?.trim() ?? '';
  const county = options.county?.trim() ?? '';
  const yearNum = validateFourDigitYear(options.year, '--year') ?? 0;
  const monthNum = options.month ?? 0;
  const dayNum = options.day ?? 0;
  const gender = options.gender?.trim() ?? '';
  const variance = options.variance !== undefined && options.variance > 0 ? String(options.variance) : '';

  const hasAny =
    surname.length > 0 ||
    given.length > 0 ||
    middle.length > 0 ||
    county.length > 0 ||
    yearNum > 0 ||
    monthNum > 0 ||
    gender.length > 0;
  if (!hasAny) {
    throw new CliValidationError(
      'OK2Explore requires at least one filter (--surname, --given, --county, --year, or --gender).'
    );
  }

  if (options.recordType === 'birth') {
    return {
      apiUrl: `${OK2EXPLORE_BASE}/api/Birth`,
      webUrl: `${OK2EXPLORE_BASE}/App/BirthSearch`,
      payload: {
        LastName: surname,
        FirstName: given,
        MiddleName: middle,
        Gender: gender,
        BirthDay: dayNum,
        BirthMonth: monthNum,
        BirthYear: yearNum,
        BirthCounty: county,
        Variance: variance,
      },
    };
  }

  return {
    apiUrl: `${OK2EXPLORE_BASE}/api/Death`,
    webUrl: `${OK2EXPLORE_BASE}/App/DeathSearch`,
    payload: {
      LastName: surname,
      FirstName: given,
      MiddleName: middle,
      Gender: gender,
      DeathDay: dayNum,
      DeathMonth: monthNum,
      DeathYear: yearNum,
      DeathCounty: county,
      Variance: variance,
    },
  };
}

export function parseOk2ExploreJson(
  payload: unknown,
  recordType: OkVitalType,
  limit: number
): {
  readonly total: number;
  readonly results: readonly OkVitalRecord[];
  readonly narrow_search_hint: string | null;
} {
  let rawTotal = 0;
  let rawRows: readonly unknown[] = [];
  if (Array.isArray(payload)) {
    rawTotal = payload.length;
    rawRows = payload;
  } else if (isPlainRecord(payload)) {
    const errMsg = typeof payload['errorMessage'] === 'string' ? payload['errorMessage'].trim() : '';
    if (errMsg) {
      throw new RecordRuntimeError(`OK2Explore returned an error: ${errMsg}`);
    }
    rawRows = Array.isArray(payload['searchResults']) ? payload['searchResults'] : [];
    rawTotal = typeof payload['totalRecords'] === 'number' ? payload['totalRecords'] : rawRows.length;
  } else {
    throw new RecordRuntimeError('Unexpected OK2Explore JSON response.');
  }

  const results: OkVitalRecord[] = [];
  const prefix = recordType === 'birth' ? 'birth' : 'death';
  for (const raw of rawRows.slice(0, limit)) {
    if (!isPlainRecord(raw)) {
      continue;
    }
    const str = (key: string): string | null => {
      const val = raw[key];
      return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
    };
    const num = (key: string): number | null => {
      const val = raw[key];
      return typeof val === 'number' && Number.isFinite(val) ? val : null;
    };
    const rawIso = str(`${prefix}Date`);
    const date = rawIso ? rawIso.slice(0, 10) : null;
    results.push({
      record_type: recordType,
      last_name: str('lastName') ?? '',
      first_name: str('firstName') ?? '',
      middle_name: str('middleName'),
      date,
      year: num(`${prefix}Year`),
      month: num(`${prefix}Month`),
      day: num(`${prefix}Day`),
      county: str(`${prefix}County`),
      gender: str('gender'),
    });
  }

  const narrowHint =
    rawTotal > 15 && results.length === 0
      ? `OK2Explore matched ${rawTotal} records (maximum 15 returned per query); narrow with --given, --county, or --year.`
      : null;

  return { total: rawTotal, results, narrow_search_hint: narrowHint };
}

export function parseOk2ExploreHtml(
  html: string,
  recordType: OkVitalType,
  limit: number
): {
  readonly total: number;
  readonly results: readonly OkVitalRecord[];
  readonly narrow_search_hint: string | null;
} {
  const $ = loadHtml(html);
  const results: OkVitalRecord[] = [];
  $('table tbody tr').each((_idx, trEl) => {
    if (results.length >= limit) {
      return;
    }
    const cells = $(trEl)
      .find('td')
      .map((_i, td) => collapseWhitespace($(td).text()))
      .get();
    if (cells.length < 4) {
      return;
    }
    const lastName = cells[0] ?? '';
    const firstName = cells[1] ?? '';
    const middleName = cells[2] || null;
    const date = cells[3] || null;
    const county = cells[4] || null;
    const gender = cells[5] || null;
    const yearMatch = /\b(\d{4})\b/.exec(date ?? '');
    results.push({
      record_type: recordType,
      last_name: lastName,
      first_name: firstName,
      middle_name: middleName,
      date,
      year: yearMatch?.[1] ? Number.parseInt(yearMatch[1], 10) : null,
      month: null,
      day: null,
      county,
      gender,
    });
  });
  return { total: results.length, results, narrow_search_hint: null };
}

async function runOkSearch(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, SEARCH_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom ok-archives search [QUERY...] [--query Q] [--type TYPE] [--from YYYY] [--to YYYY] [--page N] [--limit N] [--json]',
          summary: 'Search Gateway to Oklahoma History via the open OpenSearch JSON endpoint.',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }
  const parts = parsed.positionals.map((p) => p.trim()).filter(Boolean);
  const queryOpt = getStringOption(parsed, 'queryOpt')?.trim();
  if (queryOpt) {
    parts.unshift(queryOpt);
  }
  const query = parts.join(' ').trim();
  const typeFilter = getStringOption(parsed, 'type');
  const fromYear = validateFourDigitYear(getStringOption(parsed, 'from'), '--from');
  const toYear = validateFourDigitYear(getStringOption(parsed, 'to'), '--to');
  const page = getNumberOption(parsed, 'page') ?? 1;
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const apiUrl = buildOkOpenSearchUrl({ query, page });
  const resp = await httpRequest(apiUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: OK_GATEWAY_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Gateway to Oklahoma History returned HTTP ${resp.status} for ${apiUrl}`);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(resp.bytes.toString('utf8'));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Gateway to Oklahoma History returned invalid JSON: ${msg}`);
  }

  const { total, results } = parseOkOpenSearchJson(parsedJson, {
    limit,
    typeFilter,
    fromYear,
    toYear,
  });

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        api_url: apiUrl,
        page,
        total,
        count: results.length,
        results,
      }),
    };
  }

  const totalLabel = total !== null ? `${total} total (${results.length} shown)` : `${results.length} shown`;
  const lines: string[] = [`Gateway to Oklahoma History: ${totalLabel} for "${query}"`];
  for (const hit of results) {
    const meta = [hit.date, hit.type, hit.creator].filter(Boolean).join(' | ');
    lines.push(`- ${hit.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runOkOai(argv: readonly string[], ctx: RecordCommandContext): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, OAI_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom ok-archives oai [--verb Identify|ListSets|ListRecords|GetRecord] [--set SPEC] [--from DATE] [--until DATE] [--identifier ID] [--limit N] [--json]',
          summary: 'Query Gateway to Oklahoma History OAI-PMH XML endpoint.',
          options: OAI_OPTIONS,
        })
      ),
    };
  }
  const verb = (getStringOption(parsed, 'verb') ?? 'ListRecords') as OkOaiVerb;
  const set = getStringOption(parsed, 'set');
  const from = getStringOption(parsed, 'from');
  const until = getStringOption(parsed, 'until');
  const identifier = getStringOption(parsed, 'identifier');
  const resumptionToken = getStringOption(parsed, 'resumptionToken');
  const prefix = getStringOption(parsed, 'prefix') ?? 'oai_dc';
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const oaiUrl = buildOkOaiUrl({ verb, set, from, until, identifier, resumptionToken, prefix });
  const resp = await httpRequest(oaiUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/xml, text/xml' },
    urlPolicy: OK_GATEWAY_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Gateway to Oklahoma History OAI-PMH returned HTTP ${resp.status}`);
  }

  const parsedOai = parseOkOaiXml(resp.bytes.toString('utf8'), verb, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, { oai_url: oaiUrl, ...parsedOai }),
    };
  }

  const lines: string[] = [`Gateway to Oklahoma History OAI-PMH (${verb}):`];
  if (parsedOai.identity) {
    lines.push(`  Repository: ${parsedOai.identity.repository_name ?? 'unknown'}`);
    lines.push(`  Base URL:   ${parsedOai.identity.base_url ?? oaiUrl}`);
    if (parsedOai.identity.earliest_datestamp) {
      lines.push(`  Earliest:   ${parsedOai.identity.earliest_datestamp}`);
    }
  } else if (verb === 'ListSets') {
    for (const s of parsedOai.sets) {
      lines.push(`- [${s.spec}] ${s.name}`);
    }
  } else {
    for (const rec of parsedOai.records) {
      const meta = [rec.date, rec.type].filter(Boolean).join(' | ');
      lines.push(`- ${rec.title}${meta ? ` | ${meta}` : ''}`);
      lines.push(`  ID: ${rec.identifier}${rec.url ? ` | ${rec.url}` : ''}`);
    }
  }
  if (parsedOai.resumption_token) {
    lines.push(`Next resumption token: ${parsedOai.resumption_token}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runOkVitals(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, VITALS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom ok-archives vitals [SURNAME] [--type birth|death] [--surname NAME] [--given NAME] [--county NAME] [--year YYYY] [--variance N] [--limit N] [--json]',
          summary: 'Search OK2Explore Oklahoma historical birth and death indexes.',
          options: VITALS_OPTIONS,
        })
      ),
    };
  }

  const recordType = (getStringOption(parsed, 'type') ?? 'death') as OkVitalType;
  const positionalSurname =
    parsed.positionals
      .map((p) => p.trim())
      .filter(Boolean)
      .join(' ') || undefined;
  const surname = getStringOption(parsed, 'surname') ?? positionalSurname;
  const given = getStringOption(parsed, 'given');
  const middle = getStringOption(parsed, 'middle');
  const county = getStringOption(parsed, 'county');
  const year = getStringOption(parsed, 'year');
  const month = getNumberOption(parsed, 'month');
  const day = getNumberOption(parsed, 'day');
  const variance = getNumberOption(parsed, 'variance');
  const gender = getStringOption(parsed, 'gender');
  const limit = getNumberOption(parsed, 'limit') ?? 15;
  const asJson = getBooleanOption(parsed, 'asJson');

  const req = buildOk2ExploreRequest({
    recordType,
    surname,
    given,
    middle,
    county,
    year,
    month,
    day,
    variance,
    gender,
  });

  const resp = await httpRequest(req.apiUrl, {
    method: 'POST',
    userAgent: DEFAULT_USER_AGENT,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/html',
      Referer: req.webUrl,
    },
    body: JSON.stringify(req.payload),
    urlPolicy: OK2EXPLORE_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`OK2Explore returned HTTP ${resp.status} for ${req.apiUrl}`);
  }

  const bodyText = resp.bytes.toString('utf8');
  const trimmed = bodyText.trimStart();
  let parsedVitals: {
    readonly total: number;
    readonly results: readonly OkVitalRecord[];
    readonly narrow_search_hint: string | null;
  };
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyText);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new RecordRuntimeError(`OK2Explore returned malformed JSON: ${msg}`);
    }
    parsedVitals = parseOk2ExploreJson(rawJson, recordType, limit);
  } else {
    parsedVitals = parseOk2ExploreHtml(bodyText, recordType, limit);
  }

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        record_type: recordType,
        api_url: req.apiUrl,
        web_url: req.webUrl,
        total: parsedVitals.total,
        count: parsedVitals.results.length,
        narrow_search_hint: parsedVitals.narrow_search_hint,
        results: parsedVitals.results,
      }),
    };
  }

  const label = recordType === 'birth' ? 'OK2Explore Births' : 'OK2Explore Deaths';
  const lines: string[] = [`${label}: ${parsedVitals.total} total (${parsedVitals.results.length} shown)`];
  if (parsedVitals.narrow_search_hint) {
    lines.push(`Note: ${parsedVitals.narrow_search_hint}`);
  }
  for (const row of parsedVitals.results) {
    const fullName =
      [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' ') || '(unnamed)';
    const meta = [row.date, row.county, row.gender].filter(Boolean).join(' | ');
    lines.push(`- ${fullName}${meta ? ` | ${meta}` : ''}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runOkArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderOkArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runOkSearch(rest, ctx);
      case 'oai':
        return await runOkOai(rest, ctx);
      case 'vitals':
        return await runOkVitals(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom ok-archives --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
