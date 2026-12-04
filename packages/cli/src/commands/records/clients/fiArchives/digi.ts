import { CliValidationError } from '../../../../errors.js';
import {
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  parseCommandArgs,
} from '../../runtime/args.js';
import { cachedJsonCall } from '../../runtime/cache.js';
import {
  AntiBotChallengeError,
  DEFAULT_USER_AGENT,
  httpRequest,
  parseRetryAfterMs,
  SsrfBlockedError,
} from '../../runtime/http.js';
import { collapseWhitespace, loadHtml } from '../../runtime/parse.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  RecordRuntimeError,
} from '../../runtime/types.js';
import { DIGI_OPTIONS, DIGI_SPEC } from './cliSpecs.js';
import {
  ALLOWED_DIGI_HOSTS,
  DIGI_FORMATS,
  DIGI_MAX_ATTEMPTS,
  DIGI_MAX_RETRY_AFTER_MS,
  DIGI_MAX_TIMEOUT_MS,
  DIGI_MIN_TIMEOUT_MS,
  DIGI_NEWSPAPERS_URL,
  DIGI_ORIGIN,
  DIGI_RETRY_BASE_MS,
  DIGI_SORT_ORDERS,
  getCacheDir,
  resolveTtlHours,
  TRANSIENT_STATUS_CODES,
  validateFiUrl,
  validateYears,
} from './domain.js';
import { checkNotChallenged } from './transport.js';

export type DigiErrorCode =
  | 'timeout'
  | 'unreachable'
  | 'http_error'
  | 'anti_bot_challenge'
  | 'invalid_response';

export interface DigiErrorReport {
  readonly code: DigiErrorCode;
  readonly host: string;
  readonly url: string;
  readonly browser_url: string;
  readonly attempts: number;
  readonly timeout_ms: number;
  readonly status?: number;
  readonly detail: string;
}

export class DigiStructuredError extends RecordRuntimeError {
  readonly report: DigiErrorReport;

  constructor(report: DigiErrorReport) {
    const statusSuffix = report.status !== undefined ? ` [HTTP ${report.status}]` : '';
    super(
      `Digi (${report.host}) error [${report.code}]${statusSuffix} after ${report.attempts} attempt(s) (timeout ${report.timeout_ms}ms): ${report.detail}. Manual browser URL: ${report.browser_url}`,
      1
    );
    this.name = 'DigiStructuredError';
    this.report = report;
  }
}

export interface DigiSearchItem {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly format: string;
  readonly snippet: string;
  readonly url: string;
}

export interface DigiSearchResult {
  readonly query: string;
  readonly total: number;
  readonly results: DigiSearchItem[];
  readonly search_url: string;
  readonly browser_url: string;
}

export interface DigiSearchParams {
  readonly query: string;
  readonly fromYear: string;
  readonly toYear: string;
  readonly format: string;
  readonly sort: string;
  readonly timeoutMs: number;
  readonly maxAttempts?: number | undefined;
}

const DIGI_BINDING_HREF_RE = /\/(?:sanomalehti|aikakausi|pienpainate|kirja|binding)\/binding\/(\d+)/i;

export function buildDigiSearchUrl(params: {
  readonly query: string;
  readonly fromYear?: string;
  readonly toYear?: string;
  readonly format?: string;
  readonly sort?: string;
}): string {
  const url = new URL(DIGI_NEWSPAPERS_URL);
  url.searchParams.set('query', params.query);
  if (params.fromYear) {
    url.searchParams.set('startDate', `${params.fromYear}-01-01`);
  }
  if (params.toYear) {
    url.searchParams.set('endDate', `${params.toYear}-12-31`);
  }
  if (params.format) {
    url.searchParams.set('formats', params.format);
  }
  if (params.sort) {
    url.searchParams.set('orderBy', params.sort);
  }
  return url.toString();
}

export function isDigiSearchResult(value: unknown): value is DigiSearchResult {
  return (
    isPlainRecord(value) &&
    typeof value['query'] === 'string' &&
    Array.isArray(value['results']) &&
    typeof value['browser_url'] === 'string'
  );
}

function classifyNetworkFailure(err: unknown): {
  readonly code: 'timeout' | 'unreachable';
  readonly detail: string;
} {
  const message = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';
  const lower = `${name} ${message}`.toLowerCase();
  if (
    lower.includes('aborterror') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('etimedout') ||
    lower.includes('aborted')
  ) {
    return { code: 'timeout', detail: message };
  }
  return { code: 'unreachable', detail: message };
}

function extractString(obj: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return collapseWhitespace(val);
    }
    if (typeof val === 'number') {
      return String(val);
    }
  }
  return '';
}

export function parseDigiJsonResponse(raw: unknown, query: string, searchUrl: string): DigiSearchResult {
  if (!isPlainRecord(raw)) {
    throw new RecordRuntimeError('Digi returned a non-object JSON payload.');
  }
  const rows = Array.isArray(raw['rows'])
    ? raw['rows']
    : Array.isArray(raw['hits'])
      ? raw['hits']
      : Array.isArray(raw['results'])
        ? raw['results']
        : null;
  if (rows === null) {
    throw new RecordRuntimeError('Digi JSON payload did not contain rows, hits, or results.');
  }

  const results: DigiSearchItem[] = [];
  for (const entry of rows) {
    if (!isPlainRecord(entry)) {
      continue;
    }
    const id = extractString(entry, ['id', 'bindingId']);
    const title = extractString(entry, ['title', 'name']);
    if (!id && !title) {
      continue;
    }
    const date = extractString(entry, ['date', 'datePublished']);
    const format = extractString(entry, ['type', 'format']) || 'NEWSPAPER';
    const snippet = extractString(entry, ['snippet', 'highlight', 'text'])
      .replace(/<\/?em>/gi, '')
      .trim();
    const rawUrl = extractString(entry, ['url', 'href']);
    const resolvedUrl = rawUrl
      ? new URL(rawUrl, DIGI_ORIGIN).toString()
      : `${DIGI_ORIGIN}/sanomalehti/binding/${encodeURIComponent(id || String(results.length + 1))}`;
    results.push({
      id: id || String(results.length + 1),
      title: title || `Binding ${id}`,
      date,
      format,
      snippet,
      url: resolvedUrl,
    });
  }

  const totalRaw = raw['totalResults'] ?? raw['totalHits'] ?? raw['total'];
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : results.length;

  return {
    query,
    total,
    results,
    search_url: searchUrl,
    browser_url: searchUrl,
  };
}

export function parseDigiHtmlResponse(html: string, query: string, searchUrl: string): DigiSearchResult {
  const lower = html.toLowerCase();
  const looksLikeDigi =
    lower.includes('kansalliskirjasto') ||
    lower.includes('digi-result') ||
    lower.includes('/binding/') ||
    lower.includes('sanomalehti');
  if (!looksLikeDigi) {
    throw new RecordRuntimeError('Digi returned unrecognized HTML instead of search results.');
  }

  const $ = loadHtml(html);
  const results: DigiSearchItem[] = [];
  const seen = new Set<string>();

  $('a[href]').each((_idx, el) => {
    const href = ($(el).attr('href') ?? '').trim();
    const match = DIGI_BINDING_HREF_RE.exec(href);
    if (!match?.[1] || seen.has(match[1])) {
      return;
    }
    const id = match[1];
    seen.add(id);
    const container = $(el).closest('article, li, tr, .result-item, .digi-result, div');
    const title = collapseWhitespace($(el).text()) || `Binding ${id}`;
    const date = collapseWhitespace(container.find('.date, time, [data-date]').first().text());
    const snippet = collapseWhitespace(container.find('.snippet, .highlight, p').first().text());
    const format = href.toLowerCase().includes('/aikakausi/') ? 'JOURNAL' : 'NEWSPAPER';
    results.push({
      id,
      title,
      date,
      format,
      snippet: snippet === title ? '' : snippet,
      url: new URL(href, DIGI_ORIGIN).toString(),
    });
  });

  return {
    query,
    total: results.length,
    results,
    search_url: searchUrl,
    browser_url: searchUrl,
  };
}

export async function fetchDigiSearch(
  ctx: RecordCommandContext,
  params: DigiSearchParams
): Promise<DigiSearchResult> {
  const searchUrl = buildDigiSearchUrl(params);
  validateFiUrl(searchUrl, ALLOWED_DIGI_HOSTS);

  const maxAttempts = Math.max(1, Math.min(params.maxAttempts ?? DIGI_MAX_ATTEMPTS, 4));
  const nowMs = ctx.nowMs;

  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await httpRequest(searchUrl, {
        method: 'GET',
        headers: { Accept: 'application/json, text/html;q=0.9' },
        userAgent: DEFAULT_USER_AGENT,
        timeoutMs: params.timeoutMs,
        maxAttempts: 1,
        urlPolicy: { allowedSchemes: ['https:'], allowedHosts: ALLOWED_DIGI_HOSTS },
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs,
        throwOnHttpError: false,
        rejectAntiBotChallenge: true,
      });
      validateFiUrl(res.url, ALLOWED_DIGI_HOSTS);

      if (TRANSIENT_STATUS_CODES.has(res.status) && attempt < maxAttempts) {
        const retryAfter = parseRetryAfterMs(
          res.headers.get('retry-after'),
          nowMs(),
          DIGI_MAX_RETRY_AFTER_MS
        );
        const backoff =
          retryAfter ?? Math.min(DIGI_MAX_RETRY_AFTER_MS, DIGI_RETRY_BASE_MS * 2 ** (attempt - 1));
        await ctx.sleepFn(backoff);
        continue;
      }

      if (res.status >= 400) {
        throw new DigiStructuredError({
          code: 'http_error',
          host: ALLOWED_DIGI_HOSTS[0],
          url: res.url,
          browser_url: searchUrl,
          attempts: attempt,
          timeout_ms: params.timeoutMs,
          status: res.status,
          detail: `upstream returned HTTP ${res.status}`,
        });
      }

      const text = res.bytes.toString('utf8');
      checkNotChallenged(res.headers, text, 'Digi (digi.kansalliskirjasto.fi)');
      const trimmed = text.trim();
      if (!trimmed) {
        throw new DigiStructuredError({
          code: 'invalid_response',
          host: ALLOWED_DIGI_HOSTS[0],
          url: res.url,
          browser_url: searchUrl,
          attempts: attempt,
          timeout_ms: params.timeoutMs,
          detail: 'received empty response body',
        });
      }

      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      try {
        if (ct.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
          const parsed: unknown = JSON.parse(trimmed);
          return parseDigiJsonResponse(parsed, params.query, searchUrl);
        }
        return parseDigiHtmlResponse(text, params.query, searchUrl);
      } catch (parseErr: unknown) {
        const detail = parseErr instanceof Error ? parseErr.message : String(parseErr);
        throw new DigiStructuredError({
          code: 'invalid_response',
          host: ALLOWED_DIGI_HOSTS[0],
          url: res.url,
          browser_url: searchUrl,
          attempts: attempt,
          timeout_ms: params.timeoutMs,
          detail,
        });
      }
    } catch (err: unknown) {
      if (err instanceof DigiStructuredError || err instanceof CliValidationError) {
        throw err;
      }
      if (err instanceof SsrfBlockedError) {
        let host = '';
        try {
          host = new URL(err.url).hostname.toLowerCase();
        } catch {
          host = err.url;
        }
        throw new CliValidationError(
          `Refusing host '${host}'; allowed hosts: ${ALLOWED_DIGI_HOSTS.join(', ')}.`
        );
      }
      if (err instanceof AntiBotChallengeError) {
        throw new DigiStructuredError({
          code: 'anti_bot_challenge',
          host: ALLOWED_DIGI_HOSTS[0],
          url: err.url,
          browser_url: searchUrl,
          attempts: attempt,
          timeout_ms: params.timeoutMs,
          status: err.status,
          detail: `returned ${err.challengeKind} anti-bot challenge; Kinloom will not bypass anti-bot protections`,
        });
      }
      if (err instanceof RecordRuntimeError && err.message.toLowerCase().includes('challenge')) {
        throw new DigiStructuredError({
          code: 'anti_bot_challenge',
          host: ALLOWED_DIGI_HOSTS[0],
          url: searchUrl,
          browser_url: searchUrl,
          attempts: attempt,
          timeout_ms: params.timeoutMs,
          detail: err.message,
        });
      }

      const classified = classifyNetworkFailure(err);
      const failure = new DigiStructuredError({
        code: classified.code,
        host: ALLOWED_DIGI_HOSTS[0],
        url: searchUrl,
        browser_url: searchUrl,
        attempts: attempt,
        timeout_ms: params.timeoutMs,
        detail: classified.detail,
      });

      if (attempt >= maxAttempts) {
        throw failure;
      }
      const backoff = Math.min(DIGI_MAX_RETRY_AFTER_MS, DIGI_RETRY_BASE_MS * 2 ** (attempt - 1));
      await ctx.sleepFn(backoff);
    }
  }
}

export async function runDigi(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, DIGI_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom fi-archives digi [QUERY] [options]',
          summary:
            'Search National Library of Finland digitized newspapers (digi.kansalliskirjasto.fi) with bounded timeout and retry.',
          options: DIGI_OPTIONS,
          notes: [
            'Examples:',
            '  kinloom fi-archives digi "Matti Virtanen" --from-year 1880 --to-year 1910 --json',
            '  kinloom fi-archives digi --query "Åbo" --format newspaper --timeout-ms 5000',
          ],
        })
      ),
    };
  }

  const query = (getStringOption(parsed, 'query') ?? parsed.positionals[0] ?? '').trim();
  if (!query) {
    throw new CliValidationError('Provide a search query via positional QUERY or --query.');
  }

  const limit = getNumberOption(parsed, 'limit') as number;
  if (limit < 1 || limit > 100) {
    throw new CliValidationError('--limit must be between 1 and 100.');
  }

  const timeoutMs = getNumberOption(parsed, 'timeoutMs') as number;
  if (timeoutMs < DIGI_MIN_TIMEOUT_MS || timeoutMs > DIGI_MAX_TIMEOUT_MS) {
    throw new CliValidationError(
      `--timeout-ms must be between ${DIGI_MIN_TIMEOUT_MS} and ${DIGI_MAX_TIMEOUT_MS}.`
    );
  }

  const rawFormat = (getStringOption(parsed, 'format') as string).trim().toLowerCase();
  const format = DIGI_FORMATS[rawFormat];
  if (format === undefined) {
    throw new CliValidationError(
      `Unsupported --format '${rawFormat}'; choose all, newspaper, journal, book, or ephemera.`
    );
  }

  const rawSort = (getStringOption(parsed, 'sort') as string).trim().toLowerCase();
  const sort = DIGI_SORT_ORDERS[rawSort];
  if (!sort) {
    throw new CliValidationError(
      `Unsupported --sort '${rawSort}'; choose relevance, date-asc, or date-desc.`
    );
  }

  const [fromYear, toYear] = validateYears(
    getStringOption(parsed, 'fromYear'),
    getStringOption(parsed, 'toYear')
  );
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);

  const { value: result, cacheHit } = await cachedJsonCall<DigiSearchResult>({
    cacheDir: getCacheDir(ctx),
    kind: 'digi_search',
    payload: { query, fromYear, toYear, format, sort },
    ttlHours,
    refresh,
    fetch: () =>
      fetchDigiSearch(ctx, {
        query,
        fromYear,
        toYear,
        format,
        sort,
        timeoutMs,
      }),
    cacheable: (r) => Array.isArray(r.results),
    validateCached: isDigiSearchResult,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  const shown = result.results.slice(0, limit);
  if (getBooleanOption(parsed, 'asJson')) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query: result.query,
        total: result.total,
        returned: shown.length,
        results: shown,
        search_url: result.search_url,
        browser_url: result.browser_url,
        cache_hit: cacheHit,
      }),
      cacheHit,
    };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [
    `Digi (NLF) "${result.query}": ${result.total} match(es), showing ${shown.length}:${marker}`,
  ];
  for (const item of shown) {
    const parts = [item.title];
    if (item.date) parts.push(item.date);
    if (item.format) parts.push(`[${item.format}]`);
    lines.push(`- ${parts.join(' | ')}`);
    if (item.snippet) {
      lines.push(`  ${item.snippet}`);
    }
    lines.push(`  ${item.url}`);
  }
  lines.push(`Browser search: ${result.browser_url}`);
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}
