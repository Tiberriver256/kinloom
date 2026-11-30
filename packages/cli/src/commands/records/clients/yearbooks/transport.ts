import { cachedJsonCall, resolveCacheDir } from '../../runtime/cache.js';
import { httpGetJson, httpGetText } from '../../runtime/http.js';
import { isPlainRecord, resolveEnvCacheTtlHours } from '../../runtime/primitives.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import { ancestorHuntStateUrl } from './domain.js';
import {
  parseAncestorHuntIndexHtml,
  parseAncestorHuntStateHtml,
  parseIaFulltextResponse,
  parseIaSearchResponse,
  parseTexasOpenSearchResponse,
} from './parsers.js';
import {
  ANCESTOR_HUNT_DIRECTORY_URL,
  ANCESTOR_HUNT_URL_POLICY,
  type CachedDirectoryIndexPayload,
  type CachedDirectoryStatePayload,
  DEFAULT_CACHE_TTL_HOURS,
  DEFAULT_TIMEOUT_MS,
  IA_ADVANCED_SEARCH,
  IA_FULLTEXT_SEARCH,
  IA_URL_POLICY,
  type IaFulltextPayload,
  type IaSearchPagePayload,
  TEXAS_PORTAL_OPENSEARCH,
  TEXAS_URL_POLICY,
  type TexasYearbookPagePayload,
  YEARBOOKS_CACHE_SCHEMA,
  YEARBOOKS_USER_AGENT,
  type YearbookJurisdiction,
} from './types.js';

export function getYearbooksCacheDir(ctx: RecordCommandContext): string {
  return resolveCacheDir({
    env: ctx.env,
    envVars: ['KINLOOM_YEARBOOKS_CACHE_DIR'],
    defaultSubdir: 'kinloom-yearbooks',
  });
}

export function resolveYearbooksTtlHours(cliTtl: number | undefined, ctx: RecordCommandContext): number {
  return resolveEnvCacheTtlHours(
    cliTtl,
    ctx.env,
    'KINLOOM_YEARBOOKS_CACHE_TTL_HOURS',
    DEFAULT_CACHE_TTL_HOURS
  );
}

function isDirectoryStatePayload(value: unknown): value is CachedDirectoryStatePayload {
  return (
    isPlainRecord(value) &&
    typeof value['source_url'] === 'string' &&
    typeof value['state_code'] === 'string' &&
    typeof value['state_name'] === 'string' &&
    Array.isArray(value['entries'])
  );
}

function isDirectoryIndexPayload(value: unknown): value is CachedDirectoryIndexPayload {
  return isPlainRecord(value) && typeof value['source_url'] === 'string' && Array.isArray(value['states']);
}

function isIaSearchPayload(value: unknown): value is IaSearchPagePayload {
  return (
    isPlainRecord(value) &&
    typeof value['total'] === 'number' &&
    typeof value['query'] === 'string' &&
    typeof value['page'] === 'number' &&
    typeof value['rows'] === 'number' &&
    Array.isArray(value['hits'])
  );
}

function isIaFulltextPayload(value: unknown): value is IaFulltextPayload {
  return (
    isPlainRecord(value) &&
    typeof value['total'] === 'number' &&
    typeof value['query'] === 'string' &&
    typeof value['collection'] === 'string' &&
    typeof value['metadata_filter'] === 'string' &&
    Array.isArray(value['hits'])
  );
}

function isTexasYearbookPayload(value: unknown): value is TexasYearbookPagePayload {
  return (
    isPlainRecord(value) &&
    typeof value['total'] === 'number' &&
    typeof value['query'] === 'string' &&
    typeof value['page'] === 'number' &&
    Array.isArray(value['hits'])
  );
}

export async function cachedAncestorHuntStateDirectory(
  ctx: RecordCommandContext,
  options: {
    readonly cacheDir: string;
    readonly jurisdiction: YearbookJurisdiction;
    readonly ttlHours: number;
    readonly refresh: boolean;
  }
): Promise<{ readonly value: CachedDirectoryStatePayload; readonly cacheHit: boolean }> {
  const sourceUrl = ancestorHuntStateUrl(options.jurisdiction);
  return cachedJsonCall<CachedDirectoryStatePayload>({
    cacheDir: options.cacheDir,
    kind: 'ancestor_hunt_state',
    payload: { state: options.jurisdiction.code, slug: options.jurisdiction.slug },
    ttlHours: options.ttlHours,
    refresh: options.refresh,
    schema: YEARBOOKS_CACHE_SCHEMA,
    fetch: async () => {
      const { text } = await httpGetText(sourceUrl, {
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs: ctx.nowMs,
        userAgent: YEARBOOKS_USER_AGENT,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxAttempts: 2,
        urlPolicy: ANCESTOR_HUNT_URL_POLICY,
      });
      return {
        source_url: sourceUrl,
        state_code: options.jurisdiction.code,
        state_name: options.jurisdiction.name,
        entries: parseAncestorHuntStateHtml(text, sourceUrl),
      };
    },
    cacheable: (payload) => payload.entries.length > 0,
    validateCached: isDirectoryStatePayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });
}

export async function cachedAncestorHuntIndex(
  ctx: RecordCommandContext,
  options: {
    readonly cacheDir: string;
    readonly ttlHours: number;
    readonly refresh: boolean;
  }
): Promise<{ readonly value: CachedDirectoryIndexPayload; readonly cacheHit: boolean }> {
  return cachedJsonCall<CachedDirectoryIndexPayload>({
    cacheDir: options.cacheDir,
    kind: 'ancestor_hunt_index',
    payload: { url: ANCESTOR_HUNT_DIRECTORY_URL },
    ttlHours: options.ttlHours,
    refresh: options.refresh,
    schema: YEARBOOKS_CACHE_SCHEMA,
    fetch: async () => {
      const { text } = await httpGetText(ANCESTOR_HUNT_DIRECTORY_URL, {
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs: ctx.nowMs,
        userAgent: YEARBOOKS_USER_AGENT,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxAttempts: 2,
        urlPolicy: ANCESTOR_HUNT_URL_POLICY,
      });
      return {
        source_url: ANCESTOR_HUNT_DIRECTORY_URL,
        states: parseAncestorHuntIndexHtml(text, ANCESTOR_HUNT_DIRECTORY_URL),
      };
    },
    cacheable: (payload) => payload.states.length > 0,
    validateCached: isDirectoryIndexPayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });
}

const IA_SEARCH_FIELDS = [
  'identifier',
  'title',
  'creator',
  'date',
  'year',
  'subject',
  'collection',
  'description',
] as const;

export async function cachedIaYearbookSearch(
  ctx: RecordCommandContext,
  options: {
    readonly cacheDir: string;
    readonly query: string;
    readonly rows: number;
    readonly page: number;
    readonly ttlHours: number;
    readonly refresh: boolean;
  }
): Promise<{ readonly value: IaSearchPagePayload; readonly cacheHit: boolean }> {
  const params = new URLSearchParams();
  params.set('q', options.query);
  params.set('output', 'json');
  params.set('rows', String(options.rows));
  if (options.page > 1) {
    params.set('page', String(options.page));
  }
  for (const field of IA_SEARCH_FIELDS) {
    params.append('fl[]', field);
  }
  const url = `${IA_ADVANCED_SEARCH}?${params.toString()}`;

  return cachedJsonCall<IaSearchPagePayload>({
    cacheDir: options.cacheDir,
    kind: 'ia_yearbooks_search',
    payload: { q: options.query, rows: options.rows, page: options.page },
    ttlHours: options.ttlHours,
    refresh: options.refresh,
    schema: YEARBOOKS_CACHE_SCHEMA,
    fetch: async () => {
      const { data } = await httpGetJson(url, {
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs: ctx.nowMs,
        userAgent: YEARBOOKS_USER_AGENT,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxAttempts: 2,
        urlPolicy: IA_URL_POLICY,
      });
      return parseIaSearchResponse(data, {
        query: options.query,
        page: options.page,
        rows: options.rows,
      });
    },
    validateCached: isIaSearchPayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });
}

export async function cachedTexasYearbookSearch(
  ctx: RecordCommandContext,
  options: {
    readonly cacheDir: string;
    readonly query: string;
    readonly page: number;
    readonly yearFrom?: number | undefined;
    readonly yearTo?: number | undefined;
    readonly ttlHours: number;
    readonly refresh: boolean;
  }
): Promise<{ readonly value: TexasYearbookPagePayload; readonly cacheHit: boolean }> {
  const params = new URLSearchParams({
    q: options.query,
    format: 'json',
    pw: String(options.page),
  });
  const url = `${TEXAS_PORTAL_OPENSEARCH}?${params.toString()}`;

  return cachedJsonCall<TexasYearbookPagePayload>({
    cacheDir: options.cacheDir,
    kind: 'texas_yearbooks_search',
    payload: {
      q: options.query,
      page: options.page,
      year_from: options.yearFrom ?? null,
      year_to: options.yearTo ?? null,
    },
    ttlHours: options.ttlHours,
    refresh: options.refresh,
    schema: YEARBOOKS_CACHE_SCHEMA,
    fetch: async () => {
      const { data } = await httpGetJson(url, {
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs: ctx.nowMs,
        userAgent: YEARBOOKS_USER_AGENT,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxAttempts: 2,
        urlPolicy: TEXAS_URL_POLICY,
      });
      return parseTexasOpenSearchResponse(data, {
        query: options.query,
        page: options.page,
        yearFrom: options.yearFrom,
        yearTo: options.yearTo,
      });
    },
    validateCached: isTexasYearbookPayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });
}

export async function cachedIaYearbookFulltext(
  ctx: RecordCommandContext,
  options: {
    readonly cacheDir: string;
    readonly userQuery: string;
    readonly collection: string;
    readonly rows: number;
    readonly page: number;
    readonly ttlHours: number;
    readonly refresh: boolean;
  }
): Promise<{ readonly value: IaFulltextPayload; readonly cacheHit: boolean }> {
  const filterMap = JSON.stringify({ collection: { [options.collection]: 'inc' } });
  const metadataFilter = `collection:${options.collection}`;
  const params = new URLSearchParams({
    user_query: options.userQuery,
    service_backend: 'fts',
    filter_map: filterMap,
    hits_per_page: String(options.rows),
    page: String(options.page),
  });
  const url = `${IA_FULLTEXT_SEARCH}?${params.toString()}`;

  return cachedJsonCall<IaFulltextPayload>({
    cacheDir: options.cacheDir,
    kind: 'ia_yearbooks_fulltext',
    payload: {
      user_query: options.userQuery,
      collection: options.collection,
      rows: options.rows,
      page: options.page,
    },
    ttlHours: options.ttlHours,
    refresh: options.refresh,
    schema: YEARBOOKS_CACHE_SCHEMA,
    fetch: async () => {
      const { data } = await httpGetJson(url, {
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs: ctx.nowMs,
        userAgent: YEARBOOKS_USER_AGENT,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxAttempts: 2,
        urlPolicy: IA_URL_POLICY,
      });
      return parseIaFulltextResponse(data, {
        query: options.userQuery,
        collection: options.collection,
        metadataFilter,
        page: options.page,
        rows: options.rows,
      });
    },
    validateCached: isIaFulltextPayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });
}
