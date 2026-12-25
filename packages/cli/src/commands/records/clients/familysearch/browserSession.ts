import { waitForTerminalEnter } from '../../runtime/cdp.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import { ensureBridgeRunning, isBridgeDisabled } from './bridge.js';
import {
  assertBrowserNotChallengedOrSignedOut,
  buildCurrentUserFallbacks,
  fetchBrowserJsonWithServiceFallback,
  GEDCOMX_JSON_ACCEPT,
  type RateLimitRetryOptions,
  runWithTransientBrowserRetry,
} from './browserFetch.js';
import {
  DEFAULT_CDP_CONNECT_TIMEOUT_MS,
  formatStoredCdpTarget,
  parseCdpTarget,
  resolveCdpEndpoint,
} from './cdpDiscovery.js';
import { isExplicitlySignedOutUserPayload, normalizeCurrentUser } from './gedcomx/personAndUser.js';
import { defaultHeadedBrowserFactory, isReusableFamilySearchPageUrl } from './playwrightLifecycle.js';
import {
  assertInteractiveHuman,
  INTERACTIVE_LOGIN_ACTION,
  resolveBrowserProfileDir,
  saveSession,
} from './session.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchOverrides,
  type FamilySearchUserSummary,
  type HeadedBrowserFactory,
  type HeadedBrowserHandle,
  type StoredBrowserSession,
} from './types.js';

const defaultWaitForEnter = waitForTerminalEnter;

export interface BrowserSessionRunner {
  readonly env: FamilySearchEnv;
  readonly endpoints: (typeof FAMILYSEARCH_ENDPOINTS)[FamilySearchEnv];
  readonly timeoutMs: number;
  readonly retryOpts: RateLimitRetryOptions;
  readonly ctx: RecordCommandContext;
  readonly overrides: FamilySearchOverrides | undefined;
  withSession<T>(fn: () => Promise<T>): Promise<T>;
  withAuthenticatedPage<T>(fn: (handle: HeadedBrowserHandle) => Promise<T>): Promise<T>;
  fetchJsonViaBrowser(
    handle: HeadedBrowserHandle,
    url: string,
    accept: string,
    allowNoContent?: boolean
  ): Promise<unknown>;
}

export async function acquireBrowserHandle(options: {
  readonly env: FamilySearchEnv;
  readonly profileDir: string;
  readonly storedCdpSetting: string | undefined;
  readonly timeoutMs: number;
  readonly ctx: RecordCommandContext;
  readonly overrides: FamilySearchOverrides | undefined;
}): Promise<HeadedBrowserHandle> {
  const { env, profileDir, storedCdpSetting, timeoutMs, ctx, overrides } = options;
  const endpoints = FAMILYSEARCH_ENDPOINTS[env];
  if (storedCdpSetting && !overrides?.browserFactory && !isBridgeDisabled(ctx.env)) {
    return ensureBridgeRunning({
      env: ctx.env,
      familySearchEnv: env,
      cdpTarget: storedCdpSetting,
      spawnDaemon: overrides?.bridgeSpawner,
      validateBeforeSpawn: () => {
        resolveCdpEndpoint(storedCdpSetting, { env: ctx.env });
      },
    });
  }
  const factory: HeadedBrowserFactory = overrides?.browserFactory ?? defaultHeadedBrowserFactory;
  const resolvedCdpUrl = storedCdpSetting
    ? resolveCdpEndpoint(storedCdpSetting, { env: ctx.env })
    : undefined;
  const connectTimeoutMs = resolvedCdpUrl ? Math.max(timeoutMs, DEFAULT_CDP_CONNECT_TIMEOUT_MS) : timeoutMs;
  return factory({
    env: ctx.env,
    profileDir,
    cdpUrl: resolvedCdpUrl,
    webOrigin: endpoints.webOrigin,
    timeoutMs: connectTimeoutMs,
  });
}

export async function runBrowserLogin(options: {
  readonly env: FamilySearchEnv;
  readonly cdpUrl?: string | undefined;
  readonly timeoutMs: number;
  readonly ctx: RecordCommandContext;
  readonly overrides?: FamilySearchOverrides | undefined;
}): Promise<{ readonly session: StoredBrowserSession; readonly sessionPath: string }> {
  const { ctx, overrides } = options;
  assertInteractiveHuman(
    ctx.env,
    'Cannot start interactive FamilySearch browser login in a non-interactive environment.',
    overrides?.isInteractive
  );

  const rawCdpUrl = options.cdpUrl?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim() || undefined;
  const cdpTarget = rawCdpUrl ? parseCdpTarget(rawCdpUrl) : undefined;
  const storedCdpUrl = cdpTarget ? formatStoredCdpTarget(cdpTarget) : undefined;
  const profileDir = resolveBrowserProfileDir(ctx.env);
  const endpoints = FAMILYSEARCH_ENDPOINTS[options.env];

  const handle = await acquireBrowserHandle({
    env: options.env,
    profileDir,
    storedCdpSetting: storedCdpUrl,
    timeoutMs: options.timeoutMs,
    ctx,
    overrides,
  });

  try {
    const shouldNavigate =
      handle.kind !== 'cdp' ||
      !isReusableFamilySearchPageUrl((await handle.currentState()).url, endpoints.webOrigin);
    if (shouldNavigate) {
      await handle.goto(`${endpoints.webOrigin}/tree/overview`, options.timeoutMs);
    }
    ctx.io.stderr(
      'A visible browser window is open at FamilySearch. Sign in manually (including any MFA or verification prompt), then return to this terminal.'
    );
    const waitFn = overrides?.waitForEnter ?? defaultWaitForEnter;
    await waitFn('Press Enter after completing FamilySearch sign-in in the browser window: ');

    const state = await handle.currentState();
    assertBrowserNotChallengedOrSignedOut(state.url, state.html);

    let user: FamilySearchUserSummary | undefined;
    try {
      const userResult = await fetchBrowserJsonWithServiceFallback(
        handle,
        {
          primaryUrl: `${endpoints.webOrigin}/platform/users/current`,
          primaryAccept: GEDCOMX_JSON_ACCEPT,
          fallbackUrls: buildCurrentUserFallbacks(endpoints.webOrigin),
          fallbackNotFoundIsAuthError: true,
        },
        options.timeoutMs,
        { sleepFn: ctx.sleepFn, nowMs: ctx.nowMs, random: overrides?.random }
      );
      if (isExplicitlySignedOutUserPayload(userResult.data)) {
        throw new FamilySearchError(
          'SESSION_EXPIRED',
          'FamilySearch browser session is signed out. Sign in interactively in a visible browser with `kinloom familysearch login --mode browser`.',
          {
            exitCode: 1,
            requiresInteractiveHuman: true,
            status: 401,
            actionRequired: INTERACTIVE_LOGIN_ACTION,
          }
        );
      }
      user = normalizeCurrentUser(userResult.data);
    } catch (err: unknown) {
      if (
        err instanceof FamilySearchError &&
        (err.errorCode === 'SESSION_EXPIRED' ||
          err.errorCode === 'ANTI_BOT_CHALLENGE' ||
          err.errorCode === 'UNSUPPORTED_HOST')
      ) {
        throw err;
      }
      // Best-effort user metadata lookup.
    }

    const session: StoredBrowserSession = {
      schema: 1,
      mode: 'browser',
      env: options.env,
      profile_dir: storedCdpUrl ? undefined : profileDir,
      cdp_url: storedCdpUrl,
      authenticated_at: new Date(ctx.nowMs()).toISOString(),
      user,
    };
    const sessionPath = saveSession(ctx.env, session);
    return { session, sessionPath };
  } finally {
    await handle.close();
  }
}

export function createBrowserSessionRunner(options: {
  readonly env: FamilySearchEnv;
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly ctx: RecordCommandContext;
  readonly overrides?: FamilySearchOverrides | undefined;
}): BrowserSessionRunner {
  const { env, ctx, overrides } = options;
  const endpoints = FAMILYSEARCH_ENDPOINTS[env];
  const timeoutMs = options.timeoutMs ?? 30_000;
  const profileDir = options.profileDir ?? resolveBrowserProfileDir(ctx.env);
  const cdpTarget = options.cdpUrl ? parseCdpTarget(options.cdpUrl) : undefined;
  const storedCdpSetting = cdpTarget ? formatStoredCdpTarget(cdpTarget) : undefined;

  const retryOpts: RateLimitRetryOptions = {
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
    random: overrides?.random,
  };

  let activeHandle: HeadedBrowserHandle | null = null;

  async function withAuthenticatedPage<T>(fn: (handle: HeadedBrowserHandle) => Promise<T>): Promise<T> {
    if (activeHandle) {
      return await fn(activeHandle);
    }
    const handle = await acquireBrowserHandle({
      env,
      profileDir,
      storedCdpSetting,
      timeoutMs,
      ctx,
      overrides,
    });
    try {
      if (handle.kind === 'cdp') {
        const current = await runWithTransientBrowserRetry(() => handle.currentState(), retryOpts);
        if (isReusableFamilySearchPageUrl(current.url, endpoints.webOrigin)) {
          assertBrowserNotChallengedOrSignedOut(current.url, current.html);
          return await fn(handle);
        }
      }
      const landing = await runWithTransientBrowserRetry(
        () => handle.goto(`${endpoints.webOrigin}/tree/overview`, timeoutMs),
        retryOpts
      );
      assertBrowserNotChallengedOrSignedOut(landing.url, landing.html);
      return await fn(handle);
    } finally {
      await handle.close();
    }
  }

  async function withSession<T>(fn: () => Promise<T>): Promise<T> {
    if (activeHandle) {
      return await fn();
    }
    return withAuthenticatedPage(async (handle) => {
      activeHandle = handle;
      try {
        return await fn();
      } finally {
        activeHandle = null;
      }
    });
  }

  async function fetchJsonViaBrowser(
    handle: HeadedBrowserHandle,
    url: string,
    accept: string,
    allowNoContent = false
  ): Promise<unknown> {
    const result = await fetchBrowserJsonWithServiceFallback(
      handle,
      {
        primaryUrl: url,
        primaryAccept: accept,
        fallbackUrls: [],
        allowNoContent,
        webOrigin: endpoints.webOrigin,
      },
      timeoutMs,
      retryOpts
    );
    return result.data;
  }

  return {
    env,
    endpoints,
    timeoutMs,
    retryOpts,
    ctx,
    overrides,
    withSession,
    withAuthenticatedPage,
    fetchJsonViaBrowser,
  };
}
