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
import {
  AntiBotChallengeError,
  CookieJar,
  DEFAULT_USER_AGENT,
  detectAntiBotChallenge,
  type HttpResponseResult,
  httpRequest,
  type UrlSecurityPolicy,
} from '../runtime/http.js';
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

export const WA_DIGITAL_ARCHIVES_BASE = 'https://digitalarchives.wa.gov';
export const WA_SEARCH_PAGE_URL = `${WA_DIGITAL_ARCHIVES_BASE}/Search`;
export const WA_DETAILED_SEARCH_URL = `${WA_DIGITAL_ARCHIVES_BASE}/Search/DetailedSearch`;
export const WA_RESULTS_TABLE_URL = `${WA_DIGITAL_ARCHIVES_BASE}/Search/ResultsTable/`;

export const WA_ARCHIVES_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['digitalarchives.wa.gov', 'www.digitalarchives.wa.gov'],
  blockPrivateIps: true,
};

export const WA_COLLECTIONS = {
  deaths: { id: '4', label: 'Death Records' },
  births: { id: '5', label: 'Birth Records' },
  marriages: { id: '1', label: 'Marriage Records' },
  census: { id: '3', label: 'Census Records' },
  naturalization: { id: '2', label: 'Naturalization Records' },
  land: { id: '14', label: 'Land Records' },
} as const;

export type WaCollectionKey = keyof typeof WA_COLLECTIONS;

export const WA_COLLECTION_KEYS: readonly WaCollectionKey[] = [
  'deaths',
  'births',
  'marriages',
  'census',
  'naturalization',
  'land',
];

export const WA_COUNTY_CODES: Readonly<Record<string, string>> = {
  adams: 'AD',
  asotin: 'AS',
  benton: 'BE',
  chelan: 'CH',
  clallam: 'CL',
  clark: 'CK',
  columbia: 'CO',
  cowlitz: 'CW',
  douglas: 'DO',
  ferry: 'FE',
  franklin: 'FR',
  garfield: 'GA',
  grant: 'GR',
  'grays harbor': 'GH',
  island: 'IS',
  jefferson: 'JF',
  king: 'KI',
  kitsap: 'KS',
  kittitas: 'KT',
  klickitat: 'KL',
  lewis: 'LE',
  lincoln: 'LI',
  mason: 'MA',
  okanogan: 'OK',
  pacific: 'PA',
  'pend oreille': 'PO',
  pierce: 'PI',
  'san juan': 'SJ',
  skagit: 'SK',
  skamania: 'SM',
  snohomish: 'SN',
  spokane: 'SP',
  statewide: 'SW',
  stevens: 'ST',
  thurston: 'TH',
  wahkiakum: 'WK',
  'walla walla': 'WW',
  whatcom: 'WH',
  whitman: 'WM',
  yakima: 'YA',
};

const VALID_WA_COUNTY_CODES = new Set(Object.values(WA_COUNTY_CODES));

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  find: 'search',
  query: 'search',
};

export interface WaArchiveRecord {
  readonly record_id: string | null;
  readonly surname: string | null;
  readonly given: string | null;
  readonly middle: string | null;
  readonly year: string | null;
  readonly county: string | null;
  readonly location: string | null;
  readonly has_image: boolean;
  readonly url: string;
  readonly fields: Readonly<Record<string, string>>;
}

export interface WaSearchParsedResult {
  readonly total: number | null;
  readonly page: number | null;
  readonly total_pages: number | null;
  readonly results: readonly WaArchiveRecord[];
}

export interface WaSearchParams {
  readonly collection: WaCollectionKey;
  readonly surname?: string | undefined;
  readonly given?: string | undefined;
  readonly countyCode?: string | undefined;
  readonly startYear?: string | undefined;
  readonly endYear?: string | undefined;
}

const SEARCH_OPTIONS: readonly OptionSpec[] = [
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
    help: 'First / given name to search.',
  },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county'],
    metavar: 'COUNTY',
    help: 'Washington county name or 2-letter code (e.g. King, KI, Pierce, Statewide).',
  },
  {
    key: 'collection',
    kind: 'string',
    flags: ['--collection', '-c'],
    choices: WA_COLLECTION_KEYS,
    default: 'deaths',
    metavar: 'COLLECTION',
    help: 'Record series: deaths, births, marriages, census, naturalization, land (default: deaths).',
  },
  {
    key: 'startYear',
    kind: 'string',
    flags: ['--start-year'],
    metavar: 'YYYY',
    help: 'Start year (4 digits, 1700..2100).',
  },
  {
    key: 'endYear',
    kind: 'string',
    flags: ['--end-year'],
    metavar: 'YYYY',
    help: 'End year (4 digits, 1700..2100).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 200,
    default: 20,
    metavar: 'N',
    help: 'Maximum records to return (1..200, default: 20).',
  },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: '1-based results page number (default: 1).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_SPEC: CommandParseSpec = {
  options: SEARCH_OPTIONS,
  allowPositionals: true,
  maxPositionals: 1,
  positionalLabel: 'surname',
};

export function renderWaArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom wa-archives <command> [options]',
    summary: 'Search Washington State Digital Archives open historical record collections.',
    subcommands: [
      {
        name: 'search',
        summary: 'Search WA Digital Archives (deaths, births, marriages, census, naturalization, land).',
      },
    ],
  });
}

export function renderWaSearchHelp(): string {
  return formatCommandUsage({
    usage:
      'kinloom wa-archives search [SURNAME] [--surname NAME] [--given NAME] [--county COUNTY] [--collection SERIES] [--start-year YYYY] [--end-year YYYY] [--limit N] [--json]',
    summary: 'Search Washington State Digital Archives historical records by name, county, and year range.',
    options: SEARCH_OPTIONS,
    notes: [
      'Examples:',
      '  kinloom wa-archives search --surname Mercer --collection deaths --start-year 1900 --end-year 1925',
      '  kinloom wa-archives search --surname Vance --given Clara --county King --collection marriages --json',
    ],
  });
}

export function resolveWaCountyCode(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const upper = trimmed.toUpperCase();
  if (VALID_WA_COUNTY_CODES.has(upper)) {
    return upper;
  }
  const normalized = trimmed
    .toLowerCase()
    .replace(/\bcounty\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const mapped = WA_COUNTY_CODES[normalized];
  if (!mapped) {
    throw new CliValidationError(
      `Unknown Washington county '${raw}'. Pass a WA county name (e.g. King, Pierce, Spokane) or 2-letter code (e.g. KI, PI, SP).`
    );
  }
  return mapped;
}

export function validateWaYear(raw: string | undefined, flag: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid ${flag} value '${raw}' (expected 4-digit YYYY).`);
  }
  const num = Number.parseInt(trimmed, 10);
  if (num < 1700 || num > 2100) {
    throw new CliValidationError(`Option '${flag}' year must be between 1700 and 2100, got ${num}.`);
  }
  return trimmed;
}

export function buildWaDetailedSearchBody(params: WaSearchParams): string {
  const series = WA_COLLECTIONS[params.collection];
  const form = new URLSearchParams();
  form.set('RecordSeries', series.id);
  form.set('RecordSeriesID', series.id);
  form.set('SearchType', 'DetailedSearch');
  if (params.countyCode) {
    form.set('CountyID', params.countyCode);
  }
  const surname = params.surname?.trim() ?? '';
  const given = params.given?.trim() ?? '';
  if (params.collection === 'marriages') {
    if (surname) {
      form.set('GroomLastName', surname);
      form.set('LastName', surname);
    }
    if (given) {
      form.set('GroomFirstName', given);
      form.set('FirstName', given);
    }
  } else {
    if (surname) {
      form.set('LastName', surname);
    }
    if (given) {
      form.set('FirstName', given);
    }
  }
  if (params.startYear) {
    form.set('StartYear', params.startYear);
  }
  if (params.endYear) {
    form.set('EndYear', params.endYear);
  }
  return form.toString();
}

export function buildWaResultsTableUrl(searchId: string, limit: number, page: number): string {
  const pageSize = limit <= 50 ? 50 : limit <= 100 ? 100 : 200;
  const zeroBasedPage = Math.max(0, page - 1);
  const params = new URLSearchParams({
    id: searchId,
    sortColumn: 'null',
    direction: 'null',
    pageSize: String(pageSize),
    page: String(zeroBasedPage),
  });
  return `${WA_RESULTS_TABLE_URL}?${params.toString()}`;
}

export function assertNotWaAntiBotChallenge(response: HttpResponseResult): void {
  const kind = detectAntiBotChallenge(response);
  if (kind === null) {
    return;
  }
  // WA ResultsTable includes a benign click-tracking `grecaptcha.execute` hook alongside
  // `#searchResultTable`; only treat it as a CAPTCHA block if no results table is present.
  if (kind === 'captcha' && response.status >= 200 && response.status < 300) {
    const html = response.bytes.toString('utf8');
    if (html.includes('id="searchResultTable"') || html.includes('class="searchGrid"')) {
      return;
    }
  }
  throw new AntiBotChallengeError(kind, response.status, response.url, 'Washington State Digital Archives');
}

function normalizeHeaderKey(raw: string): string {
  return collapseWhitespace(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function extractRecordIdFromUrl(url: string): string | null {
  const match = /\/Record\/View\/([A-Za-z0-9_-]+)/i.exec(url);
  return match?.[1] ?? null;
}

export function parseWaResultsHtml(html: string, limit: number): WaSearchParsedResult {
  const $ = loadHtml(html);
  const summaryText = collapseWhitespace($('#pageSummary').text());
  let total: number | null = null;
  let page: number | null = null;
  let totalPages: number | null = null;

  const summaryMatch = /Page\s+(\d+)\s+of\s+(\d+),\s*Records\s+[\d,]+\s*-\s*[\d,]+\s+of\s+([\d,]+)/i.exec(
    summaryText
  );
  if (summaryMatch?.[1] && summaryMatch[2] && summaryMatch[3]) {
    page = Number.parseInt(summaryMatch[1], 10);
    totalPages = Number.parseInt(summaryMatch[2], 10);
    total = Number.parseInt(summaryMatch[3].replace(/,/g, ''), 10);
  } else if (/no\s+records?\s+found|0\s+records?\s+found/i.test(html)) {
    return { total: 0, page: 1, total_pages: 0, results: [] };
  }

  const table = $('#searchResultTable, table.searchGrid').first();
  if (table.length === 0) {
    return { total, page, total_pages: totalPages, results: [] };
  }

  const headers: string[] = [];
  table
    .find('thead tr')
    .not('.sort')
    .first()
    .find('th')
    .each((_idx, th) => {
      headers.push(collapseWhitespace($(th).text()));
    });

  const results: WaArchiveRecord[] = [];
  table.find('tbody tr').each((_rowIdx, tr) => {
    if (results.length >= limit) {
      return;
    }
    const cells = $(tr).find('td');
    if (cells.length === 0) {
      return;
    }

    const fields: Record<string, string> = {};
    let href = '';
    let hasImage = false;
    let surname: string | null = null;
    let given: string | null = null;
    let middle: string | null = null;
    let year: string | null = null;
    let county: string | null = null;
    let location: string | null = null;

    cells.each((cellIdx, td) => {
      const cell = $(td);
      if (!href) {
        const candidateHref = cell.find('a[href]').first().attr('href')?.trim() ?? '';
        if (candidateHref && !candidateHref.startsWith('#') && !candidateHref.startsWith('javascript:')) {
          href = candidateHref;
        }
      }

      const rawHeader = headers[cellIdx] ?? `col_${cellIdx}`;
      const normKey = normalizeHeaderKey(rawHeader);
      const cellText = collapseWhitespace(cell.text().replace(/\u00a0/g, ' '));

      if (normKey.includes('image') || cell.hasClass('searchGridImage')) {
        const imgAlt = cell.find('img').attr('alt') ?? '';
        if (
          cell.find('img').length > 0 ||
          /yes|true|available/i.test(cellText) ||
          /available/i.test(imgAlt)
        ) {
          hasImage = true;
        }
        return;
      }

      if (cellText) {
        fields[rawHeader] = cellText;
      }

      if (
        !surname &&
        (normKey === 'lastname' ||
          normKey === 'surname' ||
          normKey === 'groomlastname' ||
          normKey === 'bridelastname' ||
          normKey === 'granteelastname' ||
          normKey === 'grantorlastname')
      ) {
        surname = cellText || null;
      } else if (
        !given &&
        (normKey === 'firstname' ||
          normKey === 'givenname' ||
          normKey === 'groomfirstname' ||
          normKey === 'bridefirstname')
      ) {
        given = cellText || null;
      } else if (
        !middle &&
        (normKey === 'middlename' || normKey === 'groommiddlename' || normKey === 'bridemiddlename')
      ) {
        middle = cellText || null;
      } else if (!year && (normKey.includes('year') || normKey.includes('date'))) {
        const yrMatch = /\b(\d{4})\b/.exec(cellText);
        year = yrMatch?.[1] ?? (cellText || null);
      } else if (!county && normKey.includes('county')) {
        county = cellText || null;
      } else if (!location && (normKey.includes('location') || normKey.includes('place'))) {
        location = cellText || null;
      }
    });

    if (!href && Object.keys(fields).length === 0) {
      return;
    }

    let resolvedUrl = WA_SEARCH_PAGE_URL;
    if (href) {
      try {
        resolvedUrl = new URL(href, `${WA_DIGITAL_ARCHIVES_BASE}/`).toString();
      } catch {
        resolvedUrl = WA_SEARCH_PAGE_URL;
      }
    }

    results.push({
      record_id: extractRecordIdFromUrl(resolvedUrl),
      surname,
      given,
      middle,
      year,
      county,
      location,
      has_image: hasImage,
      url: resolvedUrl,
      fields,
    });
  });

  return {
    total: total ?? results.length,
    page,
    total_pages: totalPages,
    results,
  };
}

function formatWaRecordName(rec: WaArchiveRecord): string {
  const parts = [rec.given, rec.middle, rec.surname].filter((p): p is string => Boolean(p));
  if (parts.length > 0) {
    return parts.join(' ');
  }
  const firstVal = Object.values(rec.fields)[0];
  return firstVal || '(unnamed record)';
}

async function runWaSearch(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, SEARCH_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderWaSearchHelp()) };
  }

  const surnameOpt = getStringOption(parsed, 'surname')?.trim();
  const positionalSurname = parsed.positionals[0]?.trim();
  const surname = surnameOpt || positionalSurname || undefined;
  const given = getStringOption(parsed, 'given')?.trim() || undefined;
  const countyRaw = getStringOption(parsed, 'county');
  const countyCode = resolveWaCountyCode(countyRaw);
  const collectionRaw = (getStringOption(parsed, 'collection') ?? 'deaths') as WaCollectionKey;
  const startYear = validateWaYear(getStringOption(parsed, 'startYear'), '--start-year');
  const endYear = validateWaYear(getStringOption(parsed, 'endYear'), '--end-year');
  const limit = getNumberOption(parsed, 'limit') ?? 20;
  const page = getNumberOption(parsed, 'page') ?? 1;
  const asJson = getBooleanOption(parsed, 'asJson');

  if (!surname && !given) {
    throw new CliValidationError(
      'Missing required name filter. Provide --surname and/or --given (example: kinloom wa-archives search --surname Mercer).'
    );
  }
  if (startYear && endYear && Number.parseInt(startYear, 10) > Number.parseInt(endYear, 10)) {
    throw new CliValidationError(`--start-year (${startYear}) cannot be after --end-year (${endYear}).`);
  }

  const cookieJar = new CookieJar();
  const formBody = buildWaDetailedSearchBody({
    collection: collectionRaw,
    surname,
    given,
    countyCode,
    startYear,
    endYear,
  });

  const submitResp = await httpRequest(WA_DETAILED_SEARCH_URL, {
    method: 'POST',
    userAgent: DEFAULT_USER_AGENT,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'application/json, text/html;q=0.9',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: WA_SEARCH_PAGE_URL,
    },
    body: formBody,
    urlPolicy: WA_ARCHIVES_POLICY,
    cookieJar,
    maxAttempts: 3,
    throwOnHttpError: false,
    rejectAntiBotChallenge: true,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (submitResp.status < 200 || submitResp.status >= 300) {
    throw new RecordRuntimeError(
      `Washington State Digital Archives returned HTTP ${submitResp.status} for ${WA_DETAILED_SEARCH_URL}`
    );
  }

  const submitText = submitResp.bytes.toString('utf8');
  let tableHtml: string;
  let resultsUrl = WA_SEARCH_PAGE_URL;

  if (submitText.trimStart().startsWith('{')) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(submitText) as unknown;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new RecordRuntimeError(`Washington State Digital Archives returned invalid JSON: ${msg}`);
    }
    const payload = isPlainRecord(parsedJson) ? parsedJson : {};
    const redirectVal = payload['Redirect'];
    if (redirectVal === undefined || redirectVal === null || String(redirectVal).trim().length === 0) {
      const serverMsg =
        typeof payload['Message'] === 'string' && payload['Message'].trim()
          ? payload['Message'].trim()
          : 'no search session ID was returned';
      throw new RecordRuntimeError(`Washington State Digital Archives search failed: ${serverMsg}`);
    }
    const searchId = String(redirectVal).trim();
    resultsUrl = buildWaResultsTableUrl(searchId, limit, page);

    const tableResp = await httpRequest(resultsUrl, {
      method: 'GET',
      userAgent: DEFAULT_USER_AGENT,
      headers: {
        Accept: 'text/html, */*;q=0.8',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: WA_SEARCH_PAGE_URL,
      },
      urlPolicy: WA_ARCHIVES_POLICY,
      cookieJar,
      maxAttempts: 3,
      throwOnHttpError: false,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
    });
    assertNotWaAntiBotChallenge(tableResp);
    if (tableResp.status < 200 || tableResp.status >= 300) {
      throw new RecordRuntimeError(
        `Washington State Digital Archives returned HTTP ${tableResp.status} for ${resultsUrl}`
      );
    }
    tableHtml = tableResp.bytes.toString('utf8');
  } else if (submitText.includes('searchResultTable') || submitText.includes('searchGrid')) {
    tableHtml = submitText;
  } else {
    throw new RecordRuntimeError(
      `Washington State Digital Archives returned an unexpected response for ${WA_DETAILED_SEARCH_URL}. Open ${WA_SEARCH_PAGE_URL} in a browser.`
    );
  }

  const parsedResults = parseWaResultsHtml(tableHtml, limit);
  const collectionInfo = WA_COLLECTIONS[collectionRaw];

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        collection: collectionRaw,
        collection_id: collectionInfo.id,
        collection_label: collectionInfo.label,
        query: {
          surname: surname ?? null,
          given: given ?? null,
          county: countyRaw?.trim() || null,
          county_code: countyCode ?? null,
          start_year: startYear ?? null,
          end_year: endYear ?? null,
        },
        page: parsedResults.page ?? page,
        total_pages: parsedResults.total_pages,
        total: parsedResults.total,
        count: parsedResults.results.length,
        search_url: WA_SEARCH_PAGE_URL,
        results_url: resultsUrl,
        results: parsedResults.results,
      }),
    };
  }

  const nameDesc = [given, surname].filter(Boolean).join(' ');
  const lines: string[] = [
    `Washington State Digital Archives (${collectionInfo.label}): ${
      parsedResults.total !== null
        ? `${parsedResults.total} total, ${parsedResults.results.length} shown`
        : `${parsedResults.results.length} shown`
    } for "${nameDesc}"`,
  ];
  for (const hit of parsedResults.results) {
    const meta = [hit.year, hit.county, hit.location, hit.has_image ? '[image]' : null]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- ${formatWaRecordName(hit)}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runWaArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderWaArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runWaSearch(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom wa-archives --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
