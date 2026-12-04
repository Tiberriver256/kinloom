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

export const HI_EVOLS_BASE = 'https://evols.library.manoa.hawaii.edu';
export const HI_DIGITAL_ARCHIVES_BASE = 'https://digitalarchives.hawaii.gov';

const HI_EVOLS_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['evols.library.manoa.hawaii.edu'],
  blockPrivateIps: true,
};

const HI_DIGITAL_ARCHIVES_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['digitalarchives.hawaii.gov'],
  blockPrivateIps: true,
};

export interface HiEvolsItem {
  readonly id: string | null;
  readonly handle: string | null;
  readonly title: string;
  readonly date: string | null;
  readonly creators: readonly string[];
  readonly spatial: readonly string[];
  readonly subjects: readonly string[];
  readonly type: string | null;
  readonly description: string | null;
  readonly item_url: string | null;
  readonly handle_url: string | null;
  readonly api_url: string | null;
}

export interface HiDigitalArchiveItem {
  readonly ark_id: string | null;
  readonly title: string;
  readonly level: string | null;
  readonly extra_fields: readonly string[];
  readonly url: string;
  readonly thumbnail_url: string | null;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  dspace: 'evols',
  manoa: 'evols',
  dah: 'digital-archives',
  'state-archives': 'digital-archives',
  search: 'digital-archives',
};

const EVOLS_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'scope',
    kind: 'string',
    flags: ['--scope'],
    metavar: 'UUID',
    help: 'Optional DSpace community or collection UUID.',
  },
  {
    key: 'sort',
    kind: 'string',
    flags: ['--sort'],
    metavar: 'SORT',
    help: 'Optional DSpace sort specification (e.g. dc.date.issued,DESC).',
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
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum items to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const DIGITAL_ARCHIVES_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: '1-based page number (default: 1).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum cards to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const EVOLS_SPEC: CommandParseSpec = { options: EVOLS_OPTIONS, allowPositionals: true };
const DIGITAL_ARCHIVES_SPEC: CommandParseSpec = {
  options: DIGITAL_ARCHIVES_OPTIONS,
  allowPositionals: true,
};

export function renderHiArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom hi-archives <command> [options]',
    summary: 'Search UH Manoa eVols (DSpace REST HAL+JSON) and Digital Archives of Hawaii.',
    subcommands: [
      {
        name: 'evols',
        summary: 'Search UH Manoa eVols DSpace repository via open HAL+JSON API (aliases: dspace, manoa).',
      },
      {
        name: 'digital-archives',
        summary:
          'Search Digital Archives of Hawaii open HTML catalog (aliases: dah, state-archives, search).',
      },
    ],
  });
}

function resolveQuery(
  positionals: readonly string[],
  queryOpt: string | undefined,
  exampleCmd: string
): string {
  const parts = positionals.map((p) => p.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  const query = parts.join(' ').trim();
  if (!query) {
    throw new CliValidationError(`Missing search query. Example: ${exampleCmd}`);
  }
  return query;
}

export function buildHiEvolsSearchUrl(options: {
  readonly query: string;
  readonly scope?: string | undefined;
  readonly sort?: string | undefined;
  readonly page?: number | undefined;
  readonly limit?: number | undefined;
}): string {
  const query = options.query.trim();
  if (!query) {
    throw new CliValidationError('Missing search query. Example: kinloom hi-archives evols "Honolulu"');
  }
  const params = new URLSearchParams({ query });
  if (options.scope?.trim()) {
    params.set('scope', options.scope.trim());
  }
  if (options.sort?.trim()) {
    params.set('sort', options.sort.trim());
  }
  if (options.limit !== undefined) {
    params.set('size', String(options.limit));
  }
  if (options.page !== undefined) {
    params.set('page', String(Math.max(0, options.page - 1)));
  }
  return `${HI_EVOLS_BASE}/server/api/discover/search/objects?${params.toString()}`;
}

export function buildHiDigitalArchivesUrl(options: {
  readonly query: string;
  readonly page?: number | undefined;
}): string {
  const query = options.query.trim();
  if (!query) {
    throw new CliValidationError(
      'Missing search query. Example: kinloom hi-archives digital-archives "Honolulu"'
    );
  }
  const params = new URLSearchParams({ query });
  if (options.page !== undefined && options.page > 1) {
    params.set('page', String(options.page - 1));
  }
  return `${HI_DIGITAL_ARCHIVES_BASE}/searchResults?${params.toString()}`;
}

function extractDspaceMetaValues(metadata: Record<string, unknown>, keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const key of keys) {
    const entries = metadata[key];
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries) {
      if (isPlainRecord(entry) && typeof entry['value'] === 'string') {
        const cleaned = collapseWhitespace(entry['value']);
        if (cleaned) {
          out.push(cleaned);
        }
      }
    }
  }
  return out;
}

export function parseHiEvolsJson(
  payload: unknown,
  limit: number
): {
  readonly total: number;
  readonly page: number;
  readonly total_pages: number;
  readonly results: readonly HiEvolsItem[];
} {
  if (!isPlainRecord(payload)) {
    throw new RecordRuntimeError('Unexpected UH Manoa eVols HAL+JSON payload.');
  }
  const rootEmbedded = isPlainRecord(payload['_embedded']) ? payload['_embedded'] : null;
  const searchResult =
    rootEmbedded && isPlainRecord(rootEmbedded['searchResult']) ? rootEmbedded['searchResult'] : null;
  if (!searchResult) {
    throw new RecordRuntimeError('UH Manoa eVols response is missing _embedded.searchResult.');
  }

  const pageMeta = isPlainRecord(searchResult['page']) ? searchResult['page'] : {};
  const pageZeroBased = typeof pageMeta['number'] === 'number' ? pageMeta['number'] : 0;
  const totalPages = typeof pageMeta['totalPages'] === 'number' ? pageMeta['totalPages'] : 0;

  const srEmbedded = isPlainRecord(searchResult['_embedded']) ? searchResult['_embedded'] : {};
  const rawObjects = Array.isArray(srEmbedded['objects']) ? srEmbedded['objects'] : [];
  const total = typeof pageMeta['totalElements'] === 'number' ? pageMeta['totalElements'] : rawObjects.length;

  const results: HiEvolsItem[] = [];
  for (const raw of rawObjects.slice(0, limit)) {
    if (!isPlainRecord(raw)) {
      continue;
    }
    const objEmbedded = isPlainRecord(raw['_embedded']) ? raw['_embedded'] : {};
    const indexable = isPlainRecord(objEmbedded['indexableObject']) ? objEmbedded['indexableObject'] : null;
    if (!indexable) {
      continue;
    }
    const links = isPlainRecord(raw['_links']) ? raw['_links'] : {};
    const indexableLink = isPlainRecord(links['indexableObject']) ? links['indexableObject'] : {};
    const apiUrl =
      typeof indexableLink['href'] === 'string' && indexableLink['href'].trim()
        ? indexableLink['href'].trim()
        : null;

    const metadata = isPlainRecord(indexable['metadata']) ? indexable['metadata'] : {};
    const id =
      typeof indexable['uuid'] === 'string' && indexable['uuid'].trim()
        ? indexable['uuid'].trim()
        : typeof indexable['id'] === 'string' && indexable['id'].trim()
          ? indexable['id'].trim()
          : null;
    const handle =
      typeof indexable['handle'] === 'string' && indexable['handle'].trim()
        ? indexable['handle'].trim()
        : null;
    const rawName = typeof indexable['name'] === 'string' ? collapseWhitespace(indexable['name']) : '';
    const title = rawName || extractDspaceMetaValues(metadata, ['dc.title'])[0] || '(untitled)';
    const uriValues = extractDspaceMetaValues(metadata, ['dc.identifier.uri']);
    const handleUrl = uriValues[0] ?? (handle ? `https://hdl.handle.net/${handle}` : null);
    const itemUrl = id ? `${HI_EVOLS_BASE}/items/${id}` : handleUrl;

    results.push({
      id,
      handle,
      title,
      date: extractDspaceMetaValues(metadata, ['dc.date.issued', 'dc.date.created'])[0] ?? null,
      creators: extractDspaceMetaValues(metadata, ['dc.creator', 'dc.contributor.author']),
      spatial: extractDspaceMetaValues(metadata, ['dc.coverage.spatial']),
      subjects: extractDspaceMetaValues(metadata, ['dc.subject.lcsh', 'dc.subject']),
      type: extractDspaceMetaValues(metadata, ['dcterms.type', 'dc.type'])[0] ?? null,
      description:
        extractDspaceMetaValues(metadata, ['dc.description', 'dc.description.abstract'])[0] ?? null,
      item_url: itemUrl,
      handle_url: handleUrl,
      api_url: apiUrl,
    });
  }

  return {
    total,
    page: pageZeroBased + 1,
    total_pages: totalPages,
    results,
  };
}

function resolveDahUrl(href: string | undefined): string | null {
  const trimmed = href?.trim() ?? '';
  if (!trimmed) {
    return null;
  }
  try {
    return new URL(trimmed, `${HI_DIGITAL_ARCHIVES_BASE}/`).toString();
  } catch {
    return null;
  }
}

export function parseHiDigitalArchivesHtml(
  html: string,
  limit: number
): {
  readonly total_pages: number | null;
  readonly results: readonly HiDigitalArchiveItem[];
} {
  const $ = loadHtml(html);

  let maxZeroPage = -1;
  $('a[href*="page="]').each((_idx, el) => {
    const href = $(el).attr('href') ?? '';
    const match = /[?&]page=(\d+)/.exec(href);
    if (match?.[1]) {
      const pageNum = Number.parseInt(match[1], 10);
      if (Number.isInteger(pageNum) && pageNum > maxZeroPage) {
        maxZeroPage = pageNum;
      }
    }
  });
  const totalPages = maxZeroPage >= 0 ? maxZeroPage + 1 : null;

  const results: HiDigitalArchiveItem[] = [];
  $('.search-result-card').each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const card = $(el);
    const titleAnchor = card.find('h2.search-result-title a[href], .search-result-title a[href]').first();
    const url = resolveDahUrl(titleAnchor.attr('href'));
    if (!url) {
      return;
    }
    const title = collapseWhitespace(titleAnchor.text()) || '(untitled)';

    let level: string | null = null;
    let arkId: string | null = null;
    card.find('li').each((_liIdx, liEl) => {
      const label = collapseWhitespace($(liEl).find('.label').text()).toLowerCase();
      const value = collapseWhitespace($(liEl).find('.value').text());
      if (!value) {
        return;
      }
      if (label.startsWith('level')) {
        level = value;
      } else if (label.startsWith('id')) {
        arkId = value;
      }
    });
    if (!arkId) {
      const arkMatch = /(ark:[^\s/?#]+(?:\/[^\s/?#]+)?)/i.exec(url);
      arkId = arkMatch?.[1] ?? null;
    }

    const extraFields: string[] = [];
    card.find('.search-result-extra-field').each((_fIdx, fEl) => {
      const text = collapseWhitespace($(fEl).text()).replace(/^[•*-]\s*/, '');
      if (text) {
        extraFields.push(text);
      }
    });

    const thumbnailUrl = resolveDahUrl(card.find('.search-result-thumbnail img[src]').first().attr('src'));

    results.push({
      ark_id: arkId,
      title,
      level,
      extra_fields: extraFields,
      url,
      thumbnail_url: thumbnailUrl,
    });
  });

  return { total_pages: totalPages, results };
}

async function runHiEvols(argv: readonly string[], ctx: RecordCommandContext): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, EVOLS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom hi-archives evols [QUERY...] [--query Q] [--scope UUID] [--sort SPEC] [--page N] [--limit N] [--json]',
          summary: 'Search UH Manoa eVols via its open DSpace 7 REST HAL+JSON API.',
          options: EVOLS_OPTIONS,
        })
      ),
    };
  }

  const query = resolveQuery(
    parsed.positionals,
    getStringOption(parsed, 'queryOpt'),
    'kinloom hi-archives evols "Honolulu"'
  );
  const scope = getStringOption(parsed, 'scope');
  const sort = getStringOption(parsed, 'sort');
  const page = getNumberOption(parsed, 'page') ?? 1;
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const apiUrl = buildHiEvolsSearchUrl({ query, scope, sort, page, limit });
  const resp = await httpRequest(apiUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/hal+json, application/json' },
    urlPolicy: HI_EVOLS_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`UH Manoa eVols returned HTTP ${resp.status} for ${apiUrl}`);
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(resp.bytes.toString('utf8'));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`UH Manoa eVols returned invalid JSON: ${msg}`);
  }

  const parsedEvols = parseHiEvolsJson(rawJson, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        api_url: apiUrl,
        total: parsedEvols.total,
        page: parsedEvols.page,
        total_pages: parsedEvols.total_pages,
        count: parsedEvols.results.length,
        results: parsedEvols.results,
      }),
    };
  }

  const lines: string[] = [
    `UH Manoa eVols: ${parsedEvols.total} total (page ${parsedEvols.page}/${Math.max(1, parsedEvols.total_pages)}, ${parsedEvols.results.length} shown) for "${query}"`,
  ];
  for (const item of parsedEvols.results) {
    const meta = [item.date, item.type, item.spatial[0]].filter(Boolean).join(' | ');
    lines.push(`- ${item.title}${meta ? ` | ${meta}` : ''}`);
    if (item.item_url) {
      lines.push(`  ${item.item_url}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runHiDigitalArchives(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, DIGITAL_ARCHIVES_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom hi-archives digital-archives [QUERY...] [--query Q] [--page N] [--limit N] [--json]',
          summary: 'Search Digital Archives of Hawaii open HTML search catalog.',
          options: DIGITAL_ARCHIVES_OPTIONS,
        })
      ),
    };
  }

  const query = resolveQuery(
    parsed.positionals,
    getStringOption(parsed, 'queryOpt'),
    'kinloom hi-archives digital-archives "Honolulu"'
  );
  const page = getNumberOption(parsed, 'page') ?? 1;
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const searchUrl = buildHiDigitalArchivesUrl({ query, page });
  const resp = await httpRequest(searchUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    urlPolicy: HI_DIGITAL_ARCHIVES_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Digital Archives of Hawaii returned HTTP ${resp.status} for ${searchUrl}`);
  }

  const parsedDah = parseHiDigitalArchivesHtml(resp.bytes.toString('utf8'), limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        search_url: searchUrl,
        page,
        total_pages: parsedDah.total_pages,
        count: parsedDah.results.length,
        results: parsedDah.results,
      }),
    };
  }

  const pageNote = parsedDah.total_pages !== null ? ` (page ${page}/${parsedDah.total_pages})` : '';
  const lines: string[] = [
    `Digital Archives of Hawaii: ${parsedDah.results.length} item(s)${pageNote} for "${query}"`,
  ];
  for (const item of parsedDah.results) {
    const meta = [item.level, item.ark_id].filter(Boolean).join(' | ');
    lines.push(`- ${item.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${item.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runHiArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderHiArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'evols':
        return await runHiEvols(rest, ctx);
      case 'digital-archives':
        return await runHiDigitalArchives(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom hi-archives --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
