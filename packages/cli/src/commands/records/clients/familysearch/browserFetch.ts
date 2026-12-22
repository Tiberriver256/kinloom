import { looksLikeHtmlErrorPage } from '../../runtime/http.js';
import {
  BRIDGE_TRANSIENT_MAX_RETRIES,
  computeTransientRetryDelayMs,
  isTransientBridgeOrCdpError,
} from './bridge.js';
import { assertAllowedFamilySearchUrl } from './identifiers.js';
import {
  computeRateLimitDelayMs,
  detectFamilySearchChallenge,
  detectFamilySearchLoginRedirect,
  FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES,
} from './rateLimitAndBinary.js';
import { INTERACTIVE_LOGIN_ACTION } from './session.js';
import { FamilySearchError, type HeadedBrowserFetchResponse, type HeadedBrowserHandle } from './types.js';

export const GEDCOMX_JSON_ACCEPT = 'application/x-gedcomx-v1+json';
export const GEDCOMX_ATOM_ACCEPT = 'application/x-gedcomx-atom+json';
export const SERVICE_JSON_ACCEPT = 'application/json';

export function assertBrowserNotChallengedOrSignedOut(
  url: string,
  htmlOrSample: string,
  status?: number
): void {
  if (detectFamilySearchChallenge(htmlOrSample)) {
    throw new FamilySearchError(
      'ANTI_BOT_CHALLENGE',
      'FamilySearch presented a verification or WAF challenge in the browser window. Complete it directly in the visible browser window and retry.',
      { exitCode: 1, requiresInteractiveHuman: true, status }
    );
  }
  if (status === 401 || status === 403 || detectFamilySearchLoginRedirect(url, htmlOrSample)) {
    throw new FamilySearchError(
      'SESSION_EXPIRED',
      'FamilySearch browser session is signed out or redirected to login. Sign in interactively in a visible browser with `kinloom familysearch login --mode browser`.',
      {
        exitCode: 1,
        requiresInteractiveHuman: true,
        status,
        actionRequired: INTERACTIVE_LOGIN_ACTION,
      }
    );
  }
}

export type BrowserJsonFetchResult =
  | { readonly source: 'platform'; readonly data: unknown }
  | { readonly source: 'service'; readonly data: unknown };

export type BrowserFallbackTarget = string | { readonly url: string; readonly accept: string };

export interface BrowserFallbackFetchSpec {
  readonly primaryUrl: string;
  readonly primaryAccept: string;
  readonly fallbackUrls: readonly BrowserFallbackTarget[];
  readonly allowNoContent?: boolean | undefined;
  readonly fallbackNotFoundIsAuthError?: boolean | undefined;
  readonly webOrigin?: string | undefined;
}

export function buildCurrentUserFallbacks(webOrigin: string): readonly BrowserFallbackTarget[] {
  return [
    { url: `${webOrigin}/service/tree/tf/current-user`, accept: SERVICE_JSON_ACCEPT },
    { url: `${webOrigin}/service/tree/tree-data/v8/current-user`, accept: SERVICE_JSON_ACCEPT },
    { url: `${webOrigin}/service/tree/tree-data/current-user`, accept: SERVICE_JSON_ACCEPT },
    { url: `${webOrigin}/platform/tree/current-person`, accept: GEDCOMX_JSON_ACCEPT },
  ];
}

export interface RateLimitRetryOptions {
  readonly sleepFn: (ms: number) => Promise<void>;
  readonly nowMs: () => number;
  readonly random?: (() => number) | undefined;
}

function isTreeDataRequestUrl(rawUrl: string): boolean {
  try {
    const pathname = new URL(rawUrl).pathname.toLowerCase();
    return pathname.startsWith('/service/tree/tree-data/') && !pathname.endsWith('/current-user');
  } catch {
    return false;
  }
}

export function tryParseJsonBytes(bytes: Buffer): unknown {
  if (bytes.length === 0 || looksLikeHtmlErrorPage(bytes)) {
    return undefined;
  }
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

export async function fetchInContextWithTreeDataWarmup(options: {
  readonly handle: HeadedBrowserHandle;
  readonly url: string;
  readonly acceptHeader: string;
  readonly timeoutMs: number;
  readonly retry: RateLimitRetryOptions;
  readonly webOrigin?: string | undefined;
}): Promise<HeadedBrowserFetchResponse> {
  const res = await fetchInContextWithRateLimitRetry({
    handle: options.handle,
    url: options.url,
    acceptHeader: options.acceptHeader,
    timeoutMs: options.timeoutMs,
    retry: options.retry,
  });
  if (res.status !== 401 || !options.webOrigin || !isTreeDataRequestUrl(options.url)) {
    return res;
  }
  const sample = Buffer.from(res.bodyBase64, 'base64').subarray(0, 8192).toString('utf8');
  if (detectFamilySearchChallenge(sample) || detectFamilySearchLoginRedirect(res.url, sample)) {
    return res;
  }
  const warmupProbeUrls = [
    `${options.webOrigin}/service/tree/tree-data/current-user`,
    `${options.webOrigin}/service/tree/tf/current-user`,
    `${options.webOrigin}/service/tree/tree-data/v8/current-user`,
  ];
  let warmedUp = false;
  for (const probeUrl of warmupProbeUrls) {
    assertAllowedFamilySearchUrl(probeUrl);
    const probeRes = await fetchInContextWithRateLimitRetry({
      handle: options.handle,
      url: probeUrl,
      acceptHeader: SERVICE_JSON_ACCEPT,
      timeoutMs: options.timeoutMs,
      retry: options.retry,
    });
    const probeBytes = Buffer.from(probeRes.bodyBase64, 'base64');
    const probeSample = probeBytes.subarray(0, 8192).toString('utf8');
    if (detectFamilySearchChallenge(probeSample)) {
      return probeRes;
    }
    if (probeRes.status === 404 || probeRes.status === 410) {
      continue;
    }
    if (
      probeRes.status >= 200 &&
      probeRes.status < 300 &&
      !detectFamilySearchLoginRedirect(probeRes.url, probeSample) &&
      !looksLikeHtmlErrorPage(probeBytes)
    ) {
      warmedUp = true;
    }
    break;
  }
  if (!warmedUp) {
    return res;
  }
  return fetchInContextWithRateLimitRetry({
    handle: options.handle,
    url: options.url,
    acceptHeader: options.acceptHeader,
    timeoutMs: options.timeoutMs,
    retry: options.retry,
  });
}

export async function runWithTransientBrowserRetry<T>(
  operation: () => Promise<T>,
  retry: RateLimitRetryOptions,
  maxRetries: number = BRIDGE_TRANSIENT_MAX_RETRIES
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (err: unknown) {
      if (attempt >= maxRetries || !isTransientBridgeOrCdpError(err)) {
        throw err;
      }
      await retry.sleepFn(computeTransientRetryDelayMs(attempt, retry.random));
    }
  }
}

export async function fetchInContextWithRateLimitRetry(options: {
  readonly handle: HeadedBrowserHandle;
  readonly url: string;
  readonly acceptHeader: string;
  readonly timeoutMs: number;
  readonly retry: RateLimitRetryOptions;
  readonly retryEmptyBody?: boolean | undefined;
}): Promise<HeadedBrowserFetchResponse> {
  let transientAttempt = 0;
  for (let retryIndex = 0; ; ) {
    let res: HeadedBrowserFetchResponse;
    try {
      res = await options.handle.fetchInContext(options.url, options.acceptHeader, options.timeoutMs);
    } catch (err: unknown) {
      if (transientAttempt >= BRIDGE_TRANSIENT_MAX_RETRIES || !isTransientBridgeOrCdpError(err)) {
        throw err;
      }
      const delayMs = computeTransientRetryDelayMs(transientAttempt, options.retry.random);
      transientAttempt += 1;
      await options.retry.sleepFn(delayMs);
      continue;
    }

    if (
      options.retryEmptyBody &&
      res.status >= 200 &&
      res.status < 300 &&
      res.status !== 204 &&
      Buffer.from(res.bodyBase64, 'base64').length === 0 &&
      transientAttempt < BRIDGE_TRANSIENT_MAX_RETRIES
    ) {
      const delayMs = computeTransientRetryDelayMs(transientAttempt, options.retry.random);
      transientAttempt += 1;
      await options.retry.sleepFn(delayMs);
      continue;
    }

    if (res.status !== 429 || retryIndex >= FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES) {
      return res;
    }
    const sample = Buffer.from(res.bodyBase64, 'base64').subarray(0, 8192).toString('utf8');
    if (detectFamilySearchChallenge(sample)) {
      return res;
    }
    const delayMs = computeRateLimitDelayMs({
      retryIndex,
      retryAfterHeader: res.retryAfter,
      nowMs: options.retry.nowMs(),
      random: options.retry.random,
    });
    retryIndex += 1;
    await options.retry.sleepFn(delayMs);
  }
}

export function parseBrowserJsonResponse(
  res: HeadedBrowserFetchResponse,
  bytes: Buffer,
  allowNoContent: boolean
): unknown {
  if (res.status === 429) {
    throw new FamilySearchError(
      'RATE_LIMITED',
      `FamilySearch rate limited browser request (HTTP 429) for ${res.url} after ${FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES + 1} attempts.`,
      { exitCode: 1, requiresInteractiveHuman: false, status: 429 }
    );
  }
  if (res.status === 404) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch resource not found (HTTP 404): ${res.url}`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      status: 404,
    });
  }
  if (res.status === 410) {
    throw new FamilySearchError(
      'NOT_FOUND',
      `FamilySearch resource is retired or gone (HTTP 410): ${res.url}`,
      {
        exitCode: 1,
        requiresInteractiveHuman: false,
        status: 410,
      }
    );
  }
  if (res.status === 204 && allowNoContent) {
    return {};
  }
  if (res.status < 200 || res.status >= 300) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `FamilySearch browser request failed with HTTP ${res.status} for ${res.url}.`,
      { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
    );
  }
  if (bytes.length === 0 && allowNoContent) {
    return {};
  }
  if (looksLikeHtmlErrorPage(bytes)) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `Expected JSON from ${res.url}, but received an HTML page.`,
      { exitCode: 1, requiresInteractiveHuman: false }
    );
  }
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new FamilySearchError('TRANSPORT_ERROR', `Invalid JSON from ${res.url}: ${detail}`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  }
}

export async function fetchBrowserJsonWithServiceFallback(
  handle: HeadedBrowserHandle,
  spec: BrowserFallbackFetchSpec,
  timeoutMs: number,
  retry: RateLimitRetryOptions
): Promise<BrowserJsonFetchResult> {
  const allowNoContent = spec.allowNoContent ?? false;
  assertAllowedFamilySearchUrl(spec.primaryUrl);
  const primaryRes = await fetchInContextWithTreeDataWarmup({
    handle,
    url: spec.primaryUrl,
    acceptHeader: spec.primaryAccept,
    timeoutMs,
    retry,
    webOrigin: spec.webOrigin,
  });
  if (primaryRes.status === 204 && allowNoContent) {
    return { source: 'platform', data: {} };
  }
  const primaryBytes = Buffer.from(primaryRes.bodyBase64, 'base64');
  const primarySample = primaryBytes.subarray(0, 8192).toString('utf8');

  if (
    detectFamilySearchChallenge(primarySample) ||
    detectFamilySearchLoginRedirect(primaryRes.url, primarySample)
  ) {
    assertBrowserNotChallengedOrSignedOut(primaryRes.url, primarySample, primaryRes.status);
  }

  if ((primaryRes.status === 401 || primaryRes.status === 403) && spec.fallbackUrls.length > 0) {
    const pageState = await runWithTransientBrowserRetry(() => handle.currentState(), retry);
    assertBrowserNotChallengedOrSignedOut(pageState.url, pageState.html);

    for (let i = 0; i < spec.fallbackUrls.length; i += 1) {
      const rawFallback = spec.fallbackUrls[i];
      if (!rawFallback) {
        continue;
      }
      const fallbackUrl = typeof rawFallback === 'string' ? rawFallback : rawFallback.url;
      const fallbackAccept = typeof rawFallback === 'string' ? SERVICE_JSON_ACCEPT : rawFallback.accept;
      assertAllowedFamilySearchUrl(fallbackUrl);
      const fbRes = await fetchInContextWithTreeDataWarmup({
        handle,
        url: fallbackUrl,
        acceptHeader: fallbackAccept,
        timeoutMs,
        retry,
        webOrigin: spec.webOrigin,
      });
      const fbBytes = Buffer.from(fbRes.bodyBase64, 'base64');
      const fbSample = fbBytes.subarray(0, 8192).toString('utf8');
      assertBrowserNotChallengedOrSignedOut(fbRes.url, fbSample, fbRes.status);

      if (fbRes.status === 404 || fbRes.status === 410) {
        if (i < spec.fallbackUrls.length - 1) {
          continue;
        }
        if (spec.fallbackNotFoundIsAuthError) {
          break;
        }
      }
      return {
        source: 'service',
        data: parseBrowserJsonResponse(fbRes, fbBytes, allowNoContent),
      };
    }
  }

  assertBrowserNotChallengedOrSignedOut(primaryRes.url, primarySample, primaryRes.status);
  return {
    source: 'platform',
    data: parseBrowserJsonResponse(primaryRes, primaryBytes, allowNoContent),
  };
}
