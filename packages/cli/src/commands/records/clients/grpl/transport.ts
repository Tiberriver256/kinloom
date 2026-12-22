import {
  CdpEndpointError,
  DEFAULT_CDP_CONNECT_TIMEOUT_MS,
  ensurePrivateDir,
  formatStoredCdpTarget,
  loadOptionalPlaywrightHeaded,
  type PlaywrightContextLike,
  type PlaywrightHeadedModule,
  type PlaywrightPageLike,
  parseCdpTargetSpec,
  resolveLocalhostCdpEndpoint,
} from '../../runtime/cdp.js';
import { DEFAULT_USER_AGENT, httpRequest } from '../../runtime/http.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import {
  ensureGrplBridgeRunning,
  GRPL_DEFAULT_BRIDGE_IDLE_TIMEOUT_MS,
  isGrplBridgeDisabled,
} from './bridge.js';
import {
  assertAllowedGrplUrl,
  assertGrplNotGated,
  detectGrplBanGate,
  isGrplPageAuthenticated,
} from './parsers.js';
import {
  assertGrplInteractiveHuman,
  loadGrplSession,
  normalizeGrplCookieHeader,
  resolveGrplProfileDir,
  saveGrplSession,
} from './session.js';
import {
  GRPL_AUTH_LANDING_URL,
  GRPL_DEFAULT_MIN_INTERVAL_MS,
  GRPL_DEFAULT_TIMEOUT_MS,
  GRPL_INTERACTIVE_AUTH_ACTION,
  GRPL_ORIGIN,
  GRPL_URL_POLICY,
  type GrplBrowserFactory,
  type GrplBrowserFetchResponse,
  type GrplBrowserHandle,
  type GrplCommandOverrides,
  GrplError,
  type StoredGrplSession,
} from './types.js';

function rethrowCdpError(err: unknown): never {
  if (err instanceof CdpEndpointError) {
    throw new GrplError(err.code, err.message, {
      exitCode: err.exitCode,
      requiresInteractiveHuman: false,
    });
  }
  throw err;
}

export function resolveGrplCdpEndpoint(rawUrl: string, env: NodeJS.ProcessEnv): string {
  try {
    return resolveLocalhostCdpEndpoint(rawUrl, { env });
  } catch (err: unknown) {
    rethrowCdpError(err);
  }
}

export function isReusableGrplTabUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.toLowerCase() === 'digital.grpl.org' && !detectGrplBanGate(rawUrl, '');
  } catch {
    return false;
  }
}

function wrapGrplPlaywrightPage(options: {
  readonly kind: 'persistent' | 'cdp';
  readonly page: PlaywrightPageLike;
  readonly context: PlaywrightContextLike;
  readonly closeTarget: () => Promise<void>;
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
  readonly onDisconnected?: ((listener: () => void) => void) | undefined;
}): GrplBrowserHandle {
  const { page, context, closeTarget } = options;
  let queueTail: Promise<void> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queueTail.then(work, work);
    queueTail = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  return {
    kind: options.kind,
    profileDir: options.profileDir,
    cdpUrl: options.cdpUrl,
    onDisconnected: options.onDisconnected,

    async goto(url: string, timeoutMs: number) {
      assertAllowedGrplUrl(url);
      return enqueue(async () => {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        return { url: page.url(), html: await page.content() };
      });
    },

    async currentState() {
      return enqueue(async () => ({
        url: page.url(),
        html: await page.content(),
      }));
    },

    async hasCookie(name: string) {
      return enqueue(async () => {
        if (typeof context.cookies === 'function') {
          const cookies = await context.cookies([GRPL_ORIGIN]);
          return cookies.some((c) => c.name === name && c.value.trim().length > 0);
        }
        return false;
      });
    },

    async fetchInContext(
      url: string,
      acceptHeader: string,
      timeoutMs: number
    ): Promise<GrplBrowserFetchResponse> {
      assertAllowedGrplUrl(url);
      return enqueue(() =>
        page.evaluate(
          async (req: { readonly url: string; readonly accept: string; readonly timeoutMs: number }) => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), req.timeoutMs);
            try {
              const response = await fetch(req.url, {
                method: 'GET',
                credentials: 'include',
                headers: { Accept: req.accept },
                signal: controller.signal,
              });
              const buf = new Uint8Array(await response.arrayBuffer());
              let binary = '';
              const chunk = 0x8000;
              for (let i = 0; i < buf.length; i += chunk) {
                binary += String.fromCharCode(...buf.subarray(i, i + chunk));
              }
              return {
                status: response.status,
                url: response.url || req.url,
                contentType: response.headers.get('content-type') ?? 'application/octet-stream',
                bodyBase64: btoa(binary),
                cfMitigated: response.headers.get('cf-mitigated'),
                retryAfter: response.headers.get('retry-after'),
                location: response.headers.get('location'),
              };
            } finally {
              clearTimeout(timer);
            }
          },
          { url, accept: acceptHeader, timeoutMs }
        )
      );
    },

    async close() {
      await closeTarget();
    },
  };
}

export async function defaultGrplBrowserFactory(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly profileDir: string;
  readonly cdpUrl?: string | undefined;
  readonly timeoutMs: number;
  readonly loadPlaywright?: (() => Promise<PlaywrightHeadedModule>) | undefined;
}): Promise<GrplBrowserHandle> {
  let playwrightMod: PlaywrightHeadedModule;
  try {
    playwrightMod = await loadOptionalPlaywrightHeaded(options.loadPlaywright);
  } catch (err: unknown) {
    rethrowCdpError(err);
  }

  if (options.cdpUrl) {
    const safeCdp = resolveGrplCdpEndpoint(options.cdpUrl, options.env);
    const connectTimeoutMs = Math.max(options.timeoutMs, DEFAULT_CDP_CONNECT_TIMEOUT_MS);
    const browser = await playwrightMod.chromium.connectOverCDP(safeCdp, { timeout: connectTimeoutMs });
    const contexts = browser.contexts();
    let reused: { readonly context: PlaywrightContextLike; readonly page: PlaywrightPageLike } | undefined;
    for (const candidateContext of contexts) {
      const match = candidateContext.pages().find((p) => isReusableGrplTabUrl(p.url()));
      if (match) {
        reused = { context: candidateContext, page: match };
        break;
      }
    }
    const onDisconnected =
      typeof browser.on === 'function'
        ? (listener: () => void): void => {
            browser.on?.('disconnected', listener);
          }
        : undefined;

    if (reused) {
      return wrapGrplPlaywrightPage({
        kind: 'cdp',
        cdpUrl: safeCdp,
        context: reused.context,
        page: reused.page,
        onDisconnected,
        closeTarget: async () => {
          await browser.close();
        },
      });
    }

    const context = contexts[0] ?? (await browser.newContext());
    const tempPage = await context.newPage();
    return wrapGrplPlaywrightPage({
      kind: 'cdp',
      cdpUrl: safeCdp,
      context,
      page: tempPage,
      onDisconnected,
      closeTarget: async () => {
        try {
          await tempPage.close();
        } finally {
          await browser.close();
        }
      },
    });
  }

  ensurePrivateDir(options.profileDir);
  const context = await playwrightMod.chromium.launchPersistentContext(options.profileDir, {
    headless: false,
    args: ['--no-first-run', '--no-default-browser-check'],
    timeout: options.timeoutMs,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  return wrapGrplPlaywrightPage({
    kind: 'persistent',
    profileDir: options.profileDir,
    context,
    page,
    closeTarget: async () => {
      await context.close();
    },
  });
}

async function acquireGrplBrowserHandle(options: {
  readonly cdpSetting: string | undefined;
  readonly profileDir: string;
  readonly timeoutMs: number;
  readonly idleTimeoutMs?: number | undefined;
  readonly ctx: RecordCommandContext;
  readonly overrides: GrplCommandOverrides | undefined;
}): Promise<GrplBrowserHandle> {
  const { cdpSetting, profileDir, timeoutMs, ctx, overrides } = options;
  if (cdpSetting && !overrides?.browserFactory && !isGrplBridgeDisabled(ctx.env)) {
    return ensureGrplBridgeRunning({
      env: ctx.env,
      cdpTarget: cdpSetting,
      idleTimeoutMs: options.idleTimeoutMs,
      spawnDaemon: overrides?.bridgeSpawner,
      validateBeforeSpawn: () => {
        resolveGrplCdpEndpoint(cdpSetting, ctx.env);
      },
      sleepFn: ctx.sleepFn,
    });
  }
  const factory: GrplBrowserFactory = overrides?.browserFactory ?? defaultGrplBrowserFactory;
  const resolvedCdpUrl = cdpSetting ? resolveGrplCdpEndpoint(cdpSetting, ctx.env) : undefined;
  return factory({
    env: ctx.env,
    profileDir,
    cdpUrl: resolvedCdpUrl,
    timeoutMs: resolvedCdpUrl ? Math.max(timeoutMs, DEFAULT_CDP_CONNECT_TIMEOUT_MS) : timeoutMs,
  });
}

export async function runGrplInteractiveAuth(options: {
  readonly cdpUrl?: string | undefined;
  readonly daemon: boolean;
  readonly idleTimeoutMs?: number | undefined;
  readonly timeoutMs: number;
  readonly ctx: RecordCommandContext;
  readonly overrides?: GrplCommandOverrides | undefined;
}): Promise<{
  readonly session: StoredGrplSession;
  readonly sessionPath: string;
  readonly hasSessionCookie: boolean;
  readonly bridgeActive: boolean;
}> {
  const { ctx, overrides } = options;
  assertGrplInteractiveHuman(
    ctx.env,
    'Cannot run interactive GRPL browser authentication in a non-interactive environment.',
    overrides?.isInteractive
  );

  const rawCdp = options.cdpUrl?.trim() || ctx.env['KINLOOM_GRPL_CDP_URL']?.trim() || undefined;
  let storedCdpUrl: string | undefined;
  if (rawCdp) {
    try {
      storedCdpUrl = formatStoredCdpTarget(parseCdpTargetSpec(rawCdp));
    } catch (err: unknown) {
      rethrowCdpError(err);
    }
  }
  const profileDir = resolveGrplProfileDir(ctx.env);

  const handle = await acquireGrplBrowserHandle({
    cdpSetting: storedCdpUrl,
    profileDir,
    timeoutMs: options.timeoutMs,
    idleTimeoutMs: options.idleTimeoutMs ?? GRPL_DEFAULT_BRIDGE_IDLE_TIMEOUT_MS,
    ctx,
    overrides,
  });

  try {
    const initial = await handle.currentState();
    const alreadyReady =
      isGrplPageAuthenticated(initial.url, initial.html) && (await handle.hasCookie('collectiveaccess'));
    if (!alreadyReady) {
      if (!isReusableGrplTabUrl(initial.url)) {
        await handle.goto(GRPL_AUTH_LANDING_URL, options.timeoutMs);
      }
      ctx.io.stderr(
        `A visible browser window is open at ${GRPL_AUTH_LANDING_URL}. Complete any /Ban/confirm or Cloudflare check manually in the browser window.`
      );
      if (overrides?.waitForEnter) {
        await overrides.waitForEnter('Press Enter after GRPL Digital Collections finishes loading: ');
      } else {
        const pollMs = Math.max(10, overrides?.authPollIntervalMs ?? 1_000);
        const deadline = ctx.nowMs() + options.timeoutMs;
        while (ctx.nowMs() < deadline) {
          const state = await handle.currentState();
          const hasCookie = await handle.hasCookie('collectiveaccess');
          if (isGrplPageAuthenticated(state.url, state.html) && hasCookie) {
            break;
          }
          await ctx.sleepFn(pollMs);
        }
      }
    }

    const finalState = await handle.currentState();
    assertGrplNotGated({ url: finalState.url, html: finalState.html });
    const hasSessionCookie = await handle.hasCookie('collectiveaccess');
    if (!isGrplPageAuthenticated(finalState.url, finalState.html)) {
      throw new GrplError(
        'BAN_GATE_ACTIVE',
        `GRPL authentication did not reach an authenticated digital.grpl.org page (current URL: ${finalState.url}).`,
        {
          exitCode: 1,
          requiresInteractiveHuman: true,
          actionRequired: GRPL_INTERACTIVE_AUTH_ACTION,
        }
      );
    }

    const session: StoredGrplSession = {
      schema: 1,
      cdp_url: storedCdpUrl,
      profile_dir: storedCdpUrl ? undefined : profileDir,
      authenticated_at: new Date(ctx.nowMs()).toISOString(),
    };
    const sessionPath = saveGrplSession(ctx.env, session);
    return {
      session,
      sessionPath,
      hasSessionCookie,
      bridgeActive: Boolean(options.daemon && storedCdpUrl),
    };
  } finally {
    await handle.close();
  }
}

export interface GrplHttpResult {
  readonly status: number;
  readonly url: string;
  readonly contentType: string;
  readonly bytes: Buffer;
  readonly transport: 'cdp' | 'browser' | 'http';
}

export interface GrplTransport {
  readonly mode: 'cdp' | 'browser' | 'http';
  get(url: string, acceptHeader: string): Promise<GrplHttpResult>;
  close(): Promise<void>;
}

export function createGrplTransport(options: {
  readonly cdpUrl?: string | undefined;
  readonly cookie?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly ctx: RecordCommandContext;
  readonly overrides?: GrplCommandOverrides | undefined;
}): GrplTransport {
  const { ctx, overrides } = options;
  const timeoutMs = options.timeoutMs ?? GRPL_DEFAULT_TIMEOUT_MS;
  const minIntervalMs = Math.max(0, overrides?.minIntervalMs ?? GRPL_DEFAULT_MIN_INTERVAL_MS);
  const storedSession = loadGrplSession(ctx.env);

  const explicitCdp = options.cdpUrl?.trim() || ctx.env['KINLOOM_GRPL_CDP_URL']?.trim() || undefined;
  const explicitCookie = options.cookie?.trim() || ctx.env['KINLOOM_GRPL_COOKIE']?.trim() || undefined;

  let cdpSetting: string | undefined;
  let cookieHeader: string | undefined;
  let profileDir: string | undefined;
  let mode: 'cdp' | 'browser' | 'http';

  if (explicitCookie && !explicitCdp) {
    cookieHeader = normalizeGrplCookieHeader(explicitCookie);
    mode = 'http';
  } else if (explicitCdp) {
    try {
      cdpSetting = formatStoredCdpTarget(parseCdpTargetSpec(explicitCdp));
    } catch (err: unknown) {
      rethrowCdpError(err);
    }
    mode = 'cdp';
  } else if (storedSession?.cdp_url) {
    cdpSetting = storedSession.cdp_url;
    mode = 'cdp';
  } else if (storedSession?.profile_dir) {
    profileDir = storedSession.profile_dir;
    mode = 'browser';
  } else if (storedSession?.cookie) {
    cookieHeader = normalizeGrplCookieHeader(storedSession.cookie);
    mode = 'http';
  } else {
    mode = 'http';
  }

  let lastRequestMs = 0;
  let activeHandle: GrplBrowserHandle | null = null;

  const waitRateLimit = async (): Promise<void> => {
    if (minIntervalMs <= 0) {
      return;
    }
    const now = ctx.nowMs();
    if (lastRequestMs > 0) {
      const elapsed = now - lastRequestMs;
      if (elapsed < minIntervalMs) {
        await ctx.sleepFn(minIntervalMs - elapsed);
      }
    }
    lastRequestMs = ctx.nowMs();
  };

  const ensureBrowserHandle = async (): Promise<GrplBrowserHandle> => {
    if (activeHandle) {
      return activeHandle;
    }
    const handle = await acquireGrplBrowserHandle({
      cdpSetting,
      profileDir: profileDir ?? resolveGrplProfileDir(ctx.env),
      timeoutMs,
      ctx,
      overrides,
    });
    const current = await handle.currentState();
    if (!isReusableGrplTabUrl(current.url)) {
      const landing = await handle.goto(GRPL_AUTH_LANDING_URL, timeoutMs);
      assertGrplNotGated({ url: landing.url, html: landing.html });
    } else {
      assertGrplNotGated({ url: current.url, html: current.html });
    }
    activeHandle = handle;
    return handle;
  };

  return {
    mode,

    async get(rawUrl: string, acceptHeader: string): Promise<GrplHttpResult> {
      const safeUrl = assertAllowedGrplUrl(rawUrl).toString();
      await waitRateLimit();

      if (mode === 'http') {
        const headers: Record<string, string> = { Accept: acceptHeader };
        if (cookieHeader) {
          headers['Cookie'] = cookieHeader;
        }
        const resp = await httpRequest(safeUrl, {
          method: 'GET',
          userAgent: DEFAULT_USER_AGENT,
          headers,
          timeoutMs,
          maxAttempts: 2,
          baseBackoffMs: 250,
          urlPolicy: GRPL_URL_POLICY,
          fetchImpl: ctx.fetchImpl,
          sleepFn: ctx.sleepFn,
          nowMs: ctx.nowMs,
          throwOnHttpError: false,
          rejectAntiBotChallenge: false,
        });
        const sample = resp.bytes.subarray(0, 16_384).toString('utf8');
        assertGrplNotGated({
          url: resp.url,
          html: sample,
          status: resp.status,
          cfMitigated: resp.headers.get('cf-mitigated'),
        });
        if (resp.status === 404) {
          throw new GrplError('NOT_FOUND', `GRPL resource not found (HTTP 404): ${resp.url}`, {
            exitCode: 1,
            requiresInteractiveHuman: false,
            status: 404,
          });
        }
        if (resp.status === 429) {
          throw new GrplError('RATE_LIMITED', `GRPL rate limited request (HTTP 429): ${resp.url}`, {
            exitCode: 1,
            requiresInteractiveHuman: false,
            status: 429,
          });
        }
        if (resp.status < 200 || resp.status >= 300) {
          throw new GrplError(
            'TRANSPORT_ERROR',
            `GRPL request failed with HTTP ${resp.status} for ${resp.url}.`,
            {
              exitCode: 1,
              requiresInteractiveHuman: false,
              status: resp.status,
            }
          );
        }
        return {
          status: resp.status,
          url: resp.url,
          contentType: resp.headers.get('content-type') ?? 'application/octet-stream',
          bytes: resp.bytes,
          transport: 'http',
        };
      }

      const handle = await ensureBrowserHandle();
      const res = await handle.fetchInContext(safeUrl, acceptHeader, timeoutMs);
      const bytes = Buffer.from(res.bodyBase64, 'base64');
      const sample = bytes.subarray(0, 16_384).toString('utf8');
      assertGrplNotGated({
        url: res.url,
        html: sample,
        status: res.status,
        cfMitigated: res.cfMitigated,
      });
      if (res.status === 404) {
        throw new GrplError('NOT_FOUND', `GRPL resource not found (HTTP 404): ${res.url}`, {
          exitCode: 1,
          requiresInteractiveHuman: false,
          status: 404,
        });
      }
      if (res.status === 429) {
        throw new GrplError('RATE_LIMITED', `GRPL rate limited browser request (HTTP 429): ${res.url}`, {
          exitCode: 1,
          requiresInteractiveHuman: false,
          status: 429,
        });
      }
      if (res.status < 200 || res.status >= 300) {
        throw new GrplError(
          'TRANSPORT_ERROR',
          `GRPL browser request failed with HTTP ${res.status} for ${res.url}.`,
          {
            exitCode: 1,
            requiresInteractiveHuman: false,
            status: res.status,
          }
        );
      }
      return {
        status: res.status,
        url: res.url,
        contentType: res.contentType,
        bytes,
        transport: mode,
      };
    },

    async close(): Promise<void> {
      if (activeHandle) {
        const toClose = activeHandle;
        activeHandle = null;
        await toClose.close();
      }
    },
  };
}
