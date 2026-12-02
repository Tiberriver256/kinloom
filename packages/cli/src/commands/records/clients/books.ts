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
import { httpRequest } from '../runtime/http.js';
import { gunzipBytes } from '../runtime/parse.js';
import { handleRecordCommandError, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';
import {
  ADVANCED_SEARCH,
  BASE,
  IA_URL_POLICY,
  itemUrl,
  parseLeafInt,
  quotePathSegment,
  USER_AGENT,
  validateIdentifier,
} from './archiveOrg/types.js';

export interface BookSearchHit {
  readonly identifier: string;
  readonly title: string;
  readonly creator: string | null;
  readonly year: number | null;
  readonly date: string | null;
  readonly details_url: string;
}

export interface BookInsideMatch {
  readonly leaf: number | null;
  readonly page: number | null;
  readonly snippet: string;
  readonly details_url: string | null;
  readonly image_url: string | null;
}

export interface BookPageResult {
  readonly identifier: string;
  readonly leaf: number;
  readonly source: 'hocr' | 'djvu';
  readonly text: string;
  readonly image_url: string;
  readonly details_url: string;
}

interface IaMetadataResolved {
  readonly host: string;
  readonly dir: string;
  readonly title: string | null;
  readonly files: readonly string[];
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  inside: 'search-inside',
  ocr: 'page',
};

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'creator',
    kind: 'string',
    flags: ['--creator'],
    metavar: 'NAME',
    help: 'Filter by author or creator.',
  },
  {
    key: 'year',
    kind: 'string',
    flags: ['--year'],
    metavar: 'YYYY',
    help: 'Filter by publication year (YYYY or YYYY-YYYY).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 10,
    metavar: 'N',
    help: 'Maximum number of books to return (1..100, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_SPEC: CommandParseSpec = {
  options: SEARCH_OPTIONS,
  allowPositionals: true,
};

const SEARCH_INSIDE_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 20,
    metavar: 'N',
    help: 'Maximum matching snippets to return (1..100, default: 20).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_INSIDE_SPEC: CommandParseSpec = {
  options: SEARCH_INSIDE_OPTIONS,
  allowPositionals: true,
  minPositionals: 2,
  positionalLabel: '<ia-identifier> <query>',
};

const PAGE_OPTIONS: readonly OptionSpec[] = [
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const PAGE_SPEC: CommandParseSpec = {
  options: PAGE_OPTIONS,
  allowPositionals: true,
  minPositionals: 2,
  maxPositionals: 2,
  positionalLabel: '<ia-identifier> <leaf-number>',
};

export function renderBooksRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom books <command> [options]',
    summary:
      'Search Internet Archive digitized books, run search-inside OCR queries, and fetch leaf OCR text.',
    subcommands: [
      { name: 'search', summary: 'Search Internet Archive digitized books (mediatype:texts).' },
      {
        name: 'search-inside',
        summary: 'Search inside one digitized book via fulltext/inside.php (alias: inside).',
      },
      { name: 'page', summary: 'Fetch clean OCR text and page image URL for one book leaf (alias: ocr).' },
    ],
  });
}

export function buildBooksSearchQuery(
  rawQuery: string,
  options: { readonly creator?: string | undefined; readonly year?: string | undefined }
): string {
  const query = rawQuery.trim();
  if (!query) {
    throw new CliValidationError('Missing search query. Example: kinloom books search "Abraham Lincoln"');
  }
  const clauses: string[] = ['mediatype:texts', `(${query})`];
  const creator = options.creator?.trim();
  if (creator) {
    clauses.push(`creator:("${creator.replace(/"/g, '\\"')}")`);
  }
  const year = options.year?.trim();
  if (year) {
    const single = /^(\d{4})$/.exec(year);
    const range = /^(\d{4})\s*-\s*(\d{4})$/.exec(year);
    if (single) {
      clauses.push(`year:${single[1]}`);
    } else if (range) {
      clauses.push(`year:[${range[1]} TO ${range[2]}]`);
    } else {
      throw new CliValidationError(`Invalid --year value '${year}' (expected YYYY or YYYY-YYYY).`);
    }
  }
  return clauses.join(' AND ');
}

export function bookPageImageUrl(identifier: string, leaf: number): string {
  return `${BASE}/download/${quotePathSegment(identifier)}/page/n${leaf}.jpg`;
}

export function bookPageDetailsUrl(identifier: string, leaf: number): string {
  return `${BASE}/details/${quotePathSegment(identifier)}/page/n${leaf}`;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (Array.isArray(value)) {
    const joined = value
      .map((item) => String(item ?? '').trim())
      .filter(Boolean)
      .join('; ');
    return joined || null;
  }
  return null;
}

function asYearNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const match = /\b(\d{4})\b/.exec(value);
    if (match) {
      return Number.parseInt(match[1] ?? '', 10);
    }
  }
  return null;
}

export function parseBooksSearchPayload(payload: unknown): {
  readonly total: number;
  readonly results: readonly BookSearchHit[];
} {
  if (!isPlainRecord(payload) || !isPlainRecord(payload['response'])) {
    throw new RecordRuntimeError('Unexpected Internet Archive search response payload.');
  }
  const resp = payload['response'];
  const total = typeof resp['numFound'] === 'number' ? resp['numFound'] : 0;
  const docs = Array.isArray(resp['docs']) ? resp['docs'] : [];
  const results: BookSearchHit[] = [];
  for (const rawDoc of docs) {
    if (!isPlainRecord(rawDoc) || typeof rawDoc['identifier'] !== 'string' || !rawDoc['identifier'].trim()) {
      continue;
    }
    const identifier = rawDoc['identifier'].trim();
    const title = asTrimmedString(rawDoc['title']) ?? '(untitled)';
    const creator = asTrimmedString(rawDoc['creator']);
    const date = asTrimmedString(rawDoc['date']);
    const year = asYearNumber(rawDoc['year']) ?? asYearNumber(date);
    results.push({
      identifier,
      title,
      creator,
      year,
      date,
      details_url: itemUrl(identifier),
    });
  }
  return { total, results };
}

export function resolveBookMetadata(identifier: string, payload: unknown): IaMetadataResolved {
  if (!isPlainRecord(payload) || (!isPlainRecord(payload['metadata']) && !Array.isArray(payload['files']))) {
    throw new RecordRuntimeError(`No Internet Archive item metadata found for '${identifier}'.`);
  }
  const d1 = typeof payload['d1'] === 'string' ? payload['d1'].trim() : '';
  const d2 = typeof payload['d2'] === 'string' ? payload['d2'].trim() : '';
  const host = d1 || d2;
  const dir = typeof payload['dir'] === 'string' ? payload['dir'].trim() : '';
  const metadata = isPlainRecord(payload['metadata']) ? payload['metadata'] : {};
  const title = asTrimmedString(metadata['title']);
  const files: string[] = [];
  if (Array.isArray(payload['files'])) {
    for (const entry of payload['files']) {
      if (isPlainRecord(entry) && typeof entry['name'] === 'string' && entry['name'].trim()) {
        files.push(entry['name'].trim());
      }
    }
  }
  return { host, dir, title, files };
}

export function parseSearchInsidePayload(
  identifier: string,
  payload: unknown,
  limit: number
): {
  readonly indexed: boolean;
  readonly totalMatches: number;
  readonly matches: readonly BookInsideMatch[];
} {
  if (!isPlainRecord(payload)) {
    throw new RecordRuntimeError(`Unexpected search-inside response for '${identifier}'.`);
  }
  const indexed = payload['indexed'] !== false;
  const rawMatches = Array.isArray(payload['matches']) ? payload['matches'] : [];
  const matches: BookInsideMatch[] = [];
  for (const raw of rawMatches.slice(0, limit)) {
    if (!isPlainRecord(raw)) {
      continue;
    }
    const rawText = typeof raw['text'] === 'string' ? raw['text'] : '';
    const snippet = rawText
      .replace(/<\/?IA_FTS_MATCH>/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const parList = Array.isArray(raw['par']) ? raw['par'] : [];
    const firstPar = parList.find((item) => isPlainRecord(item));
    const pageVal = firstPar && typeof firstPar['page'] === 'number' ? firstPar['page'] : null;
    const leaf = pageVal !== null && pageVal >= 0 ? pageVal : null;
    matches.push({
      leaf,
      page: pageVal,
      snippet,
      details_url: leaf !== null ? bookPageDetailsUrl(identifier, leaf) : null,
      image_url: leaf !== null ? bookPageImageUrl(identifier, leaf) : null,
    });
  }
  return { indexed, totalMatches: rawMatches.length, matches };
}

export function extractLeafTextFromHocr(
  pageIndexPayload: unknown,
  searchTextBuf: Buffer,
  leaf: number,
  identifier: string
): string {
  if (!Array.isArray(pageIndexPayload)) {
    throw new RecordRuntimeError(`Invalid hOCR page index for '${identifier}'.`);
  }
  const entry = pageIndexPayload[leaf];
  if (!Array.isArray(entry) || typeof entry[0] !== 'number' || typeof entry[1] !== 'number') {
    throw new RecordRuntimeError(
      `Leaf ${leaf} is out of range for '${identifier}' (available leaves: 0..${Math.max(0, pageIndexPayload.length - 1)}).`
    );
  }
  const [start, end] = entry;
  return searchTextBuf.subarray(start, end).toString('utf8').replace(/\r\n/g, '\n').trim();
}

export function extractLeafTextFromDjvu(djvuText: string, leaf: number, identifier: string): string {
  const segments = djvuText.split('\x0c');
  if (leaf >= segments.length) {
    throw new RecordRuntimeError(
      `Leaf ${leaf} is out of range for '${identifier}' (djvu text has ${segments.length} page segments).`
    );
  }
  return (segments[leaf] ?? '').replace(/\r\n/g, '\n').trim();
}

async function fetchJsonIa(url: string, ctx: RecordCommandContext): Promise<unknown> {
  const response = await httpRequest(url, {
    userAgent: USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: IA_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });
  try {
    return JSON.parse(response.bytes.toString('utf8')) as unknown;
  } catch {
    throw new RecordRuntimeError(`Internet Archive returned non-JSON payload for ${url}`);
  }
}

async function runBooksSearch(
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
          usage: 'kinloom books search <query> [--creator NAME] [--year YYYY] [--limit N] [--json]',
          summary: 'Search Internet Archive digitized books (mediatype:texts).',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }
  const rawQuery = parsed.positionals.join(' ').trim();
  const creator = getStringOption(parsed, 'creator');
  const year = getStringOption(parsed, 'year');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');

  const luceneQuery = buildBooksSearchQuery(rawQuery, { creator, year });
  const params = new URLSearchParams();
  params.set('q', luceneQuery);
  params.set('output', 'json');
  params.set('rows', String(limit));
  for (const field of ['identifier', 'title', 'creator', 'year', 'date']) {
    params.append('fl[]', field);
  }
  const payload = await fetchJsonIa(`${ADVANCED_SEARCH}?${params.toString()}`, ctx);
  const { total, results } = parseBooksSearchPayload(payload);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, { query: rawQuery, lucene_query: luceneQuery, total, results }),
    };
  }

  const lines: string[] = [`Found ${total} digitized books (showing ${results.length})`];
  for (const hit of results) {
    const metaParts = [hit.creator, hit.year !== null ? String(hit.year) : hit.date]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- ${hit.identifier} | ${hit.title}${metaParts ? ` | ${metaParts}` : ''}`);
    lines.push(`  ${hit.details_url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runBooksSearchInside(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, SEARCH_INSIDE_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom books search-inside <ia-identifier> <query> [--limit N] [--json]',
          summary: 'Resolve book host/dir via IA metadata and search OCR text via fulltext/inside.php.',
          options: SEARCH_INSIDE_OPTIONS,
        })
      ),
    };
  }
  const identifier = validateIdentifier(parsed.positionals[0] ?? '');
  const query = parsed.positionals.slice(1).join(' ').trim();
  if (!query) {
    throw new CliValidationError('Missing search-inside query.');
  }
  const limit = getNumberOption(parsed, 'limit') ?? 20;
  const asJson = getBooleanOption(parsed, 'asJson');

  const metaPayload = await fetchJsonIa(`${BASE}/metadata/${quotePathSegment(identifier)}`, ctx);
  const meta = resolveBookMetadata(identifier, metaPayload);
  if (!meta.host || !meta.dir) {
    throw new RecordRuntimeError(
      `Internet Archive metadata for '${identifier}' is missing d1/d2 host or dir.`
    );
  }

  const insideParams = new URLSearchParams({
    item_id: identifier,
    doc: identifier,
    path: meta.dir,
    q: query,
  });
  const insideUrl = `https://${meta.host}/fulltext/inside.php?${insideParams.toString()}`;
  const insidePayload = await fetchJsonIa(insideUrl, ctx);
  const { indexed, totalMatches, matches } = parseSearchInsidePayload(identifier, insidePayload, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        identifier,
        title: meta.title,
        query,
        host: meta.host,
        dir: meta.dir,
        indexed,
        total_matches: totalMatches,
        matches,
      }),
    };
  }

  const lines: string[] = [
    `${identifier}${meta.title ? ` (${meta.title})` : ''} | ${totalMatches} match(es) for "${query}" (showing ${matches.length})`,
  ];
  for (const match of matches) {
    const loc = match.leaf !== null ? `leaf n${match.leaf} (page ${match.page})` : 'leaf unknown';
    lines.push(`- ${loc}: ${match.snippet}`);
    if (match.image_url) {
      lines.push(`  image: ${match.image_url}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runBooksPage(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, PAGE_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom books page <ia-identifier> <leaf-number> [--json]',
          summary: 'Fetch clean OCR text and page image URL for a specific Internet Archive book leaf.',
          options: PAGE_OPTIONS,
        })
      ),
    };
  }
  const identifier = validateIdentifier(parsed.positionals[0] ?? '');
  const leaf = parseLeafInt(parsed.positionals[1] ?? '');
  if (leaf < 0) {
    throw new CliValidationError(`Leaf number must be >= 0, got ${leaf}.`);
  }
  const asJson = getBooleanOption(parsed, 'asJson');

  const metaPayload = await fetchJsonIa(`${BASE}/metadata/${quotePathSegment(identifier)}`, ctx);
  const meta = resolveBookMetadata(identifier, metaPayload);

  const pageIndexFile = meta.files.find((name) => name.endsWith('_hocr_pageindex.json.gz'));
  const searchTextFile = meta.files.find((name) => name.endsWith('_hocr_searchtext.txt.gz'));
  const djvuTxtFile = meta.files.find((name) => name.endsWith('_djvu.txt'));

  let text: string;
  let source: 'hocr' | 'djvu';

  if (pageIndexFile && searchTextFile) {
    const [idxResp, txtResp] = await Promise.all([
      httpRequest(`${BASE}/download/${quotePathSegment(identifier)}/${quotePathSegment(pageIndexFile)}`, {
        userAgent: USER_AGENT,
        urlPolicy: IA_URL_POLICY,
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs: ctx.nowMs,
      }),
      httpRequest(`${BASE}/download/${quotePathSegment(identifier)}/${quotePathSegment(searchTextFile)}`, {
        userAgent: USER_AGENT,
        urlPolicy: IA_URL_POLICY,
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs: ctx.nowMs,
      }),
    ]);
    const pageIndexJson = JSON.parse(gunzipBytes(idxResp.bytes).toString('utf8')) as unknown;
    const searchTextBuf = gunzipBytes(txtResp.bytes);
    text = extractLeafTextFromHocr(pageIndexJson, searchTextBuf, leaf, identifier);
    source = 'hocr';
  } else if (djvuTxtFile) {
    const djvuResp = await httpRequest(
      `${BASE}/download/${quotePathSegment(identifier)}/${quotePathSegment(djvuTxtFile)}`,
      {
        userAgent: USER_AGENT,
        urlPolicy: IA_URL_POLICY,
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs: ctx.nowMs,
      }
    );
    text = extractLeafTextFromDjvu(djvuResp.bytes.toString('utf8'), leaf, identifier);
    source = 'djvu';
  } else {
    throw new RecordRuntimeError(
      `No OCR text files (_hocr_pageindex.json.gz or _djvu.txt) found for '${identifier}'.`
    );
  }

  const result: BookPageResult = {
    identifier,
    leaf,
    source,
    text,
    image_url: bookPageImageUrl(identifier, leaf),
    details_url: bookPageDetailsUrl(identifier, leaf),
  };

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const lines = [
    `== ${result.identifier} | leaf n${result.leaf} (${result.source})`,
    `image: ${result.image_url}`,
    `details: ${result.details_url}`,
    '',
    result.text,
  ];
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runBooksCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderBooksRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runBooksSearch(rest, ctx);
      case 'search-inside':
        return await runBooksSearchInside(rest, ctx);
      case 'page':
        return await runBooksPage(rest, ctx);
      default:
        throw new CliValidationError(`No such command '${rawSubcmd}'. Run 'kinloom books --script-help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
