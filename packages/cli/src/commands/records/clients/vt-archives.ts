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
import { handleRecordCommandError, hasControlChar } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const VT_PRESERVICA_BASE = 'https://vermont.access.preservica.com';
export const VT_VHS_BASE = 'https://vermonthistory.org';

const VT_PRESERVICA_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['vermont.access.preservica.com'],
  blockPrivateIps: true,
};

const VT_VHS_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['vermonthistory.org', 'www.vermonthistory.org'],
  blockPrivateIps: true,
};

const SAFE_PRESERVICA_ID_RE = /^(?:IO|SO)_[A-Za-z0-9-]+$/;

export interface VtPreservicaHit {
  readonly id: string | null;
  readonly title: string;
  readonly url: string;
  readonly thumbnail_url: string | null;
}

export interface VtPreservicaItem {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly download_url: string | null;
  readonly fields: readonly (readonly [string, string])[];
}

export interface VtVhsHit {
  readonly title: string;
  readonly type: string | null;
  readonly excerpt: string | null;
  readonly url: string;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  search: 'preservica',
  vsara: 'preservica',
  history: 'vhs',
  'vermont-history': 'vhs',
};

const PRESERVICA_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'itemRef',
    kind: 'string',
    flags: ['--item', '--id'],
    metavar: 'ID_OR_URL',
    help: 'Fetch metadata for a specific Vermont Preservica IO_/SO_ item ID or URL.',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum search hits to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const VHS_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum search hits to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const PRESERVICA_SPEC: CommandParseSpec = { options: PRESERVICA_OPTIONS, allowPositionals: true };
const VHS_SPEC: CommandParseSpec = { options: VHS_OPTIONS, allowPositionals: true };

export function renderVtArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom vt-archives <command> [options]',
    summary: 'Search Vermont State Archives Preservica portal and Vermont Historical Society.',
    subcommands: [
      {
        name: 'preservica',
        summary:
          'Search Vermont State Archives Preservica records or inspect an IO_/SO_ item (aliases: search, vsara).',
      },
      {
        name: 'vhs',
        summary:
          'Search Vermont Historical Society collections and research pages (aliases: history, vermont-history).',
      },
    ],
  });
}

function resolveQuery(positionals: readonly string[], queryOpt: string | undefined, example: string): string {
  const parts = positionals.map((p) => p.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  const query = parts.join(' ').trim();
  if (!query) {
    throw new CliValidationError(`Missing search query. Example: ${example}`);
  }
  return query;
}

function resolveSafeUrlAgainst(href: string | undefined, base: string): string | null {
  const trimmed = href?.trim() ?? '';
  if (!trimmed || trimmed.startsWith('#') || trimmed.toLowerCase().startsWith('javascript:')) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, `${base}/`);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

export function buildVtPreservicaSearchUrl(query: string): string {
  const trimmed = query.trim();
  if (!trimmed) {
    throw new CliValidationError(
      'Missing search query. Example: kinloom vt-archives preservica "Burlington"'
    );
  }
  return `${VT_PRESERVICA_BASE}/?${new URLSearchParams({ s: trimmed }).toString()}`;
}

export function resolveVtPreservicaItemRef(urlOrId: string): readonly [string, string] {
  const raw = urlOrId.trim();
  if (!raw || hasControlChar(raw)) {
    throw new CliValidationError(
      'Pass a Vermont Preservica item URL or an IO_/SO_ identifier (e.g. IO_1234abcd).'
    );
  }
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new CliValidationError(`Invalid Vermont Preservica URL: '${urlOrId}'`);
    }
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:' ||
      host !== 'vermont.access.preservica.com' ||
      (parsed.port !== '' && parsed.port !== '443') ||
      parsed.username ||
      parsed.password
    ) {
      throw new CliValidationError(`Refusing disallowed Vermont Preservica URL: '${urlOrId}'`);
    }
    const idMatch = /((?:IO|SO)_[A-Za-z0-9-]+)/.exec(parsed.pathname);
    if (idMatch?.[1]) {
      return [idMatch[1], parsed.toString()];
    }
    const tail = parsed.pathname.replace(/\/+$/, '').split('/').at(-1) ?? '';
    if (!tail) {
      throw new CliValidationError(
        'Pass a Vermont Preservica item URL or an IO_/SO_ identifier (e.g. IO_1234abcd).'
      );
    }
    return [tail, parsed.toString()];
  }
  if (SAFE_PRESERVICA_ID_RE.test(raw)) {
    return [raw, `${VT_PRESERVICA_BASE}/${raw}/`];
  }
  throw new CliValidationError(
    'Pass a Vermont Preservica item URL or an IO_/SO_ identifier (e.g. IO_1234abcd).'
  );
}

export function parseVtPreservicaSearchHtml(
  html: string,
  limit: number
): {
  readonly total: number | null;
  readonly results: readonly VtPreservicaHit[];
} {
  const totalMatch = /([\d,]+)\s+total results/i.exec(html);
  const total = totalMatch?.[1] ? Number.parseInt(totalMatch[1].replace(/,/g, ''), 10) : null;

  const $ = loadHtml(html);
  const results: VtPreservicaHit[] = [];
  const seenUrls = new Set<string>();

  $('div.result-item').each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const item = $(el);
    const anchor = item.find('a[href]').first();
    let rawHref = anchor.attr('href')?.trim() ?? '';
    if (!rawHref) {
      const onclick = item.attr('onclick') ?? '';
      const onclickMatch = /window\.location\s*=\s*['"]([^'"]+)['"]/.exec(onclick);
      rawHref = onclickMatch?.[1]?.trim() ?? '';
    }
    const url = resolveSafeUrlAgainst(rawHref, VT_PRESERVICA_BASE);
    if (!url || seenUrls.has(url)) {
      return;
    }
    seenUrls.add(url);

    const title =
      collapseWhitespace(anchor.text()) || collapseWhitespace(item.attr('title') ?? '') || '(no title)';
    const idMatch = /((?:IO|SO)_[A-Za-z0-9-]+)/.exec(url);
    const rawThumb = item.find('img[src]').first().attr('src');
    const thumbnailUrl = resolveSafeUrlAgainst(rawThumb, VT_PRESERVICA_BASE);

    results.push({
      id: idMatch?.[1] ?? null,
      title,
      url,
      thumbnail_url: thumbnailUrl,
    });
  });

  return { total, results };
}

export function parseVtPreservicaItemHtml(html: string, itemId: string, itemUrl: string): VtPreservicaItem {
  const $ = loadHtml(html);
  const title = collapseWhitespace($('h1').first().text());
  const fields: [string, string][] = [];
  let curKey = '';
  $('span.metadata-title, span.metadata-content').each((_idx, el) => {
    const span = $(el);
    if (span.hasClass('metadata-title')) {
      curKey = collapseWhitespace(span.text()).replace(/^:+|:+$/g, '');
    } else if (span.hasClass('metadata-content') && curKey) {
      const value = collapseWhitespace(span.text());
      if (value) {
        fields.push([curKey, value]);
      }
      curKey = '';
    }
  });

  let downloadUrl: string | null = null;
  $('a[href]').each((_idx, el) => {
    if (downloadUrl) {
      return;
    }
    const href = $(el).attr('href') ?? '';
    if (href.includes('/download/file/')) {
      downloadUrl = resolveSafeUrlAgainst(href, VT_PRESERVICA_BASE);
    }
  });
  if (!downloadUrl && itemId.startsWith('IO_')) {
    downloadUrl = `${VT_PRESERVICA_BASE}/download/file/${itemId}`;
  }

  return {
    id: itemId,
    title: title || itemId,
    url: itemUrl,
    download_url: downloadUrl,
    fields,
  };
}

export function buildVtVhsSearchUrl(query: string): string {
  const trimmed = query.trim();
  if (!trimmed) {
    throw new CliValidationError('Missing search query. Example: kinloom vt-archives vhs "Burlington"');
  }
  const params = new URLSearchParams({ search: trimmed, id: '7' });
  return `${VT_VHS_BASE}/search-results?${params.toString()}`;
}

export function parseVtVhsSearchHtml(
  html: string,
  limit: number
): {
  readonly total: number | null;
  readonly results: readonly VtVhsHit[];
} {
  const totalMatch = /([\d,]+)\s+results?\s+found/i.exec(html);
  const total = totalMatch?.[1] ? Number.parseInt(totalMatch[1].replace(/,/g, ''), 10) : null;

  const $ = loadHtml(html);
  const results: VtVhsHit[] = [];
  const seenUrls = new Set<string>();

  $('div.simplesearch-result').each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const card = $(el);
    const titleAnchor =
      card.find('.title a[href]').first().length > 0
        ? card.find('.title a[href]').first()
        : card.find('a[href]').first();
    const url = resolveSafeUrlAgainst(titleAnchor.attr('href'), VT_VHS_BASE);
    const title =
      collapseWhitespace(titleAnchor.text()) || collapseWhitespace(titleAnchor.attr('title') ?? '');
    if (!url || !title || seenUrls.has(url)) {
      return;
    }
    seenUrls.add(url);

    const type = collapseWhitespace(card.find('.type').first().text()) || null;
    const excerpt = collapseWhitespace(card.find('.extract').first().text()) || null;

    results.push({
      title,
      type,
      excerpt,
      url,
    });
  });

  return { total, results };
}

async function runVtPreservica(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, PRESERVICA_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom vt-archives preservica [QUERY...] [--query Q] [--item ID_OR_URL] [--limit N] [--json]',
          summary: 'Search Vermont State Archives Preservica portal or fetch metadata for an IO_/SO_ item.',
          options: PRESERVICA_OPTIONS,
        })
      ),
    };
  }

  const itemRef = getStringOption(parsed, 'itemRef');
  const asJson = getBooleanOption(parsed, 'asJson');

  if (itemRef !== undefined) {
    const [itemId, itemUrl] = resolveVtPreservicaItemRef(itemRef);
    const resp = await httpRequest(itemUrl, {
      userAgent: DEFAULT_USER_AGENT,
      headers: { Accept: 'text/html,application/xhtml+xml' },
      urlPolicy: VT_PRESERVICA_POLICY,
      maxAttempts: 3,
      rejectAntiBotChallenge: true,
      throwOnHttpError: false,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
    });
    if (resp.status < 200 || resp.status >= 300) {
      throw new RecordRuntimeError(`Vermont Preservica item returned HTTP ${resp.status} for ${itemUrl}`);
    }
    const item = parseVtPreservicaItemHtml(resp.bytes.toString('utf8'), itemId, itemUrl);
    if (asJson) {
      return {
        exitCode: 0,
        bytesOut: emitJsonStdout(ctx.io, { item }),
      };
    }
    const lines: string[] = [`Item ${item.id}: ${item.title}`, `  URL: ${item.url}`];
    if (item.download_url) {
      lines.push(`  Download: ${item.download_url}`);
    }
    for (const [key, val] of item.fields) {
      lines.push(`  ${key}: ${val}`);
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
  }

  const query = resolveQuery(
    parsed.positionals,
    getStringOption(parsed, 'queryOpt'),
    'kinloom vt-archives preservica "Burlington"'
  );
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const searchUrl = buildVtPreservicaSearchUrl(query);

  const resp = await httpRequest(searchUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    urlPolicy: VT_PRESERVICA_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });
  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Vermont Preservica returned HTTP ${resp.status} for ${searchUrl}`);
  }

  const { total, results } = parseVtPreservicaSearchHtml(resp.bytes.toString('utf8'), limit);
  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        search_url: searchUrl,
        total,
        count: results.length,
        results,
      }),
    };
  }

  const totalLabel = total !== null ? `${total} total (${results.length} shown)` : `${results.length} shown`;
  const lines: string[] = [`Vermont State Archives Preservica: ${totalLabel} for "${query}"`];
  for (const hit of results) {
    lines.push(`- ${hit.id ? `[${hit.id}] ` : ''}${hit.title}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runVtVhs(argv: readonly string[], ctx: RecordCommandContext): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, VHS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom vt-archives vhs [QUERY...] [--query Q] [--limit N] [--json]',
          summary: 'Search Vermont Historical Society website and research listings.',
          options: VHS_OPTIONS,
        })
      ),
    };
  }

  const query = resolveQuery(
    parsed.positionals,
    getStringOption(parsed, 'queryOpt'),
    'kinloom vt-archives vhs "Burlington"'
  );
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');
  const searchUrl = buildVtVhsSearchUrl(query);

  const resp = await httpRequest(searchUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    urlPolicy: VT_VHS_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });
  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Vermont Historical Society returned HTTP ${resp.status} for ${searchUrl}`);
  }

  const { total, results } = parseVtVhsSearchHtml(resp.bytes.toString('utf8'), limit);
  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        search_url: searchUrl,
        total,
        count: results.length,
        results,
      }),
    };
  }

  const totalLabel = total !== null ? `${total} total (${results.length} shown)` : `${results.length} shown`;
  const lines: string[] = [`Vermont Historical Society: ${totalLabel} for "${query}"`];
  for (const hit of results) {
    lines.push(`- ${hit.type ? `[${hit.type}] ` : ''}${hit.title}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runVtArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderVtArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'preservica':
        return await runVtPreservica(rest, ctx);
      case 'vhs':
        return await runVtVhs(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom vt-archives --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
