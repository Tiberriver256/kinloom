import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { expandHomePath } from '../../runtime/cache.js';
import {
  AntiBotChallengeError,
  DEFAULT_RETRY_STATUSES,
  DEFAULT_USER_AGENT,
  httpRequest,
  looksLikeHtmlErrorPage,
} from '../../runtime/http.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import {
  BRIDGE_TRANSIENT_MAX_RETRIES,
  computeTransientRetryDelayMs,
  ensureBridgeRunning,
  isBridgeDisabled,
  isTransientBridgeOrCdpError,
} from './bridge.js';
import {
  assembleFilmResult,
  assertAllowedFamilySearchUrl,
  assertDasFilmFramesAvailable,
  assertDasFilmNodeAccessible,
  assertValidBinaryDownloadResponse,
  buildDasApidUnresolvableError,
  buildDasFilmErrorHint,
  buildRecordImageDirectDownloadUrl,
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
  isExplicitlySignedOutUserPayload,
  normalizeAncestryResponse,
  normalizeCatalogItemResponse,
  normalizeCatalogResponse,
  normalizeCurrentUser,
  normalizeMemoriesResponse,
  normalizePersonResponse,
  normalizeRecordResponse,
  normalizeSearchResponse,
  normalizeServiceAncestryResponse,
  normalizeServiceMemoriesResponse,
  normalizeServicePersonResponse,
  normalizeServiceSourcesResponse,
  normalizeSourcesResponse,
  parseCatalogIdTarget,
  parseDasFilmChildrenResponse,
  parseDasFilmNodeResponse,
  parseDasParentsResponse,
  parseFilmTarget,
  parseMemoryDownloadTarget,
  parseRecordTarget,
  resolveAdjacentRecordImageArkByLinks,
  resolveDasNodeDownload,
  resolveRecordImageDownload,
  validatePid,
} from './domain.js';
import { buildCatalogItemRequestUrl, buildCatalogRequestUrl } from './oauth.js';
import {
  assertInteractiveHuman,
  ensurePrivateDir,
  INTERACTIVE_LOGIN_ACTION,
  resolveBrowserProfileDir,
  saveSession,
} from './session.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_URL_POLICY,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FamilySearchOverrides,
  type FamilySearchTransport,
  type FamilySearchUserSummary,
  type FsCatalogParams,
  type FsPersonResult,
  type FsSearchParams,
  type HeadedBrowserFactory,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
  type StoredBrowserSession,
} from './types.js';

const GEDCOMX_JSON_ACCEPT = 'application/x-gedcomx-v1+json';
const GEDCOMX_ATOM_ACCEPT = 'application/x-gedcomx-atom+json';
const SERVICE_JSON_ACCEPT = 'application/json';
const NON_429_RETRY_STATUSES: ReadonlySet<number> = new Set(
  [...DEFAULT_RETRY_STATUSES].filter((status) => status !== 429)
);

export const DEFAULT_CDP_CONNECT_TIMEOUT_MS = 60_000;

export type CdpTargetSpec = { readonly kind: 'auto' } | { readonly kind: 'explicit'; readonly url: string };

export interface ResolveCdpEndpointOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly candidatePaths?: readonly string[] | undefined;
  readonly readFileSync?: ((filePath: string) => string) | undefined;
}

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
  on?(event: 'disconnected', listener: () => void): void;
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

export function parseCdpTarget(rawUrl: string): CdpTargetSpec {
  const trimmed = rawUrl.trim();
  if (trimmed.toLowerCase() === 'auto') {
    return { kind: 'auto' };
  }
  return { kind: 'explicit', url: validateCdpUrl(trimmed) };
}

export function formatStoredCdpTarget(spec: CdpTargetSpec): string {
  switch (spec.kind) {
    case 'auto':
      return 'auto';
    case 'explicit':
      return spec.url;
  }
}

export function getDefaultDevToolsActivePortPaths(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string[] {
  const home = path.resolve(env['HOME']?.trim() || os.homedir());
  const candidates: string[] = [];

  if (platform === 'darwin') {
    candidates.push(
      path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'DevToolsActivePort'),
      path.join(home, 'Library', 'Application Support', 'Chromium', 'DevToolsActivePort')
    );
  } else {
    const xdg = env['XDG_CONFIG_HOME']?.trim();
    if (xdg) {
      const xdgDir = path.resolve(expandHomePath(xdg, env));
      candidates.push(
        path.join(xdgDir, 'google-chrome', 'DevToolsActivePort'),
        path.join(xdgDir, 'chromium', 'DevToolsActivePort'),
        path.join(xdgDir, 'BraveSoftware', 'Brave-Browser', 'DevToolsActivePort')
      );
    }
    const defaultConfigDir = path.join(home, '.config');
    candidates.push(
      path.join(defaultConfigDir, 'google-chrome', 'DevToolsActivePort'),
      path.join(defaultConfigDir, 'chromium', 'DevToolsActivePort'),
      path.join(defaultConfigDir, 'BraveSoftware', 'Brave-Browser', 'DevToolsActivePort')
    );
  }

  return [...new Set(candidates)];
}

type DevToolsPortParseResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly error: FamilySearchError };

function parseDevToolsActivePortContent(content: string, sourcePath: string): DevToolsPortParseResult {
  const lines = content.split(/\r?\n/);
  const portRaw = (lines[0] ?? '').trim();
  const wsPath = (lines[1] ?? '').trim();

  if (!/^\d+$/.test(portRaw)) {
    return {
      ok: false,
      error: new FamilySearchError(
        'BROWSER_UNAVAILABLE',
        `Malformed DevToolsActivePort file at '${sourcePath}': line 1 must be a numeric port (1..65535). Enable chrome://inspect/#remote-debugging in Chrome or pass an explicit --cdp-url.`,
        { exitCode: 1, requiresInteractiveHuman: false }
      ),
    };
  }
  const port = Number.parseInt(portRaw, 10);
  if (port < 1 || port > 65535) {
    return {
      ok: false,
      error: new FamilySearchError(
        'BROWSER_UNAVAILABLE',
        `Malformed DevToolsActivePort file at '${sourcePath}': port ${port} is out of range (1..65535). Enable chrome://inspect/#remote-debugging in Chrome or pass an explicit --cdp-url.`,
        { exitCode: 1, requiresInteractiveHuman: false }
      ),
    };
  }
  if (
    !wsPath.startsWith('/devtools/browser/') ||
    wsPath.length <= '/devtools/browser/'.length ||
    /\s/.test(wsPath)
  ) {
    return {
      ok: false,
      error: new FamilySearchError(
        'BROWSER_UNAVAILABLE',
        `Malformed DevToolsActivePort file at '${sourcePath}': line 2 must start with '/devtools/browser/'. Enable chrome://inspect/#remote-debugging in Chrome or pass an explicit --cdp-url.`,
        { exitCode: 1, requiresInteractiveHuman: false }
      ),
    };
  }

  return { ok: true, url: validateCdpUrl(`ws://127.0.0.1:${port}${wsPath}`) };
}

export function resolveCdpEndpoint(rawUrl: string, options: ResolveCdpEndpointOptions = {}): string {
  const spec = parseCdpTarget(rawUrl);
  if (spec.kind === 'explicit') {
    return spec.url;
  }

  const candidates =
    options.candidatePaths ?? getDefaultDevToolsActivePortPaths(options.env ?? {}, options.platform);
  const readFile = options.readFileSync ?? ((filePath: string) => fs.readFileSync(filePath, 'utf8'));
  let lastMalformedError: FamilySearchError | undefined;

  for (const candidatePath of candidates) {
    let rawContent: string;
    try {
      rawContent = readFile(candidatePath);
    } catch {
      continue;
    }
    const parsed = parseDevToolsActivePortContent(rawContent, candidatePath);
    if (parsed.ok) {
      return parsed.url;
    }
    lastMalformedError = parsed.error;
  }

  if (lastMalformedError) {
    throw lastMalformedError;
  }

  throw new FamilySearchError(
    'BROWSER_UNAVAILABLE',
    'No Chrome DevToolsActivePort file found for --cdp-url auto. Enable remote debugging at chrome://inspect/#remote-debugging in Chrome or pass an explicit localhost --cdp-url (for example, http://127.0.0.1:9222).',
    { exitCode: 1, requiresInteractiveHuman: false }
  );
}

export function isReusableFamilySearchPageUrl(rawUrl: string, webOrigin: string): boolean {
  let parsed: URL;
  let target: URL;
  try {
    parsed = new URL(rawUrl);
    target = new URL(webOrigin);
  } catch {
    return false;
  }
  if (parsed.origin.toLowerCase() !== target.origin.toLowerCase()) {
    return false;
  }
  return !detectFamilySearchLoginRedirect(parsed.toString());
}

function wrapPlaywrightPage(options: {
  readonly kind: 'persistent' | 'cdp';
  readonly page: PlaywrightPageLike;
  readonly closeTarget: () => Promise<void>;
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
  readonly onDisconnected?: ((listener: () => void) => void) | undefined;
}): HeadedBrowserHandle {
  const { page, closeTarget } = options;
  let pageQueueTail: Promise<void> = Promise.resolve();
  const enqueuePageOp = <T>(work: () => Promise<T>): Promise<T> => {
    const next = pageQueueTail.then(work, work);
    pageQueueTail = next.then(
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
      assertAllowedFamilySearchUrl(url);
      return enqueuePageOp(async () => {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        return {
          url: page.url(),
          html: await page.content(),
        };
      });
    },

    async currentState() {
      return enqueuePageOp(async () => ({
        url: page.url(),
        html: await page.content(),
      }));
    },

    async fetchInContext(
      url: string,
      acceptHeader: string,
      timeoutMs: number
    ): Promise<HeadedBrowserFetchResponse> {
      assertAllowedFamilySearchUrl(url);
      return enqueuePageOp(() =>
        page.evaluate(
          async (req: { readonly url: string; readonly accept: string; readonly timeoutMs: number }) => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), req.timeoutMs);
            try {
              const headers: Record<string, string> = { Accept: req.accept };
              let shouldAttachBearer = false;
              try {
                const parsed = new URL(req.url);
                const host = parsed.hostname.toLowerCase();
                const isWebOriginHost =
                  host === 'familysearch.org' ||
                  host === 'www.familysearch.org' ||
                  host === 'beta.familysearch.org' ||
                  host === 'integration.familysearch.org';
                const isApiPath =
                  parsed.pathname.startsWith('/platform/') ||
                  parsed.pathname.startsWith('/service/') ||
                  parsed.pathname.startsWith('/ark:/');
                shouldAttachBearer = isWebOriginHost && isApiPath;
              } catch {
                shouldAttachBearer = false;
              }
              if (shouldAttachBearer) {
                const maybeDoc = (globalThis as { readonly document?: { readonly cookie?: unknown } })
                  .document;
                const rawCookie = typeof maybeDoc?.cookie === 'string' ? maybeDoc.cookie : '';
                for (const part of rawCookie.split(';')) {
                  const eqIdx = part.indexOf('=');
                  if (eqIdx === -1) {
                    continue;
                  }
                  const name = part.slice(0, eqIdx).trim();
                  if (name === 'fssessionid') {
                    const rawVal = part.slice(eqIdx + 1).trim();
                    if (rawVal.length > 0) {
                      let token = rawVal;
                      try {
                        token = decodeURIComponent(rawVal);
                      } catch {
                        token = rawVal;
                      }
                      if (token.length > 0) {
                        headers['Authorization'] = `Bearer ${token}`;
                      }
                    }
                    break;
                  }
                }
              }
              const response = await fetch(req.url, {
                method: 'GET',
                credentials: 'include',
                headers,
                signal: controller.signal,
              });
              const buf = new Uint8Array(await response.arrayBuffer());
              let binary = '';
              const chunk = 0x8000;
              for (let i = 0; i < buf.length; i += chunk) {
                binary += String.fromCharCode(...buf.subarray(i, i + chunk));
              }
              const retryAfter = response.headers.get('retry-after');
              const location = response.headers.get('location');
              const xEntityForwardedId = response.headers.get('x-entity-forwarded-id');
              return {
                status: response.status,
                url: response.url || req.url,
                contentType: response.headers.get('content-type') ?? 'application/octet-stream',
                bodyBase64: btoa(binary),
                ...(retryAfter !== null ? { retryAfter } : {}),
                ...(location !== null ? { location } : {}),
                ...(xEntityForwardedId !== null ? { xEntityForwardedId } : {}),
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

export async function defaultHeadedBrowserFactory(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly profileDir: string;
  readonly cdpUrl?: string | undefined;
  readonly webOrigin?: string | undefined;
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
    const safeCdp = resolveCdpEndpoint(options.cdpUrl, { env: options.env });
    const connectTimeoutMs = Math.max(options.timeoutMs, DEFAULT_CDP_CONNECT_TIMEOUT_MS);
    const browser = await playwrightMod.chromium.connectOverCDP(safeCdp, {
      timeout: connectTimeoutMs,
    });
    const targetWebOrigin = options.webOrigin ?? FAMILYSEARCH_ENDPOINTS.production.webOrigin;
    const contexts = browser.contexts();
    let reusedPage: PlaywrightPageLike | undefined;
    for (const candidateContext of contexts) {
      const match = candidateContext
        .pages()
        .find((candidatePage) => isReusableFamilySearchPageUrl(candidatePage.url(), targetWebOrigin));
      if (match) {
        reusedPage = match;
        break;
      }
    }

    const onDisconnected =
      typeof browser.on === 'function'
        ? (listener: () => void): void => {
            browser.on?.('disconnected', listener);
          }
        : undefined;

    if (reusedPage) {
      return wrapPlaywrightPage({
        kind: 'cdp',
        cdpUrl: safeCdp,
        page: reusedPage,
        onDisconnected,
        closeTarget: async () => {
          // Disconnect CDP cleanly without closing the user's open tab or browser.
          await browser.close();
        },
      });
    }

    const context = contexts[0] ?? (await browser.newContext());
    const tempPage = await context.newPage();
    return wrapPlaywrightPage({
      kind: 'cdp',
      cdpUrl: safeCdp,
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

type BrowserJsonFetchResult =
  | { readonly source: 'platform'; readonly data: unknown }
  | { readonly source: 'service'; readonly data: unknown };

type BrowserFallbackTarget = string | { readonly url: string; readonly accept: string };

interface BrowserFallbackFetchSpec {
  readonly primaryUrl: string;
  readonly primaryAccept: string;
  readonly fallbackUrls: readonly BrowserFallbackTarget[];
  readonly allowNoContent?: boolean | undefined;
  readonly fallbackNotFoundIsAuthError?: boolean | undefined;
  readonly webOrigin?: string | undefined;
}

function buildCurrentUserFallbacks(webOrigin: string): readonly BrowserFallbackTarget[] {
  return [
    { url: `${webOrigin}/service/tree/tf/current-user`, accept: SERVICE_JSON_ACCEPT },
    { url: `${webOrigin}/service/tree/tree-data/v8/current-user`, accept: SERVICE_JSON_ACCEPT },
    { url: `${webOrigin}/service/tree/tree-data/current-user`, accept: SERVICE_JSON_ACCEPT },
    { url: `${webOrigin}/platform/tree/current-person`, accept: GEDCOMX_JSON_ACCEPT },
  ];
}

interface RateLimitRetryOptions {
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

function tryParseJsonBytes(bytes: Buffer): unknown {
  if (bytes.length === 0 || looksLikeHtmlErrorPage(bytes)) {
    return undefined;
  }
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function attachPersonRedirectMetadata(person: FsPersonResult, requestedPid: string): FsPersonResult {
  if (person.pid === requestedPid) {
    return person;
  }
  return {
    ...person,
    requested_pid: requestedPid,
    redirected_from: requestedPid,
  };
}

async function fetchInContextWithTreeDataWarmup(options: {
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

async function runWithTransientBrowserRetry<T>(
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

async function fetchInContextWithRateLimitRetry(options: {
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

function parseBrowserJsonResponse(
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

async function fetchBrowserJsonWithServiceFallback(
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

async function acquireBrowserHandle(options: {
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

  async function fetchImageMetaJson(
    handle: HeadedBrowserHandle,
    url: string,
    acceptHeader: string,
    label: string
  ): Promise<unknown> {
    assertAllowedFamilySearchUrl(url);
    const metaRes = await fetchInContextWithRateLimitRetry({
      handle,
      url,
      acceptHeader,
      timeoutMs,
      retry: retryOpts,
    });
    const metaText = Buffer.from(metaRes.bodyBase64, 'base64').toString('utf8');
    if (detectFamilySearchChallenge(metaText)) {
      throw new FamilySearchError(
        'ANTI_BOT_CHALLENGE',
        `FamilySearch presented an anti-bot/WAF challenge while loading '${label}'. Complete it in your visible browser window before retrying.`,
        { exitCode: 1, requiresInteractiveHuman: true, status: metaRes.status }
      );
    }
    if (metaRes.status === 429) {
      throw new FamilySearchError(
        'RATE_LIMITED',
        `FamilySearch rate limited image metadata request (HTTP 429) for ${metaRes.url} after ${FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES + 1} attempts.`,
        { exitCode: 1, requiresInteractiveHuman: false, status: 429 }
      );
    }
    if (detectFamilySearchLoginRedirect(metaRes.url, metaText) || metaRes.status === 401) {
      throw new FamilySearchError(
        'SESSION_EXPIRED',
        `FamilySearch browser session expired or unauthorized (HTTP ${metaRes.status}) for ${metaRes.url}.`,
        {
          exitCode: 1,
          requiresInteractiveHuman: true,
          status: metaRes.status,
          actionRequired: INTERACTIVE_LOGIN_ACTION,
        }
      );
    }
    if (metaRes.status === 403) {
      throw new FamilySearchError(
        'IMAGE_RESTRICTED',
        `Resource '${label}' is restricted (HTTP 403): viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
        {
          exitCode: 1,
          requiresInteractiveHuman: false,
          status: 403,
          hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, metaText),
        }
      );
    }
    if (metaRes.status === 404) {
      throw new FamilySearchError(
        'NOT_FOUND',
        `Resource '${label}' was not found or is not digitized online (HTTP 404): ${metaRes.url}`,
        {
          exitCode: 1,
          requiresInteractiveHuman: false,
          status: 404,
          hint: buildDasFilmErrorHint('NOT_FOUND', label),
        }
      );
    }
    if (metaRes.status === 410) {
      throw new FamilySearchError(
        'NOT_FOUND',
        `Resource '${label}' is retired or no longer available online (HTTP 410): ${metaRes.url}`,
        {
          exitCode: 1,
          requiresInteractiveHuman: false,
          status: 410,
          hint: buildDasFilmErrorHint('NOT_FOUND', label),
        }
      );
    }
    if (metaRes.status < 200 || metaRes.status >= 300) {
      throw new FamilySearchError(
        'TRANSPORT_ERROR',
        `FamilySearch returned HTTP ${metaRes.status} for ${metaRes.url}.`,
        { exitCode: 1, requiresInteractiveHuman: false, status: metaRes.status }
      );
    }
    if (metaRes.status === 204 || metaText.trim().length === 0) {
      return {};
    }
    try {
      return JSON.parse(metaText) as unknown;
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new FamilySearchError('TRANSPORT_ERROR', `Invalid JSON metadata from ${metaRes.url}: ${detail}`, {
        exitCode: 1,
        requiresInteractiveHuman: false,
      });
    }
  }

  return {
    mode: 'browser',
    env,

    async withSession<T>(fn: () => Promise<T>): Promise<T> {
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
    },

    async verifyStatus() {
      return withAuthenticatedPage(async (handle) => {
        const result = await fetchBrowserJsonWithServiceFallback(
          handle,
          {
            primaryUrl: `${endpoints.webOrigin}/platform/users/current`,
            primaryAccept: GEDCOMX_JSON_ACCEPT,
            fallbackUrls: buildCurrentUserFallbacks(endpoints.webOrigin),
            fallbackNotFoundIsAuthError: true,
          },
          timeoutMs,
          retryOpts
        );
        if (isExplicitlySignedOutUserPayload(result.data)) {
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
        return {
          verified: true,
          authenticated: true,
          user: normalizeCurrentUser(result.data),
        };
      });
    },

    async getPerson(rawPid: string) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const probePlatformRedirect = async (): Promise<{
          readonly survivingPid: string | null;
          readonly platformData: unknown;
        }> => {
          const probeUrl = `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}`;
          assertAllowedFamilySearchUrl(probeUrl);
          const probeRes = await fetchInContextWithRateLimitRetry({
            handle,
            url: probeUrl,
            acceptHeader: GEDCOMX_JSON_ACCEPT,
            timeoutMs,
            retry: retryOpts,
          });
          const probeBytes = Buffer.from(probeRes.bodyBase64, 'base64');
          const probeSample = probeBytes.subarray(0, 8192).toString('utf8');
          if (detectFamilySearchChallenge(probeSample)) {
            assertBrowserNotChallengedOrSignedOut(probeRes.url, probeSample, probeRes.status);
          }
          const probeJson = tryParseJsonBytes(probeBytes);
          const survivingPid = extractForwardedPersonPid({
            requestedPid: pid,
            forwardedIdHeader: probeRes.xEntityForwardedId,
            locationHeader: probeRes.location,
            responseUrl: probeRes.url,
            payload: probeJson,
          });
          return {
            survivingPid,
            platformData: probeRes.status >= 200 && probeRes.status < 300 ? probeJson : undefined,
          };
        };

        const fetchServicePersonOnce = async (targetPid: string): Promise<FsPersonResult> => {
          const serviceUrl = `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodeURIComponent(targetPid)}/all`;
          assertAllowedFamilySearchUrl(serviceUrl);
          const svcRes = await fetchInContextWithTreeDataWarmup({
            handle,
            url: serviceUrl,
            acceptHeader: SERVICE_JSON_ACCEPT,
            timeoutMs,
            retry: retryOpts,
            webOrigin: endpoints.webOrigin,
          });
          const svcBytes = Buffer.from(svcRes.bodyBase64, 'base64');
          const svcSample = svcBytes.subarray(0, 8192).toString('utf8');
          assertBrowserNotChallengedOrSignedOut(svcRes.url, svcSample, svcRes.status);
          const svcData = parseBrowserJsonResponse(svcRes, svcBytes, false);
          return attachPersonRedirectMetadata(
            normalizeServicePersonResponse(svcData, targetPid, env, 'browser'),
            pid
          );
        };

        const primaryUrl = `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}?relatives=true`;
        assertAllowedFamilySearchUrl(primaryUrl);
        const primaryRes = await fetchInContextWithRateLimitRetry({
          handle,
          url: primaryUrl,
          acceptHeader: GEDCOMX_JSON_ACCEPT,
          timeoutMs,
          retry: retryOpts,
        });
        const primaryBytes = Buffer.from(primaryRes.bodyBase64, 'base64');
        const primarySample = primaryBytes.subarray(0, 8192).toString('utf8');
        if (
          detectFamilySearchChallenge(primarySample) ||
          detectFamilySearchLoginRedirect(primaryRes.url, primarySample)
        ) {
          assertBrowserNotChallengedOrSignedOut(primaryRes.url, primarySample, primaryRes.status);
        }

        const primaryForwardedPid = extractForwardedPersonPid({
          requestedPid: pid,
          forwardedIdHeader: primaryRes.xEntityForwardedId,
          locationHeader: primaryRes.location,
          responseUrl: primaryRes.url,
          payload: tryParseJsonBytes(primaryBytes),
        });

        if (primaryRes.status === 401 || primaryRes.status === 403) {
          const pageState = await runWithTransientBrowserRetry(() => handle.currentState(), retryOpts);
          assertBrowserNotChallengedOrSignedOut(pageState.url, pageState.html);

          const fallbackUrl = `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/all`;
          assertAllowedFamilySearchUrl(fallbackUrl);
          const fbRes = await fetchInContextWithTreeDataWarmup({
            handle,
            url: fallbackUrl,
            acceptHeader: SERVICE_JSON_ACCEPT,
            timeoutMs,
            retry: retryOpts,
            webOrigin: endpoints.webOrigin,
          });
          const fbBytes = Buffer.from(fbRes.bodyBase64, 'base64');
          const fbSample = fbBytes.subarray(0, 8192).toString('utf8');
          assertBrowserNotChallengedOrSignedOut(fbRes.url, fbSample, fbRes.status);

          if (fbRes.status === 301 || fbRes.status === 302 || fbRes.status === 404 || fbRes.status === 410) {
            let survivingPid =
              extractForwardedPersonPid({
                requestedPid: pid,
                forwardedIdHeader: fbRes.xEntityForwardedId,
                locationHeader: fbRes.location,
                responseUrl: fbRes.url,
                payload: tryParseJsonBytes(fbBytes),
              }) ?? primaryForwardedPid;
            let platformData: unknown;
            if (!survivingPid) {
              const probed = await probePlatformRedirect();
              survivingPid = probed.survivingPid;
              platformData = probed.platformData;
            }
            if (survivingPid) {
              try {
                return await fetchServicePersonOnce(survivingPid);
              } catch (retryErr: unknown) {
                if (platformData !== undefined) {
                  return attachPersonRedirectMetadata(
                    normalizePersonResponse(platformData, survivingPid, env, 'browser'),
                    pid
                  );
                }
                throw retryErr;
              }
            }
          }

          const fbData = parseBrowserJsonResponse(fbRes, fbBytes, false);
          return attachPersonRedirectMetadata(
            normalizeServicePersonResponse(fbData, pid, env, 'browser'),
            pid
          );
        }

        if (
          primaryRes.status === 301 ||
          primaryRes.status === 302 ||
          primaryRes.status === 404 ||
          primaryRes.status === 410
        ) {
          let survivingPid = primaryForwardedPid;
          let platformData: unknown;
          if (!survivingPid) {
            const probed = await probePlatformRedirect();
            survivingPid = probed.survivingPid;
            platformData = probed.platformData;
          }
          if (survivingPid) {
            if (platformData !== undefined) {
              try {
                return await fetchServicePersonOnce(survivingPid);
              } catch {
                return attachPersonRedirectMetadata(
                  normalizePersonResponse(platformData, survivingPid, env, 'browser'),
                  pid
                );
              }
            }
            const retryResult = await fetchBrowserJsonWithServiceFallback(
              handle,
              {
                primaryUrl: `${endpoints.webOrigin}/platform/tree/persons/${encodeURIComponent(survivingPid)}?relatives=true`,
                primaryAccept: GEDCOMX_JSON_ACCEPT,
                fallbackUrls: [
                  `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodeURIComponent(survivingPid)}/all`,
                ],
                webOrigin: endpoints.webOrigin,
              },
              timeoutMs,
              retryOpts
            );
            const normalized =
              retryResult.source === 'service'
                ? normalizeServicePersonResponse(retryResult.data, survivingPid, env, 'browser')
                : normalizePersonResponse(retryResult.data, survivingPid, env, 'browser');
            return attachPersonRedirectMetadata(normalized, pid);
          }
        }

        assertBrowserNotChallengedOrSignedOut(primaryRes.url, primarySample, primaryRes.status);
        const primaryData = parseBrowserJsonResponse(primaryRes, primaryBytes, false);
        return attachPersonRedirectMetadata(
          normalizePersonResponse(primaryData, primaryForwardedPid ?? pid, env, 'browser'),
          pid
        );
      });
    },

    async getSources(rawPid: string, limit: number) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const result = await fetchBrowserJsonWithServiceFallback(
          handle,
          {
            primaryUrl: `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}/sources`,
            primaryAccept: GEDCOMX_JSON_ACCEPT,
            fallbackUrls: [
              `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/sources`,
              `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/source-references`,
            ],
            allowNoContent: true,
            webOrigin: endpoints.webOrigin,
          },
          timeoutMs,
          retryOpts
        );
        return result.source === 'service'
          ? normalizeServiceSourcesResponse(result.data, pid, limit, env, 'browser')
          : normalizeSourcesResponse(result.data, pid, limit, env, 'browser');
      });
    },

    async getAncestry(rawPid: string, generations: number) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const qs = new URLSearchParams({
          person: pid,
          generations: String(generations),
          personDetails: 'true',
        });
        const fallbackQs = new URLSearchParams({ generations: String(generations) });
        const result = await fetchBrowserJsonWithServiceFallback(
          handle,
          {
            primaryUrl: `${endpoints.webOrigin}/platform/tree/ancestry?${qs.toString()}`,
            primaryAccept: GEDCOMX_JSON_ACCEPT,
            fallbackUrls: [
              `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/ancestry?${fallbackQs.toString()}`,
            ],
            webOrigin: endpoints.webOrigin,
          },
          timeoutMs,
          retryOpts
        );
        return result.source === 'service'
          ? normalizeServiceAncestryResponse(result.data, pid, generations, env, 'browser')
          : normalizeAncestryResponse(result.data, pid, generations, env, 'browser');
      });
    },

    async getMemories(rawPid: string, filterType: FamilySearchMemoryFilter, limit: number) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const result = await fetchBrowserJsonWithServiceFallback(
          handle,
          {
            primaryUrl: `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}/memories`,
            primaryAccept: GEDCOMX_JSON_ACCEPT,
            fallbackUrls: [
              `${endpoints.webOrigin}/service/memories/manager/persons/personsByTreePersonId/${encodedPid}/memories`,
            ],
            allowNoContent: true,
          },
          timeoutMs,
          retryOpts
        );
        return result.source === 'service'
          ? normalizeServiceMemoriesResponse(result.data, pid, filterType, limit, env, 'browser')
          : normalizeMemoriesResponse(result.data, pid, filterType, limit, env, 'browser');
      });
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
      const webOriginLower = new URL(endpoints.webOrigin).origin.toLowerCase();
      const isSameOrigin = (rawUrl: string): boolean =>
        new URL(rawUrl).origin.toLowerCase() === webOriginLower;

      const resolvedArk =
        target.kind === 'record_image_ark' || target.kind === 'memory_ark'
          ? target.ark
          : target.kind === 'artifact_url'
            ? extractArkFromText(target.url)
            : null;

      const downloadDirectViaNode = async (
        artifactUrl: string
      ): Promise<{
        readonly sourceUrl: string;
        readonly bytes: Buffer;
        readonly contentType: string;
        readonly ark: string | null;
        readonly dgsNumber: string | null;
        readonly imageNumber: number | null;
      }> => {
        const safeUrl = assertAllowedFamilySearchUrl(artifactUrl).toString();
        let response: Awaited<ReturnType<typeof httpRequest>>;
        let contentType = 'application/octet-stream';
        let sample = '';
        for (let rateLimitRetry = 0; ; rateLimitRetry += 1) {
          try {
            response = await httpRequest(safeUrl, {
              method: 'GET',
              headers: { Accept: '*/*' },
              userAgent: DEFAULT_USER_AGENT,
              urlPolicy: FAMILYSEARCH_URL_POLICY,
              rejectAntiBotChallenge: true,
              throwOnHttpError: false,
              retryStatuses: NON_429_RETRY_STATUSES,
              maxAttempts: 4,
              timeoutMs,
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

          contentType = response.headers.get('content-type') ?? 'application/octet-stream';
          sample = response.bytes.subarray(0, 8192).toString('utf8');
          if (detectFamilySearchChallenge(sample, response.headers)) {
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
                nowMs: ctx.nowMs(),
                random: overrides?.random,
              });
              await ctx.sleepFn(delayMs);
              continue;
            }
            throw new FamilySearchError(
              'RATE_LIMITED',
              `FamilySearch rate limited download request (HTTP 429) for ${response.url} after ${FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES + 1} attempts.`,
              { exitCode: 1, requiresInteractiveHuman: false, status: 429 }
            );
          }
          break;
        }
        if (
          response.status === 401 ||
          response.status === 403 ||
          detectFamilySearchLoginRedirect(response.url, sample)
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
        assertValidBinaryDownloadResponse({
          status: response.status,
          url: response.url,
          contentType,
          bytes: response.bytes,
        });
        return {
          sourceUrl: response.url,
          bytes: response.bytes,
          contentType,
          ark: resolvedArk,
          dgsNumber: null,
          imageNumber: null,
        };
      };

      const fetchDasImageBytes = async (
        handle: HeadedBrowserHandle,
        apidOrId: string,
        fallbackId: string,
        label: string,
        ark: string | null,
        frameIdentity: DasFrameIdentity
      ) => {
        const directDownloadUrl = buildRecordImageDirectDownloadUrl(
          endpoints.webOrigin,
          apidOrId,
          fallbackId
        );
        const imgRes = await fetchInContextWithRateLimitRetry({
          handle,
          url: directDownloadUrl,
          acceptHeader: '*/*',
          timeoutMs,
          retry: retryOpts,
          retryEmptyBody: true,
        });
        const bytes = Buffer.from(imgRes.bodyBase64, 'base64');
        const sample = bytes.subarray(0, 8192).toString('utf8');
        if (detectFamilySearchChallenge(sample)) {
          throw new FamilySearchError(
            'ANTI_BOT_CHALLENGE',
            `FamilySearch presented an anti-bot/WAF challenge while downloading '${label}'. Complete it in your visible browser window before retrying.`,
            { exitCode: 1, requiresInteractiveHuman: true, status: imgRes.status }
          );
        }
        if (detectFamilySearchLoginRedirect(imgRes.url, sample)) {
          throw new FamilySearchError(
            'SESSION_EXPIRED',
            `FamilySearch browser session expired while downloading '${label}'.`,
            {
              exitCode: 1,
              requiresInteractiveHuman: true,
              status: imgRes.status,
              actionRequired: INTERACTIVE_LOGIN_ACTION,
            }
          );
        }
        if (imgRes.status === 401 || imgRes.status === 403) {
          throw new FamilySearchError(
            'IMAGE_RESTRICTED',
            `Image '${label}' cannot be downloaded (HTTP ${imgRes.status}). It may be partner-restricted or require affiliate library access.`,
            {
              exitCode: 1,
              requiresInteractiveHuman: false,
              status: imgRes.status,
              hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, sample),
            }
          );
        }
        assertValidBinaryDownloadResponse({
          status: imgRes.status,
          url: imgRes.url,
          contentType: imgRes.contentType,
          bytes,
        });
        return {
          sourceUrl: imgRes.url,
          bytes,
          contentType: imgRes.contentType,
          ark,
          dgsNumber: frameIdentity.dgs_number,
          imageNumber: frameIdentity.image_number,
        };
      };

      const tryResolveDasParentIdentity = async (
        handle: HeadedBrowserHandle,
        apid: string | null,
        label: string
      ): Promise<DasFrameIdentity> => {
        if (!apid) {
          return { dgs_number: null, image_number: null };
        }
        try {
          const parentsJson = await fetchImageMetaJson(
            handle,
            `${endpoints.webOrigin}/das/v2/${encodeURIComponent(apid)}/parents`,
            SERVICE_JSON_ACCEPT,
            label
          );
          const parentInfo = parseDasParentsResponse(parentsJson);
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

      const downloadVerifiedRecordImageArk = async (
        handle: HeadedBrowserHandle,
        ark: string,
        imageId: string
      ) => {
        const metaJson = await fetchImageMetaJson(
          handle,
          `${endpoints.webOrigin}/${ark}`,
          GEDCOMX_JSON_ACCEPT,
          ark
        );
        const resolution = resolveRecordImageDownload(metaJson, ark);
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
        const nav = extractRecordImageNavigation(metaJson);
        const resolvedApid = resolution.apid ?? nav.apid;
        const frameIdentity = await tryResolveDasParentIdentity(handle, resolvedApid, ark);
        return fetchDasImageBytes(handle, resolvedApid ?? imageId, imageId, ark, ark, frameIdentity);
      };

      const downloadVerifiedDasTarget = async (
        handle: HeadedBrowserHandle,
        dasId: string,
        label: string,
        fallbackIdentity?: DasFrameIdentity,
        ark: string | null = null
      ) => {
        const nodeJson = await fetchImageMetaJson(
          handle,
          `${endpoints.webOrigin}/das/v2/${encodeURIComponent(dasId)}`,
          SERVICE_JSON_ACCEPT,
          label
        );
        const resolution = resolveDasNodeDownload(nodeJson, label);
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
        let frameIdentity = extractDasFrameIdentityFromNode(nodeJson, fallbackIdentity);
        if (frameIdentity.dgs_number === null || frameIdentity.image_number === null) {
          const parentIdentity = await tryResolveDasParentIdentity(handle, resolution.apid ?? dasId, label);
          frameIdentity = {
            dgs_number: frameIdentity.dgs_number ?? parentIdentity.dgs_number,
            image_number: frameIdentity.image_number ?? parentIdentity.image_number,
          };
        }
        const resolvedDasArk = ark ?? extractDasNodeArk(nodeJson);
        return fetchDasImageBytes(
          handle,
          resolution.apid ?? dasId,
          dasId,
          label,
          resolvedDasArk,
          frameIdentity
        );
      };

      if (target.kind === 'artifact_url' && !isSameOrigin(target.url)) {
        return downloadDirectViaNode(target.url);
      }

      return withAuthenticatedPage(async (handle) => {
        if (target.kind === 'das_frame_locator') {
          const parsedIdentity = extractDasFrameIdentityFromName(target.frameName);
          return downloadVerifiedDasTarget(handle, target.locator, target.locator, {
            dgs_number: target.dgsNumber,
            image_number: parsedIdentity.image_number,
          });
        }
        if (target.kind === 'das_apid') {
          return downloadVerifiedDasTarget(handle, target.apid, target.apid);
        }
        if (target.kind === 'record_image_ark') {
          if (offset === 0) {
            return downloadVerifiedRecordImageArk(handle, target.ark, target.imageId);
          }
          const metaJson = await fetchImageMetaJson(
            handle,
            `${endpoints.webOrigin}/${target.ark}`,
            GEDCOMX_JSON_ACCEPT,
            target.ark
          );
          const resolution = resolveRecordImageDownload(metaJson, target.ark);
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
          const nav = extractRecordImageNavigation(metaJson);
          const directAdjacentArk = await resolveAdjacentRecordImageArkByLinks({
            initialArk: target.ark,
            initialNav: nav,
            offset,
            fetchImageMeta: (ark) =>
              fetchImageMetaJson(handle, `${endpoints.webOrigin}/${ark}`, GEDCOMX_JSON_ACCEPT, ark),
          });
          if (directAdjacentArk) {
            const adjImageId = directAdjacentArk.replace(/^ark:\/61903\//i, '');
            return downloadVerifiedRecordImageArk(handle, directAdjacentArk, adjImageId);
          }

          const sourceApid = resolution.apid ?? nav.apid;
          if (!sourceApid) {
            throw new FamilySearchError(
              'IMAGE_UNAVAILABLE',
              `Cannot resolve adjacent frame (offset ${offset}) for '${target.ark}': image metadata did not expose a DAS APID or prev/next link.`,
              { exitCode: 1, requiresInteractiveHuman: false }
            );
          }
          const parentsJson = await fetchImageMetaJson(
            handle,
            `${endpoints.webOrigin}/das/v2/${encodeURIComponent(sourceApid)}/parents`,
            SERVICE_JSON_ACCEPT,
            target.ark
          );
          const parentInfo = parseDasParentsResponse(parentsJson);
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
          const childrenJson = await fetchImageMetaJson(
            handle,
            `${endpoints.webOrigin}/das/v2/${encodeURIComponent(`dgs:${parentInfo.dgs_number}`)}/children?pos=${targetImageNumber - 1}&count=1`,
            SERVICE_JSON_ACCEPT,
            `dgs:${parentInfo.dgs_number}`
          );
          const targetFrame = parseDasFilmChildrenResponse(childrenJson, parentInfo.dgs_number, env)[0];
          if (!targetFrame) {
            throw new FamilySearchError(
              'NOT_FOUND',
              `Frame ${targetImageNumber} (offset ${offset} from image ${parentInfo.image_number}) does not exist on DGS ${parentInfo.dgs_number}.`,
              { exitCode: 1, requiresInteractiveHuman: false }
            );
          }
          return downloadVerifiedDasTarget(
            handle,
            targetFrame.apid,
            targetFrame.locator,
            {
              dgs_number: parentInfo.dgs_number,
              image_number: targetFrame.image_number,
            },
            targetFrame.ark
          );
        }

        let artifactUrl: string;
        if (target.kind === 'memory_id') {
          const meta = await fetchJsonViaBrowser(
            handle,
            `${endpoints.webOrigin}/platform/memories/memories/${encodeURIComponent(target.memoryId)}`,
            GEDCOMX_JSON_ACCEPT
          );
          const discovered = extractArtifactUrlFromMemoryPayload(meta);
          if (!discovered) {
            throw new FamilySearchError(
              'NOT_FOUND',
              `No downloadable artifact URL found for memory '${target.memoryId}'.`
            );
          }
          artifactUrl = assertAllowedFamilySearchUrl(discovered).toString();
        } else if (target.kind === 'memory_ark') {
          const meta = await fetchJsonViaBrowser(
            handle,
            `${endpoints.webOrigin}/${target.ark}`,
            GEDCOMX_JSON_ACCEPT
          );
          const discovered = extractArtifactUrlFromMemoryPayload(meta);
          if (!discovered) {
            throw new FamilySearchError(
              'NOT_FOUND',
              `No downloadable artifact URL found for memory '${target.ark}'.`
            );
          }
          artifactUrl = assertAllowedFamilySearchUrl(discovered).toString();
        } else {
          artifactUrl = target.url;
        }

        if (!isSameOrigin(artifactUrl)) {
          return downloadDirectViaNode(artifactUrl);
        }

        const res = await fetchInContextWithRateLimitRetry({
          handle,
          url: artifactUrl,
          acceptHeader: '*/*',
          timeoutMs,
          retry: retryOpts,
          retryEmptyBody: true,
        });
        const bytes = Buffer.from(res.bodyBase64, 'base64');
        const sample = bytes.subarray(0, 8192).toString('utf8');
        assertBrowserNotChallengedOrSignedOut(res.url, sample, res.status);
        assertValidBinaryDownloadResponse({
          status: res.status,
          url: res.url,
          contentType: res.contentType,
          bytes,
        });
        return {
          sourceUrl: res.url,
          bytes,
          contentType: res.contentType,
          ark: resolvedArk,
          dgsNumber: null,
          imageNumber: null,
        };
      });
    },

    async getFilm(
      rawTarget: string,
      filmOptions: { readonly start?: number | undefined; readonly limit: number }
    ) {
      const parsedTarget = parseFilmTarget(rawTarget, env);
      return withAuthenticatedPage(async (handle) => {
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
            const imgMeta = await fetchImageMetaJson(
              handle,
              `${endpoints.webOrigin}/${parsedTarget.ark}`,
              GEDCOMX_JSON_ACCEPT,
              parsedTarget.ark
            );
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
            const parentsData = await fetchImageMetaJson(
              handle,
              `${endpoints.webOrigin}/das/v2/${encodeURIComponent(nav.apid)}/parents`,
              SERVICE_JSON_ACCEPT,
              parsedTarget.ark
            );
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
            const apidNodeData = await fetchImageMetaJson(
              handle,
              `${endpoints.webOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}`,
              SERVICE_JSON_ACCEPT,
              parsedTarget.apid
            );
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
                const childrenData = await fetchImageMetaJson(
                  handle,
                  `${endpoints.webOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}/children?pos=${start - 1}&count=${filmOptions.limit}`,
                  SERVICE_JSON_ACCEPT,
                  parsedTarget.apid
                );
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
                  transport: 'browser',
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
                const parentsData = await fetchImageMetaJson(
                  handle,
                  `${endpoints.webOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}/parents`,
                  SERVICE_JSON_ACCEPT,
                  parsedTarget.apid
                );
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
          const nodeData = await fetchImageMetaJson(
            handle,
            `${endpoints.webOrigin}/das/v2/${encodedDgs}`,
            SERVICE_JSON_ACCEPT,
            dgsLabel
          );
          assertDasFilmNodeAccessible(nodeData, dgsNumber);
          filmNode = parseDasFilmNodeResponse(nodeData, dgsNumber);
        }
        const start =
          filmOptions.start ?? (currentImageNumber !== null ? Math.max(1, currentImageNumber - 1) : 1);
        const fetchCount =
          currentImageNumber !== null && filmOptions.start === undefined
            ? Math.max(filmOptions.limit, 3)
            : filmOptions.limit;
        const childrenData = await fetchImageMetaJson(
          handle,
          `${endpoints.webOrigin}/das/v2/${encodedDgs}/children?pos=${start - 1}&count=${fetchCount}`,
          SERVICE_JSON_ACCEPT,
          dgsLabel
        );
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
          transport: 'browser',
        });
      });
    },

    async search(params: FsSearchParams) {
      const qs = buildSearchQueryParams(params);
      const searchUrl =
        params.scope === 'tree'
          ? `${endpoints.webOrigin}/platform/tree/search?${qs.toString()}`
          : `${endpoints.webOrigin}/service/search/hr/v2/personas?${qs.toString()}`;
      const accept = params.scope === 'tree' ? GEDCOMX_ATOM_ACCEPT : SERVICE_JSON_ACCEPT;
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, searchUrl, accept, true);
        return normalizeSearchResponse(data, params, env, 'browser');
      });
    },

    async getRecord(arkOrUrl: string) {
      const { ark, canonicalUrl } = parseRecordTarget(arkOrUrl, env);
      const requestUrl = buildRecordRequestUrl(ark, endpoints.webOrigin);
      const currentYear = new Date(ctx.nowMs()).getUTCFullYear();
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, requestUrl, GEDCOMX_JSON_ACCEPT);
        return normalizeRecordResponse(data, ark, canonicalUrl, 'browser', currentYear);
      });
    },

    async searchCatalog(params: FsCatalogParams) {
      const url = buildCatalogRequestUrl(params, env);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, url, 'application/json', true);
        return normalizeCatalogResponse(data, params, env, 'browser');
      });
    },

    async getCatalogItem(catalogId: string) {
      const safeId = parseCatalogIdTarget(catalogId);
      const url = buildCatalogItemRequestUrl(safeId, env);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, url, 'application/json', false);
        return normalizeCatalogItemResponse(data, safeId, env, 'browser');
      });
    },
  };
}
