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

export const OHIO_MEMORY_BASE = 'https://ohiomemory.org';
export const OHIO_MEMORY_API_BASE = `${OHIO_MEMORY_BASE}/digital/api/search`;
export const OHIO_MEMORY_DMWEB_URL = `${OHIO_MEMORY_BASE}/digital/bl/dmwebservices/index.php`;
export const HAYES_OBIT_PAGE_URL = 'https://www.rbhayes.org/main/ohio-obituary-index/';
export const HAYES_OBIT_BASE = 'https://www.rbhayes.org';
export const HAYES_CASPIO_APP_KEY = '679e5000cbc8c6a587bb42efa9ef';
export const HAYES_CASPIO_ENDPOINT = `https://c0abe732.caspio.com/dp/${HAYES_CASPIO_APP_KEY}`;

export const OHIO_MEMORY_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['ohiomemory.org', 'www.ohiomemory.org'],
  blockPrivateIps: true,
};

export const HAYES_OBIT_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['www.rbhayes.org', 'rbhayes.org', 'c0abe732.caspio.com'],
  blockPrivateIps: true,
};

export const OHIO_MEMORY_API_MODES = ['contentdm', 'dmwebservices'] as const;
export type OhioMemoryApiMode = (typeof OHIO_MEMORY_API_MODES)[number];

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  ohiomemory: 'memory',
  contentdm: 'memory',
  obits: 'obituaries',
  hayes: 'obituaries',
};

export interface OhioMemoryHit {
  readonly id: string;
  readonly collection: string;
  readonly title: string;
  readonly date: string | null;
  readonly creator: string | null;
  readonly subjects: string | null;
  readonly description: string | null;
  readonly filetype: string | null;
  readonly url: string;
  readonly thumbnail_url: string | null;
}

export interface OhioMemoryParsedResult {
  readonly total: number;
  readonly results: readonly OhioMemoryHit[];
}

export interface HayesObituaryHit {
  readonly obit_id: string | null;
  readonly last_name: string | null;
  readonly first_name: string | null;
  readonly middle_name: string | null;
  readonly prefix_suffix: string | null;
  readonly spouse_first_name: string | null;
  readonly place_of_death: string | null;
  readonly age: string | null;
  readonly death_month: string | null;
  readonly death_day: string | null;
  readonly death_year: string | null;
  readonly death_date: string | null;
  readonly url: string;
}

export interface HayesObituaryParsedResult {
  readonly total: number | null;
  readonly results: readonly HayesObituaryHit[];
}

const MEMORY_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'collection',
    kind: 'string',
    flags: ['--collection', '-c'],
    default: 'all',
    metavar: 'ALIAS',
    help: 'Ohio Memory CONTENTdm collection alias (default: all, e.g. p16007coll98, p15005coll36).',
  },
  {
    key: 'api',
    kind: 'string',
    flags: ['--api'],
    choices: OHIO_MEMORY_API_MODES,
    default: 'contentdm',
    metavar: 'MODE',
    help: 'Ohio Memory API endpoint mode: contentdm or dmwebservices (default: contentdm).',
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
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: '1-based page number (default: 1).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const OBITUARIES_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'surname',
    kind: 'string',
    flags: ['--surname', '-s'],
    metavar: 'NAME',
    help: 'Last name / surname to search.',
  },
  {
    key: 'given',
    kind: 'string',
    flags: ['--given', '-g'],
    metavar: 'NAME',
    help: 'First / given name prefix to search.',
  },
  {
    key: 'middle',
    kind: 'string',
    flags: ['--middle', '-m'],
    metavar: 'NAME',
    help: 'Middle name prefix to search.',
  },
  {
    key: 'year',
    kind: 'string',
    flags: ['--year', '-y'],
    metavar: 'YYYY',
    help: 'Exact 4-digit year of death.',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 25,
    metavar: 'N',
    help: 'Maximum obituary rows to return (1..100, default: 25).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const MEMORY_SPEC: CommandParseSpec = {
  options: MEMORY_OPTIONS,
  allowPositionals: true,
};

const OBITUARIES_SPEC: CommandParseSpec = {
  options: OBITUARIES_OPTIONS,
  allowPositionals: true,
  maxPositionals: 1,
  positionalLabel: 'surname',
};

export function renderOhArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom oh-archives <command> [options]',
    summary: 'Search Ohio Memory CONTENTdm digital collections and Rutherford B. Hayes Ohio Obituary Index.',
    subcommands: [
      {
        name: 'memory',
        summary: 'Search Ohio Memory via CONTENTdm JSON API or dmwebservices (no key required).',
      },
      {
        name: 'obituaries',
        summary: 'Search Rutherford B. Hayes Presidential Library Ohio Obituary Index (alias: obits, hayes).',
      },
    ],
  });
}

export function renderOhMemoryHelp(): string {
  return formatCommandUsage({
    usage:
      'kinloom oh-archives memory [QUERY...] [--query Q] [--collection ALIAS] [--api contentdm|dmwebservices] [--limit N] [--page N] [--json]',
    summary: 'Search Ohio Memory CONTENTdm JSON API.',
    options: MEMORY_OPTIONS,
    notes: [
      'Examples:',
      '  kinloom oh-archives memory "Alden Mercer" --limit 10',
      '  kinloom oh-archives memory --query "Cincinnati land" --collection p15005coll36 --api dmwebservices --json',
    ],
  });
}

export function renderOhObituariesHelp(): string {
  return formatCommandUsage({
    usage:
      'kinloom oh-archives obituaries [SURNAME] [--surname NAME] [--given NAME] [--middle NAME] [--year YYYY] [--limit N] [--json]',
    summary: 'Search Rutherford B. Hayes Ohio Obituary Index.',
    options: OBITUARIES_OPTIONS,
    notes: [
      'Examples:',
      '  kinloom oh-archives obituaries --surname Mercer --year 1920',
      '  kinloom oh-archives obituaries --surname Vance --given Clara --json',
    ],
  });
}

export function validateOhioCollectionAlias(raw: string | undefined): string {
  const value = (raw ?? 'all').trim().replace(/^\/+/, '');
  if (!value) {
    return 'all';
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new CliValidationError(
      `Invalid Ohio Memory collection alias '${raw}'. Use 'all' or an alphanumeric alias like 'p16007coll98'.`
    );
  }
  return value;
}

export function validateOhDeathYear(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid --year value '${raw}' (expected 4-digit YYYY).`);
  }
  const num = Number.parseInt(trimmed, 10);
  if (num < 1700 || num > 2100) {
    throw new CliValidationError(`Option '--year' must be between 1700 and 2100, got ${num}.`);
  }
  return trimmed;
}

export function buildOhioMemoryApiUrl(options: {
  readonly query: string;
  readonly collection: string;
  readonly limit: number;
  readonly page: number;
  readonly api: OhioMemoryApiMode;
}): string {
  const collection = validateOhioCollectionAlias(options.collection);
  const query = options.query.trim();
  if (!query) {
    throw new CliValidationError('Missing search query. Example: kinloom oh-archives memory "Alden Mercer"');
  }
  const maxRecords = Math.max(1, Math.min(100, Math.floor(options.limit)));
  const page = Math.max(1, Math.floor(options.page));

  if (options.api === 'dmwebservices') {
    const start = (page - 1) * maxRecords + 1;
    // dmwebservices separates terms with `!` and field specs with `^`; strip delimiters safely.
    const sanitizedTerm =
      query
        .replace(/[\^!/]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || query;
    const dmQuery = `dmQuery/${collection}/CISOSEARCHALL^${sanitizedTerm}^all^and/title!date!subjec!descri!creato/title/${maxRecords}/${start}/0/0/0/0/json`;
    const params = new URLSearchParams({ q: dmQuery });
    return `${OHIO_MEMORY_DMWEB_URL}?${params.toString()}`;
  }

  const encodedQuery = encodeURIComponent(query);
  const basePath = `${OHIO_MEMORY_API_BASE}/collection/${encodeURIComponent(collection)}/searchterm/${encodedQuery}/maxRecords/${maxRecords}`;
  return page > 1 ? `${basePath}/page/${page}` : basePath;
}

function readOptionalString(val: unknown): string | null {
  if (typeof val === 'string') {
    const cleaned = collapseWhitespace(val);
    return cleaned || null;
  }
  return null;
}

function normalizeCollectionAlias(raw: unknown): string {
  const cleaned = typeof raw === 'string' ? raw.trim().replace(/^\/+/, '') : '';
  return cleaned || 'unknown';
}

function resolveOhioDigitalPath(rawPath: string): string {
  const normalized = rawPath.startsWith('/digital/')
    ? rawPath
    : rawPath.startsWith('/')
      ? `/digital${rawPath}`
      : `/digital/${rawPath}`;
  return new URL(normalized, `${OHIO_MEMORY_BASE}/`).toString();
}

export function parseOhioMemoryApiJson(payload: unknown, limit: number): OhioMemoryParsedResult {
  if (!isPlainRecord(payload) || !Array.isArray(payload['items'])) {
    throw new RecordRuntimeError('Unexpected Ohio Memory CONTENTdm JSON response (missing items array).');
  }
  const total =
    typeof payload['totalResults'] === 'number' && Number.isFinite(payload['totalResults'])
      ? payload['totalResults']
      : payload['items'].length;

  const results: OhioMemoryHit[] = [];
  for (const raw of payload['items'].slice(0, limit)) {
    if (!isPlainRecord(raw)) {
      continue;
    }
    const collection = normalizeCollectionAlias(raw['collectionAlias']);
    const id =
      typeof raw['itemId'] === 'string' || typeof raw['itemId'] === 'number'
        ? String(raw['itemId']).trim()
        : '';
    if (!id) {
      continue;
    }
    const metaMap = new Map<string, string>();
    if (Array.isArray(raw['metadataFields'])) {
      for (const entry of raw['metadataFields']) {
        if (!isPlainRecord(entry)) {
          continue;
        }
        const field = typeof entry['field'] === 'string' ? entry['field'].trim().toLowerCase() : '';
        const value = readOptionalString(entry['value']);
        if (field && value && !metaMap.has(field)) {
          metaMap.set(field, value);
        }
      }
    }
    const title = readOptionalString(raw['title']) ?? metaMap.get('title') ?? '(untitled)';
    const rawLink = typeof raw['itemLink'] === 'string' ? raw['itemLink'].trim() : '';
    const url = rawLink
      ? resolveOhioDigitalPath(rawLink)
      : `${OHIO_MEMORY_BASE}/digital/collection/${encodeURIComponent(collection)}/id/${encodeURIComponent(id)}`;
    const rawThumb = typeof raw['thumbnailUri'] === 'string' ? raw['thumbnailUri'].trim() : '';
    const thumbnailUrl = rawThumb ? resolveOhioDigitalPath(rawThumb) : null;

    results.push({
      id,
      collection,
      title,
      date: metaMap.get('date') ?? metaMap.get('dat') ?? null,
      creator: metaMap.get('creato') ?? metaMap.get('contri') ?? metaMap.get('creator') ?? null,
      subjects: metaMap.get('subjec') ?? metaMap.get('subject') ?? null,
      description: metaMap.get('descri') ?? metaMap.get('description') ?? null,
      filetype: readOptionalString(raw['filetype']),
      url,
      thumbnail_url: thumbnailUrl,
    });
  }
  return { total, results };
}

export function parseOhioMemoryDmWebServicesJson(payload: unknown, limit: number): OhioMemoryParsedResult {
  if (!isPlainRecord(payload) || !Array.isArray(payload['records'])) {
    throw new RecordRuntimeError(
      'Unexpected Ohio Memory dmwebservices JSON response (missing records array).'
    );
  }
  const pager = isPlainRecord(payload['pager']) ? payload['pager'] : undefined;
  const total =
    pager && typeof pager['total'] === 'number' && Number.isFinite(pager['total'])
      ? pager['total']
      : payload['records'].length;

  const results: OhioMemoryHit[] = [];
  for (const raw of payload['records'].slice(0, limit)) {
    if (!isPlainRecord(raw)) {
      continue;
    }
    const collection = normalizeCollectionAlias(raw['collection']);
    const id =
      typeof raw['pointer'] === 'string' || typeof raw['pointer'] === 'number'
        ? String(raw['pointer']).trim()
        : '';
    if (!id) {
      continue;
    }
    results.push({
      id,
      collection,
      title: readOptionalString(raw['title']) ?? '(untitled)',
      date: readOptionalString(raw['date']),
      creator: readOptionalString(raw['creato']),
      subjects: readOptionalString(raw['subjec']),
      description: readOptionalString(raw['descri']),
      filetype: readOptionalString(raw['filetype']),
      url: `${OHIO_MEMORY_BASE}/digital/collection/${encodeURIComponent(collection)}/id/${encodeURIComponent(id)}`,
      thumbnail_url: `${OHIO_MEMORY_BASE}/digital/api/singleitem/collection/${encodeURIComponent(collection)}/id/${encodeURIComponent(id)}/thumbnail`,
    });
  }
  return { total, results };
}

export function buildHayesObituaryFormBody(options: {
  readonly surname?: string | undefined;
  readonly given?: string | undefined;
  readonly middle?: string | undefined;
  readonly year?: string | undefined;
}): string {
  const form = new URLSearchParams();
  form.set('ComparisonType1_1', '');
  form.set('MatchNull1_1', 'N');
  form.set('FieldName2', 'Last_Name');
  form.set('Operator2', 'OR');
  form.set('NumCriteriaDetails2', '1');
  form.set('ComparisonType2_1', '=');
  form.set('MatchNull2_1', 'N');
  form.set('Value2_1', options.surname?.trim() ?? '');
  form.set('FieldName3', 'First_Name');
  form.set('Operator3', 'OR');
  form.set('NumCriteriaDetails3', '1');
  form.set('ComparisonType3_1', 'BEGINWITH');
  form.set('MatchNull3_1', 'N');
  form.set('Value3_1', options.given?.trim() ?? '');
  form.set('FieldName4', 'Middle_Name');
  form.set('Operator4', 'OR');
  form.set('NumCriteriaDetails4', '1');
  form.set('ComparisonType4_1', 'BEGINWITH');
  form.set('MatchNull4_1', 'N');
  form.set('Value4_1', options.middle?.trim() ?? '');
  form.set('FieldName5', 'Death_Year');
  form.set('Operator5', 'OR');
  form.set('NumCriteriaDetails5', '1');
  form.set('ComparisonType5_1', '=');
  form.set('MatchNull5_1', 'N');
  form.set('Value5_1', options.year?.trim() ?? '');
  form.set('AppKey', HAYES_CASPIO_APP_KEY);
  form.set('PrevPageID', '1');
  form.set('cbPageType', 'Search');
  form.set('ClientQueryString', '');
  form.set('PageID', '2');
  form.set('GlobalOperator', 'AND');
  form.set('NumCriteria', '5');
  form.set('Search', '1');
  form.set('searchID', 'Search');
  return form.toString();
}

function buildNormalizedDeathDate(
  year: string | null,
  month: string | null,
  day: string | null
): string | null {
  if (!year || !/^\d{4}$/.test(year)) {
    return null;
  }
  if (!month || !/^\d{1,2}$/.test(month)) {
    return year;
  }
  const mm = month.padStart(2, '0');
  if (!day || !/^\d{1,2}$/.test(day)) {
    return `${year}-${mm}`;
  }
  const dd = day.padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

export function parseHayesObituariesHtml(html: string, limit: number): HayesObituaryParsedResult {
  const totalMatch = /Records\s+[\d,]+\s*-\s*[\d,]+\s+of\s+([\d,]+)/i.exec(html);
  const total = totalMatch?.[1] ? Number.parseInt(totalMatch[1].replace(/,/g, ''), 10) : null;

  if (/no\s+records?\s+found/i.test(html) && total === null) {
    return { total: 0, results: [] };
  }

  const $ = loadHtml(html);
  const table = $('table[data-cb-name="cbTable"], table.cbResultSetTable').first();
  if (table.length === 0) {
    return { total, results: [] };
  }

  const headers: string[] = [];
  table.find('tr.cbResultSetTableHeader th, tr[data-cb-name="header"] th').each((_idx, th) => {
    headers.push(collapseWhitespace($(th).text()).toLowerCase());
  });

  const results: HayesObituaryHit[] = [];
  table.find('tr.cbResultSetDataRow, tr[data-cb-name="data"]').each((_rowIdx, tr) => {
    if (results.length >= limit) {
      return;
    }
    const cells = $(tr).find('td');
    if (cells.length === 0) {
      return;
    }

    let detailHref = '';
    const byLabel = new Map<string, string>();
    const rawCells: string[] = [];

    cells.each((cellIdx, td) => {
      const cell = $(td);
      if (!detailHref) {
        const href = cell.find('a[href]').first().attr('href')?.trim() ?? '';
        if (href && !href.startsWith('javascript:')) {
          detailHref = href;
        }
      }
      const cloned = cell.clone();
      const labelText = collapseWhitespace(cloned.find('.cbResultSetLabel').text())
        .replace(/:$/, '')
        .toLowerCase();
      cloned.find('.cbResultSetLabel').remove();
      const value = collapseWhitespace(cloned.text().replace(/\u00a0/g, ' '));
      rawCells.push(value);
      const colKey = labelText || headers[cellIdx] || `col_${cellIdx}`;
      if (value) {
        byLabel.set(colKey, value);
      }
    });

    const pick = (keys: readonly string[], fallbackIdx: number): string | null => {
      for (const k of keys) {
        const v = byLabel.get(k);
        if (v) {
          return v;
        }
      }
      const fb = rawCells[fallbackIdx];
      return fb && fb !== 'View' ? fb : null;
    };

    const lastName = pick(['last name'], 1);
    const firstName = pick(['first name'], 2);
    const middleName = pick(['middle name'], 3);
    const prefixSuffix = pick(['prefix/suffix'], 4);
    const spouseFirst = pick(["spouse's first name", 'spouse first name'], 5);
    const placeOfDeath = pick(['place of death'], 6);
    const age = pick(['age at death', 'age'], 7);
    const deathMonth = pick(['month of death'], 8);
    const deathDay = pick(['day of death'], 9);
    const deathYear = pick(['year of death'], 10);

    if (!lastName && !firstName && !detailHref) {
      return;
    }

    let resolvedUrl = HAYES_OBIT_PAGE_URL;
    let obitId: string | null = null;
    if (detailHref) {
      try {
        const u = new URL(detailHref, `${HAYES_OBIT_BASE}/`);
        resolvedUrl = u.toString();
        obitId = u.searchParams.get('Obit_ID') ?? u.searchParams.get('obit_id');
      } catch {
        resolvedUrl = HAYES_OBIT_PAGE_URL;
      }
    }

    results.push({
      obit_id: obitId,
      last_name: lastName,
      first_name: firstName,
      middle_name: middleName,
      prefix_suffix: prefixSuffix,
      spouse_first_name: spouseFirst,
      place_of_death: placeOfDeath,
      age,
      death_month: deathMonth,
      death_day: deathDay,
      death_year: deathYear,
      death_date: buildNormalizedDeathDate(deathYear, deathMonth, deathDay),
      url: resolvedUrl,
    });
  });

  return { total: total ?? results.length, results };
}

function resolveMemoryQuery(positionals: readonly string[], queryOpt: string | undefined): string {
  const parts = positionals.map((p) => p.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  const query = parts.join(' ').trim();
  if (!query) {
    throw new CliValidationError('Missing search query. Example: kinloom oh-archives memory "Alden Mercer"');
  }
  return query;
}

async function runOhMemory(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, MEMORY_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderOhMemoryHelp()) };
  }

  const query = resolveMemoryQuery(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  const collection = validateOhioCollectionAlias(getStringOption(parsed, 'collection'));
  const api = (getStringOption(parsed, 'api') ?? 'contentdm') as OhioMemoryApiMode;
  const limit = getNumberOption(parsed, 'limit') ?? 20;
  const page = getNumberOption(parsed, 'page') ?? 1;
  const asJson = getBooleanOption(parsed, 'asJson');

  const apiUrl = buildOhioMemoryApiUrl({ query, collection, limit, page, api });
  const resp = await httpRequest(apiUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: OHIO_MEMORY_POLICY,
    maxAttempts: 3,
    throwOnHttpError: false,
    rejectAntiBotChallenge: true,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Ohio Memory API returned HTTP ${resp.status} for ${apiUrl}`);
  }

  const bodyText = resp.bytes.toString('utf8');
  let jsonPayload: unknown;
  try {
    jsonPayload = JSON.parse(bodyText) as unknown;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Ohio Memory API returned invalid JSON: ${msg}`);
  }

  const parsedPayload =
    api === 'dmwebservices' || (isPlainRecord(jsonPayload) && Array.isArray(jsonPayload['records']))
      ? parseOhioMemoryDmWebServicesJson(jsonPayload, limit)
      : parseOhioMemoryApiJson(jsonPayload, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source: 'ohio-memory',
        api,
        collection,
        query,
        page,
        total: parsedPayload.total,
        count: parsedPayload.results.length,
        api_url: apiUrl,
        results: parsedPayload.results,
      }),
    };
  }

  const lines: string[] = [
    `Ohio Memory (${collection}): ${parsedPayload.total} total, ${parsedPayload.results.length} shown for "${query}"`,
  ];
  for (const hit of parsedPayload.results) {
    const meta = [hit.date, hit.creator, hit.collection].filter(Boolean).join(' | ');
    lines.push(`- ${hit.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runOhObituaries(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, OBITUARIES_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderOhObituariesHelp()) };
  }

  const surnameOpt = getStringOption(parsed, 'surname')?.trim();
  const positionalSurname = parsed.positionals[0]?.trim();
  const surname = surnameOpt || positionalSurname || undefined;
  const given = getStringOption(parsed, 'given')?.trim() || undefined;
  const middle = getStringOption(parsed, 'middle')?.trim() || undefined;
  const year = validateOhDeathYear(getStringOption(parsed, 'year'));
  const limit = getNumberOption(parsed, 'limit') ?? 25;
  const asJson = getBooleanOption(parsed, 'asJson');

  if (!surname && !given) {
    throw new CliValidationError(
      'Missing required name filter. Provide --surname and/or --given (example: kinloom oh-archives obituaries --surname Mercer).'
    );
  }

  const formBody = buildHayesObituaryFormBody({ surname, given, middle, year });
  const resp = await httpRequest(HAYES_CASPIO_ENDPOINT, {
    method: 'POST',
    userAgent: DEFAULT_USER_AGENT,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'text/html, */*;q=0.8',
      Referer: HAYES_OBIT_PAGE_URL,
    },
    body: formBody,
    urlPolicy: HAYES_OBIT_POLICY,
    maxAttempts: 3,
    throwOnHttpError: false,
    rejectAntiBotChallenge: true,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(
      `Hayes Ohio Obituary Index returned HTTP ${resp.status} for ${HAYES_CASPIO_ENDPOINT}`
    );
  }

  const html = resp.bytes.toString('utf8');
  const parsedObits = parseHayesObituariesHtml(html, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source: 'rbhayes-ohio-obituary-index',
        query: {
          surname: surname ?? null,
          given: given ?? null,
          middle: middle ?? null,
          year: year ?? null,
        },
        total: parsedObits.total,
        count: parsedObits.results.length,
        search_url: HAYES_OBIT_PAGE_URL,
        results: parsedObits.results,
      }),
    };
  }

  const label = [given, surname, year ? `(${year})` : null].filter(Boolean).join(' ');
  const lines: string[] = [
    `Hayes Ohio Obituary Index: ${
      parsedObits.total !== null
        ? `${parsedObits.total} total, ${parsedObits.results.length} shown`
        : `${parsedObits.results.length} shown`
    } for "${label}"`,
  ];
  for (const hit of parsedObits.results) {
    const fullName =
      [hit.first_name, hit.middle_name, hit.last_name, hit.prefix_suffix].filter(Boolean).join(' ') ||
      '(unnamed)';
    const meta = [
      hit.death_date ?? hit.death_year,
      hit.place_of_death,
      hit.age ? `age ${hit.age}` : null,
      hit.spouse_first_name ? `spouse: ${hit.spouse_first_name}` : null,
    ]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- ${fullName}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runOhArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderOhArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'memory':
        return await runOhMemory(rest, ctx);
      case 'obituaries':
        return await runOhObituaries(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom oh-archives --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
