import { CliValidationError } from '../../../errors.js';
import {
  type CommandParseSpec,
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  type OptionSpec,
  parseCommandArgs,
} from '../runtime/args.js';
import { cachedJsonCall } from '../runtime/cache.js';
import {
  AntiBotChallengeError,
  detectAntiBotChallenge,
  httpRequest,
  looksLikeHtmlErrorPage,
  type UrlSecurityPolicy,
} from '../runtime/http.js';
import { handleRecordCommandError, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';
import { runDownload, runGetPage, runSearch, runUrl } from './chronam/commands.js';
import {
  CACHE_SCHEMA,
  DEFAULT_CACHE_TTL_HOURS,
  DEFAULT_TIMEOUT,
  firstValue,
  formatTextField,
  HEADERS,
  MAX_ATTEMPTS,
  MAX_RETRY_AFTER_S,
  normalizeState,
  RETRYABLE_STATUS_CODES,
  resolveChronamCacheDir,
  resolveDates,
  resolveQuery,
  resolveTtlHours,
  USER_AGENT,
  validateLocUrl,
} from './chronam/domain.js';

export { atomicCopyFileSync } from '../runtime/primitives.js';
export {
  buildResourceUrl,
  buildSearchParams,
  CACHE_SCHEMA,
  type CachedFileResult,
  type ChronamAssetKind,
  COLLECTION_BASE,
  COLLECTION_END_YEAR,
  COLLECTION_START_YEAR,
  CONNECT_TIMEOUT,
  DEFAULT_CACHE_TTL_HOURS,
  DEFAULT_TIMEOUT,
  DOWNLOAD_HEADERS,
  DOWNLOAD_TIMEOUT,
  type DownloadedFileRecord,
  detectInvalidDownload,
  extractSeqFromUrl,
  HEADERS,
  iiifJpegFromInfo,
  MAX_ATTEMPTS,
  MAX_RETRY_AFTER_S,
  normalizeState,
  type PageAssets,
  RETRYABLE_STATUS_CODES,
  resolveChronamCacheDir,
  resolveDates,
  resolvePageAssets,
  resolveQuery,
  resolveSafeChild,
  resolveTtlHours,
  resourceUrlJson,
  SEARCH_ATTEMPT_READ_CAP,
  safeOutputFilename,
  searchCacheable,
  US_STATES,
  USER_AGENT,
  validateLocUrl,
} from './chronam/domain.js';
export {
  cachedDownloadBytes,
  cachedDownloadFile,
  cachedGetJson,
  getJson,
  streamDownloadToPath,
} from './chronam/transport.js';

export const LOC_MAPS_BASE = 'https://www.loc.gov/maps/';
export const LOC_PRINTS_BASE = 'https://www.loc.gov/pictures/search/';
export const LOC_COLLECTIONS_BASE = 'https://www.loc.gov/search/';

const LOC_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['loc.gov', '.loc.gov'],
  blockPrivateIps: true,
};

const LOC_BACKOFF_BASE_MS = 500;
const LOC_MAX_BACKOFF_MS = MAX_RETRY_AFTER_S * 1000;

export type LocSearchKind = 'maps' | 'prints' | 'collections';

export interface LocCatalogItem {
  readonly id: string | null;
  readonly title: string;
  readonly date: string | null;
  readonly creator: string | null;
  readonly location: string | null;
  readonly call_number: string | null;
  readonly reproduction_number: string | null;
  readonly format: string | null;
  readonly collections: readonly string[];
  readonly url: string | null;
  readonly image_url: string | null;
  readonly citation: string;
}

export interface LocSearchPayload {
  readonly kind: LocSearchKind;
  readonly query: string;
  readonly hits: number | null;
  readonly page: number;
  readonly limit: number;
  readonly request_url: string;
  readonly results: readonly LocCatalogItem[];
}

interface LocEndpointSpec {
  readonly kind: LocSearchKind;
  readonly baseUrl: string;
  readonly divisionLabel: string;
  readonly summary: string;
  readonly usesAtFilter: boolean;
  readonly supportsDateAndPlaceFacets: boolean;
}

const LOC_ENDPOINT_SPECS: Readonly<Record<LocSearchKind, LocEndpointSpec>> = {
  maps: {
    kind: 'maps',
    baseUrl: LOC_MAPS_BASE,
    divisionLabel: 'Geography and Map Division, Library of Congress',
    summary: 'Search Library of Congress maps (Sanborn Fire Insurance Maps, county maps, atlases).',
    usesAtFilter: true,
    supportsDateAndPlaceFacets: true,
  },
  prints: {
    kind: 'prints',
    baseUrl: LOC_PRINTS_BASE,
    divisionLabel: 'Prints and Photographs Division, Library of Congress',
    summary: 'Search Library of Congress Prints and Photographs Online Catalog.',
    usesAtFilter: false,
    supportsDateAndPlaceFacets: false,
  },
  collections: {
    kind: 'collections',
    baseUrl: LOC_COLLECTIONS_BASE,
    divisionLabel: 'Library of Congress',
    summary: 'Search across all Library of Congress digitized collections (loc.gov/search).',
    usesAtFilter: true,
    supportsDateAndPlaceFacets: true,
  },
};

const LOC_COMMON_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'termsOpt',
    kind: 'string',
    flags: ['--terms', '--query', '-q'],
    metavar: 'TEXT',
    help: 'Alias for positional QUERY.',
  },
  {
    key: 'collection',
    kind: 'string',
    flags: ['--collection'],
    metavar: 'NAME',
    help: 'Filter by LOC collection (partof:<name> on maps/collections, co=<code/name> on prints).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '--per-page', '--rows', '-n'],
    default: 10,
    min: 1,
    max: 100,
    metavar: 'N',
    help: 'Results per page (c=, 1..100, default 10).',
  },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page', '-p'],
    default: 1,
    min: 1,
    metavar: 'N',
    help: 'Results page (sp=, default 1).',
  },
  {
    key: 'timeout',
    kind: 'number',
    flags: ['--timeout'],
    default: DEFAULT_TIMEOUT,
    min: 0,
    metavar: 'SECONDS',
    help: 'Per-request timeout in seconds.',
  },
  {
    key: 'cacheTtlHours',
    kind: 'number',
    flags: ['--cache-ttl-hours'],
    min: 0,
    metavar: 'HOURS',
    help: `Cache TTL in hours (default ${DEFAULT_CACHE_TTL_HOURS}; env KINLOOM_CHRONAM_CACHE_TTL_HOURS).`,
  },
  {
    key: 'refresh',
    kind: 'boolean',
    flags: ['--refresh'],
    help: 'Bypass the disk cache and re-query loc.gov.',
  },
  {
    key: 'asJson',
    kind: 'boolean',
    flags: ['--json'],
    help: 'Emit structured JSON output with citations.',
  },
];

const LOC_FACET_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'sanborn',
    kind: 'boolean',
    flags: ['--sanborn'],
    help: 'Restrict to Sanborn Fire Insurance Maps (fa=partof:sanborn maps).',
  },
  {
    key: 'state',
    kind: 'string',
    flags: ['--state'],
    metavar: 'STATE',
    help: 'Filter by state name or postal code (fa=location:<state>).',
  },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county'],
    metavar: 'COUNTY',
    help: 'Filter by county name (fa=location:<county>).',
  },
  {
    key: 'dates',
    kind: 'string',
    flags: ['--dates'],
    metavar: 'YYYY/YYYY',
    help: 'Date range YYYY/YYYY (or one year YYYY).',
  },
  {
    key: 'dateFrom',
    kind: 'string',
    flags: ['--date-from', '--from-year', '--date1', '--start'],
    metavar: 'YYYY',
    help: 'Start year YYYY (alternative to --dates).',
  },
  {
    key: 'dateTo',
    kind: 'string',
    flags: ['--date-to', '--to-year', '--date2', '--end'],
    metavar: 'YYYY',
    help: 'End year YYYY (alternative to --dates).',
  },
];

const LOC_PARSE_SPECS: Readonly<Record<LocSearchKind, CommandParseSpec>> = {
  maps: { options: [...LOC_FACET_OPTIONS, ...LOC_COMMON_OPTIONS], allowPositionals: true },
  prints: { options: LOC_COMMON_OPTIONS, allowPositionals: true },
  collections: { options: [...LOC_FACET_OPTIONS, ...LOC_COMMON_OPTIONS], allowPositionals: true },
};

export function renderChronamRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom chronam <command> [options]',
    summary:
      'Search Chronicling America newspapers and Library of Congress maps, prints, and collections (loc.gov).',
    subcommands: [
      { name: 'search', summary: 'Search Chronicling America newspaper pages for QUERY.' },
      { name: 'get', summary: 'Show metadata and download links for one newspaper page.' },
      { name: 'page', summary: 'Alias for `get`: show metadata and download links for one page.' },
      { name: 'download', summary: 'Download a newspaper page (PDF, IIIF image, JP2, OCR) + metadata.' },
      { name: 'url', summary: 'Print the loc.gov newspaper website search URL for QUERY.' },
      { name: 'maps', summary: LOC_ENDPOINT_SPECS.maps.summary },
      { name: 'prints', summary: LOC_ENDPOINT_SPECS.prints.summary },
      { name: 'collections', summary: LOC_ENDPOINT_SPECS.collections.summary },
    ],
  });
}

function renderLocSearchHelp(kind: LocSearchKind): string {
  const spec = LOC_ENDPOINT_SPECS[kind];
  return formatCommandUsage({
    usage: `kinloom chronam ${kind} [QUERY...] [options]`,
    summary: spec.summary,
    options: LOC_PARSE_SPECS[kind].options,
    notes: [
      'Results are cached on disk (~/.cache/kinloom-chronam, 168 h TTL).',
      'Transient HTTP 429/503/520 and timeout responses use bounded exponential backoff.',
    ],
  });
}

function withLocAntiBotGuard(ctx: RecordCommandContext): RecordCommandContext {
  const baseFetch = ctx.fetchImpl;
  const guardedFetch: typeof fetch = async (input, init) => {
    const response = await baseFetch(input, init);
    const reqUrl = response.url || (typeof input === 'string' ? input : String(input));
    const cfMitigated = (response.headers.get('cf-mitigated') ?? '').trim().toLowerCase();
    if (cfMitigated === 'challenge') {
      throw new AntiBotChallengeError('cloudflare', response.status, reqUrl, 'loc.gov');
    }
    const wafAction = (response.headers.get('x-amzn-waf-action') ?? '').trim().toLowerCase();
    if (wafAction === 'challenge') {
      throw new AntiBotChallengeError('waf', response.status, reqUrl, 'loc.gov');
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (response.status === 202 || response.status === 403 || contentType.includes('html')) {
      const sampleBytes = new Uint8Array(await response.clone().arrayBuffer());
      const challengeKind = detectAntiBotChallenge({
        status: response.status,
        headers: response.headers,
        bytes: sampleBytes,
      });
      if (challengeKind !== null) {
        throw new AntiBotChallengeError(challengeKind, response.status, reqUrl, 'loc.gov');
      }
    }
    return response;
  };
  return { ...ctx, fetchImpl: guardedFetch };
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function firstNonEmptyString(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const str = asTrimmedString(item);
      if (str !== null) {
        return str;
      }
    }
    return null;
  }
  return asTrimmedString(value);
}

function collectStrings(value: unknown): string[] {
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const item of value) {
      const str = asTrimmedString(item);
      if (str !== null) {
        out.push(str);
      }
    }
    return out;
  }
  const single = asTrimmedString(value);
  return single !== null ? [single] : [];
}

function extractPlaceSummary(item: Record<string, unknown>): string | null {
  const parts: string[] = [];
  for (const field of ['location_city', 'location_county', 'location_state'] as const) {
    const value = firstNonEmptyString(item[field]);
    if (value !== null) {
      parts.push(value);
    }
  }
  if (parts.length > 0) {
    return parts.join(', ');
  }
  const loc = collectStrings(item['location']);
  return loc.length > 0 ? loc.slice(0, 3).join(', ') : null;
}

function extractImageUrl(item: Record<string, unknown>): string | null {
  const imageObj = isPlainRecord(item['image']) ? item['image'] : undefined;
  if (imageObj) {
    return asTrimmedString(imageObj['full']) ?? asTrimmedString(imageObj['thumb']);
  }
  return firstNonEmptyString(item['image_url']);
}

function extractItemUrl(item: Record<string, unknown>): string | null {
  const direct = asTrimmedString(item['url']);
  if (direct !== null) {
    return direct;
  }
  const linksObj = isPlainRecord(item['links']) ? item['links'] : undefined;
  if (linksObj) {
    return asTrimmedString(linksObj['item']) ?? asTrimmedString(linksObj['resource']);
  }
  const idStr = asTrimmedString(item['id']);
  if (idStr?.startsWith('http://') || idStr?.startsWith('https://')) {
    return idStr;
  }
  return null;
}

function extractCallNumber(item: Record<string, unknown>): string | null {
  const explicit = firstNonEmptyString(item['call_number']);
  if (explicit !== null) {
    return explicit;
  }
  const shelf = firstNonEmptyString(item['shelf_id']);
  if (shelf !== null && !shelf.startsWith('http://') && !shelf.startsWith('https://')) {
    return shelf;
  }
  return null;
}

export function formatLocCitation(
  kind: LocSearchKind,
  fields: {
    readonly title: string;
    readonly creator: string | null;
    readonly date: string | null;
    readonly call_number: string | null;
    readonly reproduction_number: string | null;
    readonly url: string | null;
  }
): string {
  const division = LOC_ENDPOINT_SPECS[kind].divisionLabel;
  const parts: string[] = [];
  if (fields.creator) {
    parts.push(fields.creator);
  }
  const titlePart = fields.date ? `"${fields.title}" (${fields.date})` : `"${fields.title}"`;
  parts.push(titlePart);
  parts.push(division);
  if (fields.call_number) {
    parts.push(`call no. ${fields.call_number}`);
  } else if (fields.reproduction_number) {
    parts.push(`reproduction no. ${fields.reproduction_number}`);
  }
  const base = parts.join(', ');
  return fields.url ? `${base} (${fields.url}).` : `${base}.`;
}

export function parseLocCatalogItems(
  kind: LocSearchKind,
  data: Record<string, unknown>
): { readonly hits: number | null; readonly results: readonly LocCatalogItem[] } {
  const searchObj = isPlainRecord(data['search']) ? data['search'] : undefined;
  const paginationObj = isPlainRecord(data['pagination']) ? data['pagination'] : undefined;
  const rawHits = searchObj?.['hits'] ?? paginationObj?.['of'];
  const hits = typeof rawHits === 'number' && Number.isFinite(rawHits) ? rawHits : null;

  const rawResults = Array.isArray(data['results']) ? data['results'] : [];
  const results: LocCatalogItem[] = [];
  for (const entry of rawResults) {
    if (!isPlainRecord(entry)) {
      continue;
    }
    const title =
      firstNonEmptyString(entry['title']) ?? firstNonEmptyString(entry['partof_title']) ?? '(untitled)';
    const date = firstNonEmptyString(entry['date']) ?? firstNonEmptyString(entry['created_published_date']);
    const creator = firstNonEmptyString(entry['creator']) ?? firstNonEmptyString(entry['contributor']);
    const location = extractPlaceSummary(entry);
    const callNumber = extractCallNumber(entry);
    const reproductionNumber = firstNonEmptyString(entry['reproduction_number']);
    const format =
      firstNonEmptyString(entry['original_format']) ?? firstNonEmptyString(entry['medium_brief']);
    const collections = [...collectStrings(entry['partof']), ...collectStrings(entry['collection'])];
    const url = extractItemUrl(entry);
    const imageUrl = extractImageUrl(entry);
    const rawId = firstValue(entry['pk'] ?? entry['id']);
    const id = rawId !== null && rawId !== undefined ? asTrimmedString(String(rawId)) : null;

    results.push({
      id,
      title,
      date,
      creator,
      location,
      call_number: callNumber,
      reproduction_number: reproductionNumber,
      format,
      collections,
      url,
      image_url: imageUrl,
      citation: formatLocCitation(kind, {
        title,
        creator,
        date,
        call_number: callNumber,
        reproduction_number: reproductionNumber,
        url,
      }),
    });
  }
  return { hits, results };
}

export function buildLocSearchUrl(
  kind: LocSearchKind,
  options: {
    readonly query: string;
    readonly limit: number;
    readonly page: number;
    readonly sanborn?: boolean | undefined;
    readonly state?: string | undefined;
    readonly county?: string | undefined;
    readonly collection?: string | undefined;
    readonly dates?: string | undefined;
  }
): {
  readonly baseUrl: string;
  readonly params: readonly (readonly [string, string])[];
  readonly url: string;
} {
  const spec = LOC_ENDPOINT_SPECS[kind];
  const params: [string, string][] = [
    ['q', options.query],
    ['fo', 'json'],
  ];
  if (spec.usesAtFilter) {
    params.push(['at', 'search,results,pagination']);
  }
  params.push(['c', String(options.limit)], ['sp', String(options.page)]);

  if (spec.supportsDateAndPlaceFacets) {
    if (options.dates) {
      params.push(['dates', options.dates]);
    }
    if (options.sanborn) {
      params.push(['fa', 'partof:sanborn maps']);
    }
    if (options.state) {
      params.push(['fa', `location:${normalizeState(options.state)}`]);
    }
    if (options.county) {
      params.push(['fa', `location:${options.county.trim().toLowerCase()}`]);
    }
    if (options.collection) {
      params.push(['fa', `partof:${options.collection.trim().toLowerCase()}`]);
    }
  } else if (options.collection) {
    params.push(['co', options.collection.trim().toLowerCase()]);
  }

  const parsed = new URL(validateLocUrl(spec.baseUrl));
  for (const [k, v] of params) {
    parsed.searchParams.append(k, v);
  }
  return { baseUrl: spec.baseUrl, params, url: parsed.toString() };
}

export async function fetchLocJsonWithBackoff(
  ctx: RecordCommandContext,
  url: string,
  options: {
    readonly timeoutSec?: number | undefined;
    readonly maxAttempts?: number | undefined;
    readonly baseBackoffMs?: number | undefined;
  } = {}
): Promise<Record<string, unknown>> {
  const validatedUrl = validateLocUrl(url);
  const timeoutMs = Math.max(500, Math.round((options.timeoutSec ?? DEFAULT_TIMEOUT) * 1000));
  const maxAttempts = Math.max(1, options.maxAttempts ?? MAX_ATTEMPTS);
  const baseBackoffMs = Math.max(1, options.baseBackoffMs ?? LOC_BACKOFF_BASE_MS);

  const response = await httpRequest(validatedUrl, {
    method: 'GET',
    headers: HEADERS,
    userAgent: USER_AGENT,
    timeoutMs,
    maxAttempts,
    baseBackoffMs,
    maxRetryAfterMs: LOC_MAX_BACKOFF_MS,
    retryStatuses: RETRYABLE_STATUS_CODES,
    urlPolicy: LOC_URL_POLICY,
    rejectAntiBotChallenge: true,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (looksLikeHtmlErrorPage(response.bytes)) {
    throw new RecordRuntimeError(
      `loc.gov returned an HTML page instead of JSON (HTTP ${response.status}) for ${response.url}.`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(response.bytes.toString('utf8'));
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`loc.gov returned truncated or invalid JSON for ${response.url}: ${detail}`);
  }
  if (!isPlainRecord(parsed)) {
    throw new RecordRuntimeError(`loc.gov returned non-object JSON payload for ${response.url}.`);
  }
  return parsed;
}

function isLocSearchPayload(value: unknown): value is LocSearchPayload {
  return (
    isPlainRecord(value) &&
    (value['kind'] === 'maps' || value['kind'] === 'prints' || value['kind'] === 'collections') &&
    typeof value['query'] === 'string' &&
    Array.isArray(value['results'])
  );
}

async function runLocSearch(
  kind: LocSearchKind,
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, LOC_PARSE_SPECS[kind]);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderLocSearchHelp(kind)) };
  }

  const query = resolveQuery(parsed.positionals, getStringOption(parsed, 'termsOpt'));
  const dates = LOC_ENDPOINT_SPECS[kind].supportsDateAndPlaceFacets
    ? resolveDates(
        getStringOption(parsed, 'dates'),
        getStringOption(parsed, 'dateFrom'),
        getStringOption(parsed, 'dateTo')
      )
    : undefined;
  const sanborn = getBooleanOption(parsed, 'sanborn');
  const state = getStringOption(parsed, 'state');
  const county = getStringOption(parsed, 'county');
  const collection = getStringOption(parsed, 'collection');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const page = getNumberOption(parsed, 'page') ?? 1;
  const timeoutSec = getNumberOption(parsed, 'timeout') ?? DEFAULT_TIMEOUT;
  const refresh = getBooleanOption(parsed, 'refresh');
  const asJson = getBooleanOption(parsed, 'asJson');
  const ttlHours = resolveTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx.env);

  const built = buildLocSearchUrl(kind, {
    query,
    limit,
    page,
    sanborn,
    state,
    county,
    collection,
    dates,
  });

  const { value: payload, cacheHit } = await cachedJsonCall<LocSearchPayload>({
    cacheDir: resolveChronamCacheDir(ctx.env),
    kind: `loc_${kind}`,
    payload: { url: built.url },
    ttlHours,
    refresh,
    schema: CACHE_SCHEMA,
    fetch: async () => {
      const raw = await fetchLocJsonWithBackoff(ctx, built.url, { timeoutSec });
      const { hits, results } = parseLocCatalogItems(kind, raw);
      return {
        kind,
        query,
        hits,
        page,
        limit,
        request_url: built.url,
        results,
      };
    },
    cacheable: (res) => res.results.length > 0,
    validateCached: isLocSearchPayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  if (asJson) {
    const bytesOut = emitJsonStdout(ctx.io, { ...payload, cache_hit: cacheHit });
    return { exitCode: 0, bytesOut, cacheHit };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [
    `loc ${kind} | hits: ${formatTextField(payload.hits)} (showing ${payload.results.length} on page ${page})${marker}`,
  ];
  for (const item of payload.results) {
    const summaryParts = [
      formatTextField(item.date),
      item.title,
      item.location ?? item.creator ?? '',
      item.url ?? '',
    ].filter(Boolean);
    lines.push(`- ${summaryParts.join(' | ')}`);
    lines.push(`  Citation: ${item.citation}`);
  }
  const bytesOut = emitStdout(ctx.io, lines.join('\n'));
  return { exitCode: 0, bytesOut, cacheHit };
}

export const runChronamCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  const guardedCtx = withLocAntiBotGuard(ctx);
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(guardedCtx.io, renderChronamRootHelp()) };
    }
    const [subcmd, ...rest] = args;
    switch (subcmd) {
      case 'search':
        return await runSearch(rest, guardedCtx);
      case 'get':
        return await runGetPage('get', rest, guardedCtx);
      case 'page':
        return await runGetPage('page', rest, guardedCtx);
      case 'download':
        return await runDownload(rest, guardedCtx);
      case 'url':
        return runUrl(rest, guardedCtx);
      case 'maps':
        return await runLocSearch('maps', rest, guardedCtx);
      case 'prints':
        return await runLocSearch('prints', rest, guardedCtx);
      case 'collections':
        return await runLocSearch('collections', rest, guardedCtx);
      default:
        throw new CliValidationError(`No such command '${subcmd}'. Run 'kinloom chronam --help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, guardedCtx);
  }
};
