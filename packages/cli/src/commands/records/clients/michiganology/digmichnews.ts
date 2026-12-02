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
import { DEFAULT_USER_AGENT, httpRequest, type UrlSecurityPolicy } from '../../runtime/http.js';
import { collapseWhitespace, loadHtml } from '../../runtime/parse.js';
import { detectBotChallengeHtml } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  RecordRuntimeError,
} from '../../runtime/types.js';

export const DIGMICHNEWS_BASE = 'https://digmichnews.cmich.edu';

const DIGMICHNEWS_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['digmichnews.cmich.edu'],
  blockPrivateIps: true,
};

export interface DigMichNewsHit {
  readonly title: string;
  readonly publication: string | null;
  readonly date: string | null;
  readonly snippet: string | null;
  readonly url: string;
}

const DIGMICHNEWS_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'QUERY',
    help: 'Search query string.',
  },
  { key: 'from', kind: 'string', flags: ['--from'], metavar: 'YYYY', help: 'Start year filter (4 digits).' },
  { key: 'to', kind: 'string', flags: ['--to'], metavar: 'YYYY', help: 'End year filter (4 digits).' },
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
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

export const DIGMICHNEWS_SPEC: CommandParseSpec = {
  options: DIGMICHNEWS_OPTIONS,
  allowPositionals: true,
};

export function renderDigMichNewsHelp(): string {
  return formatCommandUsage({
    usage:
      'kinloom michiganology digmichnews [QUERY...] [--query Q] [--from YYYY] [--to YYYY] [--limit N] [--json]',
    summary: 'Search Digital Michigan Newspapers (digmichnews.cmich.edu) historical newspapers.',
    options: DIGMICHNEWS_OPTIONS,
  });
}

function validateYearFlag(value: string | undefined, flag: string): string | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid ${flag} value '${value}' (expected 4-digit YYYY).`);
  }
  return trimmed;
}

export function buildDigMichNewsUrl(options: {
  readonly query: string;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly limit: number;
}): string {
  const query = options.query.trim();
  if (!query) {
    throw new CliValidationError(
      'Missing Digital Michigan Newspapers query. Example: kinloom michiganology digmichnews --query "Lansing"'
    );
  }
  const fromYear = validateYearFlag(options.from, '--from');
  const toYear = validateYearFlag(options.to, '--to');
  const params = new URLSearchParams({
    a: 'q',
    hs: '1',
    r: '1',
    results: '1',
    txq: query,
    o: String(options.limit),
    e: `-------en-${options.limit}--1--txt-txIN----------`,
  });
  if (fromYear) {
    params.set('dafdq', `01/01/${fromYear}`);
  }
  if (toYear) {
    params.set('datdq', `12/31/${toYear}`);
  }
  return `${DIGMICHNEWS_BASE}/?${params.toString()}`;
}

export function parseDigMichNewsHtml(
  html: string,
  limit: number
): {
  readonly total: number | null;
  readonly results: readonly DigMichNewsHit[];
} {
  const totalMatch = /(?:of\s+about|of)\s+([\d,]+)\s+results?/i.exec(html);
  const total = totalMatch?.[1] ? Number.parseInt(totalMatch[1].replace(/,/g, ''), 10) : null;
  const $ = loadHtml(html);
  const results: DigMichNewsHit[] = [];

  $('li.result, div.search-result, tr.search-result, div.veridian-result').each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const container = $(el);
    const anchor = container.find('a[href]').first();
    const rawHref = anchor.attr('href')?.trim() ?? '';
    if (!rawHref) {
      return;
    }
    const url = new URL(rawHref, `${DIGMICHNEWS_BASE}/`).toString();
    const title = collapseWhitespace(anchor.text()) || '(untitled)';
    const publication =
      collapseWhitespace(container.find('.publication, .newspaper-title').first().text()) || null;
    const date = collapseWhitespace(container.find('.date, time').first().text()) || null;
    const snippet = collapseWhitespace(container.find('.snippet, .excerpt, p').first().text()) || null;
    results.push({ title, publication, date, snippet, url });
  });

  return { total, results };
}

export async function runDigMichNews(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, DIGMICHNEWS_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderDigMichNewsHelp()) };
  }
  const parts = parsed.positionals.map((p) => p.trim()).filter(Boolean);
  const queryOpt = getStringOption(parsed, 'queryOpt')?.trim();
  if (queryOpt) {
    parts.unshift(queryOpt);
  }
  const query = parts.join(' ').trim();
  const from = getStringOption(parsed, 'from');
  const to = getStringOption(parsed, 'to');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const searchUrl = buildDigMichNewsUrl({ query, from, to, limit });
  const resp = await httpRequest(searchUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html' },
    urlPolicy: DIGMICHNEWS_URL_POLICY,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });
  const html = resp.bytes.toString('utf8');

  if (detectBotChallengeHtml(html)) {
    throw new RecordRuntimeError(
      `Digital Michigan Newspapers (${DIGMICHNEWS_BASE}) presented an anti-bot verification challenge. Open this URL in a browser instead: ${searchUrl}`
    );
  }
  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Digital Michigan Newspapers returned HTTP ${resp.status} for ${searchUrl}`);
  }

  const { total, results } = parseDigMichNewsHtml(html, limit);
  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, { query, search_url: searchUrl, total, results }),
    };
  }

  const lines: string[] = [
    `Digital Michigan Newspapers: ${total !== null ? `${total} results` : `${results.length} shown`} for "${query}"`,
  ];
  for (const hit of results) {
    const meta = [hit.publication, hit.date].filter(Boolean).join(' | ');
    lines.push(`- ${hit.title}${meta ? ` | ${meta}` : ''}`);
    if (hit.snippet) {
      lines.push(`  ${hit.snippet}`);
    }
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}
