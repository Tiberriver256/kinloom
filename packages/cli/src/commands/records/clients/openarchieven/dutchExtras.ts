import { CliValidationError } from '../../../../errors.js';
import {
  type CommandParseSpec,
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  type OptionSpec,
  parseCommandArgs,
} from '../../runtime/args.js';
import {
  DEFAULT_USER_AGENT,
  HttpStatusError,
  httpRequest,
  type UrlSecurityPolicy,
} from '../../runtime/http.js';
import { parseXml } from '../../runtime/parse.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  RecordRuntimeError,
} from '../../runtime/types.js';

export const DELPHER_SRU_BASE = 'https://jsru.kb.nl/sru/sru';
export const GEMEENTE_BASE = 'https://www.gemeentegeschiedenis.nl/gemeentenaam';

const DELPHER_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['jsru.kb.nl'],
  blockPrivateIps: true,
};

const GEMEENTE_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['www.gemeentegeschiedenis.nl', 'gemeentegeschiedenis.nl'],
  blockPrivateIps: true,
};

export interface DelpherArticleHit {
  readonly title: string;
  readonly date: string | null;
  readonly publisher: string | null;
  readonly article_type: string | null;
  readonly source: string | null;
  readonly identifier: string | null;
  readonly delpher_url: string | null;
}

export interface GemeenteHistory {
  readonly name: string;
  readonly uri: string;
  readonly province: string | null;
  readonly cbs_code: string | null;
  readonly amsterdam_code: string | null;
  readonly start_date: string | null;
  readonly end_date: string | null;
  readonly absorbed: readonly string[];
  readonly absorbed_by: readonly string[];
  readonly departement: string | null;
}

const DELPHER_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'QUERY',
    help: 'Search query string.',
  },
  {
    key: 'from',
    kind: 'string',
    flags: ['--from'],
    metavar: 'DATE',
    help: 'Start year or date (YYYY or YYYY-MM-DD).',
  },
  {
    key: 'to',
    kind: 'string',
    flags: ['--to'],
    metavar: 'DATE',
    help: 'End year or date (YYYY or YYYY-MM-DD).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum articles to return (1..50, default: 10).',
  },
  {
    key: 'start',
    kind: 'integer',
    flags: ['--start'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: '1-based startRecord offset (default: 1).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

export const DELPHER_PARSE_SPEC: CommandParseSpec = {
  options: DELPHER_OPTIONS,
  allowPositionals: true,
};

const GEMEENTE_OPTIONS: readonly OptionSpec[] = [
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

export const GEMEENTE_PARSE_SPEC: CommandParseSpec = {
  options: GEMEENTE_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  positionalLabel: 'name',
};

export function renderDelpherHelp(): string {
  return formatCommandUsage({
    usage:
      'kinloom openarchieven delpher [QUERY...] [--query Q] [--from YYYY] [--to YYYY] [--limit N] [--json]',
    summary: 'Search Dutch historical newspapers via Koninklijke Bibliotheek open Delpher SRU API.',
    options: DELPHER_OPTIONS,
  });
}

export function renderGemeenteHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom openarchieven gemeente <NAME> [--json]',
    summary: 'Look up Dutch municipal boundary and amalgamation history via gemeentegeschiedenis.nl.',
    options: GEMEENTE_OPTIONS,
  });
}

function normalizeDateBound(raw: string, edge: 'start' | 'end', flag: string): string {
  const trimmed = raw.trim();
  if (/^\d{4}$/.test(trimmed)) {
    return edge === 'start' ? `${trimmed}-01-01` : `${trimmed}-12-31`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  throw new CliValidationError(`Invalid ${flag} value '${raw}' (expected YYYY or YYYY-MM-DD).`);
}

export function buildDelpherCql(
  rawQuery: string,
  options: { readonly from?: string | undefined; readonly to?: string | undefined }
): string {
  const query = rawQuery.trim();
  if (!query) {
    throw new CliValidationError(
      'Missing Delpher search query. Example: kinloom openarchieven delpher --query "Rotterdam"'
    );
  }
  if (!options.from && !options.to) {
    return query;
  }
  const fromDate = options.from ? normalizeDateBound(options.from, 'start', '--from') : '1600-01-01';
  const toDate = options.to ? normalizeDateBound(options.to, 'end', '--to') : '1995-12-31';
  return `(${query}) and date within "${fromDate} ${toDate}"`;
}

function readXmlString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = readXmlString(item);
      if (found) return found;
    }
  }
  if (isPlainRecord(value) && typeof value['#text'] === 'string') {
    const trimmed = value['#text'].trim();
    return trimmed || null;
  }
  return null;
}

function delpherUrlFromIdentifier(identifier: string | null): string | null {
  if (!identifier) {
    return null;
  }
  const urnMatch = /urn=([^&]+?)(?::ocr)?$/i.exec(identifier);
  if (urnMatch?.[1]) {
    return `https://www.delpher.nl/nl/kranten/view?coll=ddd&identifier=${encodeURIComponent(urnMatch[1])}`;
  }
  return identifier;
}

export function parseDelpherSruXml(xml: string): {
  readonly total: number;
  readonly results: readonly DelpherArticleHit[];
} {
  const parsed = parseXml(xml);
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed['srw:searchRetrieveResponse'])) {
    throw new RecordRuntimeError('Unexpected KB Delpher SRU XML response.');
  }
  const root = parsed['srw:searchRetrieveResponse'];
  const totalRaw = readXmlString(root['srw:numberOfRecords']);
  const total = totalRaw ? Number.parseInt(totalRaw, 10) || 0 : 0;
  const recordsWrapper = isPlainRecord(root['srw:records']) ? root['srw:records'] : {};
  const rawRecords = recordsWrapper['srw:record'];
  const list = Array.isArray(rawRecords) ? rawRecords : rawRecords ? [rawRecords] : [];

  const results: DelpherArticleHit[] = [];
  for (const rawRec of list) {
    if (!isPlainRecord(rawRec) || !isPlainRecord(rawRec['srw:recordData'])) {
      continue;
    }
    const data = rawRec['srw:recordData'];
    const identifier = readXmlString(data['dc:identifier']);
    const rawDate = readXmlString(data['dc:date']);
    const date = rawDate ? rawDate.slice(0, 10).replace(/\//g, '-') : null;
    results.push({
      title: readXmlString(data['dc:title']) ?? '(untitled)',
      date,
      publisher: readXmlString(data['dc:publisher']),
      article_type: readXmlString(data['dc:type']),
      source: readXmlString(data['dc:source']),
      identifier,
      delpher_url: delpherUrlFromIdentifier(identifier),
    });
  }
  return { total, results };
}

function normalizeUriList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return items.map((entry) => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean);
}

export function parseGemeenteJson(payload: unknown, fallbackName: string): GemeenteHistory {
  if (!isPlainRecord(payload) || typeof payload['name'] !== 'string') {
    throw new RecordRuntimeError(`Unexpected gemeentegeschiedenis.nl response for '${fallbackName}'.`);
  }
  const cleanDate = (val: unknown): string | null =>
    typeof val === 'string' && val.trim() ? val.trim().slice(0, 10) : null;
  const dept = isPlainRecord(payload['inDepartement'])
    ? typeof payload['inDepartement']['nl'] === 'string'
      ? payload['inDepartement']['nl'].trim()
      : null
    : typeof payload['inDepartement'] === 'string'
      ? payload['inDepartement'].trim()
      : null;

  return {
    name: payload['name'].trim(),
    uri:
      typeof payload['uri'] === 'string'
        ? payload['uri'].trim()
        : `${GEMEENTE_BASE}/${encodeURIComponent(fallbackName)}`,
    province:
      typeof payload['inProvince'] === 'string' && payload['inProvince'].trim()
        ? payload['inProvince'].trim()
        : null,
    cbs_code:
      typeof payload['cbscode'] === 'string' && payload['cbscode'].trim() ? payload['cbscode'].trim() : null,
    amsterdam_code:
      typeof payload['amsterdamCode'] === 'string' && payload['amsterdamCode'].trim()
        ? payload['amsterdamCode'].trim()
        : null,
    start_date: cleanDate(payload['startDate']),
    end_date: cleanDate(payload['endDate']),
    absorbed: normalizeUriList(payload['absorbed']),
    absorbed_by: normalizeUriList(payload['absorbedBy']),
    departement: dept || null,
  };
}

export async function runDelpher(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, DELPHER_PARSE_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderDelpherHelp()) };
  }
  const queryParts = parsed.positionals.map((p) => p.trim()).filter(Boolean);
  const queryOpt = getStringOption(parsed, 'queryOpt')?.trim();
  if (queryOpt) {
    queryParts.unshift(queryOpt);
  }
  const rawQuery = queryParts.join(' ').trim();
  const from = getStringOption(parsed, 'from');
  const to = getStringOption(parsed, 'to');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const start = getNumberOption(parsed, 'start') ?? 1;
  const asJson = getBooleanOption(parsed, 'asJson');

  const cql = buildDelpherCql(rawQuery, { from, to });
  const params = new URLSearchParams({
    version: '1.2',
    operation: 'searchRetrieve',
    'x-collection': 'DDD_artikel',
    query: cql,
    maximumRecords: String(limit),
    startRecord: String(start),
  });
  const url = `${DELPHER_SRU_BASE}?${params.toString()}`;
  const resp = await httpRequest(url, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/xml' },
    urlPolicy: DELPHER_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });
  const { total, results } = parseDelpherSruXml(resp.bytes.toString('utf8'));

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, { query: rawQuery, cql, total, start, results }),
    };
  }

  const lines: string[] = [
    `KB Delpher SRU: ${total} articles found (showing ${results.length} from ${start})`,
  ];
  for (const item of results) {
    const meta = [item.date, item.publisher, item.article_type].filter(Boolean).join(' | ');
    lines.push(`- ${item.title}${meta ? ` | ${meta}` : ''}`);
    if (item.delpher_url) {
      lines.push(`  ${item.delpher_url}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export async function runGemeente(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, GEMEENTE_PARSE_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderGemeenteHelp()) };
  }
  const name = parsed.positionals.join(' ').trim();
  if (!name) {
    throw new CliValidationError(
      'Missing Dutch municipality name. Example: kinloom openarchieven gemeente Zundert'
    );
  }
  const asJson = getBooleanOption(parsed, 'asJson');
  const url = `${GEMEENTE_BASE}/${encodeURIComponent(name)}`;

  let respBytes: Buffer;
  try {
    const resp = await httpRequest(url, {
      userAgent: DEFAULT_USER_AGENT,
      headers: { Accept: 'application/json' },
      urlPolicy: GEMEENTE_URL_POLICY,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
    });
    respBytes = resp.bytes;
  } catch (err: unknown) {
    if (err instanceof HttpStatusError && err.status === 404) {
      throw new RecordRuntimeError(`Dutch municipality '${name}' was not found on gemeentegeschiedenis.nl.`);
    }
    throw err;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(respBytes.toString('utf8')) as unknown;
  } catch {
    throw new RecordRuntimeError(`gemeentegeschiedenis.nl returned non-JSON for '${name}'.`);
  }
  const history = parseGemeenteJson(payload, name);

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, history) };
  }

  const lines: string[] = [
    `${history.name}${history.province ? ` (${history.province})` : ''}`,
    `URI: ${history.uri}`,
  ];
  if (history.cbs_code || history.amsterdam_code) {
    lines.push(`Codes: CBS ${history.cbs_code ?? '-'} | Amsterdam ${history.amsterdam_code ?? '-'}`);
  }
  if (history.start_date || history.end_date) {
    lines.push(`Span: ${history.start_date ?? '1812'} .. ${history.end_date ?? 'present'}`);
  }
  if (history.absorbed.length > 0) {
    lines.push(`Absorbed: ${history.absorbed.join(', ')}`);
  }
  if (history.absorbed_by.length > 0) {
    lines.push(`Absorbed by: ${history.absorbed_by.join(', ')}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}
