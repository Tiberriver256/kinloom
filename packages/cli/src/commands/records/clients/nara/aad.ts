import path from 'node:path';
import * as cheerio from 'cheerio';
import { CliValidationError } from '../../../../errors.js';
import {
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringListOption,
  getStringOption,
  type OptionSpec,
  parseCommandArgs,
} from '../../runtime/args.js';
import { cachedJsonCall } from '../../runtime/cache.js';
import { CookieJar, DEFAULT_RETRY_STATUSES, httpRequest, SsrfBlockedError } from '../../runtime/http.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  RecordRuntimeError,
} from '../../runtime/types.js';
import { getCacheRoot } from './catalogCache.js';
import {
  type AadNumidentParents,
  type AadNumidentRecord,
  buildNumidentCitation,
  hasNumidentFieldSignals,
  isNumidentDatabase,
  isNumidentTable,
  NUMIDENT_FILE_UNITS,
  NUMIDENT_TABLES,
  type NumidentFileUnitSpec,
  type NumidentTableSpec,
  parseNumidentFields,
  resolveNumidentFileUnit,
} from './numident.js';
import { resolveQueryTtlHours } from './queryAndRecords.js';
import { API_ATTEMPTS, API_READ_TIMEOUT_MS, USER_AGENT } from './types.js';

export {
  type AadNumidentParents,
  type AadNumidentRecord,
  buildNumidentCitation,
  isNumidentDatabase,
  isNumidentTable,
  NUMIDENT_FILE_UNITS,
  NUMIDENT_TABLES,
  type NumidentFileUnitSpec,
  type NumidentTableSpec,
  parseNumidentFields,
};

export const AAD_ORIGIN = 'https://aad.archives.gov';
export const AAD_SEARCH_BASE = `${AAD_ORIGIN}/aad/free-text-search-results.jsp`;
export const AAD_PARTIAL_RECORDS_BASE = `${AAD_ORIGIN}/aad/display-partial-records.jsp`;
export const AAD_RECORD_BASE = `${AAD_ORIGIN}/aad/record-detail.jsp`;
export const ALLOWED_AAD_HOSTS = ['aad.archives.gov'] as const;

export const AAD_BROWSER_HEADERS: Readonly<Record<string, string>> = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
  'Accept-Language': 'en-US,en;q=0.9',
};

const MAX_PLEASE_WAIT_REFRESHES = 2;

export interface AadDatabasePreset {
  readonly code: string;
  readonly param: 'cat' | 's' | 'f';
  readonly value: string;
  readonly label: string;
  readonly kind: 'military' | 'numident';
  readonly recordGroup?: string | undefined;
  readonly series?: string | undefined;
}

export const AAD_DATABASE_PRESETS: Readonly<Record<string, AadDatabasePreset>> = {
  'wwii-enlistment': {
    code: 'WR26',
    param: 'cat',
    value: 'WR26',
    label: 'World War II Army Enlistment Records, 1938–1946',
    kind: 'military',
  },
  'wwii-pow': {
    code: 'WR25',
    param: 'cat',
    value: 'WR25',
    label: 'World War II Prisoners of War Data File, 7 December 1941–19 November 1946',
    kind: 'military',
  },
  'korean-casualties': {
    code: 'WR28',
    param: 'cat',
    value: 'WR28',
    label: 'Korean Conflict Casualty File',
    kind: 'military',
  },
  'vietnam-casualties': {
    code: 'WR29',
    param: 'cat',
    value: 'WR29',
    label: 'Vietnam Conflict Extract Data File',
    kind: 'military',
  },
  numident: {
    code: 'numident',
    param: 's',
    value: '5057',
    label: 'Social Security Numerical Identification Files (NUMIDENT), RG 47, Series 5057, 1936–2007',
    kind: 'numident',
    recordGroup: 'RG 47',
    series: '5057',
  },
  'numident-apps': {
    code: 'numident-apps',
    param: 'f',
    value: '5138',
    label: 'NUMIDENT Application (SS-5) Files, RG 47, Series 5057, 1936–2007',
    kind: 'numident',
    recordGroup: 'RG 47',
    series: '5057',
  },
  'numident-claims': {
    code: 'numident-claims',
    param: 'f',
    value: '5158',
    label: 'NUMIDENT Claim Files, RG 47, Series 5057, 1936–2007',
    kind: 'numident',
    recordGroup: 'RG 47',
    series: '5057',
  },
  'numident-deaths': {
    code: 'numident-deaths',
    param: 'f',
    value: '5058',
    label: 'NUMIDENT Death Files, RG 47, Series 5057, 1936–2007',
    kind: 'numident',
    recordGroup: 'RG 47',
    series: '5057',
  },
};

export const AAD_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'query',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'QUERY',
    help: 'Free-text search query (or pass positional query terms).',
  },
  {
    key: 'database',
    kind: 'string',
    flags: ['--db', '--database', '--cat'],
    metavar: 'DB',
    help: 'AAD preset (wwii-enlistment, wwii-pow, korean-casualties, vietnam-casualties, numident, numident-apps, numident-claims, numident-deaths) or category code.',
  },
  {
    key: 'table',
    kind: 'string',
    flags: ['--table', '--dt'],
    metavar: 'DT',
    help: 'AAD data table ID (e.g. 3400..3447 for NUMIDENT Series 5057 alphabetical tables).',
  },
  {
    key: 'record',
    kind: 'string',
    flags: ['--record', '--rid'],
    metavar: 'ID_OR_URL',
    help: 'Fetch a single AAD record detail by record ID (with --db or --table) or full aad.archives.gov URL.',
  },
  {
    key: 'fields',
    kind: 'string',
    flags: ['--field'],
    multiple: true,
    metavar: 'KEY=VAL',
    help: 'Additional query parameter filter in key=value form (repeatable).',
  },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: '1-based result page number (default: 1).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['-n', '--limit', '--rows'],
    min: 1,
    max: 100,
    default: 25,
    metavar: 'N',
    help: 'Maximum rows to return (1..100, default: 25).',
  },
  {
    key: 'asJson',
    kind: 'boolean',
    flags: ['--json'],
    help: 'Emit deterministic structured JSON with boolean cache_hit.',
  },
  {
    key: 'refresh',
    kind: 'boolean',
    flags: ['--refresh'],
    help: 'Bypass the local disk cache and fetch fresh AAD results.',
  },
  {
    key: 'cacheTtlHours',
    kind: 'number',
    flags: ['--cache-ttl-hours'],
    min: 0,
    metavar: 'HOURS',
    help: 'Cache TTL in hours (default 168; env KINLOOM_NARA_QUERY_TTL_HOURS; 0 disables reads).',
  },
];

export const AAD_PARSE_SPEC = {
  options: AAD_OPTIONS,
  allowPositionals: true,
} as const;

export interface AadSearchRecord {
  readonly record_id: string | null;
  readonly detail_url: string | null;
  readonly fields: Readonly<Record<string, string>>;
  readonly numident?: AadNumidentRecord | undefined;
}

export interface AadSearchPayload {
  readonly query: string;
  readonly database: string | null;
  readonly table?: string | null | undefined;
  readonly url: string;
  readonly page: number;
  readonly limit: number;
  readonly total: number;
  readonly records: readonly AadSearchRecord[];
}

export interface AadRecordDetailPayload {
  readonly record_id: string;
  readonly database: string | null;
  readonly table?: string | null | undefined;
  readonly url: string;
  readonly title: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly numident?: AadNumidentRecord | undefined;
}

export function resolveAadDatabase(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const preset = AAD_DATABASE_PRESETS[trimmed.toLowerCase()];
  if (preset) {
    return preset.code;
  }
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid AAD database code '${raw}'.`);
  }
  return trimmed;
}

export function validateAadTableId(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (!/^\d{1,8}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid AAD table ID '${raw}'; expected numeric dt value (e.g. 3400).`);
  }
  return trimmed;
}

export function validateAadUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new CliValidationError(`Invalid AAD URL: '${rawUrl}'`);
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'aad.archives.gov') {
    throw new CliValidationError(`Refusing non-AAD URL '${rawUrl}'; expected https://aad.archives.gov/...`);
  }
  if (parsed.username || parsed.password) {
    throw new CliValidationError('Refusing URL containing embedded credentials.');
  }
  return parsed.toString();
}

export function buildAadSearchUrl(options: {
  readonly query: string;
  readonly database: string | null;
  readonly table?: string | null | undefined;
  readonly page: number;
  readonly limit: number;
  readonly extraFields: Readonly<Record<string, string>>;
}): string {
  const params = new URLSearchParams();
  const tableId = options.table ?? null;

  if (tableId) {
    params.set('dt', tableId);
    const fileUnit = resolveNumidentFileUnit(options.database, tableId);
    if (fileUnit) {
      params.set('f', fileUnit);
    }
    params.set('q', options.query);
    params.set('cat', 'all');
    params.set('tf', 'F');
    params.set('pg', String(options.page));
    params.set('rpp', String(options.limit));
  } else {
    params.set('q', options.query);
    if (options.database) {
      const preset = AAD_DATABASE_PRESETS[options.database.toLowerCase()];
      if (preset) {
        params.set(preset.param, preset.value);
      } else {
        params.set('cat', options.database);
      }
    }
    params.set('pg', String(options.page));
    params.set('rpp', String(options.limit));
  }

  for (const key of Object.keys(options.extraFields).toSorted()) {
    const val = options.extraFields[key];
    if (val !== undefined) {
      params.set(key, val);
    }
  }
  const base = tableId ? AAD_PARTIAL_RECORDS_BASE : AAD_SEARCH_BASE;
  return `${base}?${params.toString()}`;
}

export function buildAadRecordUrl(
  rawRecord: string,
  database: string | null,
  table?: string | null
): {
  readonly recordId: string;
  readonly tableId: string | null;
  readonly url: string;
} {
  const trimmed = rawRecord.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const validated = validateAadUrl(trimmed);
    const parsed = new URL(validated);
    const rid = parsed.searchParams.get('rid') ?? parsed.searchParams.get('id') ?? trimmed;
    const dt = parsed.searchParams.get('dt') ?? table ?? null;
    return { recordId: rid, tableId: dt, url: validated };
  }
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid AAD record identifier '${rawRecord}'.`);
  }
  const params = new URLSearchParams();
  if (table) {
    params.set('dt', table);
  } else if (database) {
    const preset = AAD_DATABASE_PRESETS[database.toLowerCase()];
    if (preset && preset.param !== 'cat') {
      params.set(preset.param, preset.value);
    } else {
      params.set('dt', database);
    }
  }
  params.set('rid', trimmed);
  return { recordId: trimmed, tableId: table ?? null, url: `${AAD_RECORD_BASE}?${params.toString()}` };
}

function normalizeWhitespace(value: string): string {
  return value
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveDetailLink(href: string | undefined): {
  readonly detailUrl: string | null;
  readonly recordId: string | null;
  readonly tableId: string | null;
  readonly matchCount: number | null;
} {
  if (!href) {
    return { detailUrl: null, recordId: null, tableId: null, matchCount: null };
  }
  const trimmed = href.trim();
  if (!trimmed || trimmed.toLowerCase().startsWith('javascript:')) {
    return { detailUrl: null, recordId: null, tableId: null, matchCount: null };
  }
  try {
    const resolved = new URL(trimmed, `${AAD_ORIGIN}/aad/`);
    if (resolved.hostname.toLowerCase() !== 'aad.archives.gov') {
      return { detailUrl: null, recordId: null, tableId: null, matchCount: null };
    }
    const rid = resolved.searchParams.get('rid') ?? resolved.searchParams.get('id');
    const dt = resolved.searchParams.get('dt');
    const rawMtch = resolved.searchParams.get('mtch');
    const matchCount = rawMtch && /^\d+$/.test(rawMtch) ? Number.parseInt(rawMtch, 10) : null;
    return { detailUrl: resolved.toString(), recordId: rid, tableId: dt, matchCount };
  } catch {
    return { detailUrl: null, recordId: null, tableId: null, matchCount: null };
  }
}

function parseContinuationRowFields(
  $: cheerio.CheerioAPI,
  cellEl: Parameters<cheerio.CheerioAPI>[0]
): Record<string, string> {
  const out: Record<string, string> = {};
  const html = $(cellEl).html() ?? '';
  if (!/<(?:b|strong)\b/i.test(html)) {
    return out;
  }
  for (const segment of html.split(/<br\s*\/?>/i)) {
    const frag = cheerio.load(`<div>${segment}</div>`);
    const labelEl = frag('b, strong').first();
    const rawLabel = normalizeWhitespace(labelEl.text()).replace(/:+$/, '');
    if (!rawLabel) {
      continue;
    }
    labelEl.remove();
    const rawValue = normalizeWhitespace(frag('div').text());
    if (rawValue) {
      out[rawLabel] = rawValue;
    }
  }
  return out;
}

export function isAadPleaseWaitRefresh(html: string): boolean {
  const sample = html.slice(0, 2048);
  return (
    /<meta[^>]+http-equiv\s*=\s*['"]?refresh['"]?/i.test(sample) &&
    /please\s+wait/i.test(sample) &&
    !sample.includes('<table')
  );
}

export function extractNumidentTableLink(
  html: string,
  preferredFileUnit: string | null
): { readonly url: string; readonly tableId: string } | null {
  const $ = cheerio.load(html);
  let fallback: { readonly url: string; readonly tableId: string } | null = null;

  for (const anchor of $('a[href*="display-partial-records.jsp"]').toArray()) {
    const href = $(anchor).attr('href') ?? '';
    try {
      const resolved = new URL(href, `${AAD_ORIGIN}/aad/`);
      if (resolved.hostname.toLowerCase() !== 'aad.archives.gov') {
        continue;
      }
      const dt = resolved.searchParams.get('dt');
      if (!dt || !isNumidentTable(dt)) {
        continue;
      }
      const f = resolved.searchParams.get('f') ?? NUMIDENT_TABLES[dt]?.fileUnit ?? null;
      const entry = { url: resolved.toString(), tableId: dt };
      if (preferredFileUnit && f === preferredFileUnit) {
        return entry;
      }
      if (!fallback) {
        fallback = entry;
      }
    } catch {
      // Ignore malformed href attributes.
    }
  }
  return fallback;
}

export function parseAadSearchHtml(
  html: string,
  meta: {
    readonly query: string;
    readonly database: string | null;
    readonly table?: string | null | undefined;
    readonly url: string;
    readonly page: number;
    readonly limit: number;
  }
): AadSearchPayload {
  const $ = cheerio.load(html);
  const bodyText = normalizeWhitespace($('body').text());
  const totalMatch =
    /(?:total\s+records|displaying\s+[\d,]+\s*[-–]\s*[\d,]+\s+of|matching\s+records|of|found)\s*[:\s]*([\d,]+)/i.exec(
      bodyText
    );
  let parsedTotal = totalMatch?.[1] ? Number.parseInt(totalMatch[1].replaceAll(',', ''), 10) : 0;

  const queryResultsTable = $('table#queryResults').toArray();
  const candidateTables = queryResultsTable.length > 0 ? queryResultsTable : $('table').toArray();
  const numidentContext = isNumidentDatabase(meta.database) || isNumidentTable(meta.table);

  const records: AadSearchRecord[] = [];
  for (const table of candidateTables) {
    const rows = $(table).find('tr').toArray();
    if (rows.length < 2) {
      continue;
    }
    const headerCells = $(rows[0])
      .find('th, td')
      .toArray()
      .map((cell) => normalizeWhitespace($(cell).text()));
    if (headerCells.filter((h) => h.length > 0).length < 2) {
      continue;
    }

    const mutableRows: Array<{
      recordId: string | null;
      detailUrl: string | null;
      tableId: string | null;
      fields: Record<string, string>;
    }> = [];

    for (let i = 1; i < rows.length; i += 1) {
      const cells = $(rows[i]).find('td').toArray();
      if (cells.length === 0) {
        continue;
      }
      const isSortRow = cells.every((cell) => $(cell).hasClass('sort_column'));
      if (isSortRow) {
        continue;
      }

      if (cells.length === 1 && cells[0] && $(cells[0]).attr('colspan')) {
        const extra = parseContinuationRowFields($, cells[0]);
        const prev = mutableRows.at(-1);
        if (prev && Object.keys(extra).length > 0) {
          for (const [k, v] of Object.entries(extra)) {
            if (!prev.fields[k]) {
              prev.fields[k] = v;
            }
          }
        }
        continue;
      }

      if (mutableRows.length >= meta.limit) {
        break;
      }

      const fields: Record<string, string> = {};
      let detailUrl: string | null = null;
      let recordId: string | null = null;
      let rowTableId: string | null = meta.table ?? null;

      for (let c = 0; c < cells.length; c += 1) {
        const cell = cells[c];
        if (!cell) continue;
        const key = headerCells[c] || `col_${c + 1}`;
        const text = normalizeWhitespace($(cell).text());
        if (text && key.toLowerCase() !== 'view record') {
          fields[key] = text;
        }
        if (!detailUrl) {
          const href = $(cell).find('a[href]').first().attr('href');
          const link = resolveDetailLink(href);
          if (link.detailUrl) {
            detailUrl = link.detailUrl;
            recordId = link.recordId;
            rowTableId = link.tableId ?? rowTableId;
            if (parsedTotal === 0 && link.matchCount !== null) {
              parsedTotal = link.matchCount;
            }
          }
        }
      }

      if (Object.keys(fields).length > 0) {
        mutableRows.push({ recordId, detailUrl, tableId: rowTableId, fields });
      }
    }

    if (mutableRows.length > 0) {
      for (const row of mutableRows) {
        const shouldAttachNumident =
          numidentContext || isNumidentTable(row.tableId) || hasNumidentFieldSignals(row.fields);
        const numident = shouldAttachNumident
          ? parseNumidentFields(row.fields, {
              database: meta.database,
              tableId: row.tableId,
              recordId: row.recordId,
              sourceUrl: row.detailUrl ?? meta.url,
            })
          : undefined;
        records.push({
          record_id: row.recordId,
          detail_url: row.detailUrl,
          fields: row.fields,
          ...(numident ? { numident } : {}),
        });
      }
      break;
    }
  }

  return {
    query: meta.query,
    database: meta.database,
    ...(meta.table ? { table: meta.table } : {}),
    url: meta.url,
    page: meta.page,
    limit: meta.limit,
    total: parsedTotal > 0 ? parsedTotal : records.length,
    records,
  };
}

export function parseAadRecordHtml(
  html: string,
  meta: {
    readonly recordId: string;
    readonly database: string | null;
    readonly table?: string | null | undefined;
    readonly url: string;
  }
): AadRecordDetailPayload {
  const $ = cheerio.load(html);
  const title = normalizeWhitespace($('h1, h2, title').first().text()) || `AAD Record ${meta.recordId}`;
  const fields: Record<string, string> = {};

  for (const row of $('table tr').toArray()) {
    const cells = $(row).find('th, td').toArray();
    if (cells.length >= 2) {
      const key = normalizeWhitespace($(cells[0]).text()).replace(/:$/, '');
      const rawSecond = normalizeWhitespace($(cells[1]).text());
      const rawThird = cells.length >= 3 ? normalizeWhitespace($(cells[2]).text()) : '';
      const meaning =
        rawThird && rawThird.toLowerCase() !== 'view' && rawThird.toLowerCase() !== 'meaning'
          ? rawThird
          : rawSecond;
      if (key && meaning && key.toLowerCase() !== 'field title') {
        fields[key] = meaning;
      }
    }
  }

  const shouldAttachNumident =
    isNumidentDatabase(meta.database) || isNumidentTable(meta.table) || hasNumidentFieldSignals(fields);
  const numident = shouldAttachNumident
    ? parseNumidentFields(fields, {
        database: meta.database,
        tableId: meta.table ?? null,
        recordId: meta.recordId,
        sourceUrl: meta.url,
      })
    : undefined;

  return {
    record_id: meta.recordId,
    database: meta.database,
    ...(meta.table ? { table: meta.table } : {}),
    url: meta.url,
    title,
    fields,
    ...(numident ? { numident } : {}),
  };
}

function parseAadSearchJson(
  raw: unknown,
  meta: {
    readonly query: string;
    readonly database: string | null;
    readonly table?: string | null | undefined;
    readonly url: string;
    readonly page: number;
    readonly limit: number;
  }
): AadSearchPayload {
  if (!isPlainRecord(raw)) {
    throw new RecordRuntimeError('Unexpected non-object JSON payload from NARA AAD.');
  }
  const rawRecords = Array.isArray(raw['records'])
    ? raw['records']
    : Array.isArray(raw['results'])
      ? raw['results']
      : [];
  const records: AadSearchRecord[] = [];
  for (const entry of rawRecords.slice(0, meta.limit)) {
    if (!isPlainRecord(entry)) {
      continue;
    }
    const fields: Record<string, string> = {};
    const rawFields = isPlainRecord(entry['fields']) ? entry['fields'] : entry;
    for (const [k, v] of Object.entries(rawFields)) {
      if (k === 'record_id' || k === 'detail_url') continue;
      if (v !== null && v !== undefined && String(v).trim().length > 0) {
        fields[k] = String(v).trim();
      }
    }
    const rid =
      typeof entry['record_id'] === 'string'
        ? entry['record_id']
        : typeof entry['rid'] === 'string'
          ? entry['rid']
          : null;
    const detailUrl = typeof entry['detail_url'] === 'string' ? entry['detail_url'] : null;
    records.push({ record_id: rid, detail_url: detailUrl, fields });
  }
  const total =
    typeof raw['total'] === 'number' && Number.isFinite(raw['total']) ? raw['total'] : records.length;
  return {
    query: meta.query,
    database: meta.database,
    ...(meta.table ? { table: meta.table } : {}),
    url: meta.url,
    page: meta.page,
    limit: meta.limit,
    total,
    records,
  };
}

function parseJsonOrRuntimeError(text: string, label: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new RecordRuntimeError(`${label} returned invalid JSON payload.`);
  }
}

function isAadSearchPayload(value: unknown): value is AadSearchPayload {
  return isPlainRecord(value) && Array.isArray(value['records']) && typeof value['url'] === 'string';
}

function isAadRecordDetailPayload(value: unknown): value is AadRecordDetailPayload {
  return isPlainRecord(value) && isPlainRecord(value['fields']) && typeof value['url'] === 'string';
}

async function fetchAadPage(
  ctx: RecordCommandContext,
  url: string,
  label: string,
  cookieJar: CookieJar = new CookieJar()
): Promise<{ readonly contentType: string; readonly text: string; readonly finalUrl: string }> {
  validateAadUrl(url);
  try {
    let refreshAttempt = 0;
    for (;;) {
      const res = await httpRequest(url, {
        method: 'GET',
        headers: AAD_BROWSER_HEADERS,
        userAgent: USER_AGENT,
        timeoutMs: API_READ_TIMEOUT_MS,
        maxAttempts: API_ATTEMPTS,
        baseBackoffMs: 500,
        retryStatuses: DEFAULT_RETRY_STATUSES,
        urlPolicy: { allowedSchemes: ['https:'], allowedHosts: ALLOWED_AAD_HOSTS, blockPrivateIps: true },
        cookieJar,
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs: ctx.nowMs,
        throwOnHttpError: false,
        rejectAntiBotChallenge: true,
      });
      validateAadUrl(res.url);
      if (res.status >= 400) {
        throw new RecordRuntimeError(`${label} returned HTTP ${res.status} from ${res.url}`);
      }
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      const text = res.bytes.toString('utf8');
      if (isAadPleaseWaitRefresh(text)) {
        if (refreshAttempt < MAX_PLEASE_WAIT_REFRESHES) {
          refreshAttempt += 1;
          await ctx.sleepFn(250);
          continue;
        }
        throw new RecordRuntimeError(`${label} timed out on AAD Please Wait interstitial at ${res.url}`);
      }
      if (
        /service unavailable|access denied|temporarily unavailable/i.test(text) &&
        !text.includes('<table')
      ) {
        throw new RecordRuntimeError(`${label} returned an error page from ${res.url}`);
      }
      return { contentType, text, finalUrl: res.url };
    }
  } catch (err: unknown) {
    if (err instanceof SsrfBlockedError) {
      throw new CliValidationError(err.message);
    }
    if (err instanceof CliValidationError || err instanceof RecordRuntimeError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`${label} request failed: ${message}`);
  }
}

export function parseExtraFields(rawFields: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of rawFields) {
    const eqIdx = item.indexOf('=');
    if (eqIdx <= 0) {
      throw new CliValidationError(`Invalid --field '${item}'; expected KEY=VALUE.`);
    }
    const key = item.slice(0, eqIdx).trim();
    const value = item.slice(eqIdx + 1).trim();
    if (!key) {
      throw new CliValidationError(`Invalid --field '${item}'; key must not be empty.`);
    }
    out[key] = value;
  }
  return out;
}

export function renderAadHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom nara aad [QUERY...] [options]',
    summary: 'Search or fetch records from NARA Access to Archival Databases (aad.archives.gov).',
    options: AAD_OPTIONS,
    notes: [
      'Military presets (--db): wwii-enlistment (WR26), wwii-pow (WR25), korean-casualties (WR28), vietnam-casualties (WR29).',
      'NUMIDENT presets (--db, RG 47 Series 5057, 1936–2007): numident (s=5057), numident-apps (f=5138), numident-claims (f=5158), numident-deaths (f=5058).',
      'Use --table <dt> (e.g. 3400..3447) to query a specific Series 5057 alphabetical table directly.',
      'Examples:',
      '  kinloom nara aad "Mercer" --db wwii-enlistment --json',
      '  kinloom nara aad "Mercer" --db numident-deaths --table 3405 --json',
      '  kinloom nara aad --db numident-apps --query "Clara Vance" --limit 10 --json',
      '  kinloom nara aad --record 123456 --db WR26 --json',
    ],
  });
}

function formatNumidentTextLines(rec: AadSearchRecord): readonly string[] {
  const num = rec.numident;
  if (!num) {
    const summary = Object.entries(rec.fields)
      .slice(0, 5)
      .map(([k, v]) => `${k}=${v}`)
      .join(' | ');
    const out = [`- ${rec.record_id ? `[${rec.record_id}] ` : ''}${summary}`];
    if (rec.detail_url) {
      out.push(`  ${rec.detail_url}`);
    }
    return out;
  }
  const parts: string[] = [num.name ?? '(unnamed)'];
  if (num.birth_date) parts.push(`b. ${num.birth_date}`);
  if (num.death_date) parts.push(`d. ${num.death_date}`);
  if (num.birthplace) parts.push(num.birthplace);
  if (num.parents) {
    const parentBits = [
      num.parents.father ? `F: ${num.parents.father}` : null,
      num.parents.mother ? `M: ${num.parents.mother}` : null,
    ].filter(Boolean);
    if (parentBits.length > 0) {
      parts.push(`parents(${parentBits.join('; ')})`);
    }
  }
  return [`- ${rec.record_id ? `[${rec.record_id}] ` : ''}${parts.join(' | ')}`, `  ${num.source_url}`];
}

export async function runAad(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, AAD_PARSE_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderAadHelp()) };
  }

  const database = resolveAadDatabase(getStringOption(parsed, 'database'));
  const table = validateAadTableId(getStringOption(parsed, 'table'));
  const recordOpt = getStringOption(parsed, 'record');
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveQueryTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx.env);
  const cacheDir = path.join(getCacheRoot(ctx), 'aad');

  if (recordOpt) {
    const { recordId, tableId, url } = buildAadRecordUrl(recordOpt, database, table);
    const { value, cacheHit } = await cachedJsonCall<AadRecordDetailPayload>({
      cacheDir,
      kind: 'nara_aad_record',
      payload: { record_id: recordId, database, table: tableId, url },
      ttlHours,
      refresh,
      fetch: async () => {
        const { contentType, text } = await fetchAadPage(ctx, url, 'NARA AAD record');
        if (contentType.includes('application/json')) {
          const parsedJson = parseJsonOrRuntimeError(text, 'NARA AAD record');
          if (!isPlainRecord(parsedJson)) {
            throw new RecordRuntimeError('Unexpected non-object JSON payload from NARA AAD record.');
          }
          const rawFields = isPlainRecord(parsedJson['fields']) ? parsedJson['fields'] : parsedJson;
          const fields: Record<string, string> = {};
          for (const [k, v] of Object.entries(rawFields)) {
            if (v !== null && v !== undefined && String(v).trim().length > 0) {
              fields[k] = String(v).trim();
            }
          }
          return {
            record_id: recordId,
            database,
            ...(tableId ? { table: tableId } : {}),
            url,
            title: typeof parsedJson['title'] === 'string' ? parsedJson['title'] : `AAD Record ${recordId}`,
            fields,
          };
        }
        return parseAadRecordHtml(text, { recordId, database, table: tableId, url });
      },
      cacheable: (r) => Object.keys(r.fields).length > 0,
      validateCached: isAadRecordDetailPayload,
      nowMs: ctx.nowMs,
      sleepFn: ctx.sleepFn,
    });

    if (asJson) {
      const bytesOut = emitJsonStdout(ctx.io, {
        mode: 'record',
        ...value,
        cache_hit: cacheHit,
      });
      return { exitCode: 0, bytesOut, cacheHit };
    }
    const marker = cacheHit ? ' [cache]' : '';
    const lines = [`${value.title} (${value.record_id})${marker}`, `URL: ${value.url}`];
    for (const [k, v] of Object.entries(value.fields)) {
      lines.push(`  ${k}: ${v}`);
    }
    if (value.numident) {
      lines.push(`Citation: ${value.numident.citation}`);
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
  }

  const flagQuery = getStringOption(parsed, 'query')?.trim() ?? '';
  const posQuery = parsed.positionals
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .join(' ');
  const query = flagQuery || posQuery;
  if (!query) {
    throw new CliValidationError('Provide a search query (positional or --query) or --record <id|url>.');
  }

  const page = getNumberOption(parsed, 'page') ?? 1;
  const limit = getNumberOption(parsed, 'limit') ?? 25;
  const extraFields = parseExtraFields(getStringListOption(parsed, 'fields'));
  const url = buildAadSearchUrl({ query, database, table, page, limit, extraFields });

  const { value, cacheHit } = await cachedJsonCall<AadSearchPayload>({
    cacheDir,
    kind: 'nara_aad_search',
    payload: { query, database, table, page, limit, extraFields },
    ttlHours,
    refresh,
    fetch: async () => {
      const cookieJar = new CookieJar();
      const { contentType, text } = await fetchAadPage(ctx, url, 'NARA AAD search', cookieJar);
      const meta = { query, database, table, url, page, limit };
      if (contentType.includes('application/json')) {
        return parseAadSearchJson(parseJsonOrRuntimeError(text, 'NARA AAD search'), meta);
      }

      if (isNumidentDatabase(database) && !table && !text.includes('id="queryResults"')) {
        const preferredFileUnit = resolveNumidentFileUnit(database, null);
        const tableLink = extractNumidentTableLink(text, preferredFileUnit);
        if (tableLink) {
          const tableUrl = new URL(tableLink.url);
          tableUrl.searchParams.set('pg', String(page));
          tableUrl.searchParams.set('rpp', String(limit));
          const tableResp = await fetchAadPage(
            ctx,
            tableUrl.toString(),
            'NARA AAD NUMIDENT table',
            cookieJar
          );
          return parseAadSearchHtml(tableResp.text, {
            query,
            database,
            table: tableLink.tableId,
            url: tableResp.finalUrl,
            page,
            limit,
          });
        }
      }

      return parseAadSearchHtml(text, meta);
    },
    cacheable: (r) => Array.isArray(r.records),
    validateCached: isAadSearchPayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  if (asJson) {
    const bytesOut = emitJsonStdout(ctx.io, {
      mode: 'search',
      ...value,
      returned: value.records.length,
      cache_hit: cacheHit,
    });
    return { exitCode: 0, bytesOut, cacheHit };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const dbLabel = value.database
    ? ` [${value.database}${value.table ? ` dt=${value.table}` : ''}]`
    : value.table
      ? ` [dt=${value.table}]`
      : '';
  const lines = [
    `NARA AAD${dbLabel}: ${value.total} record(s) for "${value.query}" (showing ${value.records.length}, page ${value.page})${marker}`,
    `URL: ${value.url}`,
  ];
  for (const rec of value.records) {
    lines.push(...formatNumidentTextLines(rec));
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}
