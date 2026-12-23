import {
  DEFAULT_CDP_CONNECT_TIMEOUT_MS,
  ensurePrivateDir,
  loadOptionalPlaywrightHeaded,
  type PlaywrightBrowserLike,
  type PlaywrightContextLike,
  type PlaywrightHeadedModule,
  type PlaywrightPageLike,
  resolveLocalhostCdpEndpoint,
} from './cdp.js';

export type { PlaywrightBrowserLike, PlaywrightContextLike, PlaywrightHeadedModule, PlaywrightPageLike };

export interface HeadedPageState {
  readonly url: string;
  readonly html: string;
}

export interface PlaywrightFetchResponse {
  readonly status: number;
  readonly url: string;
  readonly contentType: string;
  readonly bodyBase64: string;
  readonly cfMitigated?: string | null | undefined;
  readonly retryAfter?: string | null | undefined;
  readonly location?: string | null | undefined;
  readonly xEntityForwardedId?: string | null | undefined;
}

export type PlaywrightResponseHeaderProperty =
  | 'cfMitigated'
  | 'retryAfter'
  | 'location'
  | 'xEntityForwardedId';

export interface PlaywrightResponseHeaderMapping {
  readonly header: string;
  readonly property: PlaywrightResponseHeaderProperty;
  readonly includeNull?: boolean | undefined;
}

export interface PlaywrightBearerCookieConfig {
  readonly cookieName: string;
  readonly allowedHosts: readonly string[];
  readonly pathPrefixes: readonly string[];
}

export interface SharedPlaywrightBrowserHandle {
  readonly kind: 'persistent' | 'cdp';
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
  goto(url: string, timeoutMs: number): Promise<HeadedPageState>;
  currentState(): Promise<HeadedPageState>;
  hasCookie(name: string): Promise<boolean>;
  fetchInContext(url: string, acceptHeader: string, timeoutMs: number): Promise<PlaywrightFetchResponse>;
  close(): Promise<void>;
  readonly onDisconnected?: ((listener: () => void) => void) | undefined;
}

export interface WrapPlaywrightPageOptions {
  readonly kind: 'persistent' | 'cdp';
  readonly page: PlaywrightPageLike;
  readonly context?: PlaywrightContextLike | undefined;
  readonly closeTarget: () => Promise<void>;
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
  readonly onDisconnected?: ((listener: () => void) => void) | undefined;
  readonly validateUrl: (url: string) => void;
  readonly cookieOrigins?: readonly string[] | undefined;
  readonly bearerCookie?: PlaywrightBearerCookieConfig | undefined;
  readonly responseHeaders?: readonly PlaywrightResponseHeaderMapping[] | undefined;
}

export interface CreateHeadedPlaywrightBrowserOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly profileDir: string;
  readonly cdpUrl?: string | undefined;
  readonly timeoutMs: number;
  readonly loadPlaywright?: (() => Promise<PlaywrightHeadedModule>) | undefined;
  readonly validateUrl: (url: string) => void;
  readonly isReusablePageUrl: (rawUrl: string) => boolean;
  readonly mapCdpError?: ((err: unknown) => never) | undefined;
  readonly cookieOrigins?: readonly string[] | undefined;
  readonly bearerCookie?: PlaywrightBearerCookieConfig | undefined;
  readonly responseHeaders?: readonly PlaywrightResponseHeaderMapping[] | undefined;
}

interface EvaluateFetchRequest {
  readonly url: string;
  readonly accept: string;
  readonly timeoutMs: number;
  readonly bearerCookie?: PlaywrightBearerCookieConfig | undefined;
  readonly responseHeaders: readonly PlaywrightResponseHeaderMapping[];
}

export function wrapPlaywrightPage(options: WrapPlaywrightPageOptions): SharedPlaywrightBrowserHandle {
  const { page, context, closeTarget, validateUrl, cookieOrigins, bearerCookie } = options;
  const responseHeaders = options.responseHeaders ?? [];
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

    async goto(url: string, timeoutMs: number): Promise<HeadedPageState> {
      validateUrl(url);
      return enqueuePageOp(async () => {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        return {
          url: page.url(),
          html: await page.content(),
        };
      });
    },

    async currentState(): Promise<HeadedPageState> {
      return enqueuePageOp(async () => ({
        url: page.url(),
        html: await page.content(),
      }));
    },

    async hasCookie(name: string): Promise<boolean> {
      return enqueuePageOp(async () => {
        if (context && typeof context.cookies === 'function') {
          const cookies =
            cookieOrigins && cookieOrigins.length > 0
              ? await context.cookies(cookieOrigins)
              : await context.cookies();
          return cookies.some((cookie) => cookie.name === name && cookie.value.trim().length > 0);
        }
        return false;
      });
    },

    async fetchInContext(
      url: string,
      acceptHeader: string,
      timeoutMs: number
    ): Promise<PlaywrightFetchResponse> {
      validateUrl(url);
      return enqueuePageOp(() =>
        page.evaluate(
          async (req: EvaluateFetchRequest): Promise<PlaywrightFetchResponse> => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), req.timeoutMs);
            try {
              const headers: Record<string, string> = { Accept: req.accept };
              if (req.bearerCookie) {
                let shouldAttachBearer = false;
                try {
                  const parsed = new URL(req.url);
                  const host = parsed.hostname.toLowerCase();
                  const isAllowedHost = req.bearerCookie.allowedHosts.includes(host);
                  const isAllowedPath = req.bearerCookie.pathPrefixes.some((prefix) =>
                    parsed.pathname.startsWith(prefix)
                  );
                  shouldAttachBearer = isAllowedHost && isAllowedPath;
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
                    const cookieName = part.slice(0, eqIdx).trim();
                    if (cookieName === req.bearerCookie.cookieName) {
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

              const extraHeaders: {
                cfMitigated?: string | null;
                retryAfter?: string | null;
                location?: string | null;
                xEntityForwardedId?: string | null;
              } = {};
              for (const mapping of req.responseHeaders) {
                const value = response.headers.get(mapping.header);
                if (value !== null || mapping.includeNull) {
                  extraHeaders[mapping.property] = value;
                }
              }

              return {
                status: response.status,
                url: response.url || req.url,
                contentType: response.headers.get('content-type') ?? 'application/octet-stream',
                bodyBase64: btoa(binary),
                ...extraHeaders,
              };
            } finally {
              clearTimeout(timer);
            }
          },
          {
            url,
            accept: acceptHeader,
            timeoutMs,
            ...(bearerCookie ? { bearerCookie } : {}),
            responseHeaders,
          }
        )
      );
    },

    async close(): Promise<void> {
      await closeTarget();
    },
  };
}

export async function createHeadedPlaywrightBrowserHandle(
  options: CreateHeadedPlaywrightBrowserOptions
): Promise<SharedPlaywrightBrowserHandle> {
  let playwrightMod: PlaywrightHeadedModule;
  try {
    playwrightMod = await loadOptionalPlaywrightHeaded(options.loadPlaywright);
  } catch (err: unknown) {
    if (options.mapCdpError) {
      options.mapCdpError(err);
    }
    throw err;
  }

  if (options.cdpUrl) {
    let safeCdp: string;
    try {
      safeCdp = resolveLocalhostCdpEndpoint(options.cdpUrl, { env: options.env });
    } catch (err: unknown) {
      if (options.mapCdpError) {
        options.mapCdpError(err);
      }
      throw err;
    }

    const connectTimeoutMs = Math.max(options.timeoutMs, DEFAULT_CDP_CONNECT_TIMEOUT_MS);
    const browser = await playwrightMod.chromium.connectOverCDP(safeCdp, {
      timeout: connectTimeoutMs,
    });
    const contexts = browser.contexts();
    let reused: { readonly context: PlaywrightContextLike; readonly page: PlaywrightPageLike } | undefined;
    for (const candidateContext of contexts) {
      const match = candidateContext
        .pages()
        .find((candidatePage) => options.isReusablePageUrl(candidatePage.url()));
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
      return wrapPlaywrightPage({
        kind: 'cdp',
        cdpUrl: safeCdp,
        context: reused.context,
        page: reused.page,
        onDisconnected,
        validateUrl: options.validateUrl,
        cookieOrigins: options.cookieOrigins,
        bearerCookie: options.bearerCookie,
        responseHeaders: options.responseHeaders,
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
      context,
      page: tempPage,
      onDisconnected,
      validateUrl: options.validateUrl,
      cookieOrigins: options.cookieOrigins,
      bearerCookie: options.bearerCookie,
      responseHeaders: options.responseHeaders,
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
    context,
    page,
    validateUrl: options.validateUrl,
    cookieOrigins: options.cookieOrigins,
    bearerCookie: options.bearerCookie,
    responseHeaders: options.responseHeaders,
    closeTarget: async () => {
      await context.close();
    },
  });
}
