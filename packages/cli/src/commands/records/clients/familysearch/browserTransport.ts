import readline from 'node:readline/promises';
import { looksLikeHtmlErrorPage } from '../../runtime/http.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import {
  assertAllowedFamilySearchUrl,
  buildGedcomXSearchQuery,
  detectFamilySearchChallenge,
  detectFamilySearchLoginRedirect,
  extractArtifactUrlFromMemoryPayload,
  normalizeAncestryResponse,
  normalizeCatalogResponse,
  normalizeCurrentUser,
  normalizeMemoriesResponse,
  normalizePersonResponse,
  normalizeRecordResponse,
  normalizeSearchResponse,
  normalizeSourcesResponse,
  parseArkOrUrl,
  validatePid,
} from './domain.js';
import { buildCatalogRequestUrl } from './oauth.js';
import {
  assertInteractiveHuman,
  ensurePrivateDir,
  INTERACTIVE_LOGIN_ACTION,
  resolveBrowserProfileDir,
  saveSession,
} from './session.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FamilySearchOverrides,
  type FamilySearchTransport,
  type FamilySearchUserSummary,
  type FsCatalogParams,
  type FsSearchParams,
  type HeadedBrowserFactory,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
  type StoredBrowserSession,
} from './types.js';

const GEDCOMX_JSON_ACCEPT = 'application/x-gedcomx-v1+json';

export interface PlaywrightPageLike {
  goto(
    url: string,
    options?: { waitUntil?: 'domcontentloaded' | 'load'; timeout?: number }
  ): Promise<unknown>;
  url(): string;
  content(): Promise<string>;
  evaluate<R, A>(fn: (arg: A) => Promise<R> | R, arg: A): Promise<R>;
  close(): Promise<void>;
}

export interface PlaywrightContextLike {
  pages(): PlaywrightPageLike[];
  newPage(): Promise<PlaywrightPageLike>;
  close(): Promise<void>;
}

export interface PlaywrightBrowserLike {
  contexts(): PlaywrightContextLike[];
  newContext(): Promise<PlaywrightContextLike>;
  close(): Promise<void>;
}

export interface PlaywrightHeadedModule {
  readonly chromium: {
    launchPersistentContext(
      userDataDir: string,
      options: {
        readonly headless: false;
        readonly args?: string[];
        readonly timeout?: number;
      }
    ): Promise<PlaywrightContextLike>;
    connectOverCDP(
      endpointURL: string,
      options?: { readonly timeout?: number }
    ): Promise<PlaywrightBrowserLike>;
  };
}

export function validateCdpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new FamilySearchError('UNSUPPORTED_HOST', `Malformed --cdp-url '${rawUrl}'.`, { exitCode: 2 });
  }
  const allowedSchemes = new Set(['http:', 'https:', 'ws:', 'wss:']);
  if (!allowedSchemes.has(parsed.protocol)) {
    throw new FamilySearchError(
      'UNSUPPORTED_HOST',
      `Unsupported --cdp-url scheme '${parsed.protocol}'; expected http(s) or ws(s) on localhost.`,
      { exitCode: 2 }
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]' && host !== '::1') {
    throw new FamilySearchError(
      'UNSUPPORTED_HOST',
      `Refused remote --cdp-url host '${host}'; CDP attachment is restricted to localhost / 127.0.0.1.`,
      { exitCode: 2 }
    );
  }
  return parsed.toString();
}

function wrapPlaywrightPage(options: {
  readonly kind: 'persistent' | 'cdp';
  readonly page: PlaywrightPageLike;
  readonly closeTarget: () => Promise<void>;
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
}): HeadedBrowserHandle {
  const { page, closeTarget } = options;
  return {
    kind: options.kind,
    profileDir: options.profileDir,
    cdpUrl: options.cdpUrl,

    async goto(url: string, timeoutMs: number) {
      assertAllowedFamilySearchUrl(url);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      return {
        url: page.url(),
        html: await page.content(),
      };
    },

    async currentState() {
      return {
        url: page.url(),
        html: await page.content(),
      };
    },

    async fetchInContext(
      url: string,
      acceptHeader: string,
      timeoutMs: number
    ): Promise<HeadedBrowserFetchResponse> {
      assertAllowedFamilySearchUrl(url);
      return page.evaluate(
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
            };
          } finally {
            clearTimeout(timer);
          }
        },
        { url, accept: acceptHeader, timeoutMs }
      );
    },

    async close() {
      await closeTarget();
    },
  };
}

export async function defaultHeadedBrowserFactory(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly profileDir: string;
  readonly cdpUrl?: string | undefined;
  readonly timeoutMs: number;
  readonly loadPlaywright?: (() => Promise<PlaywrightHeadedModule>) | undefined;
}): Promise<HeadedBrowserHandle> {
  let playwrightMod: PlaywrightHeadedModule;
  try {
    const loader =
      options.loadPlaywright ??
      (async () => {
        const moduleName = 'playwright-core';
        return (await import(moduleName)) as PlaywrightHeadedModule;
      });
    playwrightMod = await loader();
  } catch {
    throw new FamilySearchError(
      'BROWSER_UNAVAILABLE',
      'Browser mode requires the optional `playwright-core` package (`npm install -g playwright-core` or install alongside `@kinloom/cli`).',
      { exitCode: 1, requiresInteractiveHuman: false }
    );
  }

  if (options.cdpUrl) {
    const safeCdp = validateCdpUrl(options.cdpUrl);
    const browser = await playwrightMod.chromium.connectOverCDP(safeCdp, {
      timeout: options.timeoutMs,
    });
    const existingContext = browser.contexts()[0];
    const context = existingContext ?? (await browser.newContext());
    const page = await context.newPage();
    return wrapPlaywrightPage({
      kind: 'cdp',
      cdpUrl: safeCdp,
      page,
      closeTarget: async () => {
        await page.close();
      },
    });
  }

  ensurePrivateDir(options.profileDir);
  // Strict policy: visible browser only (`headless: false`) with zero anti-bot evasion flags.
  const context = await playwrightMod.chromium.launchPersistentContext(options.profileDir, {
    headless: false,
    args: ['--no-first-run', '--no-default-browser-check'],
    timeout: options.timeoutMs,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  return wrapPlaywrightPage({
    kind: 'persistent',
    profileDir: options.profileDir,
    page,
    closeTarget: async () => {
      await context.close();
    },
  });
}

async function defaultWaitForEnter(prompt: string): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    await rl.question(prompt);
  } finally {
    rl.close();
  }
}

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

  const cdpUrl = options.cdpUrl?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim() || undefined;
  const safeCdpUrl = cdpUrl ? validateCdpUrl(cdpUrl) : undefined;
  const profileDir = resolveBrowserProfileDir(ctx.env);
  const endpoints = FAMILYSEARCH_ENDPOINTS[options.env];
  const factory: HeadedBrowserFactory = overrides?.browserFactory ?? defaultHeadedBrowserFactory;

  const handle = await factory({
    env: ctx.env,
    profileDir,
    cdpUrl: safeCdpUrl,
    timeoutMs: options.timeoutMs,
  });

  try {
    await handle.goto(`${endpoints.webOrigin}/tree/overview`, options.timeoutMs);
    ctx.io.stderr(
      'A visible browser window is open at FamilySearch. Sign in manually (including any MFA or verification prompt), then return to this terminal.'
    );
    const waitFn = overrides?.waitForEnter ?? defaultWaitForEnter;
    await waitFn('Press Enter after completing FamilySearch sign-in in the browser window: ');

    const state = await handle.currentState();
    assertBrowserNotChallengedOrSignedOut(state.url, state.html);

    let user: FamilySearchUserSummary | undefined;
    try {
      const userRes = await handle.fetchInContext(
        `${endpoints.webOrigin}/platform/users/current`,
        GEDCOMX_JSON_ACCEPT,
        options.timeoutMs
      );
      const userBytes = Buffer.from(userRes.bodyBase64, 'base64');
      const userText = userBytes.toString('utf8');
      assertBrowserNotChallengedOrSignedOut(userRes.url, userText, userRes.status);
      if (userRes.status >= 200 && userRes.status < 300 && !looksLikeHtmlErrorPage(userBytes)) {
        user = normalizeCurrentUser(JSON.parse(userText) as unknown);
      }
    } catch (err: unknown) {
      if (err instanceof FamilySearchError) {
        throw err;
      }
      // Best-effort user metadata lookup.
    }

    const session: StoredBrowserSession = {
      schema: 1,
      mode: 'browser',
      env: options.env,
      profile_dir: safeCdpUrl ? undefined : profileDir,
      cdp_url: safeCdpUrl,
      authenticated_at: new Date(ctx.nowMs()).toISOString(),
      user,
    };
    const sessionPath = saveSession(ctx.env, session);
    return { session, sessionPath };
  } finally {
    await handle.close();
  }
}

export function createBrowserTransport(options: {
  readonly env: FamilySearchEnv;
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly ctx: RecordCommandContext;
  readonly overrides?: FamilySearchOverrides | undefined;
}): FamilySearchTransport {
  const { env, ctx, overrides } = options;
  const endpoints = FAMILYSEARCH_ENDPOINTS[env];
  const timeoutMs = options.timeoutMs ?? 30_000;
  const profileDir = options.profileDir ?? resolveBrowserProfileDir(ctx.env);
  const cdpUrl = options.cdpUrl ? validateCdpUrl(options.cdpUrl) : undefined;
  const factory: HeadedBrowserFactory = overrides?.browserFactory ?? defaultHeadedBrowserFactory;

  async function withAuthenticatedPage<T>(fn: (handle: HeadedBrowserHandle) => Promise<T>): Promise<T> {
    const handle = await factory({
      env: ctx.env,
      profileDir,
      cdpUrl,
      timeoutMs,
    });
    try {
      const landing = await handle.goto(`${endpoints.webOrigin}/tree/overview`, timeoutMs);
      assertBrowserNotChallengedOrSignedOut(landing.url, landing.html);
      return await fn(handle);
    } finally {
      await handle.close();
    }
  }

  async function fetchJsonViaBrowser(
    handle: HeadedBrowserHandle,
    url: string,
    accept: string,
    allowNoContent = false
  ): Promise<unknown> {
    assertAllowedFamilySearchUrl(url);
    const res = await handle.fetchInContext(url, accept, timeoutMs);
    const bytes = Buffer.from(res.bodyBase64, 'base64');
    const sample = bytes.subarray(0, 8192).toString('utf8');
    assertBrowserNotChallengedOrSignedOut(res.url, sample, res.status);

    if (res.status === 404) {
      throw new FamilySearchError('NOT_FOUND', `FamilySearch resource not found (HTTP 404): ${res.url}`, {
        exitCode: 1,
        requiresInteractiveHuman: false,
        status: 404,
      });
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

  return {
    mode: 'browser',
    env,

    async verifyStatus() {
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(
          handle,
          `${endpoints.webOrigin}/platform/users/current`,
          GEDCOMX_JSON_ACCEPT
        );
        return {
          verified: true,
          authenticated: true,
          user: normalizeCurrentUser(data),
        };
      });
    },

    async getPerson(rawPid: string) {
      const pid = validatePid(rawPid);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(
          handle,
          `${endpoints.webOrigin}/platform/tree/persons/${encodeURIComponent(pid)}?relatives=true`,
          GEDCOMX_JSON_ACCEPT
        );
        return normalizePersonResponse(data, pid, env, 'browser');
      });
    },

    async getSources(rawPid: string, limit: number) {
      const pid = validatePid(rawPid);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(
          handle,
          `${endpoints.webOrigin}/platform/tree/persons/${encodeURIComponent(pid)}/sources`,
          GEDCOMX_JSON_ACCEPT,
          true
        );
        return normalizeSourcesResponse(data, pid, limit, env, 'browser');
      });
    },

    async getAncestry(rawPid: string, generations: number) {
      const pid = validatePid(rawPid);
      return withAuthenticatedPage(async (handle) => {
        const qs = new URLSearchParams({ person: pid, generations: String(generations) });
        const data = await fetchJsonViaBrowser(
          handle,
          `${endpoints.webOrigin}/platform/tree/ancestry?${qs.toString()}`,
          GEDCOMX_JSON_ACCEPT
        );
        return normalizeAncestryResponse(data, pid, generations, env, 'browser');
      });
    },

    async getMemories(rawPid: string, filterType: FamilySearchMemoryFilter, limit: number) {
      const pid = validatePid(rawPid);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(
          handle,
          `${endpoints.webOrigin}/platform/tree/persons/${encodeURIComponent(pid)}/memories`,
          GEDCOMX_JSON_ACCEPT,
          true
        );
        return normalizeMemoriesResponse(data, pid, filterType, limit, env, 'browser');
      });
    },

    async downloadMemory(memoryIdOrUrl: string) {
      const trimmed = memoryIdOrUrl.trim();
      const preValidatedUrl = /^https?:\/\//i.test(trimmed)
        ? assertAllowedFamilySearchUrl(trimmed).toString()
        : undefined;
      if (!preValidatedUrl && (!trimmed || /[/\\?#\s]/.test(trimmed) || trimmed.includes('..'))) {
        throw new FamilySearchError(
          'INVALID_IDENTIFIER',
          `Invalid FamilySearch memory id '${memoryIdOrUrl}'.`,
          { exitCode: 2 }
        );
      }

      return withAuthenticatedPage(async (handle) => {
        let artifactUrl = preValidatedUrl;
        if (!artifactUrl) {
          const meta = await fetchJsonViaBrowser(
            handle,
            `${endpoints.webOrigin}/platform/memories/memories/${encodeURIComponent(trimmed)}`,
            GEDCOMX_JSON_ACCEPT
          );
          const discovered = extractArtifactUrlFromMemoryPayload(meta);
          if (!discovered) {
            throw new FamilySearchError(
              'NOT_FOUND',
              `No downloadable artifact URL found for memory '${trimmed}'.`
            );
          }
          artifactUrl = assertAllowedFamilySearchUrl(discovered).toString();
        }

        const res = await handle.fetchInContext(artifactUrl, '*/*', timeoutMs);
        const bytes = Buffer.from(res.bodyBase64, 'base64');
        const sample = bytes.subarray(0, 8192).toString('utf8');
        assertBrowserNotChallengedOrSignedOut(res.url, sample, res.status);
        if (res.status < 200 || res.status >= 300) {
          throw new FamilySearchError(
            'TRANSPORT_ERROR',
            `Download failed with HTTP ${res.status} for ${res.url}.`,
            { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
          );
        }
        if (looksLikeHtmlErrorPage(bytes)) {
          throw new FamilySearchError(
            'TRANSPORT_ERROR',
            `Expected media bytes from ${res.url}, but received an HTML page.`,
            { exitCode: 1, requiresInteractiveHuman: false }
          );
        }
        return {
          sourceUrl: res.url,
          bytes,
          contentType: res.contentType,
        };
      });
    },

    async search(params: FsSearchParams) {
      const q = buildGedcomXSearchQuery(params);
      const qs = new URLSearchParams({ q, count: String(params.limit) });
      const pathSegment = params.scope === 'tree' ? 'tree' : 'records';
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(
          handle,
          `${endpoints.webOrigin}/platform/${pathSegment}/search?${qs.toString()}`,
          GEDCOMX_JSON_ACCEPT,
          true
        );
        return normalizeSearchResponse(data, params, env, 'browser');
      });
    },

    async getRecord(arkOrUrl: string) {
      const { ark, canonicalUrl } = parseArkOrUrl(arkOrUrl, env);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, `${endpoints.webOrigin}/${ark}`, GEDCOMX_JSON_ACCEPT);
        return normalizeRecordResponse(data, ark, canonicalUrl, 'browser');
      });
    },

    async searchCatalog(params: FsCatalogParams) {
      const url = buildCatalogRequestUrl(params, env);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, url, 'application/json', true);
        return normalizeCatalogResponse(data, params, env, 'browser');
      });
    },
  };
}
