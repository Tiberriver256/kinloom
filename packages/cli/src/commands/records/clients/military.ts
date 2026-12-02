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

export const VA_NGL_BASE = 'https://gravelocator.cem.va.gov/ngl';
export const NHHC_DANFS_BASE = 'https://www.history.navy.mil/research/histories/ship-histories/danfs';

const VA_NGL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['gravelocator.cem.va.gov'],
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

const GRAVES_SPEC: CommandParseSpec = { options: GRAVES_OPTIONS, allowPositionals: true };
const SHIPS_SPEC: CommandParseSpec = { options: SHIPS_OPTIONS, allowPositionals: true };

export function renderMilitaryRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom military <command> [options]',
    summary: 'Search open U.S. military burial, enlistment, and naval ship history archives.',
    subcommands: [
      { name: 'graves', summary: 'Search VA Nationwide Gravesite Locator burials (aliases: va, burials).' },
      {
        name: 'aad',
        summary: 'Search NARA AAD military files (WWII enlistment, POW, Korean/Vietnam casualties).',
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
    if (!current || !current['name'] || results.length >= limit) {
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
