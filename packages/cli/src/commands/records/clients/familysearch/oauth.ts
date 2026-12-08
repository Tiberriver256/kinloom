import crypto from 'node:crypto';
import http from 'node:http';
import { CliValidationError } from '../../../../errors.js';
import {
  AntiBotChallengeError,
  DEFAULT_RETRY_STATUSES,
  DEFAULT_USER_AGENT,
  defaultExecFile,
  httpRequest,
  looksLikeHtmlErrorPage,
} from '../../runtime/http.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import {
  assembleFilmResult,
  assertAllowedFamilySearchUrl,
  assertDasFilmFramesAvailable,
  assertDasFilmNodeAccessible,
  assertValidBinaryDownloadResponse,
  buildCatalogSearchQuery,
  buildDasApidUnresolvableError,
  buildDasFilmErrorHint,
  buildRecordRequestUrl,
  buildSearchQueryParams,
  classifyDasApidNode,
  classifyDasErrorPayload,
  computeRateLimitDelayMs,
  type DasFilmNodeInfo,
  type DasFrameIdentity,
  detectFamilySearchChallenge,
  detectFamilySearchLoginRedirect,
  extractArkFromText,
  extractArtifactUrlFromMemoryPayload,
  extractDasFrameIdentityFromName,
  extractDasFrameIdentityFromNode,
  extractDasNodeArk,
  extractDgsNumberFromDasChildren,
  extractForwardedPersonPid,
  extractRecordImageNavigation,
  FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES,
  normalizeAncestryResponse,
  normalizeCatalogItemResponse,
  normalizeCatalogResponse,
  normalizeCurrentUser,
  normalizeMemoriesResponse,
  normalizePersonResponse,
  normalizeRecordResponse,
  normalizeSearchResponse,
  normalizeSourcesResponse,
  parseCatalogIdTarget,
  parseDasFilmChildrenResponse,
  parseDasFilmNodeResponse,
  parseDasParentsResponse,
  parseFilmTarget,
  parseMemoryDownloadTarget,
  parseRecordTarget,
  resolveAdjacentRecordImageArkByLinks,
  resolveCatalogFilmNumbers,
  resolveDasNodeDownload,
  resolveRecordImageDownload,
  validatePid,
} from './domain.js';
import { assertInteractiveHuman, INTERACTIVE_LOGIN_ACTION, saveSession } from './session.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_URL_POLICY,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FamilySearchOverrides,
  type FamilySearchTransport,
  type FamilySearchUserSummary,
  type FsCatalogDetailResult,
  type FsCatalogParams,
  type FsCatalogResult,
  type FsPersonResult,
  type FsSearchParams,
  type OAuthCallbackResult,
  type StoredOAuthSession,
} from './types.js';

const GEDCOMX_JSON_ACCEPT = 'application/x-gedcomx-v1+json';
const GEDCOMX_ATOM_ACCEPT = 'application/x-gedcomx-atom+json';
const NON_429_RETRY_STATUSES: ReadonlySet<number> = new Set(
  [...DEFAULT_RETRY_STATUSES].filter((status) => status !== 429)
);

export function generateCodeVerifier(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function deriveCodeChallenge(codeVerifier: string): string {
  return crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

export function generateOAuthState(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function verifyOAuthState(expectedState: string, receivedState: string): void {
  const expectedBuf = Buffer.from(expectedState, 'utf8');
  const receivedBuf = Buffer.from(receivedState, 'utf8');
  if (expectedBuf.length !== receivedBuf.length || !crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
    throw new FamilySearchError(
      'OAUTH_STATE_MISMATCH',
      'OAuth callback state parameter did not match the issued state; refusing token exchange.',
      { exitCode: 1, requiresInteractiveHuman: true }
    );
  }
}

export function buildAuthorizationUrl(params: {
  readonly env: FamilySearchEnv;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly codeChallenge: string;
}): string {
  const endpoints = FAMILYSEARCH_ENDPOINTS[params.env];
  const qs = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
  });
  return `${endpoints.authorizeUrl}?${qs.toString()}`;
}

export interface LoopbackCallbackServer {
  readonly redirectUri: string;
  readonly port: number;
  waitForCallback(): Promise<OAuthCallbackResult>;
  close(): Promise<void>;
}

export async function startLoopbackCallbackServer(options: {
  readonly port?: number | undefined;
  readonly callbackPath?: string | undefined;
  readonly timeoutMs: number;
}): Promise<LoopbackCallbackServer> {
  const callbackPath = options.callbackPath || '/callback';
  const requestedPort = options.port ?? 0;

  let resolveResult: ((result: OAuthCallbackResult) => void) | undefined;
  let rejectResult: ((err: Error) => void) | undefined;
  let settled = false;

  const resultPromise = new Promise<OAuthCallbackResult>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== callbackPath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const error = reqUrl.searchParams.get('error');
    const errorDescription = reqUrl.searchParams.get('error_description') ?? undefined;
    const code = reqUrl.searchParams.get('code');
    const state = reqUrl.searchParams.get('state') ?? '';

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><html><body><h1>FamilySearch sign-in received</h1><p>You may close this tab and return to your terminal.</p></body></html>'
    );

    if (settled) {
      return;
    }
    settled = true;
    if (error) {
      resolveResult?.({ error, errorDescription });
      return;
    }
    if (!code) {
      resolveResult?.({
        error: 'missing_code',
        errorDescription: 'Callback did not include an authorization code.',
      });
      return;
    }
    resolveResult?.({ code, state });
  });

  const close = (): Promise<void> =>
    new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });

  await new Promise<void>((resolve, reject) => {
    server.once('error', (err) => reject(err));
    server.listen(requestedPort, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address !== null ? address.port : requestedPort;
  const redirectUri = `http://127.0.0.1:${actualPort}${callbackPath}`;

  const timer = setTimeout(
    () => {
      if (settled) {
        return;
      }
      settled = true;
      void close();
      rejectResult?.(
        new FamilySearchError(
          'OAUTH_ERROR',
          `Timed out after ${options.timeoutMs}ms waiting for the FamilySearch OAuth callback on ${redirectUri}.`,
          { exitCode: 1, requiresInteractiveHuman: true }
        )
      );
    },
    Math.max(100, options.timeoutMs)
  );
  timer.unref?.();

  return {
    redirectUri,
    port: actualPort,
    async waitForCallback(): Promise<OAuthCallbackResult> {
      try {
        return await resultPromise;
      } finally {
        clearTimeout(timer);
        await close();
      }
    },
    async close(): Promise<void> {
      clearTimeout(timer);
      await close();
    },
  };
}

export async function defaultOpenSystemBrowser(url: string, ctx: RecordCommandContext): Promise<void> {
  const execFn = ctx.execFileImpl ?? defaultExecFile;
  if (process.platform === 'darwin') {
    await execFn('open', [url]);
    return;
  }
  if (process.platform === 'win32') {
    await execFn('cmd', ['/c', 'start', '', url]);
    return;
  }
  await execFn('xdg-open', [url]);
}

function validateRedirectUri(rawUri: string | undefined): {
  readonly fullUri?: string | undefined;
  readonly port?: number | undefined;
  readonly callbackPath: string;
} {
  if (!rawUri?.trim()) {
    return { callbackPath: '/callback' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUri.trim());
  } catch {
    throw new CliValidationError(`Invalid --redirect-uri '${rawUri}'.`);
  }
  if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
    throw new CliValidationError(
      `--redirect-uri must be a local loopback http://127.0.0.1 or http://localhost callback URL.`
    );
  }
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : undefined;
  const hasExplicitPort = port !== undefined && Number.isInteger(port) && port > 0;
  return {
    fullUri: hasExplicitPort ? parsed.toString() : undefined,
    port: hasExplicitPort ? port : undefined,
    callbackPath: parsed.pathname || '/callback',
  };
}

export async function runOAuthLogin(options: {
  readonly env: FamilySearchEnv;
  readonly clientId?: string | undefined;
  readonly redirectUri?: string | undefined;
  readonly port?: number | undefined;
  readonly timeoutMs: number;
  readonly ctx: RecordCommandContext;
  readonly overrides?: FamilySearchOverrides | undefined;
  readonly trackSecret: (secret: string | undefined) => void;
}): Promise<{ readonly session: StoredOAuthSession; readonly sessionPath: string }> {
  const { ctx, overrides } = options;
  if (!overrides?.oauthCallbackHook) {
    assertInteractiveHuman(
      ctx.env,
      'Cannot start interactive FamilySearch OAuth login in a non-interactive environment.',
      overrides?.isInteractive
    );
  }

  const clientId = options.clientId?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CLIENT_ID']?.trim() || '';
  if (!clientId) {
    throw new CliValidationError(
      'Missing FamilySearch OAuth client id. Pass --client-id <ID>, set KINLOOM_FAMILYSEARCH_CLIENT_ID, or use `kinloom familysearch login --mode browser` for interactive browser login without an App Key.'
    );
  }
  options.trackSecret(clientId);

  const parsedRedirect = validateRedirectUri(options.redirectUri);
  const codeVerifier = generateCodeVerifier();
  options.trackSecret(codeVerifier);
  const codeChallenge = deriveCodeChallenge(codeVerifier);
  const state = generateOAuthState();

  let redirectUri: string;
  let callbackResult: OAuthCallbackResult;

  if (overrides?.oauthCallbackHook) {
    redirectUri =
      parsedRedirect.fullUri ?? `http://127.0.0.1:${options.port ?? 8765}${parsedRedirect.callbackPath}`;
    const authorizeUrl = buildAuthorizationUrl({
      env: options.env,
      clientId,
      redirectUri,
      state,
      codeChallenge,
    });
    callbackResult = await overrides.oauthCallbackHook({ authorizeUrl, state, redirectUri });
  } else {
    const server = await startLoopbackCallbackServer({
      port: options.port ?? parsedRedirect.port,
      callbackPath: parsedRedirect.callbackPath,
      timeoutMs: options.timeoutMs,
    });
    redirectUri = parsedRedirect.fullUri ?? server.redirectUri;
    const authorizeUrl = buildAuthorizationUrl({
      env: options.env,
      clientId,
      redirectUri,
      state,
      codeChallenge,
    });
    ctx.io.stderr(`Open FamilySearch in your browser to sign in:\n  ${authorizeUrl}`);
    const opener = overrides?.openBrowser ?? defaultOpenSystemBrowser;
    try {
      await opener(authorizeUrl, ctx);
    } catch {
      ctx.io.stderr('Could not open the system browser automatically. Open the URL above manually.');
    }
    callbackResult = await server.waitForCallback();
  }

  if ('error' in callbackResult) {
    const desc = callbackResult.errorDescription ? `: ${callbackResult.errorDescription}` : '';
    throw new FamilySearchError(
      'OAUTH_ERROR',
      `FamilySearch OAuth authorization failed (${callbackResult.error}${desc}).`,
      { exitCode: 1, requiresInteractiveHuman: true }
    );
  }

  verifyOAuthState(state, callbackResult.state);

  const endpoints = FAMILYSEARCH_ENDPOINTS[options.env];
  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code: callbackResult.code,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });

  let tokenResponse: Awaited<ReturnType<typeof httpRequest>>;
  try {
    tokenResponse = await httpRequest(endpoints.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: tokenBody.toString(),
      userAgent: DEFAULT_USER_AGENT,
      urlPolicy: FAMILYSEARCH_URL_POLICY,
      rejectAntiBotChallenge: true,
      throwOnHttpError: false,
      maxAttempts: 2,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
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

  const rawText = tokenResponse.bytes.toString('utf8');
  if (detectFamilySearchChallenge(rawText, tokenResponse.headers)) {
    throw new FamilySearchError(
      'ANTI_BOT_CHALLENGE',
      'FamilySearch token endpoint returned a WAF/anti-bot challenge; Kinloom will not bypass it.',
      { exitCode: 1, requiresInteractiveHuman: true, status: tokenResponse.status }
    );
  }
  if (tokenResponse.status < 200 || tokenResponse.status >= 300) {
    throw new FamilySearchError(
      'OAUTH_ERROR',
      `FamilySearch OAuth token exchange failed with HTTP ${tokenResponse.status}.`,
      { exitCode: 1, requiresInteractiveHuman: true, status: tokenResponse.status }
    );
  }

  let parsedToken: unknown;
  try {
    parsedToken = JSON.parse(rawText);
  } catch {
    throw new FamilySearchError('OAUTH_ERROR', 'FamilySearch token endpoint returned invalid JSON.', {
      exitCode: 1,
      requiresInteractiveHuman: true,
    });
  }
  if (
    !isPlainRecord(parsedToken) ||
    typeof parsedToken['access_token'] !== 'string' ||
    !parsedToken['access_token'].trim()
  ) {
    throw new FamilySearchError(
      'OAUTH_ERROR',
      'FamilySearch token response did not include an access_token.',
      { exitCode: 1, requiresInteractiveHuman: true }
    );
  }

  const accessToken = parsedToken['access_token'].trim();
  options.trackSecret(accessToken);
  const refreshToken =
    typeof parsedToken['refresh_token'] === 'string' && parsedToken['refresh_token'].trim()
      ? parsedToken['refresh_token'].trim()
      : undefined;
  options.trackSecret(refreshToken);

  const tokenType =
    typeof parsedToken['token_type'] === 'string' && parsedToken['token_type'].trim()
      ? parsedToken['token_type'].trim()
      : 'Bearer';
  const expiresInRaw = parsedToken['expires_in'];
  const expiresInSec =
    typeof expiresInRaw === 'number' && Number.isFinite(expiresInRaw) && expiresInRaw > 0
      ? expiresInRaw
      : undefined;
  const now = ctx.nowMs();
  const obtainedAt = new Date(now).toISOString();
  const expiresAt =
    expiresInSec !== undefined ? new Date(now + expiresInSec * 1000).toISOString() : undefined;

  let user: FamilySearchUserSummary | undefined;
  try {
    const transport = createOAuthTransport({
      env: options.env,
      accessToken,
      ctx,
    });
    const verified = await transport.verifyStatus();
    if (verified.authenticated && verified.user) {
      user = verified.user;
    }
  } catch {
    // Current-user lookup is best-effort metadata; token exchange already succeeded.
  }

  const session: StoredOAuthSession = {
    schema: 1,
    mode: 'oauth',
    env: options.env,
    client_id: clientId,
    access_token: accessToken,
    token_type: tokenType,
    refresh_token: refreshToken,
    expires_at: expiresAt,
    obtained_at: obtainedAt,
    user,
  };
  const sessionPath = saveSession(ctx.env, session);
  return { session, sessionPath };
}

async function performFamilySearchHttp(options: {
  readonly url: string;
  readonly accept: string;
  readonly accessToken?: string | undefined;
  readonly ctx: RecordCommandContext;
  readonly allowNoContent?: boolean | undefined;
  readonly allowRedirectOrNotFound?: boolean | undefined;
  readonly binary?: boolean | undefined;
  readonly treatForbiddenAsImageRestricted?: boolean | undefined;
  readonly resourceLabel?: string | undefined;
  readonly random?: (() => number) | undefined;
}): Promise<{
  readonly status: number;
  readonly url: string;
  readonly contentType: string;
  readonly bytes: Buffer;
  readonly headers: Headers;
}> {
  assertAllowedFamilySearchUrl(options.url);
  const headers: Record<string, string> = { Accept: options.accept };
  if (options.accessToken) {
    headers['Authorization'] = `Bearer ${options.accessToken}`;
  }

  let response: Awaited<ReturnType<typeof httpRequest>>;
  let contentType = 'application/octet-stream';
  let sampleText = '';

  for (let rateLimitRetry = 0; ; rateLimitRetry += 1) {
    try {
      response = await httpRequest(options.url, {
        method: 'GET',
        headers,
        userAgent: DEFAULT_USER_AGENT,
        urlPolicy: FAMILYSEARCH_URL_POLICY,
        rejectAntiBotChallenge: true,
        throwOnHttpError: false,
        retryStatuses: NON_429_RETRY_STATUSES,
        maxAttempts: 4,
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
      throw new FamilySearchError(
        'RATE_LIMITED',
        `FamilySearch rate limited request (HTTP 429) for ${response.url} after ${FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES + 1} attempts.`,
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

async function fetchFamilySearchJson(options: {
  readonly url: string;
  readonly accept: string;
  readonly accessToken?: string | undefined;
  readonly ctx: RecordCommandContext;
  readonly allowNoContent?: boolean | undefined;
  readonly treatForbiddenAsImageRestricted?: boolean | undefined;
  readonly resourceLabel?: string | undefined;
  readonly random?: (() => number) | undefined;
}): Promise<unknown> {
  const res = await performFamilySearchHttp(options);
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

export function buildCatalogRequestUrl(params: FsCatalogParams, env: FamilySearchEnv): string {
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  if (params.wiki) {
    const films = resolveCatalogFilmNumbers(params);
    const srsearch = [
      params.query,
      params.title,
      params.subject,
      params.place,
      params.surname,
      params.author,
      ...films,
    ]
      .filter((v): v is string => Boolean(v?.trim()))
      .join(' ')
      .trim();
    const qs = new URLSearchParams({
      action: 'query',
      list: 'search',
      srsearch,
      srlimit: String(params.limit),
      format: 'json',
    });
    if (params.offset !== undefined && params.offset > 0) {
      qs.set('sroffset', String(params.offset));
    }
    return `${webOrigin}/en/wiki/api.php?${qs.toString()}`;
  }
  const qs = new URLSearchParams({ count: String(params.limit) });
  if (params.offset !== undefined && params.offset > 0) {
    qs.set('offset', String(params.offset));
  }
  const queryExpr = buildCatalogSearchQuery(params);
  if (queryExpr) {
    qs.set('query', queryExpr);
  }
  return `${webOrigin}/service/search/catalog/v2/search?${qs.toString()}`;
}

export function buildCatalogItemRequestUrl(catalogId: string, env: FamilySearchEnv): string {
  const safeId = parseCatalogIdTarget(catalogId);
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/service/search/catalog/item/${encodeURIComponent(safeId)}`;
}

export async function runPublicCatalogFetch(
  params: FsCatalogParams,
  env: FamilySearchEnv,
  ctx: RecordCommandContext,
  random?: () => number
): Promise<FsCatalogResult> {
  const url = buildCatalogRequestUrl(params, env);
  const data = await fetchFamilySearchJson({
    url,
    accept: 'application/json',
    ctx,
    allowNoContent: true,
    random,
  });
  return normalizeCatalogResponse(data, params, env, 'public');
}

export async function runPublicCatalogItemFetch(
  catalogId: string,
  env: FamilySearchEnv,
  ctx: RecordCommandContext,
  random?: () => number
): Promise<FsCatalogDetailResult> {
  const safeId = parseCatalogIdTarget(catalogId);
  const url = buildCatalogItemRequestUrl(safeId, env);
  const data = await fetchFamilySearchJson({
    url,
    accept: 'application/json',
    ctx,
    random,
  });
  return normalizeCatalogItemResponse(data, safeId, env, 'public');
}

export function createOAuthTransport(options: {
  readonly env: FamilySearchEnv;
  readonly accessToken: string;
  readonly ctx: RecordCommandContext;
  readonly random?: (() => number) | undefined;
}): FamilySearchTransport {
  const { env, accessToken, ctx, random } = options;
  const endpoints = FAMILYSEARCH_ENDPOINTS[env];

  return {
    mode: 'oauth',
    env,

    async withSession<T>(fn: () => Promise<T>): Promise<T> {
      return await fn();
    },

    async verifyStatus() {
      const data = await fetchFamilySearchJson({
        url: `${endpoints.apiOrigin}/platform/users/current`,
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        random,
      });
      return {
        verified: true,
        authenticated: true,
        user: normalizeCurrentUser(data),
      };
    },

    async getPerson(rawPid: string) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      const attachRedirect = (person: FsPersonResult): FsPersonResult =>
        person.pid === pid ? person : { ...person, requested_pid: pid, redirected_from: pid };
      const tryParseJson = (bytes: Buffer): unknown => {
        if (bytes.length === 0 || looksLikeHtmlErrorPage(bytes)) {
          return undefined;
        }
        try {
          return JSON.parse(bytes.toString('utf8')) as unknown;
        } catch {
          return undefined;
        }
      };

      const res = await performFamilySearchHttp({
        url: `${endpoints.apiOrigin}/platform/tree/persons/${encodedPid}?relatives=true`,
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        allowRedirectOrNotFound: true,
        random,
      });

      if (res.status === 301 || res.status === 302 || res.status === 404 || res.status === 410) {
        let survivingPid = extractForwardedPersonPid({
          requestedPid: pid,
          forwardedIdHeader: res.headers.get('x-entity-forwarded-id'),
          locationHeader: res.headers.get('location'),
          responseUrl: res.url,
          payload: tryParseJson(res.bytes),
        });
        if (!survivingPid) {
          const probeRes = await performFamilySearchHttp({
            url: `${endpoints.apiOrigin}/platform/tree/persons/${encodedPid}`,
            accept: GEDCOMX_JSON_ACCEPT,
            accessToken,
            ctx,
            allowRedirectOrNotFound: true,
            random,
          });
          survivingPid = extractForwardedPersonPid({
            requestedPid: pid,
            forwardedIdHeader: probeRes.headers.get('x-entity-forwarded-id'),
            locationHeader: probeRes.headers.get('location'),
            responseUrl: probeRes.url,
            payload: tryParseJson(probeRes.bytes),
          });
        }
        if (survivingPid) {
          const retryData = await fetchFamilySearchJson({
            url: `${endpoints.apiOrigin}/platform/tree/persons/${encodeURIComponent(survivingPid)}?relatives=true`,
            accept: GEDCOMX_JSON_ACCEPT,
            accessToken,
            ctx,
            random,
          });
          return attachRedirect(normalizePersonResponse(retryData, survivingPid, env, 'oauth'));
        }
        if (res.status === 404 || res.status === 410) {
          throw new FamilySearchError(
            'NOT_FOUND',
            res.status === 410
              ? `FamilySearch resource is retired or gone (HTTP 410): ${res.url}`
              : `FamilySearch resource not found (HTTP 404): ${res.url}`,
            { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
          );
        }
        throw new FamilySearchError(
          'TRANSPORT_ERROR',
          `FamilySearch API returned HTTP ${res.status} for ${res.url}.`,
          { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
        );
      }

      if (res.status === 204 || res.bytes.length === 0) {
        return attachRedirect(normalizePersonResponse({}, pid, env, 'oauth'));
      }
      if (looksLikeHtmlErrorPage(res.bytes)) {
        throw new FamilySearchError(
          'TRANSPORT_ERROR',
          `Expected JSON from ${res.url}, but received an HTML page (HTTP ${res.status}).`,
          { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
        );
      }
      let data: unknown;
      try {
        data = JSON.parse(res.bytes.toString('utf8')) as unknown;
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new FamilySearchError('TRANSPORT_ERROR', `Invalid JSON from ${res.url}: ${detail}`, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        });
      }
      const forwardedPid = extractForwardedPersonPid({
        requestedPid: pid,
        forwardedIdHeader: res.headers.get('x-entity-forwarded-id'),
        locationHeader: res.headers.get('location'),
        responseUrl: res.url,
        payload: data,
      });
      return attachRedirect(normalizePersonResponse(data, forwardedPid ?? pid, env, 'oauth'));
    },

    async getSources(rawPid: string, limit: number) {
      const pid = validatePid(rawPid);
      const data = await fetchFamilySearchJson({
        url: `${endpoints.apiOrigin}/platform/tree/persons/${encodeURIComponent(pid)}/sources`,
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        allowNoContent: true,
        random,
      });
      return normalizeSourcesResponse(data, pid, limit, env, 'oauth');
    },

    async getAncestry(rawPid: string, generations: number) {
      const pid = validatePid(rawPid);
      const qs = new URLSearchParams({
        person: pid,
        generations: String(generations),
        personDetails: 'true',
      });
      const data = await fetchFamilySearchJson({
        url: `${endpoints.apiOrigin}/platform/tree/ancestry?${qs.toString()}`,
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        random,
      });
      return normalizeAncestryResponse(data, pid, generations, env, 'oauth');
    },

    async getMemories(rawPid: string, filterType: FamilySearchMemoryFilter, limit: number) {
      const pid = validatePid(rawPid);
      const data = await fetchFamilySearchJson({
        url: `${endpoints.apiOrigin}/platform/tree/persons/${encodeURIComponent(pid)}/memories`,
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        allowNoContent: true,
        random,
      });
      return normalizeMemoriesResponse(data, pid, filterType, limit, env, 'oauth');
    },

    async downloadMemory(memoryIdOrUrl: string, downloadOptions?: { readonly offset?: number | undefined }) {
      const target = parseMemoryDownloadTarget(memoryIdOrUrl);
      const offset = downloadOptions?.offset ?? 0;
      if (offset !== 0 && target.kind !== 'record_image_ark') {
        throw new FamilySearchError(
          'INVALID_ARGUMENT',
          `Option '--offset' is only supported for historical record image ARKs (ark:/61903/3:1:*).`,
          { exitCode: 2 }
        );
      }

      const downloadResolvedDistUrl = async (
        distUrl: string,
        ark: string | null,
        frameIdentity: DasFrameIdentity
      ) => {
        const distHost = new URL(distUrl).hostname.toLowerCase();
        const isFamilySearchHost = distHost === 'familysearch.org' || distHost.endsWith('.familysearch.org');
        const fileRes = await performFamilySearchHttp({
          url: distUrl,
          accept: '*/*',
          accessToken: isFamilySearchHost ? accessToken : undefined,
          ctx,
          binary: true,
          treatForbiddenAsImageRestricted: true,
          random,
        });
        return {
          sourceUrl: fileRes.url,
          bytes: fileRes.bytes,
          contentType: fileRes.contentType,
          ark,
          dgsNumber: frameIdentity.dgs_number,
          imageNumber: frameIdentity.image_number,
        };
      };

      const tryResolveDasParentIdentity = async (apid: string | null): Promise<DasFrameIdentity> => {
        if (!apid) {
          return { dgs_number: null, image_number: null };
        }
        try {
          const parentsData = await fetchFamilySearchJson({
            url: `${endpoints.webOrigin}/das/v2/${encodeURIComponent(apid)}/parents`,
            accept: 'application/json',
            accessToken,
            ctx,
            treatForbiddenAsImageRestricted: true,
            random,
          });
          const parentInfo = parseDasParentsResponse(parentsData);
          if (parentInfo) {
            return {
              dgs_number: parentInfo.dgs_number,
              image_number: parentInfo.image_number,
            };
          }
        } catch (err: unknown) {
          if (
            err instanceof FamilySearchError &&
            (err.errorCode === 'ANTI_BOT_CHALLENGE' || err.errorCode === 'SESSION_EXPIRED')
          ) {
            throw err;
          }
        }
        return { dgs_number: null, image_number: null };
      };

      const downloadVerifiedRecordImageArk = async (ark: string) => {
        const meta = await fetchFamilySearchJson({
          url: `${endpoints.apiOrigin}/${ark}`,
          accept: GEDCOMX_JSON_ACCEPT,
          accessToken,
          ctx,
          treatForbiddenAsImageRestricted: true,
          random,
        });
        const resolution = resolveRecordImageDownload(meta, ark);
        if (resolution.status === 'restricted') {
          throw new FamilySearchError('IMAGE_RESTRICTED', resolution.reason, {
            exitCode: 1,
            requiresInteractiveHuman: false,
          });
        }
        if (resolution.status === 'unavailable') {
          throw new FamilySearchError('IMAGE_UNAVAILABLE', resolution.reason, {
            exitCode: 1,
            requiresInteractiveHuman: false,
          });
        }
        const nav = extractRecordImageNavigation(meta);
        const frameIdentity = await tryResolveDasParentIdentity(resolution.apid ?? nav.apid);
        return downloadResolvedDistUrl(resolution.distUrl, ark, frameIdentity);
      };

      const downloadVerifiedDasTarget = async (
        dasId: string,
        label: string,
        fallbackIdentity?: DasFrameIdentity,
        ark: string | null = null
      ) => {
        const nodeMeta = await fetchFamilySearchJson({
          url: `${endpoints.webOrigin}/das/v2/${encodeURIComponent(dasId)}`,
          accept: 'application/json',
          accessToken,
          ctx,
          treatForbiddenAsImageRestricted: true,
          random,
        });
        const resolution = resolveDasNodeDownload(nodeMeta, label);
        if (resolution.status === 'restricted') {
          throw new FamilySearchError('IMAGE_RESTRICTED', resolution.reason, {
            exitCode: 1,
            requiresInteractiveHuman: false,
          });
        }
        if (resolution.status === 'unavailable') {
          throw new FamilySearchError('IMAGE_UNAVAILABLE', resolution.reason, {
            exitCode: 1,
            requiresInteractiveHuman: false,
          });
        }
        let frameIdentity = extractDasFrameIdentityFromNode(nodeMeta, fallbackIdentity);
        if (frameIdentity.dgs_number === null || frameIdentity.image_number === null) {
          const parentIdentity = await tryResolveDasParentIdentity(resolution.apid ?? dasId);
          frameIdentity = {
            dgs_number: frameIdentity.dgs_number ?? parentIdentity.dgs_number,
            image_number: frameIdentity.image_number ?? parentIdentity.image_number,
          };
        }
        const resolvedDasArk = ark ?? extractDasNodeArk(nodeMeta);
        return downloadResolvedDistUrl(resolution.distUrl, resolvedDasArk, frameIdentity);
      };

      if (target.kind === 'das_frame_locator') {
        const parsedIdentity = extractDasFrameIdentityFromName(target.frameName);
        return downloadVerifiedDasTarget(target.locator, target.locator, {
          dgs_number: target.dgsNumber,
          image_number: parsedIdentity.image_number,
        });
      }
      if (target.kind === 'das_apid') {
        return downloadVerifiedDasTarget(target.apid, target.apid);
      }
      if (target.kind === 'record_image_ark') {
        if (offset === 0) {
          return downloadVerifiedRecordImageArk(target.ark);
        }
        const meta = await fetchFamilySearchJson({
          url: `${endpoints.apiOrigin}/${target.ark}`,
          accept: GEDCOMX_JSON_ACCEPT,
          accessToken,
          ctx,
          treatForbiddenAsImageRestricted: true,
          random,
        });
        const resolution = resolveRecordImageDownload(meta, target.ark);
        if (resolution.status === 'restricted') {
          throw new FamilySearchError('IMAGE_RESTRICTED', resolution.reason, {
            exitCode: 1,
            requiresInteractiveHuman: false,
          });
        }
        if (resolution.status === 'unavailable') {
          throw new FamilySearchError('IMAGE_UNAVAILABLE', resolution.reason, {
            exitCode: 1,
            requiresInteractiveHuman: false,
          });
        }
        const nav = extractRecordImageNavigation(meta);
        const directAdjacentArk = await resolveAdjacentRecordImageArkByLinks({
          initialArk: target.ark,
          initialNav: nav,
          offset,
          fetchImageMeta: (ark) =>
            fetchFamilySearchJson({
              url: `${endpoints.apiOrigin}/${ark}`,
              accept: GEDCOMX_JSON_ACCEPT,
              accessToken,
              ctx,
              treatForbiddenAsImageRestricted: true,
              random,
            }),
        });
        if (directAdjacentArk) {
          return downloadVerifiedRecordImageArk(directAdjacentArk);
        }

        const sourceApid = resolution.apid ?? nav.apid;
        if (!sourceApid) {
          throw new FamilySearchError(
            'IMAGE_UNAVAILABLE',
            `Cannot resolve adjacent frame (offset ${offset}) for '${target.ark}': image metadata did not expose a DAS APID or prev/next link.`,
            { exitCode: 1, requiresInteractiveHuman: false }
          );
        }
        const parentsData = await fetchFamilySearchJson({
          url: `${endpoints.webOrigin}/das/v2/${encodeURIComponent(sourceApid)}/parents`,
          accept: 'application/json',
          accessToken,
          ctx,
          treatForbiddenAsImageRestricted: true,
          random,
        });
        const parentInfo = parseDasParentsResponse(parentsData);
        if (!parentInfo || parentInfo.image_number === null) {
          throw new FamilySearchError(
            'IMAGE_UNAVAILABLE',
            `Cannot resolve adjacent frame (offset ${offset}) for '${target.ark}': image has no DGS film parent metadata.`,
            { exitCode: 1, requiresInteractiveHuman: false }
          );
        }
        const targetImageNumber = parentInfo.image_number + offset;
        if (targetImageNumber < 1) {
          throw new FamilySearchError(
            'NOT_FOUND',
            `Adjacent frame offset ${offset} from image ${parentInfo.image_number} on DGS ${parentInfo.dgs_number} is before frame 1.`,
            { exitCode: 1, requiresInteractiveHuman: false }
          );
        }
        const childrenData = await fetchFamilySearchJson({
          url: `${endpoints.webOrigin}/das/v2/${encodeURIComponent(`dgs:${parentInfo.dgs_number}`)}/children?pos=${targetImageNumber - 1}&count=1`,
          accept: 'application/json',
          accessToken,
          ctx,
          treatForbiddenAsImageRestricted: true,
          random,
        });
        const targetFrame = parseDasFilmChildrenResponse(childrenData, parentInfo.dgs_number, env)[0];
        if (!targetFrame) {
          throw new FamilySearchError(
            'NOT_FOUND',
            `Frame ${targetImageNumber} (offset ${offset} from image ${parentInfo.image_number}) does not exist on DGS ${parentInfo.dgs_number}.`,
            { exitCode: 1, requiresInteractiveHuman: false }
          );
        }
        return downloadVerifiedDasTarget(
          targetFrame.apid,
          targetFrame.locator,
          {
            dgs_number: parentInfo.dgs_number,
            image_number: targetFrame.image_number,
          },
          targetFrame.ark
        );
      }

      const resolvedArk =
        target.kind === 'memory_ark'
          ? target.ark
          : target.kind === 'artifact_url'
            ? extractArkFromText(target.url)
            : null;

      let artifactUrl: string;
      if (target.kind === 'artifact_url') {
        artifactUrl = target.url;
      } else {
        const metaUrl =
          target.kind === 'memory_id'
            ? `${endpoints.apiOrigin}/platform/memories/memories/${encodeURIComponent(target.memoryId)}`
            : `${endpoints.apiOrigin}/${target.ark}`;
        const meta = await fetchFamilySearchJson({
          url: metaUrl,
          accept: GEDCOMX_JSON_ACCEPT,
          accessToken,
          ctx,
          random,
        });
        const discovered = extractArtifactUrlFromMemoryPayload(meta);
        if (!discovered) {
          const label = target.kind === 'memory_id' ? target.memoryId : target.ark;
          throw new FamilySearchError(
            'NOT_FOUND',
            `No downloadable artifact URL found for memory '${label}'.`
          );
        }
        artifactUrl = assertAllowedFamilySearchUrl(discovered).toString();
      }

      const apiOriginLower = new URL(endpoints.apiOrigin).origin.toLowerCase();
      const sameOrigin = new URL(artifactUrl).origin.toLowerCase() === apiOriginLower;
      const fileRes = await performFamilySearchHttp({
        url: artifactUrl,
        accept: '*/*',
        accessToken: sameOrigin ? accessToken : undefined,
        ctx,
        binary: true,
        random,
      });
      return {
        sourceUrl: fileRes.url,
        bytes: fileRes.bytes,
        contentType: fileRes.contentType,
        ark: resolvedArk,
        dgsNumber: null,
        imageNumber: null,
      };
    },

    async getFilm(
      rawTarget: string,
      filmOptions: { readonly start?: number | undefined; readonly limit: number }
    ) {
      const parsedTarget = parseFilmTarget(rawTarget, env);
      let dgsNumber: string;
      let preloadedFilmNode: DasFilmNodeInfo | null = null;
      let filmApid: string | null = null;
      let currentImageNumber: number | null = null;
      let currentImageArk: string | null = null;
      let prevImageArk: string | null = null;
      let nextImageArk: string | null = null;
      let waypointImageIndex: number | null = null;
      let waypointImageCount: number | null = null;

      switch (parsedTarget.kind) {
        case 'dgs': {
          dgsNumber = parsedTarget.dgsNumber;
          break;
        }
        case 'image_ark': {
          currentImageArk = parsedTarget.ark;
          const imgMeta = await fetchFamilySearchJson({
            url: `${endpoints.apiOrigin}/${parsedTarget.ark}`,
            accept: GEDCOMX_JSON_ACCEPT,
            accessToken,
            ctx,
            allowNoContent: true,
            treatForbiddenAsImageRestricted: true,
            resourceLabel: parsedTarget.ark,
            random,
          });
          const resolution = resolveRecordImageDownload(imgMeta, parsedTarget.ark);
          if (resolution.status === 'restricted') {
            throw new FamilySearchError('IMAGE_RESTRICTED', resolution.reason, {
              exitCode: 1,
              requiresInteractiveHuman: false,
            });
          }
          const nav = extractRecordImageNavigation(imgMeta);
          prevImageArk = nav.prev_image_ark;
          nextImageArk = nav.next_image_ark;
          waypointImageIndex = nav.waypoint_image_index;
          waypointImageCount = nav.waypoint_image_count;
          if (!nav.apid) {
            throw new FamilySearchError(
              'IMAGE_UNAVAILABLE',
              `Image '${parsedTarget.ark}' did not expose a DAS APID to resolve its parent DGS film.`,
              { exitCode: 1, requiresInteractiveHuman: false }
            );
          }
          const parentsData = await fetchFamilySearchJson({
            url: `${endpoints.webOrigin}/das/v2/${encodeURIComponent(nav.apid)}/parents`,
            accept: 'application/json',
            accessToken,
            ctx,
            allowNoContent: true,
            treatForbiddenAsImageRestricted: true,
            resourceLabel: parsedTarget.ark,
            random,
          });
          const parentInfo = parseDasParentsResponse(parentsData);
          if (!parentInfo) {
            throw new FamilySearchError(
              'IMAGE_UNAVAILABLE',
              `Image '${parsedTarget.ark}' did not expose a parent DGS film in DAS metadata.`,
              { exitCode: 1, requiresInteractiveHuman: false }
            );
          }
          dgsNumber = parentInfo.dgs_number;
          filmApid = parentInfo.film_apid;
          currentImageNumber = parentInfo.image_number;
          break;
        }
        case 'das_apid': {
          const apidNodeData = await fetchFamilySearchJson({
            url: `${endpoints.webOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}`,
            accept: 'application/json',
            accessToken,
            ctx,
            allowNoContent: true,
            treatForbiddenAsImageRestricted: true,
            resourceLabel: parsedTarget.apid,
            random,
          });
          const apidError = classifyDasErrorPayload(apidNodeData, parsedTarget.apid);
          if (apidError) {
            throw new FamilySearchError(apidError.errorCode, apidError.message, {
              exitCode: 1,
              requiresInteractiveHuman: false,
              hint: apidError.hint,
              ...(apidError.status !== undefined ? { status: apidError.status } : {}),
            });
          }
          const classification = classifyDasApidNode(apidNodeData, parsedTarget.apid);
          switch (classification.kind) {
            case 'film_container': {
              dgsNumber = classification.dgsNumber;
              preloadedFilmNode = classification.filmNode;
              filmApid = classification.filmNode.film_apid;
              break;
            }
            case 'apid_container': {
              const start = filmOptions.start ?? 1;
              const childrenData = await fetchFamilySearchJson({
                url: `${endpoints.webOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}/children?pos=${start - 1}&count=${filmOptions.limit}`,
                accept: 'application/json',
                accessToken,
                ctx,
                allowNoContent: true,
                treatForbiddenAsImageRestricted: true,
                resourceLabel: parsedTarget.apid,
                random,
              });
              const discoveredDgs = extractDgsNumberFromDasChildren(childrenData);
              const fetchedFrames = parseDasFilmChildrenResponse(childrenData, discoveredDgs, env, {
                parentRestricted: classification.restricted,
                filmApid: classification.filmApid,
              });
              assertDasFilmFramesAvailable({
                dgsNumber: discoveredDgs,
                filmApid: classification.filmApid,
                totalImages: classification.totalImages,
                start,
                fetchedFrames,
                childrenData,
              });
              return assembleFilmResult({
                dgsNumber: discoveredDgs,
                filmApid: classification.filmApid,
                totalImages: classification.totalImages,
                start,
                limit: filmOptions.limit,
                fetchedFrames,
                filmRestricted: classification.restricted,
                currentImageNumber: null,
                currentImageArk: null,
                prevImageArk: null,
                nextImageArk: null,
                waypointImageIndex: null,
                waypointImageCount: null,
                env,
                transport: 'oauth',
              });
            }
            case 'frame_with_dgs': {
              dgsNumber = classification.dgsNumber;
              currentImageNumber = classification.imageNumber;
              currentImageArk = classification.currentImageArk;
              break;
            }
            case 'needs_parent_lookup': {
              currentImageArk = classification.currentImageArk;
              const parentsData = await fetchFamilySearchJson({
                url: `${endpoints.webOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}/parents`,
                accept: 'application/json',
                accessToken,
                ctx,
                allowNoContent: true,
                treatForbiddenAsImageRestricted: true,
                resourceLabel: parsedTarget.apid,
                random,
              });
              const parentInfo = parseDasParentsResponse(parentsData);
              if (!parentInfo) {
                throw buildDasApidUnresolvableError(parsedTarget.apid);
              }
              dgsNumber = parentInfo.dgs_number;
              filmApid = parentInfo.film_apid;
              currentImageNumber = parentInfo.image_number;
              break;
            }
            default: {
              const _exhaustiveClassification: never = classification;
              throw new Error(`Unhandled DAS APID classification: ${String(_exhaustiveClassification)}`);
            }
          }
          break;
        }
        default: {
          const _exhaustiveTarget: never = parsedTarget;
          throw new Error(`Unhandled film target: ${String(_exhaustiveTarget)}`);
        }
      }

      const encodedDgs = encodeURIComponent(`dgs:${dgsNumber}`);
      const dgsLabel = `dgs:${dgsNumber}`;
      let filmNode: DasFilmNodeInfo;
      if (preloadedFilmNode) {
        filmNode = preloadedFilmNode;
      } else {
        const nodeData = await fetchFamilySearchJson({
          url: `${endpoints.webOrigin}/das/v2/${encodedDgs}`,
          accept: 'application/json',
          accessToken,
          ctx,
          allowNoContent: true,
          treatForbiddenAsImageRestricted: true,
          resourceLabel: dgsLabel,
          random,
        });
        assertDasFilmNodeAccessible(nodeData, dgsNumber);
        filmNode = parseDasFilmNodeResponse(nodeData, dgsNumber);
      }
      const start =
        filmOptions.start ?? (currentImageNumber !== null ? Math.max(1, currentImageNumber - 1) : 1);
      const fetchCount =
        currentImageNumber !== null && filmOptions.start === undefined
          ? Math.max(filmOptions.limit, 3)
          : filmOptions.limit;
      const childrenData = await fetchFamilySearchJson({
        url: `${endpoints.webOrigin}/das/v2/${encodedDgs}/children?pos=${start - 1}&count=${fetchCount}`,
        accept: 'application/json',
        accessToken,
        ctx,
        allowNoContent: true,
        treatForbiddenAsImageRestricted: true,
        resourceLabel: dgsLabel,
        random,
      });
      const fetchedFrames = parseDasFilmChildrenResponse(childrenData, filmNode.dgs_number, env, {
        parentRestricted: filmNode.restricted,
      });
      assertDasFilmFramesAvailable({
        dgsNumber: filmNode.dgs_number,
        filmApid: filmNode.film_apid ?? filmApid,
        totalImages: filmNode.total_images,
        start,
        fetchedFrames,
        childrenData,
      });

      return assembleFilmResult({
        dgsNumber: filmNode.dgs_number,
        filmApid: filmNode.film_apid ?? filmApid,
        totalImages: filmNode.total_images,
        start,
        limit: filmOptions.limit,
        fetchedFrames,
        filmRestricted: filmNode.restricted,
        currentImageNumber,
        currentImageArk,
        prevImageArk,
        nextImageArk,
        waypointImageIndex,
        waypointImageCount,
        env,
        transport: 'oauth',
      });
    },

    async search(params: FsSearchParams) {
      const qs = buildSearchQueryParams(params);
      const isTree = params.scope === 'tree';
      const url = isTree
        ? `${endpoints.apiOrigin}/platform/tree/search?${qs.toString()}`
        : `${endpoints.webOrigin}/service/search/hr/v2/personas?${qs.toString()}`;
      const data = await fetchFamilySearchJson({
        url,
        accept: isTree ? GEDCOMX_ATOM_ACCEPT : 'application/json',
        accessToken,
        ctx,
        allowNoContent: true,
        random,
      });
      return normalizeSearchResponse(data, params, env, 'oauth');
    },

    async getRecord(arkOrUrl: string) {
      const { ark, canonicalUrl } = parseRecordTarget(arkOrUrl, env);
      const currentYear = new Date(ctx.nowMs()).getUTCFullYear();
      const data = await fetchFamilySearchJson({
        url: buildRecordRequestUrl(ark, endpoints.apiOrigin),
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        random,
      });
      return normalizeRecordResponse(data, ark, canonicalUrl, 'oauth', currentYear);
    },

    async searchCatalog(params: FsCatalogParams) {
      const url = buildCatalogRequestUrl(params, env);
      const data = await fetchFamilySearchJson({
        url,
        accept: 'application/json',
        accessToken,
        ctx,
        allowNoContent: true,
        random,
      });
      return normalizeCatalogResponse(data, params, env, 'oauth');
    },

    async getCatalogItem(catalogId: string) {
      const safeId = parseCatalogIdTarget(catalogId);
      const url = buildCatalogItemRequestUrl(safeId, env);
      const data = await fetchFamilySearchJson({
        url,
        accept: 'application/json',
        accessToken,
        ctx,
        random,
      });
      return normalizeCatalogItemResponse(data, safeId, env, 'oauth');
    },
  };
}
