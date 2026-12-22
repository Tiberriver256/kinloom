import {
  loadOptionalPlaywrightHeaded,
  type PlaywrightBrowserLike,
  type PlaywrightContextLike,
  type PlaywrightHeadedModule,
  type PlaywrightPageLike,
} from '../../runtime/cdp.js';
import {
  DEFAULT_CDP_CONNECT_TIMEOUT_MS,
  resolveCdpEndpoint,
  rethrowAsFamilySearchCdpError,
} from './cdpDiscovery.js';
import { assertAllowedFamilySearchUrl } from './identifiers.js';
import { detectFamilySearchLoginRedirect } from './rateLimitAndBinary.js';
import { ensurePrivateDir } from './session.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
} from './types.js';

export type { PlaywrightBrowserLike, PlaywrightContextLike, PlaywrightHeadedModule, PlaywrightPageLike };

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
    playwrightMod = await loadOptionalPlaywrightHeaded(options.loadPlaywright);
  } catch (err: unknown) {
    rethrowAsFamilySearchCdpError(err);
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
