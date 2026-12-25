import crypto from 'node:crypto';
import http from 'node:http';
import { CliValidationError } from '../../../../errors.js';
import {
  AntiBotChallengeError,
  DEFAULT_USER_AGENT,
  defaultExecFile,
  httpRequest,
} from '../../runtime/http.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import { createOAuthTransport } from './oauthTransport.js';
import { detectFamilySearchChallenge } from './rateLimitAndBinary.js';
import { assertInteractiveHuman, saveSession } from './session.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_URL_POLICY,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchOverrides,
  type FamilySearchUserSummary,
  type OAuthCallbackResult,
  type StoredOAuthSession,
} from './types.js';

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
