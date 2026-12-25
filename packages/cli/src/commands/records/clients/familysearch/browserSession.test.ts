import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRecordContext } from '../../runtime/types.js';
import { acquireBrowserHandle, createBrowserSessionRunner, runBrowserLogin } from './browserSession.js';
import { runBrowserLogin as transportRunBrowserLogin } from './browserTransport.js';
import { DEFAULT_CDP_CONNECT_TIMEOUT_MS } from './cdpDiscovery.js';
import type { HeadedBrowserFactory, HeadedBrowserFetchResponse, HeadedBrowserHandle } from './types.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempConfigDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-fs-session-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeCtx(env: NodeJS.ProcessEnv = {}) {
  const stderrLines: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: () => undefined,
      stderr: (line) => {
        stderrLines.push(line);
      },
    },
    env,
    cwd: process.cwd(),
    sleepFn: async () => undefined,
    nowMs: () => 1_750_000_000_000,
  });
  return { ctx, stderrLines };
}

function makeJsonResponse(body: unknown, url: string, status = 200): HeadedBrowserFetchResponse {
  return {
    status,
    url,
    contentType: 'application/json',
    bodyBase64: Buffer.from(JSON.stringify(body), 'utf8').toString('base64'),
  };
}

function makeMockHandle(options: {
  readonly kind?: 'persistent' | 'cdp';
  readonly currentUrl?: string;
  readonly currentHtml?: string;
  readonly fetchImpl?: HeadedBrowserHandle['fetchInContext'];
}): {
  readonly handle: HeadedBrowserHandle;
  readonly gotoSpy: ReturnType<typeof vi.fn>;
  readonly closeSpy: ReturnType<typeof vi.fn>;
} {
  const currentUrl = options.currentUrl ?? 'https://www.familysearch.org/tree/overview';
  const currentHtml = options.currentHtml ?? '<html><body>Tree</body></html>';
  const gotoSpy = vi.fn(async (url: string) => ({ url, html: currentHtml }));
  const closeSpy = vi.fn(async () => undefined);
  const handle: HeadedBrowserHandle = {
    kind: options.kind ?? 'persistent',
    goto: gotoSpy,
    currentState: async () => ({ url: currentUrl, html: currentHtml }),
    fetchInContext:
      options.fetchImpl ??
      (async (url) => makeJsonResponse({ users: [{ id: 'U1', contactName: 'Sidney Jones' }] }, url)),
    close: closeSpy,
  };
  return { handle, gotoSpy, closeSpy };
}

describe('browserSession', () => {
  it('re-exports runBrowserLogin from browserTransport.ts with identical identity', () => {
    expect(transportRunBrowserLogin).toBe(runBrowserLogin);
  });

  it('acquireBrowserHandle applies CDP timeout floor when connecting via explicit CDP URL', async () => {
    const seenTimeouts: number[] = [];
    const { handle } = makeMockHandle({ kind: 'cdp' });
    const factory: HeadedBrowserFactory = async (opts) => {
      seenTimeouts.push(opts.timeoutMs);
      return handle;
    };
    const { ctx } = makeCtx({});

    const acquired = await acquireBrowserHandle({
      env: 'production',
      profileDir: '/tmp/profile',
      storedCdpSetting: 'http://127.0.0.1:9222',
      timeoutMs: 1_000,
      ctx,
      overrides: { browserFactory: factory },
    });

    expect(acquired).toBe(handle);
    expect(seenTimeouts).toEqual([DEFAULT_CDP_CONNECT_TIMEOUT_MS]);
  });

  it('runBrowserLogin rejects non-interactive environments before opening a browser', async () => {
    const factory = vi.fn<HeadedBrowserFactory>();
    const { ctx } = makeCtx({});

    await expect(
      runBrowserLogin({
        env: 'production',
        timeoutMs: 5_000,
        ctx,
        overrides: { isInteractive: () => false, browserFactory: factory },
      })
    ).rejects.toMatchObject({ errorCode: 'INTERACTIVE_HUMAN_AUTH_REQUIRED' });
    expect(factory).not.toHaveBeenCalled();
  });

  it('runBrowserLogin persists session and closes the browser handle on success', async () => {
    const configDir = makeTempConfigDir();
    const { ctx, stderrLines } = makeCtx({ KINLOOM_FAMILYSEARCH_CONFIG_DIR: configDir });
    const { handle, gotoSpy, closeSpy } = makeMockHandle({
      fetchImpl: async (url) =>
        makeJsonResponse(
          { users: [{ id: 'U-100', contactName: 'Sidney Jones', displayName: 'Sidney Jones' }] },
          url
        ),
    });

    const result = await runBrowserLogin({
      env: 'production',
      timeoutMs: 5_000,
      ctx,
      overrides: {
        isInteractive: () => true,
        waitForEnter: async () => undefined,
        browserFactory: async () => handle,
      },
    });

    expect(gotoSpy).toHaveBeenCalledWith('https://www.familysearch.org/tree/overview', 5_000);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(stderrLines[0]).toContain('visible browser window');
    expect(result.session.mode).toBe('browser');
    expect(result.session.user?.contact_name).toBe('Sidney Jones');
    expect(fs.existsSync(result.sessionPath)).toBe(true);
  });

  it('runBrowserLogin throws SESSION_EXPIRED when current user payload indicates signed-out state', async () => {
    const configDir = makeTempConfigDir();
    const { ctx } = makeCtx({ KINLOOM_FAMILYSEARCH_CONFIG_DIR: configDir });
    const { handle, closeSpy } = makeMockHandle({
      fetchImpl: async (url) => makeJsonResponse({ loggedIn: false }, url),
    });

    await expect(
      runBrowserLogin({
        env: 'production',
        timeoutMs: 5_000,
        ctx,
        overrides: {
          isInteractive: () => true,
          waitForEnter: async () => undefined,
          browserFactory: async () => handle,
        },
      })
    ).rejects.toMatchObject({ errorCode: 'SESSION_EXPIRED' });
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('createBrowserSessionRunner shares one HeadedBrowserHandle across nested withSession calls', async () => {
    const { ctx } = makeCtx({});
    const { handle, gotoSpy, closeSpy } = makeMockHandle({ kind: 'persistent' });
    const factory = vi.fn<HeadedBrowserFactory>(async () => handle);

    const runner = createBrowserSessionRunner({
      env: 'production',
      profileDir: '/tmp/profile',
      timeoutMs: 5_000,
      ctx,
      overrides: { browserFactory: factory },
    });

    const handlesSeen: HeadedBrowserHandle[] = [];
    await runner.withSession(async () => {
      await runner.withAuthenticatedPage(async (h) => {
        handlesSeen.push(h);
      });
      await runner.withSession(async () => {
        await runner.withAuthenticatedPage(async (h) => {
          handlesSeen.push(h);
        });
      });
    });

    expect(factory).toHaveBeenCalledTimes(1);
    expect(gotoSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(handlesSeen).toEqual([handle, handle]);
  });

  it('createBrowserSessionRunner reuses an existing FamilySearch CDP page without navigating', async () => {
    const { ctx } = makeCtx({});
    const { handle, gotoSpy, closeSpy } = makeMockHandle({
      kind: 'cdp',
      currentUrl: 'https://www.familysearch.org/tree/person/details/KWQS-BBQ',
      fetchImpl: async (url) => makeJsonResponse({ ok: true }, url),
    });

    const runner = createBrowserSessionRunner({
      env: 'production',
      cdpUrl: 'http://127.0.0.1:9222',
      timeoutMs: 5_000,
      ctx,
      overrides: { browserFactory: async () => handle },
    });

    const data = await runner.withAuthenticatedPage((h) =>
      runner.fetchJsonViaBrowser(
        h,
        'https://www.familysearch.org/platform/tree/persons/KWQS-BBQ',
        'application/json'
      )
    );

    expect(gotoSpy).not.toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(data).toEqual({ ok: true });
  });
});
