import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CdpEndpointError, type PlaywrightHeadedModule, type PlaywrightPageLike } from './cdp.js';
import { createHeadedPlaywrightBrowserHandle, wrapPlaywrightPage } from './playwrightLifecycle.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('records runtime playwrightLifecycle', () => {
  it('serializes page operations in FIFO order and validates URLs before enqueueing', async () => {
    const events: string[] = [];
    let releaseFirstGoto: (() => void) | undefined;
    const firstGotoDone = new Promise<void>((resolve) => {
      releaseFirstGoto = resolve;
    });

    const page: PlaywrightPageLike = {
      goto: vi.fn(async (url: string) => {
        events.push(`goto:start:${url}`);
        if (url.endsWith('/first')) {
          await firstGotoDone;
        }
        events.push(`goto:end:${url}`);
      }),
      url: () => 'https://example.org/page',
      content: async () => '<html>ok</html>',
      evaluate: async <R, A>(fn: (arg: A) => Promise<R> | R, arg: A): Promise<R> => fn(arg),
      close: vi.fn(async () => undefined),
    };

    const handle = wrapPlaywrightPage({
      kind: 'persistent',
      page,
      context: {
        pages: () => [page],
        newPage: async () => page,
        cookies: async (urls) => {
          events.push(`cookies:${Array.isArray(urls) ? urls.join(',') : String(urls ?? '')}`);
          return [{ name: 'sid', value: 'token-123' }];
        },
        close: async () => undefined,
      },
      cookieOrigins: ['https://example.org'],
      validateUrl: (url) => {
        if (!url.startsWith('https://example.org/')) {
          throw new Error(`Disallowed URL: ${url}`);
        }
      },
      closeTarget: async () => undefined,
    });

    await expect(handle.goto('https://evil.example/bad', 1_000)).rejects.toThrow(/Disallowed URL/);
    await expect(handle.fetchInContext('https://evil.example/bad', '*/*', 1_000)).rejects.toThrow(
      /Disallowed URL/
    );

    const p1 = handle.goto('https://example.org/first', 1_000);
    const p2 = handle.hasCookie('sid');
    const p3 = handle.goto('https://example.org/second', 1_000);

    await Promise.resolve();
    expect(events).toEqual(['goto:start:https://example.org/first']);

    releaseFirstGoto?.();
    const [, hasSid] = await Promise.all([p1, p2, p3]);
    expect(hasSid).toBe(true);
    expect(events).toEqual([
      'goto:start:https://example.org/first',
      'goto:end:https://example.org/first',
      'cookies:https://example.org',
      'goto:start:https://example.org/second',
      'goto:end:https://example.org/second',
    ]);
  });

  it('executes in-context fetch with chunked base64 encoding, bearer cookie attachment, and header extraction', async () => {
    const largeBytes = new Uint8Array(0x8000 * 2 + 17);
    for (let i = 0; i < largeBytes.length; i += 1) {
      largeBytes[i] = i % 251;
    }

    const capturedHeaders: Record<string, string>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedHeaders.push({ ...(init?.headers as Record<string, string>) });
        return new Response(largeBytes, {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'retry-after': '12',
            'x-entity-forwarded-id': 'PID-999',
          },
        });
      })
    );
    vi.stubGlobal('document', { cookie: 'other=1; fssessionid=abc%20def; tail=2' });

    const page: PlaywrightPageLike = {
      goto: vi.fn(async () => undefined),
      url: () => 'https://www.familysearch.org/tree',
      content: async () => '<html></html>',
      evaluate: async <R, A>(fn: (arg: A) => Promise<R> | R, arg: A): Promise<R> => fn(arg),
      close: vi.fn(async () => undefined),
    };

    const handle = wrapPlaywrightPage({
      kind: 'cdp',
      page,
      validateUrl: () => undefined,
      bearerCookie: {
        cookieName: 'fssessionid',
        allowedHosts: ['www.familysearch.org'],
        pathPrefixes: ['/platform/'],
      },
      responseHeaders: [
        { header: 'retry-after', property: 'retryAfter' },
        { header: 'location', property: 'location' },
        { header: 'cf-mitigated', property: 'cfMitigated', includeNull: true },
        { header: 'x-entity-forwarded-id', property: 'xEntityForwardedId' },
      ],
      closeTarget: async () => undefined,
    });

    const apiRes = await handle.fetchInContext(
      'https://www.familysearch.org/platform/tree/persons/1',
      'application/json',
      5_000
    );
    expect(apiRes.status).toBe(200);
    expect(Buffer.from(apiRes.bodyBase64, 'base64')).toEqual(Buffer.from(largeBytes));
    expect(apiRes.retryAfter).toBe('12');
    expect(apiRes.xEntityForwardedId).toBe('PID-999');
    expect(apiRes.cfMitigated).toBeNull();
    expect('location' in apiRes).toBe(false);
    expect(capturedHeaders[0]?.['Authorization']).toBe('Bearer abc def');

    // Non-matching path must not attach bearer token.
    await handle.fetchInContext('https://www.familysearch.org/public/info', 'text/html', 5_000);
    expect(capturedHeaders[1]?.['Authorization']).toBeUndefined();
    expect(await handle.hasCookie('fssessionid')).toBe(false);
  });

  it('reuses matching CDP tabs, closes temporary CDP tabs, launches headless:false persistent contexts, and maps CDP errors', async () => {
    const tmp = makeTempDir('kinloom-pw-runtime-');
    const reusedPage: PlaywrightPageLike = {
      goto: vi.fn(async () => undefined),
      url: () => 'https://example.org/app',
      content: async () => '<html>app</html>',
      evaluate: async <R, A>(fn: (arg: A) => Promise<R> | R, arg: A): Promise<R> => fn(arg),
      close: vi.fn(async () => undefined),
    };
    const tempPage: PlaywrightPageLike = {
      goto: vi.fn(async () => undefined),
      url: () => 'about:blank',
      content: async () => '<html>blank</html>',
      evaluate: async <R, A>(fn: (arg: A) => Promise<R> | R, arg: A): Promise<R> => fn(arg),
      close: vi.fn(async () => undefined),
    };
    const browserClose = vi.fn(async () => undefined);
    const contextClose = vi.fn(async () => undefined);
    let disconnectedCb: (() => void) | undefined;
    let launchOpts: { readonly headless: false; readonly args?: string[] } | undefined;

    const makePlaywright = (pages: PlaywrightPageLike[]): PlaywrightHeadedModule => ({
      chromium: {
        connectOverCDP: vi.fn(async () => ({
          contexts: () => [
            {
              pages: () => pages,
              newPage: async () => tempPage,
              close: async () => undefined,
            },
          ],
          newContext: async () => ({
            pages: () => [],
            newPage: async () => tempPage,
            close: async () => undefined,
          }),
          close: browserClose,
          on: (_event: 'disconnected', listener: () => void) => {
            disconnectedCb = listener;
          },
        })),
        launchPersistentContext: vi.fn(async (_dir, opts) => {
          launchOpts = opts;
          return {
            pages: () => [reusedPage],
            newPage: async () => tempPage,
            close: contextClose,
          };
        }),
      },
    });

    // 1. Reused CDP tab: closing handle disconnects browser without closing user's tab.
    const reusedHandle = await createHeadedPlaywrightBrowserHandle({
      env: {},
      profileDir: path.join(tmp, 'p1'),
      cdpUrl: 'http://127.0.0.1:9222',
      timeoutMs: 2_000,
      loadPlaywright: async () => makePlaywright([reusedPage]),
      validateUrl: () => undefined,
      isReusablePageUrl: (u) => u.startsWith('https://example.org/'),
    });
    const onDisc = vi.fn();
    reusedHandle.onDisconnected?.(onDisc);
    disconnectedCb?.();
    expect(onDisc).toHaveBeenCalledTimes(1);
    await reusedHandle.close();
    expect(reusedPage.close).not.toHaveBeenCalled();
    expect(browserClose).toHaveBeenCalledTimes(1);

    // 2. Temporary CDP tab: closing handle closes tempPage and browser.
    const tempHandle = await createHeadedPlaywrightBrowserHandle({
      env: {},
      profileDir: path.join(tmp, 'p2'),
      cdpUrl: 'http://127.0.0.1:9222',
      timeoutMs: 2_000,
      loadPlaywright: async () => makePlaywright([]),
      validateUrl: () => undefined,
      isReusablePageUrl: (u) => u.startsWith('https://example.org/'),
    });
    await tempHandle.close();
    expect(tempPage.close).toHaveBeenCalledTimes(1);
    expect(browserClose).toHaveBeenCalledTimes(2);

    // 3. Persistent context: strict headless: false with standard args.
    const persistentHandle = await createHeadedPlaywrightBrowserHandle({
      env: {},
      profileDir: path.join(tmp, 'p3'),
      timeoutMs: 2_000,
      loadPlaywright: async () => makePlaywright([reusedPage]),
      validateUrl: () => undefined,
      isReusablePageUrl: () => false,
    });
    expect(launchOpts).toMatchObject({
      headless: false,
      args: ['--no-first-run', '--no-default-browser-check'],
    });
    await persistentHandle.close();
    expect(contextClose).toHaveBeenCalledTimes(1);

    // 4. Error mapping hook translates CdpEndpointError.
    await expect(
      createHeadedPlaywrightBrowserHandle({
        env: {},
        profileDir: path.join(tmp, 'p4'),
        cdpUrl: 'http://example.com:9222',
        timeoutMs: 2_000,
        loadPlaywright: async () => makePlaywright([]),
        validateUrl: () => undefined,
        isReusablePageUrl: () => false,
        mapCdpError: (err) => {
          if (err instanceof CdpEndpointError) {
            throw new Error(`MAPPED:${err.code}`);
          }
          throw err;
        },
      })
    ).rejects.toThrow('MAPPED:UNSUPPORTED_HOST');
  });
});
