import {
  AntiBotChallengeError,
  DEFAULT_RETRY_STATUSES,
  DEFAULT_USER_AGENT,
  httpRequest,
  looksLikeHtmlErrorPage,
} from '../../runtime/http.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import { buildDasFilmErrorHint } from './dasFilm.js';
import { assertAllowedFamilySearchUrl } from './identifiers.js';
import {
  assertValidBinaryDownloadResponse,
  computeRateLimitDelayMs,
  detectFamilySearchChallenge,
  detectFamilySearchLoginRedirect,
  FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES,
} from './rateLimitAndBinary.js';
import { INTERACTIVE_LOGIN_ACTION } from './session.js';
import { FAMILYSEARCH_URL_POLICY, FamilySearchError } from './types.js';

const NON_429_RETRY_STATUSES: ReadonlySet<number> = new Set(
  [...DEFAULT_RETRY_STATUSES].filter((status) => status !== 429)
);

export interface FamilySearchNodeHttpOptions {
  readonly url: string;
  readonly accept: string;
  readonly accessToken?: string | undefined;
  readonly ctx: RecordCommandContext;
  readonly timeoutMs?: number | undefined;
  readonly allowNoContent?: boolean | undefined;
  readonly allowRedirectOrNotFound?: boolean | undefined;
  readonly binary?: boolean | undefined;
  readonly treatForbiddenAsImageRestricted?: boolean | undefined;
  readonly resourceLabel?: string | undefined;
  readonly rateLimitRequestLabel?: string | undefined;
  readonly random?: (() => number) | undefined;
}

export interface FamilySearchNodeHttpResponse {
  readonly status: number;
  readonly url: string;
  readonly contentType: string;
  readonly bytes: Buffer;
  readonly headers: Headers;
}

export async function performFamilySearchNodeHttp(
  options: FamilySearchNodeHttpOptions
): Promise<FamilySearchNodeHttpResponse> {
  const safeUrl = assertAllowedFamilySearchUrl(options.url).toString();
  const headers: Record<string, string> = { Accept: options.accept };
  if (options.accessToken) {
    headers['Authorization'] = `Bearer ${options.accessToken}`;
  }

  let response: Awaited<ReturnType<typeof httpRequest>>;
  let contentType = 'application/octet-stream';
  let sampleText = '';

  for (let rateLimitRetry = 0; ; rateLimitRetry += 1) {
    try {
      response = await httpRequest(safeUrl, {
        method: 'GET',
        headers,
        userAgent: DEFAULT_USER_AGENT,
        urlPolicy: FAMILYSEARCH_URL_POLICY,
        rejectAntiBotChallenge: true,
        throwOnHttpError: false,
        retryStatuses: NON_429_RETRY_STATUSES,
        maxAttempts: 4,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        fetchImpl: options.ctx.fetchImpl,
        sleepFn: options.ctx.sleepFn,
        nowMs: options.ctx.nowMs,
      });
    } catch (err: unknown) {
      if (err instanceof AntiBotChallengeError) {
        throw new FamilySearchError('ANTI_BOT_CHALLENGE', err.message, {
          exitCode: 1,
          requiresInteractiveHuman: true,
          status: err.status,
        });
      }
      throw err;
    }

    contentType = response.headers.get('content-type') ?? 'application/octet-stream';
    sampleText = response.bytes.subarray(0, 8192).toString('utf8');

    if (detectFamilySearchChallenge(sampleText, response.headers)) {
      throw new FamilySearchError(
        'ANTI_BOT_CHALLENGE',
        `FamilySearch returned an anti-bot/WAF challenge (HTTP ${response.status}) for ${response.url}. Kinloom will not bypass challenges; open in a visible browser.`,
        { exitCode: 1, requiresInteractiveHuman: true, status: response.status }
      );
    }

    if (response.status === 429) {
      if (rateLimitRetry < FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES) {
        const delayMs = computeRateLimitDelayMs({
          retryIndex: rateLimitRetry,
          retryAfterHeader: response.headers.get('retry-after'),
          nowMs: options.ctx.nowMs(),
          random: options.random,
        });
        await options.ctx.sleepFn(delayMs);
        continue;
      }
      const requestLabel = options.rateLimitRequestLabel ?? 'request';
      throw new FamilySearchError(
        'RATE_LIMITED',
        `FamilySearch rate limited ${requestLabel} (HTTP 429) for ${response.url} after ${FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES + 1} attempts.`,
        { exitCode: 1, requiresInteractiveHuman: false, status: 429 }
      );
    }
    break;
  }

  if (
    options.treatForbiddenAsImageRestricted &&
    response.status === 403 &&
    !detectFamilySearchLoginRedirect(response.url, sampleText)
  ) {
    const label = options.resourceLabel ?? response.url;
    throw new FamilySearchError(
      'IMAGE_RESTRICTED',
      `Resource '${label}' is restricted (HTTP 403): viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
      {
        exitCode: 1,
        requiresInteractiveHuman: false,
        status: 403,
        hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, sampleText),
      }
    );
  }

  if (
    response.status === 401 ||
    response.status === 403 ||
    detectFamilySearchLoginRedirect(response.url, sampleText)
  ) {
    throw new FamilySearchError(
      'SESSION_EXPIRED',
      `FamilySearch session expired or unauthorized (HTTP ${response.status}) for ${response.url}.`,
      {
        exitCode: 1,
        requiresInteractiveHuman: true,
        status: response.status,
        actionRequired: INTERACTIVE_LOGIN_ACTION,
      }
    );
  }

  if (options.binary) {
    assertValidBinaryDownloadResponse({
      status: response.status,
      url: response.url,
      contentType,
      bytes: response.bytes,
    });
    return {
      status: response.status,
      url: response.url,
      contentType,
      bytes: response.bytes,
      headers: response.headers,
    };
  }

  if (
    options.allowRedirectOrNotFound &&
    (response.status === 301 || response.status === 302 || response.status === 404 || response.status === 410)
  ) {
    return {
      status: response.status,
      url: response.url,
      contentType,
      bytes: response.bytes,
      headers: response.headers,
    };
  }

  if (response.status === 404) {
    const msg = options.resourceLabel
      ? `Resource '${options.resourceLabel}' was not found or is not digitized online (HTTP 404): ${response.url}`
      : `FamilySearch resource not found (HTTP 404): ${response.url}`;
    throw new FamilySearchError('NOT_FOUND', msg, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      status: 404,
      ...(options.resourceLabel ? { hint: buildDasFilmErrorHint('NOT_FOUND', options.resourceLabel) } : {}),
    });
  }
  if (response.status === 410) {
    const msg = options.resourceLabel
      ? `Resource '${options.resourceLabel}' is retired or no longer available online (HTTP 410): ${response.url}`
      : `FamilySearch resource is retired or gone (HTTP 410): ${response.url}`;
    throw new FamilySearchError('NOT_FOUND', msg, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      status: 410,
      ...(options.resourceLabel ? { hint: buildDasFilmErrorHint('NOT_FOUND', options.resourceLabel) } : {}),
    });
  }

  if (response.status === 204 && options.allowNoContent) {
    return {
      status: 204,
      url: response.url,
      contentType,
      bytes: Buffer.alloc(0),
      headers: response.headers,
    };
  }

  if (response.status < 200 || response.status >= 300) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `FamilySearch API returned HTTP ${response.status} for ${response.url}.`,
      { exitCode: 1, requiresInteractiveHuman: false, status: response.status }
    );
  }

  return {
    status: response.status,
    url: response.url,
    contentType,
    bytes: response.bytes,
    headers: response.headers,
  };
}

export async function fetchFamilySearchJson(options: {
  readonly url: string;
  readonly accept: string;
  readonly accessToken?: string | undefined;
  readonly ctx: RecordCommandContext;
  readonly allowNoContent?: boolean | undefined;
  readonly treatForbiddenAsImageRestricted?: boolean | undefined;
  readonly resourceLabel?: string | undefined;
  readonly random?: (() => number) | undefined;
}): Promise<unknown> {
  const res = await performFamilySearchNodeHttp(options);
  if (res.status === 204 || res.bytes.length === 0) {
    return {};
  }
  if (looksLikeHtmlErrorPage(res.bytes)) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `Expected JSON from ${res.url}, but received an HTML page (HTTP ${res.status}).`,
      { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
    );
  }
  try {
    return JSON.parse(res.bytes.toString('utf8')) as unknown;
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new FamilySearchError('TRANSPORT_ERROR', `Invalid JSON from ${res.url}: ${detail}`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  }
}
