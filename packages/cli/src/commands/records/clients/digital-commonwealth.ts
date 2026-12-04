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
  DEFAULT_USER_AGENT,
  httpRequest,
  looksLikeHtmlErrorPage,
  type UrlSecurityPolicy,
} from '../runtime/http.js';
import { handleRecordCommandError, hasControlChar, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const DIGITAL_COMMONWEALTH_BASE = 'https://www.digitalcommonwealth.org';

const DIGITAL_COMMONWEALTH_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['www.digitalcommonwealth.org', 'digitalcommonwealth.org'],
  blockPrivateIps: true,
};

const SAFE_ITEM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,120}$/;

export interface DigitalCommonwealthItemSummary {
  readonly id: string;
  readonly title: string;
  readonly date: string | null;
  readonly institution: string | null;
  readonly collection: string | null;
  readonly genre: string | null;
  readonly places: readonly string[];
  readonly ark_url: string | null;
  readonly iiif_manifest_url: string | null;
  readonly url: string;
}

export interface DigitalCommonwealthSearchResult {
  readonly total: number;
  readonly page: number;
  readonly total_pages: number | null;
  readonly results: readonly DigitalCommonwealthItemSummary[];
}

export interface DigitalCommonwealthItemDetail {
  readonly id: string;
  readonly title: string;
  readonly alternative_titles: readonly string[];
  readonly dates: readonly string[];
  readonly institution: string | null;
  readonly collections: readonly string[];
  readonly genres: readonly string[];
  readonly subjects: readonly string[];
  readonly places: readonly string[];
  readonly notes: readonly string[];
  readonly rights: string | null;
  readonly ark_url: string | null;
  readonly iiif_manifest_url: string | null;
  readonly url: string;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  get: 'item',
  show: 'item',
};

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county', '-c'],
    metavar: 'COUNTY',
    help: 'Massachusetts county geographic facet filter (e.g. Suffolk, Essex, Middlesex).',
  },
  {
    key: 'place',
    kind: 'string',
    flags: ['--place', '-p'],
    metavar: 'PLACE',
    help: 'City, town, or geographic place facet filter (e.g. Boston, Salem).',
  },
  {
    key: 'startYear',
    kind: 'string',
    flags: ['--start-year', '--from'],
    metavar: 'YYYY',
    help: 'Start year filter (4 digits).',
  },
  {
    key: 'endYear',
    kind: 'string',
    flags: ['--end-year', '--to'],
    metavar: 'YYYY',
    help: 'End year filter (4 digits).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 10,
    metavar: 'N',
    help: 'Maximum items to return per page (1..100, default: 10).',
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

const ITEM_OPTIONS: readonly OptionSpec[] = [
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const ITEM_SPEC: CommandParseSpec = { options: ITEM_OPTIONS, allowPositionals: true };

export function renderDigitalCommonwealthRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom digital-commonwealth <command> [options]',
    summary: 'Search and inspect Massachusetts Digital Commonwealth open JSON collections.',
    subcommands: [
      {
        name: 'search',
        summary: 'Search Digital Commonwealth records by query, county, place, and date range.',
      },
      {
        name: 'item',
        summary: 'Fetch full metadata for a Digital Commonwealth item by ID or URL (aliases: get, show).',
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
    throw new CliValidationError(
      'Missing search query. Example: kinloom digital-commonwealth search "Boston"'
    );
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

export function normalizeCountyFacet(county: string): string {
  const cleaned = county
    .trim()
    .replace(/\s*\(county\)\s*$/i, '')
    .replace(/\s+county\s*$/i, '')
    .trim();
  if (!cleaned) {
    throw new CliValidationError(`Invalid --county value '${county}'.`);
  }
  return `${cleaned} (county)`;
}

export function validateDigitalCommonwealthItemId(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed || hasControlChar(trimmed)) {
    throw new CliValidationError(
      'Missing or invalid item ID. Example: kinloom digital-commonwealth item commonwealth:cn69mx848'
    );
  }

  let candidate = trimmed;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      throw new CliValidationError(`Invalid Digital Commonwealth item URL: '${rawInput}'`);
    }
    const host = parsedUrl.hostname.toLowerCase();
    if (
      parsedUrl.protocol !== 'https:' ||
      (host !== 'www.digitalcommonwealth.org' && host !== 'digitalcommonwealth.org')
    ) {
      throw new CliValidationError(`Refusing non-Digital Commonwealth URL: '${rawInput}'`);
    }
    const match = /^\/search\/([^/?#]+?)(?:\.json)?\/?$/.exec(parsedUrl.pathname);
    if (!match?.[1]) {
      throw new CliValidationError(`Could not extract item ID from Digital Commonwealth URL: '${rawInput}'`);
    }
    try {
      candidate = decodeURIComponent(match[1]);
    } catch {
      candidate = match[1];
    }
  }

  if (candidate.includes('..') || !SAFE_ITEM_ID_RE.test(candidate)) {
    throw new CliValidationError(`Invalid Digital Commonwealth item ID: '${rawInput}'`);
  }
  return candidate;
}

export function buildDigitalCommonwealthSearchUrl(options: {
  readonly query: string;
  readonly county?: string | undefined;
  readonly place?: string | undefined;
  readonly startYear?: string | undefined;
  readonly endYear?: string | undefined;
  readonly limit?: number | undefined;
  readonly page?: number | undefined;
  readonly formatJson?: boolean | undefined;
}): string {
  const query = options.query.trim();
  if (!query) {
    throw new CliValidationError(
      'Missing search query. Example: kinloom digital-commonwealth search "Boston"'
    );
  }
  const startYear = validateYearOpt(options.startYear, '--start-year');
  const endYear = validateYearOpt(options.endYear, '--end-year');
  if (startYear && endYear && Number.parseInt(startYear, 10) > Number.parseInt(endYear, 10)) {
    throw new CliValidationError(
      `Invalid year range: --start-year (${startYear}) cannot exceed --end-year (${endYear}).`
    );
  }

  const params = new URLSearchParams();
  params.set('q', query);
  if (options.county?.trim()) {
    params.append('f[subject_geographic_sim][]', normalizeCountyFacet(options.county));
  }
  if (options.place?.trim()) {
    params.append('f[subject_geographic_sim][]', options.place.trim());
  }
  if (startYear) {
    params.set('range[date_facet_yearly_itim][begin]', startYear);
  }
  if (endYear) {
    params.set('range[date_facet_yearly_itim][end]', endYear);
  }
  if (options.limit !== undefined) {
    params.set('per_page', String(options.limit));
  }
  if (options.page !== undefined && options.page > 1) {
    params.set('page', String(options.page));
  }

  const pathSuffix = options.formatJson ? '/search.json' : '/search';
  return `${DIGITAL_COMMONWEALTH_BASE}${pathSuffix}?${params.toString()}`;
}

export function buildDigitalCommonwealthItemUrl(id: string, formatJson = true): string {
  const validId = validateDigitalCommonwealthItemId(id);
  const suffix = formatJson ? '.json' : '';
  return `${DIGITAL_COMMONWEALTH_BASE}/search/${encodeURIComponent(validId)}${suffix}`;
}

function readString(val: unknown): string | null {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function readStringList(val: unknown): readonly string[] {
  if (Array.isArray(val)) {
    const out: string[] = [];
    for (const entry of val) {
      const s = readString(entry);
      if (s !== null) {
        out.push(s);
      }
    }
    return out;
  }
  const single = readString(val);
  return single !== null ? [single] : [];
}

function readFirstString(val: unknown): string | null {
  return readStringList(val)[0] ?? null;
}

function readSafeUrl(val: unknown): string | null {
  const raw = readString(val);
  if (!raw) {
    return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function parseDigitalCommonwealthSearchJson(
  payload: unknown,
  limit: number
): DigitalCommonwealthSearchResult {
  if (!isPlainRecord(payload) || !Array.isArray(payload['data'])) {
    throw new RecordRuntimeError('Unexpected Digital Commonwealth JSON search response.');
  }

  const meta = isPlainRecord(payload['meta']) ? payload['meta'] : null;
  const pages = meta && isPlainRecord(meta['pages']) ? meta['pages'] : null;
  const total =
    pages && typeof pages['total_count'] === 'number' && Number.isFinite(pages['total_count'])
      ? pages['total_count']
      : payload['data'].length;
  const page =
    pages && typeof pages['current_page'] === 'number' && Number.isFinite(pages['current_page'])
      ? pages['current_page']
      : 1;
  const totalPages =
    pages && typeof pages['total_pages'] === 'number' && Number.isFinite(pages['total_pages'])
      ? pages['total_pages']
      : null;

  const results: DigitalCommonwealthItemSummary[] = [];
  for (const rawEntry of payload['data'].slice(0, limit)) {
    if (!isPlainRecord(rawEntry)) {
      continue;
    }
    const attrs = isPlainRecord(rawEntry['attributes']) ? rawEntry['attributes'] : rawEntry;
    const id = readString(rawEntry['id']) ?? readString(attrs['id']);
    if (!id) {
      continue;
    }
    const title = readFirstString(attrs['title_info_primary_tsi']) ?? '(untitled item)';
    const date =
      readFirstString(attrs['date_tsim']) ?? readString(attrs['date_start_dtsi'])?.slice(0, 10) ?? null;
    const institution = readFirstString(attrs['institution_name_ssi']);
    const collection = readFirstString(attrs['collection_name_ssim']);
    const genre = readFirstString(attrs['genre_basic_ssim']);
    const places = readStringList(attrs['subject_geographic_sim']);
    const arkUrl = readSafeUrl(attrs['identifier_uri_ss']);
    const iiifManifestUrl = readSafeUrl(attrs['identifier_iiif_manifest_ss']);

    results.push({
      id,
      title,
      date,
      institution,
      collection,
      genre,
      places,
      ark_url: arkUrl,
      iiif_manifest_url: iiifManifestUrl,
      url: `${DIGITAL_COMMONWEALTH_BASE}/search/${encodeURIComponent(id)}`,
    });
  }

  return { total, page, total_pages: totalPages, results };
}

export function parseDigitalCommonwealthItemJson(
  payload: unknown,
  fallbackId: string
): DigitalCommonwealthItemDetail {
  if (!isPlainRecord(payload) || !isPlainRecord(payload['data'])) {
    throw new RecordRuntimeError('Unexpected Digital Commonwealth item JSON response.');
  }
  const data = payload['data'];
  const attrs = isPlainRecord(data['attributes']) ? data['attributes'] : data;
  const id = readString(data['id']) ?? readString(attrs['id']) ?? fallbackId;

  return {
    id,
    title: readFirstString(attrs['title_info_primary_tsi']) ?? '(untitled item)',
    alternative_titles: readStringList(attrs['title_info_alternative_tsim']),
    dates: readStringList(attrs['date_tsim']),
    institution: readFirstString(attrs['institution_name_ssi']),
    collections: readStringList(attrs['collection_name_ssim']),
    genres: readStringList(attrs['genre_basic_ssim']),
    subjects: readStringList(attrs['subject_topic_tsim']),
    places: readStringList(attrs['subject_geographic_sim']),
    notes: readStringList(attrs['note_tsim']),
    rights: readFirstString(attrs['rights_ss']) ?? readFirstString(attrs['rightsstatement_ss']),
    ark_url: readSafeUrl(attrs['identifier_uri_ss']),
    iiif_manifest_url: readSafeUrl(attrs['identifier_iiif_manifest_ss']),
    url: `${DIGITAL_COMMONWEALTH_BASE}/search/${encodeURIComponent(id)}`,
  };
}

function parseJsonResponseBytes(bytes: Buffer, url: string, status: number): unknown {
  if (looksLikeHtmlErrorPage(bytes)) {
    throw new RecordRuntimeError(
      `Expected JSON from Digital Commonwealth (${url}), but received an HTML page (HTTP ${status}).`
    );
  }
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Invalid JSON from Digital Commonwealth (${url}): ${message}`);
  }
}

async function runDcSearch(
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
          usage:
            'kinloom digital-commonwealth search [QUERY...] [--query Q] [--county NAME] [--place NAME] [--start-year YYYY] [--end-year YYYY] [--limit N] [--page N] [--json]',
          summary: 'Search Massachusetts Digital Commonwealth JSON API.',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }

  const query = resolveQuery(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  const county = getStringOption(parsed, 'county');
  const place = getStringOption(parsed, 'place');
  const startYear = getStringOption(parsed, 'startYear');
  const endYear = getStringOption(parsed, 'endYear');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const page = getNumberOption(parsed, 'page') ?? 1;
  const asJson = getBooleanOption(parsed, 'asJson');

  const apiUrl = buildDigitalCommonwealthSearchUrl({
    query,
    county,
    place,
    startYear,
    endYear,
    limit,
    page,
    formatJson: true,
  });
  const webUrl = buildDigitalCommonwealthSearchUrl({
    query,
    county,
    place,
    startYear,
    endYear,
    page,
    formatJson: false,
  });

  const resp = await httpRequest(apiUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: DIGITAL_COMMONWEALTH_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`Digital Commonwealth returned HTTP ${resp.status} for ${apiUrl}`);
  }

  const jsonData = parseJsonResponseBytes(resp.bytes, resp.url, resp.status);
  const searchResult = parseDigitalCommonwealthSearchJson(jsonData, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        county: county?.trim() || null,
        place: place?.trim() || null,
        start_year: startYear?.trim() || null,
        end_year: endYear?.trim() || null,
        api_url: apiUrl,
        web_url: webUrl,
        total: searchResult.total,
        page: searchResult.page,
        total_pages: searchResult.total_pages,
        count: searchResult.results.length,
        results: searchResult.results,
      }),
    };
  }

  const lines: string[] = [
    `Digital Commonwealth: ${searchResult.total} total (${searchResult.results.length} shown, page ${searchResult.page}) for "${query}"`,
  ];
  for (const hit of searchResult.results) {
    const meta = [hit.date, hit.institution, hit.genre].filter(Boolean).join(' | ');
    lines.push(`- [${hit.id}] ${hit.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.ark_url ?? hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runDcItem(argv: readonly string[], ctx: RecordCommandContext): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, ITEM_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom digital-commonwealth item <ID_OR_URL> [--json]',
          summary: 'Fetch full item metadata from Digital Commonwealth JSON API.',
          options: ITEM_OPTIONS,
        })
      ),
    };
  }

  const itemId = validateDigitalCommonwealthItemId(parsed.positionals[0] ?? '');
  const asJson = getBooleanOption(parsed, 'asJson');
  const apiUrl = buildDigitalCommonwealthItemUrl(itemId, true);

  const resp = await httpRequest(apiUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: DIGITAL_COMMONWEALTH_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(
      `Digital Commonwealth item lookup returned HTTP ${resp.status} for ${apiUrl}`
    );
  }

  const jsonData = parseJsonResponseBytes(resp.bytes, resp.url, resp.status);
  const item = parseDigitalCommonwealthItemJson(jsonData, itemId);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, { api_url: apiUrl, item }),
    };
  }

  const lines: string[] = [`Item ${item.id}: ${item.title}`, `  URL: ${item.url}`];
  if (item.ark_url) {
    lines.push(`  ARK: ${item.ark_url}`);
  }
  if (item.dates.length > 0) {
    lines.push(`  Date: ${item.dates.join('; ')}`);
  }
  if (item.institution) {
    lines.push(`  Institution: ${item.institution}`);
  }
  if (item.collections.length > 0) {
    lines.push(`  Collections: ${item.collections.join('; ')}`);
  }
  if (item.places.length > 0) {
    lines.push(`  Places: ${item.places.join('; ')}`);
  }
  if (item.iiif_manifest_url) {
    lines.push(`  IIIF Manifest: ${item.iiif_manifest_url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runDigitalCommonwealthCommand: RecordHandler = async (
  args,
  ctx
): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderDigitalCommonwealthRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runDcSearch(rest, ctx);
      case 'item':
        return await runDcItem(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom digital-commonwealth --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
