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
import { CookieJar, DEFAULT_USER_AGENT, httpRequest, type UrlSecurityPolicy } from '../runtime/http.js';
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
import { ADVANCED_SEARCH, IA_URL_POLICY, itemUrl } from './archiveOrg/types.js';
import { runAad } from './nara/aad.js';
import { USER_AGENT as BROWSER_USER_AGENT } from './nara/types.js';

export const VA_NGL_BASE = 'https://gravelocator.cem.va.gov/ngl';
export const NHHC_DANFS_BASE = 'https://www.history.navy.mil/research/histories/ship-histories/danfs';
export const BIRLS_BASE = 'https://www.birls.org';
export const BIRLS_API_URL = `${BIRLS_BASE}/api/__api_party/solr`;

const VA_NGL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['gravelocator.cem.va.gov'],
  blockPrivateIps: true,
};

const BIRLS_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['www.birls.org', 'birls.org'],
  blockPrivateIps: true,
};

export interface VaGravesiteRecord {
  readonly name: string;
  readonly rank_branch: string | null;
  readonly war_period: string | null;
  readonly birth_date: string | null;
  readonly death_date: string | null;
  readonly buried_at: string | null;
  readonly cemetery: string | null;
  readonly cemetery_address: string | null;
  readonly map_url: string | null;
}

export interface DanfsShipHit {
  readonly identifier: string;
  readonly title: string;
  readonly date: string | null;
  readonly details_url: string;
}

export interface BirlsServiceTerm {
  readonly branch: string | null;
  readonly enlistment_date: string | null;
  readonly discharge_date: string | null;
}

export interface BirlsVeteranRecord {
  readonly record_id: string;
  readonly name: string;
  readonly first_name: string | null;
  readonly middle_name: string | null;
  readonly last_name: string | null;
  readonly suffix: string | null;
  readonly gender: string | null;
  readonly birth_date: string | null;
  readonly death_date: string | null;
  readonly branch: string | null;
  readonly branches: readonly string[];
  readonly enlistment_date: string | null;
  readonly discharge_date: string | null;
  readonly service_terms: readonly BirlsServiceTerm[];
  readonly cause_of_death: string | null;
  readonly source_url: string;
  readonly citation: string;
}

export interface BirlsQueryInput {
  readonly lastName?: string | undefined;
  readonly firstName?: string | undefined;
  readonly middleName?: string | undefined;
  readonly query?: string | undefined;
  readonly birthYear?: string | undefined;
  readonly deathYear?: string | undefined;
  readonly branch?: string | undefined;
  readonly limit?: number | undefined;
}

export interface BirlsSolrRequestPayload {
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: readonly string[];
  readonly method: 'POST';
  readonly body: string;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  va: 'graves',
  burials: 'graves',
  danfs: 'ships',
};

const GRAVES_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'last',
    kind: 'string',
    flags: ['--last', '--surname'],
    metavar: 'LAST',
    help: 'Veteran surname (required).',
  },
  { key: 'first', kind: 'string', flags: ['--first', '--given'], metavar: 'FIRST', help: 'Given name.' },
  { key: 'middle', kind: 'string', flags: ['--middle'], metavar: 'MIDDLE', help: 'Middle name or initial.' },
  { key: 'birthYear', kind: 'string', flags: ['--birth-year'], metavar: 'YYYY', help: '4-digit birth year.' },
  { key: 'deathYear', kind: 'string', flags: ['--death-year'], metavar: 'YYYY', help: '4-digit death year.' },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum burial records to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SHIPS_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'NAME', help: 'Ship or unit name.' },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum DANFS/naval history volumes to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const BIRLS_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'last',
    kind: 'string',
    flags: ['--last', '--surname'],
    metavar: 'LAST',
    help: 'Veteran surname.',
  },
  { key: 'first', kind: 'string', flags: ['--first', '--given'], metavar: 'FIRST', help: 'Given name.' },
  { key: 'middle', kind: 'string', flags: ['--middle'], metavar: 'MIDDLE', help: 'Middle name or initial.' },
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'NAME',
    help: 'Full name query (e.g. "Alden Mercer") when --last/--first are omitted.',
  },
  {
    key: 'birthYear',
    kind: 'string',
    flags: ['--birth-year'],
    metavar: 'YYYY[-YYYY]',
    help: 'Birth year (YYYY) or inclusive range (YYYY-YYYY).',
  },
  {
    key: 'deathYear',
    kind: 'string',
    flags: ['--death-year'],
    metavar: 'YYYY[-YYYY]',
    help: 'Death year (YYYY) or inclusive range (YYYY-YYYY).',
  },
  {
    key: 'branch',
    kind: 'string',
    flags: ['--branch'],
    metavar: 'BRANCH',
    help: 'Branch of service filter (e.g. ARMY, NAVY, AIR FORCE, MARINE CORPS).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 10,
    metavar: 'N',
    help: 'Maximum BIRLS records to return (1..100, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const GRAVES_SPEC: CommandParseSpec = { options: GRAVES_OPTIONS, allowPositionals: true };
const SHIPS_SPEC: CommandParseSpec = { options: SHIPS_OPTIONS, allowPositionals: true };
const BIRLS_SPEC: CommandParseSpec = { options: BIRLS_OPTIONS, allowPositionals: true };

export function renderMilitaryRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom military <command> [options]',
    summary:
      'Search open U.S. military burial, BIRLS death file, enlistment, and naval ship history archives.',
    subcommands: [
      { name: 'graves', summary: 'Search VA Nationwide Gravesite Locator burials (aliases: va, burials).' },
      {
        name: 'birls',
        summary: 'Search the open VA BIRLS Death File (19.5M deceased veterans via Reclaim the Records).',
      },
      {
        name: 'aad',
        summary:
          'Search NARA AAD military & NUMIDENT files (WWII enlistment, POW, Korean/Vietnam casualties).',
      },
      {
        name: 'ships',
        summary: 'Search open DANFS naval ship histories and build NHHC DANFS URLs (alias: danfs).',
      },
    ],
  });
}

function validateYearField(value: string | undefined, flag: string): string {
  if (!value) {
    return '';
  }
  const trimmed = value.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid ${flag} value '${value}' (expected 4-digit YYYY).`);
  }
  return trimmed;
}

function parseYearOrRange(
  value: string | undefined,
  flag: string
): { readonly from: number; readonly to: number } | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const single = /^(\d{4})$/.exec(trimmed);
  if (single?.[1]) {
    const year = Number.parseInt(single[1], 10);
    return { from: year, to: year };
  }
  const range = /^(\d{4})\s*-\s*(\d{4})$/.exec(trimmed);
  if (range?.[1] && range[2]) {
    const from = Number.parseInt(range[1], 10);
    const to = Number.parseInt(range[2], 10);
    if (from > to) {
      throw new CliValidationError(
        `Invalid ${flag} range '${value}'; start year (${from}) must be <= end year (${to}).`
      );
    }
    return { from, to };
  }
  throw new CliValidationError(`Invalid ${flag} value '${value}' (expected YYYY or YYYY-YYYY).`);
}

function sanitizeBirlsToken(value: string | undefined): string {
  if (!value) {
    return '';
  }
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 '.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseBirlsNameQuery(input: BirlsQueryInput): {
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName: string;
} {
  let lastName = sanitizeBirlsToken(input.lastName);
  let firstName = sanitizeBirlsToken(input.firstName);
  let middleName = sanitizeBirlsToken(input.middleName);

  if (!lastName && !firstName && !middleName && input.query) {
    const cleaned = sanitizeBirlsToken(input.query);
    const tokens = cleaned.split(' ').filter(Boolean);
    if (tokens.length === 1) {
      lastName = tokens[0] ?? '';
    } else if (tokens.length === 2) {
      firstName = tokens[0] ?? '';
      lastName = tokens[1] ?? '';
    } else if (tokens.length >= 3) {
      firstName = tokens[0] ?? '';
      middleName = tokens[1] ?? '';
      lastName = tokens.slice(2).join(' ');
    }
  }

  return { lastName, firstName, middleName };
}

export function buildBirlsSolrRequest(input: BirlsQueryInput): {
  readonly payload: BirlsSolrRequestPayload;
  readonly normalizedQuery: {
    readonly last: string | null;
    readonly first: string | null;
    readonly middle: string | null;
    readonly birth_year: string | null;
    readonly death_year: string | null;
    readonly branch: string | null;
  };
} {
  const { lastName, firstName, middleName } = parseBirlsNameQuery(input);
  if (!lastName && !firstName && !middleName) {
    throw new CliValidationError(
      'Missing veteran name for BIRLS search. Pass --last <surname>, --first <given>, or positional name.'
    );
  }

  const birthRange = parseYearOrRange(input.birthYear, '--birth-year');
  const deathRange = parseYearOrRange(input.deathYear, '--death-year');
  const branch = sanitizeBirlsToken(input.branch);
  const limit = Math.max(1, Math.min(100, input.limit ?? 10));

  const clauses: string[] = [];
  const boostFields: string[] = [];

  if (lastName) {
    clauses.push(`record_surnames:"${lastName}"`);
    boostFields.push('record_surnames^50');
  }
  if (firstName) {
    clauses.push(`record_givennames:"${firstName}"`);
    boostFields.push('record_givennames^5');
  }
  if (middleName) {
    clauses.push(`record_middlename:"${middleName}"`);
    boostFields.push('record_middlename^8');
  }

  const filters: string[] = [];
  if (birthRange) {
    filters.push(
      `record_date_birth_formatted:[${birthRange.from}-01-01T00:00:00Z TO ${birthRange.to}-12-31T00:00:00Z]`
    );
    filters.push('record_date_birth_problematic:false');
  }
  if (deathRange) {
    filters.push(
      `record_date_death_formatted:[${deathRange.from}-01-01T00:00:00Z TO ${deathRange.to}-12-31T00:00:00Z]`
    );
    filters.push('record_date_death_problematic:false');
  }
  if (branch) {
    filters.push(`record_branchofservice_names:("${branch}")`);
  }

  const innerBody = JSON.stringify({
    query: clauses.join(' AND '),
    filter: filters,
    limit,
    params: { qf: boostFields.join(' ') },
  });

  const formatRange = (r: { readonly from: number; readonly to: number } | null): string | null =>
    r ? (r.from === r.to ? String(r.from) : `${r.from}-${r.to}`) : null;

  return {
    payload: {
      path: '',
      query: {},
      headers: [],
      method: 'POST',
      body: innerBody,
    },
    normalizedQuery: {
      last: lastName || null,
      first: firstName || null,
      middle: middleName || null,
      birth_year: formatRange(birthRange),
      death_year: formatRange(deathRange),
      branch: branch || null,
    },
  };
}

function readOptionalString(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return null;
}

function normalizeBirlsDate(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  const isoMatch = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.exec(trimmed);
  if (isoMatch?.[1]) {
    return isoMatch[1];
  }
  const usMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(trimmed);
  if (usMatch?.[1] && usMatch[2] && usMatch[3]) {
    return `${usMatch[3]}-${usMatch[1]}-${usMatch[2]}`;
  }
  return trimmed;
}

export function parseBirlsSolrPayload(
  payload: unknown,
  limit: number
): {
  readonly total: number;
  readonly results: readonly BirlsVeteranRecord[];
} {
  if (!isPlainRecord(payload) || !isPlainRecord(payload['response'])) {
    throw new RecordRuntimeError('Unexpected BIRLS API response payload.');
  }
  const resp = payload['response'];
  if (resp['docs'] !== undefined && !Array.isArray(resp['docs'])) {
    throw new RecordRuntimeError('Unexpected BIRLS API docs payload.');
  }
  const docs = Array.isArray(resp['docs']) ? resp['docs'] : [];
  const total =
    typeof resp['numFound'] === 'number' && Number.isFinite(resp['numFound'])
      ? resp['numFound']
      : docs.length;

  const results: BirlsVeteranRecord[] = [];
  for (const rawDoc of docs.slice(0, limit)) {
    if (!isPlainRecord(rawDoc)) {
      continue;
    }
    const rawId =
      readOptionalString(rawDoc, ['record_id', 'id']) ??
      (typeof rawDoc['id'] === 'number' ? `BIRLS-${rawDoc['id']}` : null);
    const firstName = readOptionalString(rawDoc, ['FIRST_NM', 'record_givenname']);
    const middleName = readOptionalString(rawDoc, ['MIDDLE_NM', 'record_middlename']);
    const lastName = readOptionalString(rawDoc, ['LAST_NM', 'record_surname']);
    const suffix = readOptionalString(rawDoc, ['SUFFIX', 'record_suffix']);
    const nameParts = [firstName, middleName, lastName, suffix].filter((p): p is string => Boolean(p));
    if (nameParts.length === 0 && !rawId) {
      continue;
    }
    const recordId = rawId ?? `BIRLS-${results.length + 1}`;
    const name = nameParts.length > 0 ? nameParts.join(' ') : '(unnamed)';

    const birthDate = normalizeBirlsDate(
      readOptionalString(rawDoc, ['DOB', 'record_date_birth_original', 'record_date_birth_formatted'])
    );
    const deathDate = normalizeBirlsDate(
      readOptionalString(rawDoc, ['DOD', 'record_date_death_original', 'record_date_death_formatted'])
    );

    const serviceTerms: BirlsServiceTerm[] = [];
    for (const idx of [1, 2, 3] as const) {
      const termBranch = readOptionalString(rawDoc, [`BRANCH_NAME_${idx}`, `BRANCH_OF_SERVICE_${idx}`]);
      const termEnlist = normalizeBirlsDate(readOptionalString(rawDoc, [`ENTERED_ON_DUTY_DATE_${idx}`]));
      const termDischarge = normalizeBirlsDate(readOptionalString(rawDoc, [`RLS_ACTIVE_DUTY_DATE_${idx}`]));
      if (termBranch || termEnlist || termDischarge) {
        serviceTerms.push({
          branch: termBranch,
          enlistment_date: termEnlist,
          discharge_date: termDischarge,
        });
      }
    }

    const branchSet = new Set<string>();
    const rawBranchArray = rawDoc['record_branchofservice_names'];
    if (Array.isArray(rawBranchArray)) {
      for (const entry of rawBranchArray) {
        if (typeof entry === 'string' && entry.trim().length > 0) {
          branchSet.add(entry.trim());
        }
      }
    }
    for (const term of serviceTerms) {
      if (term.branch) {
        branchSet.add(term.branch);
      }
    }
    const branches = [...branchSet];

    const enlistmentDate =
      serviceTerms[0]?.enlistment_date ??
      normalizeBirlsDate(
        readOptionalString(rawDoc, ['record_date_entered_formatted', 'record_date_entered_original'])
      );
    const dischargeDate =
      serviceTerms[0]?.discharge_date ??
      normalizeBirlsDate(
        readOptionalString(rawDoc, ['record_date_released_formatted', 'record_date_released_original'])
      );

    const sourceUrl = `${BIRLS_BASE}/`;
    const citation = `U.S. Department of Veterans Affairs, Beneficiary Identification Records Locator Subsystem (BIRLS) Death File, record ${recordId}; published via FOIA by Reclaim the Records (${sourceUrl}).`;

    results.push({
      record_id: recordId,
      name,
      first_name: firstName,
      middle_name: middleName,
      last_name: lastName,
      suffix,
      gender: readOptionalString(rawDoc, ['GENDER']),
      birth_date: birthDate,
      death_date: deathDate,
      branch: branches[0] ?? null,
      branches,
      enlistment_date: enlistmentDate,
      discharge_date: dischargeDate,
      service_terms: serviceTerms,
      cause_of_death: readOptionalString(rawDoc, ['CAUSE_OF_DEATH']),
      source_url: sourceUrl,
      citation,
    });
  }

  return { total, results };
}

export function buildVaGravesFormBody(input: {
  readonly lastName: string;
  readonly firstName?: string | undefined;
  readonly middleName?: string | undefined;
  readonly birthYear?: string | undefined;
  readonly deathYear?: string | undefined;
}): string {
  const last = input.lastName.trim();
  if (!last) {
    throw new CliValidationError('Missing veteran surname. Pass --last <surname> or positional surname.');
  }
  const params = new URLSearchParams({
    nglUP: '1',
    cemetery: '',
    lastName: last,
    lastNameOpt: '1',
    firstName: input.firstName?.trim() ?? '',
    firstNameOpt: '1',
    middleName: input.middleName?.trim() ?? '',
    middleNameOpt: '1',
    p_birthMM: '',
    p_birthYY: validateYearField(input.birthYear, '--birth-year'),
    p_deathMM: '',
    p_deathYY: validateYearField(input.deathYear, '--death-year'),
  });
  return params.toString();
}

export function parseVaGravesHtml(
  html: string,
  limit: number
): {
  readonly total: number | null;
  readonly results: readonly VaGravesiteRecord[];
} {
  const totalMatch = /of\s+([\d,]+)\s+decedent/i.exec(html);
  const total = totalMatch?.[1] ? Number.parseInt(totalMatch[1].replace(/,/g, ''), 10) : null;
  const $ = loadHtml(html);
  const results: VaGravesiteRecord[] = [];

  let current: Record<string, string> | null = null;
  let currentMapUrl: string | null = null;

  const flush = (): void => {
    if (!current?.['name'] || results.length >= limit) {
      return;
    }
    results.push({
      name: current['name'],
      rank_branch: current['rank & branch'] ?? null,
      war_period: current['war period'] ?? null,
      birth_date: current['date of birth'] ?? null,
      death_date: current['date of death'] ?? null,
      buried_at: current['buried at'] ?? null,
      cemetery: current['cemetery'] ?? null,
      cemetery_address: current['cemetery address'] ?? null,
      map_url: currentMapUrl,
    });
  };

  $('#searchResults tbody tr').each((_idx, trEl) => {
    const row = $(trEl);
    const label = collapseWhitespace(row.find('th.row-header').first().text())
      .replace(/:+$/, '')
      .toLowerCase();
    if (!label) {
      return;
    }
    const cell = row.find('td.results-info').first();
    const value = collapseWhitespace(cell.text());
    if (label === 'name') {
      flush();
      current = { name: value };
      currentMapUrl = null;
      return;
    }
    if (!current) {
      return;
    }
    if (value) {
      current[label] = value;
    }
    if (label === 'buried at') {
      const mapHref = cell.find('a[href*="NGLMap"]').first().attr('href')?.trim();
      if (mapHref) {
        currentMapUrl = new URL(mapHref, 'https://gravelocator.cem.va.gov/').toString();
      }
    }
  });
  flush();

  return { total, results };
}

export function buildDanfsLetterUrl(shipName: string): string {
  const cleaned = shipName.trim().replace(/^u\.?s\.?s\.?\s+/i, '');
  const firstLetter = /^[a-z]/i.exec(cleaned)?.[0]?.toLowerCase() ?? 'a';
  return `${NHHC_DANFS_BASE}/${firstLetter}.html`;
}

export function parseDanfsIaPayload(payload: unknown): {
  readonly total: number;
  readonly results: readonly DanfsShipHit[];
} {
  if (!isPlainRecord(payload) || !isPlainRecord(payload['response'])) {
    throw new RecordRuntimeError('Unexpected Internet Archive DANFS response payload.');
  }
  const resp = payload['response'];
  const total = typeof resp['numFound'] === 'number' ? resp['numFound'] : 0;
  const docs = Array.isArray(resp['docs']) ? resp['docs'] : [];
  const results: DanfsShipHit[] = [];
  for (const rawDoc of docs) {
    if (!isPlainRecord(rawDoc) || typeof rawDoc['identifier'] !== 'string' || !rawDoc['identifier'].trim()) {
      continue;
    }
    const identifier = rawDoc['identifier'].trim();
    const title =
      typeof rawDoc['title'] === 'string' && rawDoc['title'].trim() ? rawDoc['title'].trim() : '(untitled)';
    const date =
      typeof rawDoc['date'] === 'string' && rawDoc['date'].trim() ? rawDoc['date'].trim().slice(0, 10) : null;
    results.push({ identifier, title, date, details_url: itemUrl(identifier) });
  }
  return { total, results };
}

async function runVaGraves(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, GRAVES_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom military graves --last <SURNAME> [--first GIVEN] [--birth-year YYYY] [--death-year YYYY] [--limit N] [--json]',
          summary: 'Search U.S. Department of Veterans Affairs Nationwide Gravesite Locator.',
          options: GRAVES_OPTIONS,
        })
      ),
    };
  }
  const lastName = getStringOption(parsed, 'last') ?? parsed.positionals[0] ?? '';
  const firstName = getStringOption(parsed, 'first') ?? parsed.positionals[1];
  const middleName = getStringOption(parsed, 'middle');
  const birthYear = getStringOption(parsed, 'birthYear');
  const deathYear = getStringOption(parsed, 'deathYear');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const formBody = buildVaGravesFormBody({ lastName, firstName, middleName, birthYear, deathYear });
  const cookieJar = new CookieJar();

  await httpRequest(`${VA_NGL_BASE}/index.jsp`, {
    userAgent: DEFAULT_USER_AGENT,
    urlPolicy: VA_NGL_POLICY,
    cookieJar,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
    rejectAntiBotChallenge: true,
  });

  const resp = await httpRequest(`${VA_NGL_BASE}/result`, {
    method: 'POST',
    userAgent: DEFAULT_USER_AGENT,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: formBody,
    urlPolicy: VA_NGL_POLICY,
    cookieJar,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
    rejectAntiBotChallenge: true,
  });

  const { total, results } = parseVaGravesHtml(resp.bytes.toString('utf8'), limit);
  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query: { last: lastName.trim(), first: firstName?.trim() || null },
        total,
        results,
      }),
    };
  }

  const lines: string[] = [
    `VA Nationwide Gravesite Locator: ${total !== null ? `${total} records found` : `${results.length} shown`} (showing ${results.length})`,
  ];
  for (const row of results) {
    const meta = [row.rank_branch, row.war_period, row.birth_date, row.death_date]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- ${row.name}${meta ? ` | ${meta}` : ''}`);
    if (row.cemetery || row.buried_at) {
      lines.push(`  ${[row.cemetery, row.buried_at].filter(Boolean).join(' — ')}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runMilitaryBirls(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, BIRLS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom military birls [NAME...] [--last SURNAME] [--first GIVEN] [--birth-year YYYY[-YYYY]] [--death-year YYYY[-YYYY]] [--branch BRANCH] [--limit N] [--json]',
          summary:
            'Search the open VA BIRLS Death File (19.5M deceased U.S. veterans liberated via FOIA by Reclaim the Records at birls.org).',
          options: BIRLS_OPTIONS,
        })
      ),
    };
  }

  const flagLast = getStringOption(parsed, 'last');
  const flagFirst = getStringOption(parsed, 'first');
  const flagMiddle = getStringOption(parsed, 'middle');
  const queryOpt = getStringOption(parsed, 'queryOpt');
  const positionals = parsed.positionals.map((p) => p.trim()).filter(Boolean);

  let lastName = flagLast;
  let firstName = flagFirst;
  let query = queryOpt;
  if (!lastName && !firstName && !query && positionals.length > 0) {
    if (positionals.length === 1 && positionals[0]?.includes(' ')) {
      query = positionals[0];
    } else {
      lastName = positionals[0];
      firstName = positionals[1];
    }
  }

  const birthYear = getStringOption(parsed, 'birthYear');
  const deathYear = getStringOption(parsed, 'deathYear');
  const branch = getStringOption(parsed, 'branch');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const { payload, normalizedQuery } = buildBirlsSolrRequest({
    lastName,
    firstName,
    middleName: flagMiddle,
    query,
    birthYear,
    deathYear,
    branch,
    limit,
  });

  const resp = await httpRequest(BIRLS_API_URL, {
    method: 'POST',
    userAgent: BROWSER_USER_AGENT,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/plain, */*',
      'accept-language': 'en-US,en;q=0.9',
      origin: BIRLS_BASE,
      referer: `${BIRLS_BASE}/`,
    },
    body: JSON.stringify(payload),
    urlPolicy: BIRLS_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
    rejectAntiBotChallenge: true,
  });

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(resp.bytes.toString('utf8')) as unknown;
  } catch {
    throw new RecordRuntimeError('BIRLS API returned invalid JSON payload.');
  }

  const { total, results } = parseBirlsSolrPayload(rawJson, limit);
  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source: 'Reclaim the Records / VA BIRLS Death File',
        source_url: `${BIRLS_BASE}/`,
        query: normalizedQuery,
        total,
        returned: results.length,
        results,
      }),
    };
  }

  const lines: string[] = [
    `VA BIRLS Death File (Reclaim the Records): ${total} records found (showing ${results.length})`,
    `Source: ${BIRLS_BASE}/`,
  ];
  for (const row of results) {
    const dates = [
      row.birth_date ? `b. ${row.birth_date}` : null,
      row.death_date ? `d. ${row.death_date}` : null,
    ]
      .filter(Boolean)
      .join(', ');
    const service = [
      row.branch,
      row.enlistment_date || row.discharge_date
        ? `service ${row.enlistment_date ?? '?'} to ${row.discharge_date ?? '?'}`
        : null,
    ]
      .filter(Boolean)
      .join(' | ');
    const meta = [dates, service].filter(Boolean).join(' | ');
    lines.push(`- [${row.record_id}] ${row.name}${meta ? ` | ${meta}` : ''}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runMilitaryShips(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, SHIPS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom military ships [QUERY...] [--query NAME] [--limit N] [--json]',
          summary:
            'Search digitized DANFS naval ship histories on Internet Archive and provide NHHC DANFS index links.',
          options: SHIPS_OPTIONS,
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
  if (!query) {
    throw new CliValidationError(
      'Missing ship or unit name. Example: kinloom military ships "USS Enterprise"'
    );
  }
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const safeQ = query.replace(/"/g, '\\"');
  const lucene = `mediatype:texts AND (title:"Dictionary of American Naval Fighting Ships" OR "${safeQ}") AND ("${safeQ}")`;
  const params = new URLSearchParams({
    q: lucene,
    output: 'json',
    rows: String(limit),
  });
  for (const field of ['identifier', 'title', 'date']) {
    params.append('fl[]', field);
  }
  const resp = await httpRequest(`${ADVANCED_SEARCH}?${params.toString()}`, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: IA_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
    rejectAntiBotChallenge: true,
  });
  let payload: unknown;
  try {
    payload = JSON.parse(resp.bytes.toString('utf8')) as unknown;
  } catch {
    throw new RecordRuntimeError('Internet Archive returned non-JSON payload for DANFS ship search.');
  }
  const { total, results } = parseDanfsIaPayload(payload);
  const nhhcIndexUrl = buildDanfsLetterUrl(query);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        nhhc_danfs_index_url: nhhcIndexUrl,
        total,
        results,
      }),
    };
  }

  const lines: string[] = [
    `Naval Ship History (DANFS / IA): ${total} digitized texts for "${query}" (showing ${results.length})`,
    `NHHC DANFS index: ${nhhcIndexUrl}`,
  ];
  for (const hit of results) {
    lines.push(`- ${hit.identifier} | ${hit.title}${hit.date ? ` (${hit.date})` : ''}`);
    lines.push(`  ${hit.details_url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runMilitaryCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderMilitaryRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'graves':
        return await runVaGraves(rest, ctx);
      case 'birls':
        return await runMilitaryBirls(rest, ctx);
      case 'aad':
        return await runAad(rest, ctx);
      case 'ships':
        return await runMilitaryShips(rest, ctx);
      default:
        throw new CliValidationError(`No such command '${rawSubcmd}'. Run 'kinloom military --script-help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
