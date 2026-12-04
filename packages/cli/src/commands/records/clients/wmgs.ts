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
import { DEFAULT_USER_AGENT, httpRequest } from '../runtime/http.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
} from '../runtime/types.js';
import {
  buildKdlArchiveUrl,
  buildMiGenWebFreeFindUrl,
  buildMiGenWebKentUrl,
  buildOcphsSearchUrl,
  buildWmgsMarriagesFormBody,
  buildWmgsNewspapersFormBody,
  KDL_ARCHIVES_BASE,
  KDL_URL_POLICY,
  MIGENWEB_KENT_BASE,
  MIGENWEB_SECTIONS,
  MIGENWEB_URL_POLICY,
  MILFORD_LIBRARY_BASE,
  OAKLAND_URL_POLICY,
  OCPHS_BASE,
  type PartnerLinkEntry,
  parseKdlArchiveHtml,
  parseMiGenWebHtml,
  parseMilfordLibraryHtml,
  parseOcphsHtml,
  parseWmgsMarriagesHtml,
  parseWmgsNewspapersHtml,
  resolveWmgsRecordType,
  validateFourDigitYear,
  validateSoundex,
  WMGS_MARRIAGES_FMPRO_URL,
  WMGS_MARRIAGES_URL,
  WMGS_NEWSPAPERS_FMPRO_URL,
  WMGS_NEWSPAPERS_URL,
  WMGS_RECORD_TYPES,
  WMGS_URL_POLICY,
  type WmgsMatchMode,
} from './wmgs/parsers.js';

export {
  buildKdlArchiveUrl,
  buildMiGenWebFreeFindUrl,
  buildMiGenWebKentUrl,
  buildOcphsSearchUrl,
  buildWmgsMarriagesFormBody,
  buildWmgsNewspapersFormBody,
  KDL_ALLOWED_HOSTS,
  KDL_ARCHIVES_BASE,
  KDL_URL_POLICY,
  type KdlArchiveEntry,
  MIGENWEB_ALLOWED_HOSTS,
  MIGENWEB_KENT_BASE,
  MIGENWEB_SECTIONS,
  MIGENWEB_URL_POLICY,
  MILFORD_LIBRARY_BASE,
  OAKLAND_ALLOWED_HOSTS,
  OAKLAND_URL_POLICY,
  OCPHS_BASE,
  type PartnerLinkEntry,
  parseKdlArchiveHtml,
  parseMiGenWebHtml,
  parseMilfordLibraryHtml,
  parseOcphsHtml,
  parseWmgsMarriagesHtml,
  parseWmgsNewspapersHtml,
  resolveWmgsRecordType,
  validateFourDigitYear,
  validateSoundex,
  WMGS_ALLOWED_HOSTS,
  WMGS_BASE,
  WMGS_MARRIAGES_FMPRO_URL,
  WMGS_MARRIAGES_URL,
  WMGS_NEWSPAPERS_FMPRO_URL,
  WMGS_NEWSPAPERS_URL,
  WMGS_RECORD_TYPES,
  WMGS_URL_POLICY,
  type WmgsMarriageRecord,
  type WmgsMarriageSearchResult,
  type WmgsMatchMode,
  type WmgsNewspaperRecord,
  type WmgsNewspaperSearchResult,
  type WmgsRecordType,
} from './wmgs/parsers.js';

const HTTP_RETRY_DEFAULTS = {
  maxAttempts: 3,
  baseBackoffMs: 250,
  maxRetryAfterMs: 5_000,
  timeoutMs: 15_000,
  rejectAntiBotChallenge: true,
} as const;

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  news: 'newspapers',
  marriage: 'marriages',
  kent: 'migenweb',
  ocphs: 'oakland',
  milford: 'oakland',
};

const NEWSPAPERS_OPTIONS: readonly OptionSpec[] = [
  { key: 'surname', kind: 'string', flags: ['--surname', '-s'], metavar: 'NAME', help: 'Surname filter.' },
  { key: 'firstName', kind: 'string', flags: ['--first', '-f'], metavar: 'NAME', help: 'First name filter.' },
  {
    key: 'soundex',
    kind: 'string',
    flags: ['--soundex'],
    metavar: 'CODE',
    help: '4-character Soundex code.',
  },
  {
    key: 'year',
    kind: 'string',
    flags: ['--year', '-y'],
    metavar: 'YYYY',
    help: '4-digit publication year.',
  },
  {
    key: 'recordType',
    kind: 'string',
    flags: ['--type'],
    metavar: 'CODE',
    help: `Record type (${WMGS_RECORD_TYPES.join(', ')}).`,
  },
  {
    key: 'match',
    kind: 'string',
    flags: ['--match'],
    choices: ['bw', 'eq'],
    default: 'bw',
    metavar: 'MODE',
    help: 'Name match operator: bw (begins with) or eq (exact).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 25,
    metavar: 'N',
    help: 'Maximum records to return (1..100, default: 25).',
  },
  {
    key: 'skip',
    kind: 'integer',
    flags: ['--skip'],
    min: 0,
    default: 0,
    metavar: 'N',
    help: '0-based offset for pagination (default: 0).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const MARRIAGES_OPTIONS: readonly OptionSpec[] = [
  { key: 'surname', kind: 'string', flags: ['--surname', '-s'], metavar: 'NAME', help: 'Surname filter.' },
  { key: 'firstName', kind: 'string', flags: ['--first', '-f'], metavar: 'NAME', help: 'First name filter.' },
  {
    key: 'soundex',
    kind: 'string',
    flags: ['--soundex'],
    metavar: 'CODE',
    help: '4-character Soundex code.',
  },
  {
    key: 'match',
    kind: 'string',
    flags: ['--match'],
    choices: ['bw', 'eq'],
    default: 'bw',
    metavar: 'MODE',
    help: 'Name match operator: bw (begins with) or eq (exact).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 25,
    metavar: 'N',
    help: 'Maximum records to return (1..100, default: 25).',
  },
  {
    key: 'skip',
    kind: 'integer',
    flags: ['--skip'],
    min: 0,
    default: 0,
    metavar: 'N',
    help: '0-based offset for pagination (default: 0).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const KDL_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'query',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'QUERY',
    help: 'Filter KDL archive titles or paths.',
  },
  {
    key: 'subPath',
    kind: 'string',
    flags: ['--path'],
    metavar: 'PATH',
    help: 'Relative collection directory under archives.kdl.org.',
  },
  {
    key: 'year',
    kind: 'string',
    flags: ['--year', '-y'],
    metavar: 'YYYY',
    help: 'Filter collections/issues covering 4-digit year.',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 25,
    metavar: 'N',
    help: 'Maximum archive entries to return (1..100, default: 25).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const MIGENWEB_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'query',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'QUERY',
    help: 'Filter MIGenWeb Kent County links by keyword.',
  },
  {
    key: 'section',
    kind: 'string',
    flags: ['--section'],
    choices: Object.keys(MIGENWEB_SECTIONS),
    default: 'index',
    metavar: 'SECTION',
    help: `Kent County section (${Object.keys(MIGENWEB_SECTIONS).join(', ')}).`,
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 25,
    metavar: 'N',
    help: 'Maximum links to return (1..100, default: 25).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const OAKLAND_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'query',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'QUERY',
    help: 'Search/filter keyword for Oakland County partner archives.',
  },
  {
    key: 'source',
    kind: 'string',
    flags: ['--source'],
    choices: ['all', 'ocphs', 'milford'],
    default: 'all',
    metavar: 'SOURCE',
    help: 'Partner source: all, ocphs, or milford (default: all).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 25,
    metavar: 'N',
    help: 'Maximum partner links/hits to return (1..100, default: 25).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const NEWSPAPERS_SPEC: CommandParseSpec = { options: NEWSPAPERS_OPTIONS, allowPositionals: true };
const MARRIAGES_SPEC: CommandParseSpec = { options: MARRIAGES_OPTIONS, allowPositionals: true };
const KDL_SPEC: CommandParseSpec = { options: KDL_OPTIONS, allowPositionals: true };
const MIGENWEB_SPEC: CommandParseSpec = { options: MIGENWEB_OPTIONS, allowPositionals: true };
const OAKLAND_SPEC: CommandParseSpec = { options: OAKLAND_OPTIONS, allowPositionals: true };

export function renderWmgsRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom wmgs <command> [options]',
    summary:
      'Search Western Michigan Genealogical Society (WMGS) open indexes and West/Oakland Michigan county partners.',
    subcommands: [
      {
        name: 'newspapers',
        summary: 'Search WMGS West Michigan Newspapers Index (http://data.wmgs.org/Newspapers/).',
      },
      {
        name: 'marriages',
        summary: 'Search WMGS Kent County Marriage Index (http://data.wmgs.org/Marriages/).',
      },
      {
        name: 'kdl',
        summary: 'Browse/filter Kent District Library Digital Archives (https://archives.kdl.org/).',
      },
      {
        name: 'migenweb',
        summary: 'Browse/filter MIGenWeb Kent County record indexes (https://www.migenweb.org/kent/).',
      },
      {
        name: 'oakland',
        summary: 'Query/browse Milford Public Library and OCPHS Oakland County archives.',
      },
    ],
  });
}

function resolveOptionalText(
  positionals: readonly string[],
  flagValue: string | undefined
): string | undefined {
  const parts = positionals.map((part) => part.trim()).filter(Boolean);
  if (flagValue?.trim()) {
    parts.unshift(flagValue.trim());
  }
  const combined = parts.join(' ').trim();
  return combined.length > 0 ? combined : undefined;
}

async function runWmgsNewspapers(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, NEWSPAPERS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom wmgs newspapers [SURNAME] [--surname NAME] [--first NAME] [--year YYYY] [--type CODE] [--limit N] [--skip N] [--json]',
          summary: 'Search WMGS West Michigan Newspapers Index (open plain-HTTP FileMaker portal).',
          options: NEWSPAPERS_OPTIONS,
        })
      ),
    };
  }

  const surname = resolveOptionalText(parsed.positionals, getStringOption(parsed, 'surname'));
  const firstName = getStringOption(parsed, 'firstName')?.trim() || undefined;
  const soundex = validateSoundex(getStringOption(parsed, 'soundex'));
  const year = validateFourDigitYear(getStringOption(parsed, 'year'), '--year');
  const recordType = resolveWmgsRecordType(getStringOption(parsed, 'recordType'));
  const match = String(getStringOption(parsed, 'match')) as WmgsMatchMode;
  const limit = Number(getNumberOption(parsed, 'limit'));
  const skip = Number(getNumberOption(parsed, 'skip'));
  const asJson = getBooleanOption(parsed, 'asJson');

  if (!surname && !firstName && !soundex && !year) {
    throw new CliValidationError(
      'Provide at least one search filter (--surname, --first, --soundex, or --year). Example: kinloom wmgs newspapers --surname Mercer'
    );
  }

  const formBody = buildWmgsNewspapersFormBody({
    surname,
    firstName,
    soundex,
    year,
    recordType,
    match,
    limit,
    skip,
  });

  const resp = await httpRequest(WMGS_NEWSPAPERS_FMPRO_URL, {
    ...HTTP_RETRY_DEFAULTS,
    method: 'POST',
    userAgent: DEFAULT_USER_AGENT,
    headers: {
      Accept: 'text/html',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: formBody,
    urlPolicy: WMGS_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const result = parseWmgsNewspapersHtml(resp.bytes.toString('utf8'), limit);
  const payload = {
    source: 'wmgs-newspapers',
    portal_url: WMGS_NEWSPAPERS_URL,
    query: {
      surname: surname ?? null,
      first_name: firstName ?? null,
      soundex: soundex ?? null,
      year: year ?? null,
      record_type: recordType ?? null,
      match,
      skip,
      limit,
    },
    ...result,
  };

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
  }

  const lines: string[] = [
    `WMGS West Michigan Newspapers: ${result.total} total (${result.records.length} shown)`,
  ];
  for (const rec of result.records) {
    const name = rec.first_name ? `${rec.surname}, ${rec.first_name}` : rec.surname;
    const meta = [rec.published_date, rec.record_type, rec.page ? `p.${rec.page}` : null]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- ${name}${meta ? ` | ${meta}` : ''}`);
    if (rec.detail_url) {
      lines.push(`  ${rec.detail_url}`);
    }
  }
  if (result.next_skip !== null) {
    lines.push(`Next page: --skip ${result.next_skip}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runWmgsMarriages(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, MARRIAGES_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom wmgs marriages [SURNAME] [--surname NAME] [--first NAME] [--soundex CODE] [--limit N] [--skip N] [--json]',
          summary: 'Search WMGS Kent County Marriage Index (open plain-HTTP FileMaker portal).',
          options: MARRIAGES_OPTIONS,
        })
      ),
    };
  }

  const surname = resolveOptionalText(parsed.positionals, getStringOption(parsed, 'surname'));
  const firstName = getStringOption(parsed, 'firstName')?.trim() || undefined;
  const soundex = validateSoundex(getStringOption(parsed, 'soundex'));
  const match = String(getStringOption(parsed, 'match')) as WmgsMatchMode;
  const limit = Number(getNumberOption(parsed, 'limit'));
  const skip = Number(getNumberOption(parsed, 'skip'));
  const asJson = getBooleanOption(parsed, 'asJson');

  if (!surname && !firstName && !soundex) {
    throw new CliValidationError(
      'Provide at least one search filter (--surname, --first, or --soundex). Example: kinloom wmgs marriages --surname Mercer'
    );
  }

  const formBody = buildWmgsMarriagesFormBody({
    surname,
    firstName,
    soundex,
    match,
    limit,
    skip,
  });

  const resp = await httpRequest(WMGS_MARRIAGES_FMPRO_URL, {
    ...HTTP_RETRY_DEFAULTS,
    method: 'POST',
    userAgent: DEFAULT_USER_AGENT,
    headers: {
      Accept: 'text/html',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: formBody,
    urlPolicy: WMGS_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const result = parseWmgsMarriagesHtml(resp.bytes.toString('utf8'), limit);
  const payload = {
    source: 'wmgs-marriages',
    portal_url: WMGS_MARRIAGES_URL,
    query: {
      surname: surname ?? null,
      first_name: firstName ?? null,
      soundex: soundex ?? null,
      match,
      skip,
      limit,
    },
    ...result,
  };

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
  }

  const lines: string[] = [
    `WMGS Kent County Marriages: ${result.total} total (${result.records.length} shown)`,
  ];
  for (const rec of result.records) {
    const p1 = rec.party1_first_name ? `${rec.party1_surname}, ${rec.party1_first_name}` : rec.party1_surname;
    const p2 = rec.party2_first_name ? `${rec.party2_surname}, ${rec.party2_first_name}` : rec.party2_surname;
    const cite = [
      rec.year,
      rec.book_number ? `Book ${rec.book_number}` : null,
      rec.page_number ? `p.${rec.page_number}` : null,
    ]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- ${p1} & ${p2}${cite ? ` | ${cite}` : ''}`);
  }
  if (result.next_skip !== null) {
    lines.push(`Next page: --skip ${result.next_skip}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runWmgsKdl(argv: readonly string[], ctx: RecordCommandContext): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, KDL_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom wmgs kdl [QUERY] [--path SUBDIR] [--year YYYY] [--limit N] [--json]',
          summary: 'Browse and filter Kent District Library Digital Archives (https://archives.kdl.org/).',
          options: KDL_OPTIONS,
        })
      ),
    };
  }

  const query = resolveOptionalText(parsed.positionals, getStringOption(parsed, 'query'));
  const subPath = getStringOption(parsed, 'subPath');
  const yearStr = validateFourDigitYear(getStringOption(parsed, 'year'), '--year');
  const year = yearStr ? Number.parseInt(yearStr, 10) : undefined;
  const limit = Number(getNumberOption(parsed, 'limit'));
  const asJson = getBooleanOption(parsed, 'asJson');

  const targetUrl = buildKdlArchiveUrl(subPath);
  const resp = await httpRequest(targetUrl, {
    ...HTTP_RETRY_DEFAULTS,
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html' },
    urlPolicy: KDL_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const entries = parseKdlArchiveHtml(resp.bytes.toString('utf8'), resp.url, { query, year, limit });
  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source: 'kdl-archives',
        url: targetUrl,
        base_url: KDL_ARCHIVES_BASE,
        query: query ?? null,
        year: year ?? null,
        count: entries.length,
        entries,
      }),
    };
  }

  const lines: string[] = [`KDL Digital Archives (${targetUrl}): ${entries.length} entry/entries`];
  for (const entry of entries) {
    const span =
      entry.year_start !== null && entry.year_end !== null
        ? entry.year_start === entry.year_end
          ? `${entry.year_start}`
          : `${entry.year_start}-${entry.year_end}`
        : null;
    lines.push(`- [${entry.kind}] ${entry.title}${span ? ` (${span})` : ''}`);
    lines.push(`  ${entry.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runWmgsMiGenWeb(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, MIGENWEB_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom wmgs migenweb [QUERY] [--section NAME] [--limit N] [--json]',
          summary: 'Browse and filter MIGenWeb Kent County index pages (https://www.migenweb.org/kent/).',
          options: MIGENWEB_OPTIONS,
        })
      ),
    };
  }

  const query = resolveOptionalText(parsed.positionals, getStringOption(parsed, 'query'));
  const section = String(getStringOption(parsed, 'section'));
  const limit = Number(getNumberOption(parsed, 'limit'));
  const asJson = getBooleanOption(parsed, 'asJson');

  const targetUrl = buildMiGenWebKentUrl(section);
  const resp = await httpRequest(targetUrl, {
    ...HTTP_RETRY_DEFAULTS,
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html' },
    urlPolicy: MIGENWEB_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const links = parseMiGenWebHtml(resp.bytes.toString('utf8'), resp.url, { query, limit });
  const freefindUrl = query ? buildMiGenWebFreeFindUrl(query) : null;

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source: 'migenweb-kent',
        section,
        url: targetUrl,
        base_url: MIGENWEB_KENT_BASE,
        query: query ?? null,
        freefind_search_url: freefindUrl,
        count: links.length,
        links,
      }),
    };
  }

  const lines: string[] = [`MIGenWeb Kent County (${section}): ${links.length} link(s)`];
  for (const item of links) {
    lines.push(`- ${item.title}`);
    lines.push(`  ${item.url}`);
  }
  if (freefindUrl) {
    lines.push(`Site search: ${freefindUrl}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runWmgsOakland(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, OAKLAND_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom wmgs oakland [QUERY] [--source all|ocphs|milford] [--limit N] [--json]',
          summary: 'Query/browse Milford Public Library and OCPHS Oakland County archives.',
          options: OAKLAND_OPTIONS,
        })
      ),
    };
  }

  const query = resolveOptionalText(parsed.positionals, getStringOption(parsed, 'query'));
  const source = String(getStringOption(parsed, 'source')) as 'all' | 'ocphs' | 'milford';
  const limit = Number(getNumberOption(parsed, 'limit'));
  const asJson = getBooleanOption(parsed, 'asJson');

  const results: PartnerLinkEntry[] = [];
  const queriedUrls: string[] = [];

  if (source === 'all' || source === 'ocphs') {
    const ocphsUrl = buildOcphsSearchUrl(query);
    queriedUrls.push(ocphsUrl);
    const resp = await httpRequest(ocphsUrl, {
      ...HTTP_RETRY_DEFAULTS,
      userAgent: DEFAULT_USER_AGENT,
      headers: { Accept: 'text/html' },
      urlPolicy: OAKLAND_URL_POLICY,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
    });
    const ocphsHits = parseOcphsHtml(resp.bytes.toString('utf8'), resp.url, { query, limit });
    results.push(...ocphsHits);
  }

  if (source === 'all' || source === 'milford') {
    queriedUrls.push(MILFORD_LIBRARY_BASE);
    const resp = await httpRequest(MILFORD_LIBRARY_BASE, {
      ...HTTP_RETRY_DEFAULTS,
      userAgent: DEFAULT_USER_AGENT,
      headers: { Accept: 'text/html' },
      urlPolicy: OAKLAND_URL_POLICY,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
    });
    const remaining = Math.max(0, limit - results.length);
    if (remaining > 0) {
      const milfordHits = parseMilfordLibraryHtml(resp.bytes.toString('utf8'), resp.url, {
        query,
        limit: remaining,
      });
      results.push(...milfordHits);
    }
  }

  const trimmedResults = results.slice(0, limit);
  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source: `oakland-${source}`,
        partners: { ocphs: OCPHS_BASE, milford: MILFORD_LIBRARY_BASE },
        queried_urls: queriedUrls,
        query: query ?? null,
        count: trimmedResults.length,
        results: trimmedResults,
      }),
    };
  }

  const lines: string[] = [`Oakland County Partners (${source}): ${trimmedResults.length} result(s)`];
  for (const item of trimmedResults) {
    lines.push(`- [${item.source}] ${item.title}`);
    lines.push(`  ${item.url}`);
    if (item.excerpt) {
      lines.push(`  ${item.excerpt}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runWmgsCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderWmgsRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'newspapers':
        return await runWmgsNewspapers(rest, ctx);
      case 'marriages':
        return await runWmgsMarriages(rest, ctx);
      case 'kdl':
        return await runWmgsKdl(rest, ctx);
      case 'migenweb':
        return await runWmgsMiGenWeb(rest, ctx);
      case 'oakland':
        return await runWmgsOakland(rest, ctx);
      default:
        throw new CliValidationError(`No such command '${rawSubcmd}'. Run 'kinloom wmgs --script-help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
