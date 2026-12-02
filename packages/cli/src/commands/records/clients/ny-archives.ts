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
import { detectBotChallengeHtml, handleRecordCommandError, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const NYS_NEWSPAPERS_BASE = 'https://nyshistoricnewspapers.org';
export const NYSED_DIGITAL_BASE = 'https://digitalcollections.archives.nysed.gov';

const NYS_NEWSPAPERS_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['nyshistoricnewspapers.org', 'www.nyshistoricnewspapers.org'],
  blockPrivateIps: true,
};

const NYSED_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['digitalcollections.archives.nysed.gov'],
  blockPrivateIps: true,
};

export interface NyNewspaperHit {
  readonly title: string;
  readonly date: string | null;
  readonly county: string | null;
  readonly city: string | null;
  readonly page: number | null;
  readonly url: string;
}

export interface NyDigitalItemHit {
  readonly id: string | null;
  readonly title: string;
  readonly url: string;
  readonly thumbnail_url: string | null;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  news: 'newspapers',
  collections: 'search',
  url: 'urls',
};

const NEWSPAPERS_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  { key: 'from', kind: 'string', flags: ['--from'], metavar: 'YYYY', help: 'Start year (4 digits).' },
  { key: 'to', kind: 'string', flags: ['--to'], metavar: 'YYYY', help: 'End year (4 digits).' },
  { key: 'county', kind: 'string', flags: ['--county'], metavar: 'COUNTY', help: 'New York county filter.' },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum newspaper hits to return (1..50, default: 10).',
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

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum collection records to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const URLS_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  { key: 'from', kind: 'string', flags: ['--from'], metavar: 'YYYY', help: 'Start year (4 digits).' },
  { key: 'to', kind: 'string', flags: ['--to'], metavar: 'YYYY', help: 'End year (4 digits).' },
  { key: 'county', kind: 'string', flags: ['--county'], metavar: 'COUNTY', help: 'New York county filter.' },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const NEWSPAPERS_SPEC: CommandParseSpec = { options: NEWSPAPERS_OPTIONS, allowPositionals: true };
const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const URLS_SPEC: CommandParseSpec = { options: URLS_OPTIONS, allowPositionals: true };

export function renderNyArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom ny-archives <command> [options]',
    summary: 'Search New York State Archives Digital Collections and NYS Historic Newspapers.',
    subcommands: [
      { name: 'search', summary: 'Search NY State Archives Digital Collections (alias: collections).' },
      {
        name: 'newspapers',
        summary: 'Search NYS Historic Newspapers via ChronAm-compatible search (alias: news).',
      },
      {
        name: 'urls',
        summary: 'Build offline search URLs for NYS Historic Newspapers, NYSA, and ChronAm (alias: url).',
      },
    ],
  });
}

function resolveQuery(positionals: readonly string[], queryOpt: string | undefined): string {
  const parts = positionals.map((p) => p.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  const query = parts.join(' ').trim();
  if (!query) {
    throw new CliValidationError('Missing search query. Example: kinloom ny-archives search "Albany"');
  }
  return query;
}

function validateYearOpt(value: string | undefined, flag: string): string | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid ${flag} value '${value}' (expected 4-digit YYYY).`);
  }
  return trimmed;
}

export function buildNysNewspapersUrl(options: {
  readonly query: string;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly county?: string | undefined;
  readonly rows?: number | undefined;
  readonly page?: number | undefined;
  readonly formatJson?: boolean | undefined;
}): string {
  const params = new URLSearchParams({
    andtext: options.query.trim(),
    searchType: 'advanced',
    proxdistance: '5',
  });
  const fromYear = validateYearOpt(options.from, '--from');
  const toYear = validateYearOpt(options.to, '--to');
  if (fromYear) {
    params.set('date1', fromYear);
  }
  if (toYear) {
    params.set('date2', toYear);
  }
  if (options.county?.trim()) {
    params.set('county', options.county.trim());
  }
  if (options.rows !== undefined) {
    params.set('rows', String(options.rows));
  }
  if (options.page !== undefined) {
    params.set('page', String(options.page));
  }
  if (options.formatJson) {
    params.set('format', 'json');
  }
  return `${NYS_NEWSPAPERS_BASE}/search/pages/results/?${params.toString()}`;
}

export function parseNysNewspapersJson(
  payload: unknown,
  limit: number
): {
  readonly total: number;
  readonly results: readonly NyNewspaperHit[];
} {
  if (!isPlainRecord(payload) || !Array.isArray(payload['items'])) {
    throw new RecordRuntimeError('Unexpected NYS Historic Newspapers JSON response.');
  }
  const total = typeof payload['totalItems'] === 'number' ? payload['totalItems'] : payload['items'].length;
  const results: NyNewspaperHit[] = [];
  for (const raw of payload['items'].slice(0, limit)) {
    if (!isPlainRecord(raw)) {
      continue;
    }
    const rawId = typeof raw['id'] === 'string' ? raw['id'].trim() : '';
    const url =
      typeof raw['url'] === 'string' && raw['url'].trim()
        ? raw['url'].trim().replace(/\.json$/i, '')
        : rawId
          ? new URL(rawId, `${NYS_NEWSPAPERS_BASE}/`).toString()
          : NYS_NEWSPAPERS_BASE;
    const rawDate = typeof raw['date'] === 'string' ? raw['date'].trim() : '';
    const date = /^\d{8}$/.test(rawDate)
      ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
      : rawDate || null;
    const firstStr = (val: unknown): string | null =>
      Array.isArray(val) && typeof val[0] === 'string'
        ? val[0].trim() || null
        : typeof val === 'string'
          ? val.trim() || null
          : null;
    results.push({
      title: firstStr(raw['title']) ?? '(untitled newspaper)',
      date,
      county: firstStr(raw['county']),
      city: firstStr(raw['city']),
      page: typeof raw['sequence'] === 'number' ? raw['sequence'] : null,
      url,
    });
  }
  return { total, results };
}

export function parseNysNewspapersHtml(
  html: string,
  limit: number
): {
  readonly total: number | null;
  readonly results: readonly NyNewspaperHit[];
} {
  const totalMatch = /([\d,]+)\s+results?\s+found/i.exec(html);
  const total = totalMatch?.[1] ? Number.parseInt(totalMatch[1].replace(/,/g, ''), 10) : null;
  const $ = loadHtml(html);
  const results: NyNewspaperHit[] = [];
  $('a[href*="/lccn/"]').each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const anchor = $(el);
    const href = anchor.attr('href')?.trim() ?? '';
    const title = collapseWhitespace(anchor.text());
    if (!href || !title) {
      return;
    }
    const url = new URL(href, `${NYS_NEWSPAPERS_BASE}/`).toString();
    const dateMatch = /\/(\d{4}-\d{2}-\d{2})\//.exec(url);
    const seqMatch = /\/seq-(\d+)/.exec(url);
    results.push({
      title,
      date: dateMatch?.[1] ?? null,
      county: null,
      city: null,
      page: seqMatch?.[1] ? Number.parseInt(seqMatch[1], 10) : null,
      url,
    });
  });
  return { total, results };
}

export function parseNysedDigitalHtml(html: string, limit: number): readonly NyDigitalItemHit[] {
  const $ = loadHtml(html);
  const results: NyDigitalItemHit[] = [];
  $('div.bResultItem').each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const item = $(el);
    const textBox = item.find('.bResultItemText');
    const idAnchor = textBox.find('small a[href]').first();
    const allLinks = textBox.find('a[href]');
    const titleAnchor = allLinks.length > 1 ? allLinks.eq(1) : allLinks.first();
    const href = titleAnchor.attr('href')?.trim() ?? item.find('a[href]').first().attr('href')?.trim() ?? '';
    if (!href) {
      return;
    }
    const title = collapseWhitespace(titleAnchor.text()) || '(untitled)';
    const id = collapseWhitespace(idAnchor.text()) || null;
    const rawThumb = item.find('img[src]').first().attr('src')?.trim() ?? '';
    const thumbnailUrl = rawThumb ? new URL(rawThumb, `${NYSED_DIGITAL_BASE}/`).toString() : null;
    results.push({
      id,
      title,
      url: new URL(href, `${NYSED_DIGITAL_BASE}/`).toString(),
      thumbnail_url: thumbnailUrl,
    });
  });
  return results;
}

async function runNyNewspapers(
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
            'kinloom ny-archives newspapers [QUERY...] [--from YYYY] [--to YYYY] [--county NAME] [--limit N] [--json]',
          summary: 'Search NYS Historic Newspapers via ChronAm-compatible JSON/HTML search.',
          options: NEWSPAPERS_OPTIONS,
        })
      ),
    };
  }
  const query = resolveQuery(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  const from = getStringOption(parsed, 'from');
  const to = getStringOption(parsed, 'to');
  const county = getStringOption(parsed, 'county');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const page = getNumberOption(parsed, 'page') ?? 1;
  const asJson = getBooleanOption(parsed, 'asJson');

  const apiUrl = buildNysNewspapersUrl({ query, from, to, county, rows: limit, page, formatJson: true });
  const webUrl = buildNysNewspapersUrl({ query, from, to, county });

  const resp = await httpRequest(apiUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/json, text/html' },
    urlPolicy: NYS_NEWSPAPERS_POLICY,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });
  const bodyText = resp.bytes.toString('utf8');
  if (detectBotChallengeHtml(bodyText)) {
    throw new RecordRuntimeError(
      `NYS Historic Newspapers (${NYS_NEWSPAPERS_BASE}) presented an anti-bot verification challenge. Open this URL in a browser instead: ${webUrl}`
    );
  }
  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`NYS Historic Newspapers returned HTTP ${resp.status} for ${apiUrl}`);
  }

  let total: number | null;
  let results: readonly NyNewspaperHit[];
  if (bodyText.trimStart().startsWith('{')) {
    const parsedJson = parseNysNewspapersJson(JSON.parse(bodyText) as unknown, limit);
    total = parsedJson.total;
    results = parsedJson.results;
  } else {
    const parsedHtml = parseNysNewspapersHtml(bodyText, limit);
    total = parsedHtml.total;
    results = parsedHtml.results;
  }

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, { query, web_url: webUrl, total, page, results }),
    };
  }

  const lines: string[] = [
    `NYS Historic Newspapers: ${total !== null ? `${total} results` : `${results.length} shown`} for "${query}"`,
  ];
  for (const hit of results) {
    const meta = [hit.date, hit.county, hit.page !== null ? `p.${hit.page}` : null]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- ${hit.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runNyDigitalSearch(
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
          usage: 'kinloom ny-archives search [QUERY...] [--query Q] [--limit N] [--json]',
          summary: 'Search open New York State Archives Digital Collections.',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }
  const query = resolveQuery(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const searchUrl = `${NYSED_DIGITAL_BASE}/index.php/Search/objects?${new URLSearchParams({ search: query }).toString()}`;
  const resp = await httpRequest(searchUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html' },
    urlPolicy: NYSED_POLICY,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });
  const html = resp.bytes.toString('utf8');
  if (detectBotChallengeHtml(html)) {
    throw new RecordRuntimeError(
      `NY State Archives Digital Collections (${NYSED_DIGITAL_BASE}) presented an anti-bot verification challenge. Open this URL in a browser instead: ${searchUrl}`
    );
  }
  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(
      `NY State Archives Digital Collections returned HTTP ${resp.status} for ${searchUrl}`
    );
  }
  const results = parseNysedDigitalHtml(html, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, { query, search_url: searchUrl, count: results.length, results }),
    };
  }

  const lines: string[] = [`NY State Archives Digital Collections: ${results.length} item(s) for "${query}"`];
  for (const hit of results) {
    lines.push(`- ${hit.id ? `[${hit.id}] ` : ''}${hit.title}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

function runNyUrls(argv: readonly string[], ctx: RecordCommandContext): RecordCommandOutcome {
  const parsed = parseCommandArgs(argv, URLS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom ny-archives urls [QUERY...] [--from YYYY] [--to YYYY] [--county NAME] [--json]',
          summary: 'Build offline search URLs for New York newspapers and archives.',
          options: URLS_OPTIONS,
        })
      ),
    };
  }
  const query = resolveQuery(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  const from = getStringOption(parsed, 'from');
  const to = getStringOption(parsed, 'to');
  const county = getStringOption(parsed, 'county');
  const asJson = getBooleanOption(parsed, 'asJson');

  const urls = {
    nys_historic_newspapers: buildNysNewspapersUrl({ query, from, to, county }),
    ny_state_archives_digital: `${NYSED_DIGITAL_BASE}/index.php/Search/objects?${new URLSearchParams({ search: query }).toString()}`,
    chronicling_america_ny: `https://www.loc.gov/collections/chronicling-america/?${new URLSearchParams({
      fa: 'location_state:new york',
      q: query,
    }).toString()}`,
  };

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, { query, urls }) };
  }
  const lines = [
    `NYS Historic Newspapers: ${urls.nys_historic_newspapers}`,
    `NY State Archives Digital Collections: ${urls.ny_state_archives_digital}`,
    `Chronicling America (NY): ${urls.chronicling_america_ny}`,
  ];
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runNyArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderNyArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runNyDigitalSearch(rest, ctx);
      case 'newspapers':
        return await runNyNewspapers(rest, ctx);
      case 'urls':
        return runNyUrls(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom ny-archives --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
