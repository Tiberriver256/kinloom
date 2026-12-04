import { AntiBotChallengeError, CookieJar, httpRequest, SsrfBlockedError } from '../../runtime/http.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import { type RecordCommandContext, RecordRuntimeError } from '../../runtime/types.js';
import {
  ALLOWED_FREEREG_HOSTS,
  extractFreeregToken,
  FREEREG_BASE,
  FREEREG_SEARCH,
  type FreeregCachePayload,
  MAX_HTTP_ATTEMPTS,
  parseFreeregResults,
  REQUEST_TIMEOUT_MS,
  RETRY_BASE_MS,
  TRANSIENT_STATUS_CODES,
  UK_USER_AGENT,
  validateUkArchivesUrl,
} from './domain.js';
import {
  ALLOWED_FREEBMD_HOSTS,
  ALLOWED_LINCOLNSHIRE_HOSTS,
  ALLOWED_NRO_HOSTS,
  extractFreebmdFormMeta,
  extractLincolnshireFormMeta,
  FREEBMD_FORM_TYPES,
  FREEBMD_MIN_YEAR,
  FREEBMD_SEARCH,
  type FreebmdCachePayload,
  type FreebmdEventType,
  LINCOLNSHIRE_HOME,
  type LincolnshireSearchPayload,
  NRO_BROWSE,
  type NroSearchPayload,
  parseFreebmdResults,
  parseLincolnshireResults,
  parseNroBrowseResults,
  resolveFreebmdDistrictIds,
} from './openArchivesDomain.js';

export async function requestWithRetry(
  ctx: RecordCommandContext,
  options: {
    readonly method: 'GET' | 'POST';
    readonly url: string;
    readonly allowedHosts: readonly string[];
    readonly label: string;
    readonly body?: string;
    readonly headers?: Readonly<Record<string, string>> | undefined;
    readonly cookieJar?: CookieJar;
  }
): Promise<{ readonly status: number; readonly url: string; readonly bytes: Buffer }> {
  validateUkArchivesUrl(options.url, options.allowedHosts);
  try {
    const res = await httpRequest(options.url, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      userAgent: UK_USER_AGENT,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxAttempts: MAX_HTTP_ATTEMPTS,
      baseBackoffMs: RETRY_BASE_MS,
      retryStatuses: TRANSIENT_STATUS_CODES,
      urlPolicy: { allowedSchemes: ['https:'], allowedHosts: options.allowedHosts },
      cookieJar: options.cookieJar,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
      throwOnHttpError: false,
      rejectAntiBotChallenge: true,
    });
    validateUkArchivesUrl(res.url, options.allowedHosts);
    if (res.status >= 400) {
      throw new RecordRuntimeError(`${options.label} returned HTTP ${res.status}`);
    }
    return { status: res.status, url: res.url, bytes: res.bytes };
  } catch (err: unknown) {
    if (err instanceof AntiBotChallengeError) {
      throw new AntiBotChallengeError(err.challengeKind, err.status, err.url, options.label);
    }
    if (err instanceof SsrfBlockedError) {
      let host = '';
      try {
        host = new URL(err.url).hostname.toLowerCase();
      } catch {
        host = err.url;
      }
      throw new RecordRuntimeError(
        `Refusing host '${host}'; allowed hosts: ${[...options.allowedHosts].toSorted().join(', ')}.`
      );
    }
    if (err instanceof RecordRuntimeError) {
      throw err;
    }
    throw new RecordRuntimeError(`${options.label} request failed: ${String(err)}`);
  }
}

export async function getJson(
  ctx: RecordCommandContext,
  baseUrl: string,
  params: Readonly<Record<string, string | number>> | undefined,
  allowedHosts: readonly string[],
  label: string
): Promise<Record<string, unknown>> {
  const target = new URL(baseUrl);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      target.searchParams.set(k, String(v));
    }
  }
  const res = await requestWithRetry(ctx, {
    method: 'GET',
    url: target.toString(),
    allowedHosts,
    label,
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.bytes.toString('utf8'));
  } catch (err: unknown) {
    throw new RecordRuntimeError(`${label} returned non-JSON: ${String(err)}`);
  }
  if (!isPlainRecord(parsed)) {
    throw new RecordRuntimeError(`${label} returned unexpected JSON shape`);
  }
  return parsed;
}

export async function fetchFreeregSearch(
  ctx: RecordCommandContext,
  formData: Readonly<Record<string, string>>
): Promise<FreeregCachePayload> {
  const cookieJar = new CookieJar();
  const home = await requestWithRetry(ctx, {
    method: 'GET',
    url: `${FREEREG_BASE}/`,
    allowedHosts: ALLOWED_FREEREG_HOSTS,
    label: 'FreeREG home',
    cookieJar,
  });
  const token = extractFreeregToken(home.bytes.toString('utf8'));
  const postParams = new URLSearchParams({ ...formData, authenticity_token: token });
  const resp = await requestWithRetry(ctx, {
    method: 'POST',
    url: FREEREG_SEARCH,
    allowedHosts: ALLOWED_FREEREG_HOSTS,
    label: 'FreeREG search',
    body: postParams.toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    cookieJar,
  });
  return { records: parseFreeregResults(resp.bytes.toString('utf8')) };
}

export interface FreebmdSearchQuery {
  readonly type: FreebmdEventType;
  readonly surname: string;
  readonly given?: string | undefined;
  readonly district?: string | undefined;
  readonly startYear?: number | null | undefined;
  readonly endYear?: number | null | undefined;
}

export async function fetchFreebmdSearch(
  ctx: RecordCommandContext,
  query: FreebmdSearchQuery
): Promise<FreebmdCachePayload> {
  const cookieJar = new CookieJar();
  const formResp = await requestWithRetry(ctx, {
    method: 'GET',
    url: FREEBMD_SEARCH,
    allowedHosts: ALLOWED_FREEBMD_HOSTS,
    label: 'FreeBMD form',
    cookieJar,
  });
  const meta = extractFreebmdFormMeta(formResp.bytes.toString('utf8'));

  const postParams = new URLSearchParams();
  postParams.set('type', FREEBMD_FORM_TYPES[query.type]);
  postParams.set('surname', query.surname);
  if (query.given) {
    postParams.set('given', query.given);
  }
  const districtIds = query.district ? resolveFreebmdDistrictIds(query.district, meta.districts) : [];
  for (const districtId of districtIds) {
    postParams.append('districtid', districtId);
  }
  if (query.startYear !== null && query.startYear !== undefined) {
    postParams.set('start', String(query.startYear));
    postParams.set('sq', query.startYear === FREEBMD_MIN_YEAR ? '3' : '1');
  }
  if (query.endYear !== null && query.endYear !== undefined) {
    postParams.set('end', String(query.endYear));
    postParams.set('eq', '4');
  }
  postParams.set('js', '0');
  postParams.set('jsexec', '0');
  postParams.set('db', meta.db);
  postParams.set('v', meta.v);
  postParams.set('action', 'Find');

  const resp = await requestWithRetry(ctx, {
    method: 'POST',
    url: FREEBMD_SEARCH,
    allowedHosts: ALLOWED_FREEBMD_HOSTS,
    label: 'FreeBMD search',
    body: postParams.toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    cookieJar,
  });

  let records = parseFreebmdResults(resp.bytes.toString('utf8'));
  if (query.district && districtIds.length === 0) {
    const needle = query.district.trim().toLowerCase();
    records = records.filter((rec) => rec.district.toLowerCase().includes(needle));
  }
  return { records };
}

export async function fetchNroSearch(
  ctx: RecordCommandContext,
  query: { readonly query: string; readonly page?: number | undefined }
): Promise<NroSearchPayload> {
  const target = new URL(NRO_BROWSE);
  target.searchParams.set('query', query.query);
  if (query.page !== undefined) {
    target.searchParams.set('page', String(query.page));
  }
  const resp = await requestWithRetry(ctx, {
    method: 'GET',
    url: target.toString(),
    allowedHosts: ALLOWED_NRO_HOSTS,
    label: 'Norfolk Record Office search',
  });
  return parseNroBrowseResults(resp.bytes.toString('utf8'));
}

export async function fetchLincolnshireSearch(
  ctx: RecordCommandContext,
  query: string
): Promise<LincolnshireSearchPayload> {
  const cookieJar = new CookieJar();
  const home = await requestWithRetry(ctx, {
    method: 'GET',
    url: LINCOLNSHIRE_HOME,
    allowedHosts: ALLOWED_LINCOLNSHIRE_HOSTS,
    label: 'Lincolnshire Archives home',
    cookieJar,
  });
  const meta = extractLincolnshireFormMeta(home.bytes.toString('utf8'));
  const postParams = new URLSearchParams();
  for (const [k, v] of Object.entries(meta.hiddenFields)) {
    postParams.set(k, v);
  }
  postParams.set(meta.searchInputName, query);
  postParams.set(meta.submitButtonName, meta.submitButtonValue);

  const resp = await requestWithRetry(ctx, {
    method: 'POST',
    url: LINCOLNSHIRE_HOME,
    allowedHosts: ALLOWED_LINCOLNSHIRE_HOSTS,
    label: 'Lincolnshire Archives search',
    body: postParams.toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    cookieJar,
  });
  return parseLincolnshireResults(resp.bytes.toString('utf8'));
}
