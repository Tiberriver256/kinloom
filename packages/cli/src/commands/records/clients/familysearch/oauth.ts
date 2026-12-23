import crypto from 'node:crypto';
import http from 'node:http';
import { CliValidationError } from '../../../../errors.js';
import {
  AntiBotChallengeError,
  DEFAULT_USER_AGENT,
  defaultExecFile,
  httpRequest,
  looksLikeHtmlErrorPage,
} from '../../runtime/http.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import { type DasFrameIdentity, parseFilmTarget, resolveFamilySearchFilm } from './dasFilm.js';
import { runFamilySearchDownloadWorkflow } from './downloadWorkflow.js';
import { normalizeMemoriesResponse } from './gedcomx/memories.js';
import { normalizeCurrentUser, normalizePersonResponse } from './gedcomx/personAndUser.js';
import { normalizeRecordResponse } from './gedcomx/records.js';
import { normalizeSearchResponse } from './gedcomx/search.js';
import { normalizeAncestryResponse, normalizeSourcesResponse } from './gedcomx/sourcesAndAncestry.js';
import {
  buildRecordRequestUrl,
  extractForwardedPersonPid,
  parseRecordTarget,
  validatePid,
} from './identifiers.js';
import {
  normalizeCatalogItemResponse,
  normalizeCatalogResponse,
  parseCatalogIdTarget,
} from './marcCatalog.js';
import { performFamilySearchNodeHttp } from './nodeHttp.js';
import { detectFamilySearchChallenge } from './rateLimitAndBinary.js';
import { buildCatalogSearchQuery, buildSearchQueryParams, resolveCatalogFilmNumbers } from './searchQuery.js';
import { assertInteractiveHuman, saveSession } from './session.js';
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
  return performFamilySearchNodeHttp(options);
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
      return normalizeMemoriesResponse({
        payload: data,
        pid,
        filterType,
        limit,
        env,
        transport: 'oauth',
      });
    },

    async downloadMemory(memoryIdOrUrl: string, downloadOptions?: { readonly offset?: number | undefined }) {
      const apiOriginLower = new URL(endpoints.apiOrigin).origin.toLowerCase();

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

      return runFamilySearchDownloadWorkflow({
        memoryIdOrUrl,
        downloadOptions,
        env,
        imageMetaOrigin: endpoints.apiOrigin,
        dasOrigin: endpoints.webOrigin,
        memoryMetaOrigin: endpoints.apiOrigin,
        imageMetaAccept: GEDCOMX_JSON_ACCEPT,
        dasAccept: 'application/json',
        memoryMetaAccept: GEDCOMX_JSON_ACCEPT,
        withContext: (fn) => fn(undefined),
        fetchImageMetaJson: (_context, { url, accept }) =>
          fetchFamilySearchJson({
            url,
            accept,
            accessToken,
            ctx,
            treatForbiddenAsImageRestricted: true,
            random,
          }),
        fetchMemoryMetaJson: (_context, { url, accept }) =>
          fetchFamilySearchJson({
            url,
            accept,
            accessToken,
            ctx,
            random,
          }),
        downloadVerifiedImage: (_context, { distUrl, ark, frameIdentity }) =>
          downloadResolvedDistUrl(distUrl, ark, frameIdentity),
        downloadArtifactUrl: async (_context, { url, ark }) => {
          const sameOrigin = new URL(url).origin.toLowerCase() === apiOriginLower;
          const fileRes = await performFamilySearchHttp({
            url,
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
            ark,
            dgsNumber: null,
            imageNumber: null,
          };
        },
      });
    },

    async getFilm(
      rawTarget: string,
      filmOptions: { readonly start?: number | undefined; readonly limit: number }
    ) {
      const parsedTarget = parseFilmTarget(rawTarget, env);
      return resolveFamilySearchFilm({
        parsedTarget,
        filmOptions,
        env,
        transport: 'oauth',
        imageMetaOrigin: endpoints.apiOrigin,
        dasOrigin: endpoints.webOrigin,
        imageMetaAccept: GEDCOMX_JSON_ACCEPT,
        dasAccept: 'application/json',
        fetchJson: ({ url, accept, resourceLabel }) =>
          fetchFamilySearchJson({
            url,
            accept,
            accessToken,
            ctx,
            allowNoContent: true,
            treatForbiddenAsImageRestricted: true,
            resourceLabel,
            random,
          }),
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
