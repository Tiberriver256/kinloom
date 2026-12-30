import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveBridgeLockPathForDir,
  resolveBridgeSocketPathForDir,
  writeBridgeMetadataFile,
} from '../../runtime/cdpBridge.js';
import { createRecordContext, type RecordCommandContext } from '../../runtime/types.js';
import { createFamilySearchCommand } from '../familysearch.js';
import {
  BRIDGE_ENV_START_TIMEOUT_MS_VAR,
  BRIDGE_TRANSIENT_BASE_DELAY_MS,
  BRIDGE_TRANSIENT_MAX_DELAY_MS,
  BRIDGE_TRANSIENT_MAX_RETRIES,
  type BridgeServerHandle,
  buildBridgeSpawnArgs,
  callBridgeRpc,
  cleanupBridgeFiles,
  computeTransientRetryDelayMs,
  createBridgeClientHandle,
  DEFAULT_BRIDGE_IDLE_TIMEOUT_MS,
  DEFAULT_BRIDGE_READY_TIMEOUT_MS,
  ensureBridgeRunning,
  inspectBridgeStatus,
  isBridgeDisabled,
  isTransientBridgeOrCdpError,
  MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS,
  MAX_ENV_BRIDGE_START_TIMEOUT_MS,
  MIN_ENV_BRIDGE_IDLE_TIMEOUT_MS,
  MIN_ENV_BRIDGE_START_TIMEOUT_MS,
  pingBridge,
  readBridgeMetadata,
  resolveBridgeCliEntry,
  resolveBridgeIdleTimeoutMs,
  resolveBridgeMetadataPath,
  resolveBridgeStartTimeoutMs,
  startFamilySearchBridgeServer,
  stopRunningBridge,
} from './bridge.js';
import { renderFamilySearchRootHelp } from './commandArgs.js';
import { defaultHeadedBrowserFactory, type PlaywrightHeadedModule } from './playwrightLifecycle.js';
import { loadSession, redactFamilySearchSecrets, resolveConfigDir, saveSession } from './session.js';
import {
  type BridgeDaemonSpawner,
  FAMILYSEARCH_LIVING_WARNING,
  FamilySearchError,
  type HeadedBrowserFactory,
  type HeadedBrowserFetchResponse,
} from './types.js';

const tempDirs: string[] = [];
const activeServers: BridgeServerHandle[] = [];

function makeTempDir(prefix = 'kl-fsb-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeIsolatedTestEnv(rawEnv: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const hasConfigDir = Boolean(rawEnv['KINLOOM_FAMILYSEARCH_CONFIG_DIR']?.trim());
  const hasXdg = Boolean(rawEnv['XDG_CONFIG_HOME']?.trim());
  const hasHome = Boolean(rawEnv['HOME']?.trim());
  const hasAppData = Boolean(rawEnv['APPDATA']?.trim());

  if (hasConfigDir && hasXdg && hasHome && hasAppData) {
    return rawEnv;
  }

  const sandboxRoot = makeTempDir('kl-fsb-sandbox-');
  const isolated: NodeJS.ProcessEnv = { ...rawEnv };
  if (!hasHome) {
    isolated['HOME'] = sandboxRoot;
  }
  if (!hasAppData) {
    isolated['APPDATA'] = path.join(sandboxRoot, 'appdata');
  }
  if (!hasXdg && (hasConfigDir || !hasHome)) {
    isolated['XDG_CONFIG_HOME'] = path.join(sandboxRoot, 'xdg');
  }
  if (!hasConfigDir && !hasXdg && !hasHome) {
    isolated['KINLOOM_FAMILYSEARCH_CONFIG_DIR'] = path.join(sandboxRoot, 'config');
  }
  return isolated;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop();
    if (server) {
      await server.stop();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface TestCapture {
  readonly ctx: RecordCommandContext;
  readonly stdout: string[];
  readonly stderr: string[];
}

function makeTestContext(env: NodeJS.ProcessEnv = {}): TestCapture {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env: makeIsolatedTestEnv(env),
    cwd: process.cwd(),
    fetchImpl: async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    execFileImpl: async () => ({ stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }),
    sleepFn: async () => {},
    nowMs: () => Date.now(),
  });
  return { ctx, stdout, stderr };
}

const PERSON_FIXTURE = {
  persons: [
    {
      id: 'KWC1-234',
      living: false,
      display: {
        name: 'Alden Mercer',
        gender: 'Male',
        lifespan: '1882-1954',
        birthDate: '14 March 1882',
        birthPlace: 'Grand Rapids, Kent, Michigan, United States',
        deathDate: '8 November 1954',
        deathPlace: 'Lansing, Ingham, Michigan, United States',
      },
      facts: [],
    },
  ],
};

const LIVING_PERSON_FIXTURE = {
  persons: [
    {
      id: 'L7XY-890',
      living: true,
      display: { name: 'Clara Vance', gender: 'Female', lifespan: 'Living' },
      facts: [],
    },
  ],
};

const SOURCES_FIXTURE = {
  sourceDescriptions: [
    {
      id: 'SD-100',
      about: 'https://www.familysearch.org/ark:/61903/1:1:ABCD-1234',
      titles: [{ value: '1900 United States Federal Census' }],
      citations: [{ value: '1900 U.S. census, Kent County, Michigan.' }],
      notes: [],
    },
  ],
};

const ANCESTRY_FIXTURE = {
  persons: [
    {
      id: 'KWC1-234',
      living: false,
      display: { name: 'Alden Mercer', ascendancyNumber: 1, lifespan: '1882-1954' },
    },
    {
      id: 'M2AB-345',
      living: false,
      display: { name: 'Sidney Jones', ascendancyNumber: 2, lifespan: '1855-1922' },
    },
  ],
};

const MEMORIES_FIXTURE = {
  sourceDescriptions: [
    {
      id: '98765432',
      resourceType: 'http://gedcomx.org/DigitalArtifact',
      mediaType: 'image/jpeg',
      titles: [{ value: 'Alden Mercer Portrait 1910' }],
      links: {
        memory: { href: 'https://www.familysearch.org/memories/memory/98765432' },
        artifact: { href: 'https://sg30p0.familysearchcdn.org/service/memories/98765432.jpg' },
      },
    },
  ],
};

function makeJsonFetchResponse(url: string, body: unknown, status = 200): HeadedBrowserFetchResponse {
  return {
    status,
    url,
    contentType: 'application/json',
    bodyBase64: Buffer.from(JSON.stringify(body)).toString('base64'),
  };
}

interface FakeBridgeBrowserControls {
  readonly factory: HeadedBrowserFactory;
  readonly getFactoryCalls: () => number;
  readonly getCloseCalls: () => number;
  readonly getMaxConcurrency: () => number;
  readonly triggerDisconnect: () => void;
}

function createFakeBridgeBrowser(
  options: {
    readonly delayMs?: number;
    readonly initialUrl?: string;
    readonly fetchHandler?: (url: string) => HeadedBrowserFetchResponse | Promise<HeadedBrowserFetchResponse>;
  } = {}
): FakeBridgeBrowserControls {
  let factoryCalls = 0;
  let closeCalls = 0;
  let activeOps = 0;
  let maxConcurrency = 0;
  let disconnectListener: (() => void) | undefined;
  let currentUrl = options.initialUrl ?? 'https://www.familysearch.org/tree/overview';

  const trackOp = async <T>(work: () => Promise<T>): Promise<T> => {
    activeOps += 1;
    if (activeOps > maxConcurrency) {
      maxConcurrency = activeOps;
    }
    try {
      if (options.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
      return await work();
    } finally {
      activeOps -= 1;
    }
  };

  const factory: HeadedBrowserFactory = async ({ cdpUrl }) => {
    factoryCalls += 1;
    return {
      kind: 'cdp',
      cdpUrl,
      onDisconnected: (listener) => {
        disconnectListener = listener;
      },
      async currentState() {
        return trackOp(async () => ({
          url: currentUrl,
          html: '<html><title>FamilySearch Tree</title></html>',
        }));
      },
      async goto(url) {
        return trackOp(async () => {
          currentUrl = url;
          return { url, html: '<html><title>FamilySearch Tree</title></html>' };
        });
      },
      async fetchInContext(url) {
        return trackOp(async () => {
          if (options.fetchHandler) {
            return options.fetchHandler(url);
          }
          if (url.includes('/platform/users/current')) {
            return makeJsonFetchResponse(url, {
              users: [{ id: 'cis.user.1', contactName: 'Zhang Wei', personId: 'KWC1-234' }],
            });
          }
          if (url.includes('/platform/tree/persons/KWC1-234/sources')) {
            return makeJsonFetchResponse(url, SOURCES_FIXTURE);
          }
          if (url.includes('/platform/tree/persons/KWC1-234/memories')) {
            return makeJsonFetchResponse(url, MEMORIES_FIXTURE);
          }
          if (url.includes('/platform/tree/persons/KWC1-234')) {
            return makeJsonFetchResponse(url, PERSON_FIXTURE);
          }
          if (url.includes('/platform/tree/persons/L7XY-890/sources')) {
            return makeJsonFetchResponse(url, { sourceDescriptions: [] });
          }
          if (url.includes('/platform/tree/persons/L7XY-890/memories')) {
            return makeJsonFetchResponse(url, { sourceDescriptions: [] });
          }
          if (url.includes('/platform/tree/persons/L7XY-890')) {
            return makeJsonFetchResponse(url, LIVING_PERSON_FIXTURE);
          }
          if (url.includes('/platform/tree/ancestry')) {
            return makeJsonFetchResponse(url, ANCESTRY_FIXTURE);
          }
          return makeJsonFetchResponse(url, { error: 'not found' }, 404);
        });
      },
      async close() {
        closeCalls += 1;
      },
    };
  };

  return {
    factory,
    getFactoryCalls: () => factoryCalls,
    getCloseCalls: () => closeCalls,
    getMaxConcurrency: () => maxConcurrency,
    triggerDisconnect: () => {
      disconnectListener?.();
    },
  };
}

function sendRawSocketLine(socketPath: string, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let out = '';
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write(payload);
    });
    socket.on('data', (chunk) => {
      out += chunk.toString('utf8');
    });
    socket.once('end', () => resolve(out.trim()));
  });
}

describe('FamilySearch auto-closing CDP bridge daemon', () => {
  it('funnels sequential and concurrent CLI calls through ONE shared CDP bridge connection', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };
    const browser = createFakeBridgeBrowser({ delayMs: 15 });

    let spawnCalls = 0;
    const handler = createFamilySearchCommand({
      bridgeSpawner: async ({ familySearchEnv, cdpTarget }) => {
        spawnCalls += 1;
        const srv = await startFamilySearchBridgeServer({
          env,
          familySearchEnv,
          cdpTarget,
          resolvedCdpUrl: cdpTarget,
          browserFactory: browser.factory,
          idleTimeoutMs: 60_000,
        });
        activeServers.push(srv);
        return { pid: process.pid };
      },
    });

    // First CLI call spawns the bridge once.
    const personCap = makeTestContext(env);
    const personRes = await handler(
      ['person', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      personCap.ctx
    );
    expect(personRes.exitCode, personCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(personCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      name: 'Alden Mercer',
      transport: 'browser',
    });

    // Check 0700 dir and 0600 bridge.json / bridge.sock permissions on POSIX.
    if (process.platform !== 'win32') {
      expect(fs.statSync(cfgDir).mode & 0o777).toBe(0o700);
      expect(fs.statSync(resolveBridgeMetadataPath(env)).mode & 0o777).toBe(0o600);
      expect(
        fs.statSync(resolveBridgeSocketPathForDir(resolveConfigDir(env), 'kinloom-fs-')).mode & 0o777
      ).toBe(0o600);
    }

    // Sequential follow-up call reuses the exact same bridge with zero new CDP connection.
    const sourcesCap = makeTestContext(env);
    const sourcesRes = await handler(
      ['sources', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      sourcesCap.ctx
    );
    expect(sourcesRes.exitCode, sourcesCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(sourcesCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      total: 1,
    });

    // Concurrent calls across sibling contexts serialize cleanly through the single bridge queue.
    const concurrentCaps = [makeTestContext(env), makeTestContext(env), makeTestContext(env)];
    const concurrentResults = await Promise.all([
      handler(['person', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'], concurrentCaps[0]!.ctx),
      handler(
        ['ancestry', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
        concurrentCaps[1]!.ctx
      ),
      handler(
        ['memories', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
        concurrentCaps[2]!.ctx
      ),
    ]);
    for (const res of concurrentResults) {
      expect(res.exitCode).toBe(0);
    }
    expect(JSON.parse(concurrentCaps[1]!.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      ancestors: [{ pid: 'KWC1-234' }, { pid: 'M2AB-345' }],
    });
    expect(JSON.parse(concurrentCaps[2]!.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      total: 1,
    });

    // status --json reports active bridge metadata without opening a new CDP connection.
    const statusCap = makeTestContext(env);
    const statusRes = await handler(
      ['status', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      statusCap.ctx
    );
    expect(statusRes.exitCode).toBe(0);
    const statusJson = JSON.parse(statusCap.stdout.join('\n')) as {
      readonly ok: boolean;
      readonly bridge: {
        readonly active: boolean;
        readonly pid: number;
        readonly cdp_target: string;
        readonly idle_timeout_ms: number;
        readonly expires_at: string;
      };
    };
    expect(statusJson.bridge).toMatchObject({
      active: true,
      pid: process.pid,
      cdp_target: 'http://127.0.0.1:9222/',
      idle_timeout_ms: 60_000,
    });
    expect(Date.parse(statusJson.bridge.expires_at)).toBeGreaterThan(0);

    // status plain text shows the active bridge summary without leaking auth_token.
    const meta = readBridgeMetadata(env);
    expect(meta).not.toBeNull();
    const statusTextCap = makeTestContext(env);
    expect(
      (await handler(['status', '--cdp-url', 'http://127.0.0.1:9222'], statusTextCap.ctx)).exitCode
    ).toBe(0);
    const statusText = statusTextCap.stdout.join('\n');
    expect(statusText).toContain('CDP bridge: active');
    expect(statusText).not.toContain(meta!.auth_token);

    // Exactly ONE daemon spawn and ONE Chrome CDP factory call for all commands!
    expect(spawnCalls).toBe(1);
    expect(browser.getFactoryCalls()).toBe(1);
    expect(browser.getMaxConcurrency()).toBe(1);
    expect(browser.getCloseCalls()).toBe(0);
  });

  it('auto-closes after idle cool-off, resets timer on activity, and does not expire mid-request', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };
    const browser = createFakeBridgeBrowser({ delayMs: 320 });

    const server = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: browser.factory,
      idleTimeoutMs: 250,
    });
    activeServers.push(server);

    const initialPing = await pingBridge(server.metadata);
    expect(initialPing).not.toBeNull();

    // Send a request that takes 320ms (> 250ms idle timeout). Bridge must stay alive while in-flight.
    const client = createBridgeClientHandle(server.metadata);
    const state = await client.currentState();
    expect(state.url).toBe('https://www.familysearch.org/tree/overview');

    const navigated = await client.goto('https://www.familysearch.org/tree/person/details/KWC1-234', 5_000);
    expect(navigated.url).toBe('https://www.familysearch.org/tree/person/details/KWC1-234');

    const postPing = await pingBridge(server.metadata);
    expect(postPing).not.toBeNull();
    expect(Date.parse(postPing!.expires_at)).toBeGreaterThanOrEqual(Date.parse(initialPing!.expires_at));

    // Closing the client handle is a no-op and keeps the bridge alive until idle timeout expires.
    await client.close();
    expect(browser.getCloseCalls()).toBe(0);

    // Wait for automatic idle cool-off shutdown.
    await server.closed;
    expect(browser.getCloseCalls()).toBe(1);
    expect(fs.existsSync(resolveBridgeMetadataPath(env))).toBe(false);
    expect(fs.existsSync(resolveBridgeSocketPathForDir(resolveConfigDir(env), 'kinloom-fs-'))).toBe(false);

    const status = await inspectBridgeStatus(env);
    expect(status).toEqual({
      active: false,
      pid: null,
      cdp_target: null,
      idle_timeout_ms: null,
      expires_at: null,
    });
  });

  it('disconnect stops the bridge without deleting session.json, and logout stops the bridge and clears session.json', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };
    saveSession(env, {
      schema: 1,
      mode: 'browser',
      env: 'production',
      cdp_url: 'http://127.0.0.1:9222/',
      authenticated_at: '2026-12-04T18:00:00Z',
    });

    const browser1 = createFakeBridgeBrowser();
    const srv1 = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: browser1.factory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(srv1);

    const handler = createFamilySearchCommand();

    // disconnect --help works cleanly.
    const helpCap = makeTestContext(env);
    expect((await handler(['disconnect', '--help'], helpCap.ctx)).exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('kinloom familysearch disconnect [--json]');

    // disconnect --json stops bridge cleanly while preserving session.json.
    const discCap = makeTestContext(env);
    const discRes = await handler(['disconnect', '--json'], discCap.ctx);
    expect(discRes.exitCode).toBe(0);
    expect(JSON.parse(discCap.stdout.join('\n'))).toEqual({
      ok: true,
      disconnected: true,
      had_active_bridge: true,
      cleaned_stale: false,
      pid: process.pid,
    });
    await srv1.closed;
    expect(browser1.getCloseCalls()).toBe(1);
    expect(fs.existsSync(resolveBridgeMetadataPath(env))).toBe(false);
    expect(loadSession(env)).not.toBeNull();

    // Second disconnect is idempotent.
    const discAgainCap = makeTestContext(env);
    expect((await handler(['disconnect'], discAgainCap.ctx)).exitCode).toBe(0);
    expect(discAgainCap.stdout.join('\n')).toContain('No active FamilySearch CDP bridge was running.');

    // Start a second bridge and disconnect via plain text.
    const browser2 = createFakeBridgeBrowser();
    const srv2 = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: browser2.factory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(srv2);
    const discTextCap = makeTestContext(env);
    expect((await handler(['disconnect'], discTextCap.ctx)).exitCode).toBe(0);
    expect(discTextCap.stdout.join('\n')).toContain('Local session.json was preserved.');
    await srv2.closed;

    // Start a third bridge and verify logout stops it AND clears session.json.
    const browser3 = createFakeBridgeBrowser();
    const srv3 = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: browser3.factory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(srv3);

    const logoutCap = makeTestContext(env);
    const logoutRes = await handler(['logout', '--json'], logoutCap.ctx);
    expect(logoutRes.exitCode).toBe(0);
    expect(JSON.parse(logoutCap.stdout.join('\n'))).toEqual({
      ok: true,
      removed_session: true,
      removed_profile: false,
      disconnected_bridge: true,
    });
    await srv3.closed;
    expect(browser3.getCloseCalls()).toBe(1);
    expect(loadSession(env)).toBeNull();

    // Logout plain text with an active bridge (no session.json) reports stopping the bridge.
    const browser4 = createFakeBridgeBrowser();
    const srv4 = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: browser4.factory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(srv4);
    const logoutTextCap = makeTestContext(env);
    expect((await handler(['logout'], logoutTextCap.ctx)).exitCode).toBe(0);
    expect(logoutTextCap.stdout.join('\n')).toContain('Stopped active CDP bridge.');
    await srv4.closed;
  });

  it('rejects invalid auth tokens and malformed frames without exposing auth_token or crashing the daemon', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };
    const browser = createFakeBridgeBrowser();

    const server = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: browser.factory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(server);

    // Invalid auth token is rejected cleanly.
    await expect(
      callBridgeRpc(server.socketPath, 'invalid-token-value', { method: 'ping' }, 2_000)
    ).rejects.toThrow(/Unauthorized bridge RPC request/);

    // Malformed JSON, unknown method, and invalid goto/fetchInContext payloads return clean error envelopes.
    const badJson = JSON.parse(await sendRawSocketLine(server.socketPath, '{bad json\n')) as {
      readonly ok: boolean;
      readonly error: { readonly message: string };
    };
    expect(badJson.ok).toBe(false);
    expect(badJson.error.message).toContain('Malformed');

    const badMethod = JSON.parse(
      await sendRawSocketLine(
        server.socketPath,
        `${JSON.stringify({ method: 'dropTable', auth_token: server.metadata.auth_token })}\n`
      )
    ) as { readonly ok: boolean };
    expect(badMethod.ok).toBe(false);

    const badGoto = JSON.parse(
      await sendRawSocketLine(
        server.socketPath,
        `${JSON.stringify({ method: 'goto', url: 42, auth_token: server.metadata.auth_token })}\n`
      )
    ) as { readonly ok: boolean };
    expect(badGoto.ok).toBe(false);

    const badFetch = JSON.parse(
      await sendRawSocketLine(
        server.socketPath,
        `${JSON.stringify({ method: 'fetchInContext', url: 'https://www.familysearch.org', auth_token: server.metadata.auth_token })}\n`
      )
    ) as { readonly ok: boolean };
    expect(badFetch.ok).toBe(false);

    // Daemon remains healthy after bad requests.
    const ping = await pingBridge(server.metadata);
    expect(ping?.pid).toBe(process.pid);

    // Secret redaction masks auth_token in both JSON and query strings.
    const redacted = redactFamilySearchSecrets(
      `{"auth_token":"${server.metadata.auth_token}"} auth_token=${server.metadata.auth_token}`
    );
    expect(redacted).not.toContain(server.metadata.auth_token);
    expect(redacted).toContain('"auth_token":"[REDACTED]"');
    expect(redacted).toContain('auth_token=[REDACTED]');
  });

  it('cleans up stale bridge.sock/bridge.json/bridge.lock, replaces mismatched bridges, and serializes concurrent startups', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };

    // Write stale bridge.json and stale bridge.sock.
    const sockPath = resolveBridgeSocketPathForDir(resolveConfigDir(env), 'kinloom-fs-');
    writeBridgeMetadataFile(resolveBridgeMetadataPath(env), {
      schema: 1,
      pid: 999_999,
      socket_path: sockPath,
      auth_token: 'stale-token',
      env: 'production',
      cdp_target: 'http://127.0.0.1:9222/',
      started_at: '2026-12-04T00:00:00.000Z',
      idle_timeout_ms: 60_000,
      last_activity_at: '2026-12-04T00:00:00.000Z',
      expires_at: '2026-12-04T00:01:00.000Z',
    });
    fs.writeFileSync(sockPath, 'stale');

    // inspectBridgeStatus returns active: false for stale bridge without mutating or spawning.
    expect((await inspectBridgeStatus(env)).active).toBe(false);

    // disconnect removes stale bridge files cleanly.
    const handler = createFamilySearchCommand();
    const staleDiscCap = makeTestContext(env);
    expect((await handler(['disconnect'], staleDiscCap.ctx)).exitCode).toBe(0);
    expect(staleDiscCap.stdout.join('\n')).toContain('Removed stale FamilySearch CDP bridge files.');
    expect(fs.existsSync(resolveBridgeMetadataPath(env))).toBe(false);
    expect(fs.existsSync(sockPath)).toBe(false);

    // Write a stale bridge.lock owned by a non-existent PID, then launch 3 concurrent ensureBridgeRunning calls.
    fs.writeFileSync(
      resolveBridgeLockPathForDir(resolveConfigDir(env)),
      JSON.stringify({ pid: 999_999_999, started_at: Date.now() })
    );
    const browser1 = createFakeBridgeBrowser();
    let spawnCount = 0;

    const spawner = async ({
      familySearchEnv,
      cdpTarget,
    }: {
      readonly env: NodeJS.ProcessEnv;
      readonly familySearchEnv: 'production' | 'beta' | 'integration';
      readonly cdpTarget: string;
      readonly idleTimeoutMs: number;
    }) => {
      spawnCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 40));
      const srv = await startFamilySearchBridgeServer({
        env,
        familySearchEnv,
        cdpTarget,
        resolvedCdpUrl: cdpTarget,
        browserFactory: browser1.factory,
        idleTimeoutMs: 60_000,
      });
      activeServers.push(srv);
      return { pid: process.pid };
    };

    const handles = await Promise.all([
      ensureBridgeRunning({
        env,
        familySearchEnv: 'production',
        cdpTarget: 'http://127.0.0.1:9222/',
        pollIntervalMs: 15,
        readyTimeoutMs: 5_000,
        spawnDaemon: spawner,
      }),
      ensureBridgeRunning({
        env,
        familySearchEnv: 'production',
        cdpTarget: 'http://127.0.0.1:9222/',
        pollIntervalMs: 15,
        readyTimeoutMs: 5_000,
        spawnDaemon: spawner,
      }),
      ensureBridgeRunning({
        env,
        familySearchEnv: 'production',
        cdpTarget: 'http://127.0.0.1:9222/',
        pollIntervalMs: 15,
        readyTimeoutMs: 5_000,
        spawnDaemon: spawner,
      }),
    ]);

    expect(spawnCount).toBe(1);
    expect(browser1.getFactoryCalls()).toBe(1);
    expect((await handles[0]!.currentState()).url).toBe('https://www.familysearch.org/tree/overview');

    // Requesting a DIFFERENT cdp_target cleanly shuts down the mismatched bridge and replaces it.
    const browser2 = createFakeBridgeBrowser();
    const replacedHandle = await ensureBridgeRunning({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9333/',
      pollIntervalMs: 15,
      readyTimeoutMs: 5_000,
      spawnDaemon: async ({ familySearchEnv, cdpTarget }) => {
        const srv = await startFamilySearchBridgeServer({
          env,
          familySearchEnv,
          cdpTarget,
          resolvedCdpUrl: cdpTarget,
          browserFactory: browser2.factory,
          idleTimeoutMs: 60_000,
        });
        activeServers.push(srv);
        return { pid: process.pid };
      },
    });
    expect(browser1.getCloseCalls()).toBe(1);
    expect(browser2.getFactoryCalls()).toBe(1);
    expect(replacedHandle.cdpUrl).toBe('http://127.0.0.1:9333/');
  });

  it('handles browser disconnect events, _bridge subcommand, helper validation, and early daemon exit', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };

    // Root help lists disconnect and dossier, and keeps internal _bridge hidden.
    const rootHelp = renderFamilySearchRootHelp();
    expect(rootHelp).toContain('disconnect');
    expect(rootHelp).toContain('dossier');
    expect(rootHelp).not.toContain('_bridge');

    // Platform path and idle timeout validation helpers.
    expect(resolveBridgeSocketPathForDir(resolveConfigDir(env), 'kinloom-fs-', 'win32')).toMatch(
      /^\\\\\.\\pipe\\kinloom-fs-[a-f0-9]{16}$/
    );
    expect(DEFAULT_BRIDGE_IDLE_TIMEOUT_MS).toBe(4 * 60 * 60 * 1000);
    expect(MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS).toBeGreaterThanOrEqual(DEFAULT_BRIDGE_IDLE_TIMEOUT_MS);
    expect(resolveBridgeIdleTimeoutMs({})).toBe(DEFAULT_BRIDGE_IDLE_TIMEOUT_MS);
    expect(resolveBridgeIdleTimeoutMs({ KINLOOM_FAMILYSEARCH_BRIDGE_IDLE_MS: '60000' })).toBe(60_000);
    expect(resolveBridgeIdleTimeoutMs({ KINLOOM_FAMILYSEARCH_BRIDGE_IDLE_MS: '14400000' })).toBe(14_400_000);
    expect(resolveBridgeIdleTimeoutMs({}, 100)).toBe(100);
    expect(resolveBridgeIdleTimeoutMs({}, 14_400_000)).toBe(14_400_000);
    expect(() => resolveBridgeIdleTimeoutMs({ KINLOOM_FAMILYSEARCH_BRIDGE_IDLE_MS: 'abc' })).toThrow(
      /KINLOOM_FAMILYSEARCH_BRIDGE_IDLE_MS/
    );
    expect(() =>
      resolveBridgeIdleTimeoutMs({
        KINLOOM_FAMILYSEARCH_BRIDGE_IDLE_MS: String(MIN_ENV_BRIDGE_IDLE_TIMEOUT_MS - 1),
      })
    ).toThrow(/KINLOOM_FAMILYSEARCH_BRIDGE_IDLE_MS/);
    expect(() =>
      resolveBridgeIdleTimeoutMs({
        KINLOOM_FAMILYSEARCH_BRIDGE_IDLE_MS: String(MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS + 1),
      })
    ).toThrow(/KINLOOM_FAMILYSEARCH_BRIDGE_IDLE_MS/);
    expect(() => resolveBridgeIdleTimeoutMs({}, 5)).toThrow(/Invalid bridge idle timeout/);
    expect(() => resolveBridgeIdleTimeoutMs({}, MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS + 1)).toThrow(
      /Invalid bridge idle timeout/
    );
    // Startup handshake timeout defaults to 300s (5 minutes) and supports env override.
    expect(DEFAULT_BRIDGE_READY_TIMEOUT_MS).toBe(300_000);
    expect(resolveBridgeStartTimeoutMs({})).toBe(300_000);
    expect(resolveBridgeStartTimeoutMs({ [BRIDGE_ENV_START_TIMEOUT_MS_VAR]: '120000' })).toBe(120_000);
    expect(resolveBridgeStartTimeoutMs({ [BRIDGE_ENV_START_TIMEOUT_MS_VAR]: '120000' }, 250)).toBe(250);
    expect(() => resolveBridgeStartTimeoutMs({ [BRIDGE_ENV_START_TIMEOUT_MS_VAR]: 'nope' })).toThrow(
      new RegExp(BRIDGE_ENV_START_TIMEOUT_MS_VAR)
    );
    expect(() =>
      resolveBridgeStartTimeoutMs({
        [BRIDGE_ENV_START_TIMEOUT_MS_VAR]: String(MIN_ENV_BRIDGE_START_TIMEOUT_MS - 1),
      })
    ).toThrow(new RegExp(BRIDGE_ENV_START_TIMEOUT_MS_VAR));
    expect(() =>
      resolveBridgeStartTimeoutMs({
        [BRIDGE_ENV_START_TIMEOUT_MS_VAR]: String(MAX_ENV_BRIDGE_START_TIMEOUT_MS + 1),
      })
    ).toThrow(new RegExp(BRIDGE_ENV_START_TIMEOUT_MS_VAR));
    expect(() => resolveBridgeStartTimeoutMs({}, 5)).toThrow(/Invalid bridge start timeout/);
    expect(isBridgeDisabled({ KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1' })).toBe(true);
    expect(isBridgeDisabled({})).toBe(false);
    expect(
      buildBridgeSpawnArgs({
        cliEntry: '/tmp/cli.js',
        familySearchEnv: 'production',
        cdpTarget: 'auto',
        idleTimeoutMs: 60_000,
      })
    ).toEqual([
      '/tmp/cli.js',
      'familysearch',
      '_bridge',
      '--env',
      'production',
      '--cdp-url',
      'auto',
      '--idle-ms',
      '60000',
    ]);
    expect(resolveBridgeCliEntry('/tmp/custom-cli.js')).toBe('/tmp/custom-cli.js');
    expect(resolveBridgeCliEntry('')).toContain('cli.js');

    // defaultHeadedBrowserFactory wires Playwright browser 'disconnected' event to handle.onDisconnected.
    let disconnectedCallback: (() => void) | undefined;
    const mockPlaywright: PlaywrightHeadedModule = {
      chromium: {
        launchPersistentContext: async () => {
          throw new Error('not expected');
        },
        connectOverCDP: async () => ({
          contexts: () => [
            {
              pages: () => [
                {
                  goto: async () => {},
                  url: () => 'https://www.familysearch.org/tree/overview',
                  content: async () => '<html>OK</html>',
                  evaluate: async <R, A>(_fn: (a: A) => R | Promise<R>, _arg: A) => ({}) as R,
                  close: async () => {},
                },
              ],
              newPage: async () => {
                throw new Error('not expected');
              },
              close: async () => {},
            },
          ],
          newContext: async () => {
            throw new Error('not expected');
          },
          close: async () => {},
          on: (_event, listener) => {
            disconnectedCallback = listener;
          },
        }),
      },
    };
    const cdpHandle = await defaultHeadedBrowserFactory({
      env,
      profileDir: path.join(cfgDir, 'profile'),
      cdpUrl: 'http://127.0.0.1:9222',
      webOrigin: 'https://www.familysearch.org',
      timeoutMs: 5_000,
      loadPlaywright: async () => mockPlaywright,
    });
    let observedDisconnect = false;
    cdpHandle.onDisconnected?.(() => {
      observedDisconnect = true;
    });
    disconnectedCallback?.();
    expect(observedDisconnect).toBe(true);
    await cdpHandle.close();

    // Browser disconnect event triggers automatic bridge server shutdown and file cleanup.
    const discBrowser = createFakeBridgeBrowser();
    const discServer = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: discBrowser.factory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(discServer);
    discBrowser.triggerDisconnect();
    await discServer.closed;
    expect(fs.existsSync(resolveBridgeMetadataPath(env))).toBe(false);

    // _bridge subcommand help, missing --cdp-url validation, and foreground execution + clean shutdown.
    const bridgeBrowser = createFakeBridgeBrowser();
    const bridgeHandler = createFamilySearchCommand({ browserFactory: bridgeBrowser.factory });
    const bridgeHelpCap = makeTestContext(env);
    expect((await bridgeHandler(['_bridge', '--help'], bridgeHelpCap.ctx)).exitCode).toBe(0);
    expect(bridgeHelpCap.stdout.join('\n')).toContain('kinloom familysearch _bridge');

    const missingCdpCap = makeTestContext(env);
    expect((await bridgeHandler(['_bridge'], missingCdpCap.ctx)).exitCode).toBe(2);

    const fgCap = makeTestContext(env);
    const fgPromise = bridgeHandler(
      ['_bridge', '--env', 'production', '--cdp-url', 'http://127.0.0.1:9222', '--idle-ms', '60000'],
      fgCap.ctx
    );
    // Poll until _bridge is listening, then stop it via stopRunningBridge.
    for (let i = 0; i < 40; i += 1) {
      if ((await inspectBridgeStatus(env)).active) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect((await inspectBridgeStatus(env)).active).toBe(true);
    const stopRes = await stopRunningBridge(env);
    expect(stopRes.stopped).toBe(true);
    expect((await fgPromise).exitCode).toBe(0);

    // Early daemon exit fails fast in ensureBridgeRunning without waiting for the full timeout.
    await expect(
      ensureBridgeRunning({
        env,
        familySearchEnv: 'production',
        cdpTarget: 'http://127.0.0.1:9222/',
        pollIntervalMs: 10,
        readyTimeoutMs: 5_000,
        spawnDaemon: async () => ({
          pid: 12345,
          exited: Promise.resolve(1),
        }),
      })
    ).rejects.toThrow(/exited before becoming ready/);

    // Missing DevToolsActivePort with --cdp-url auto fails fast BEFORE spawning a bridge daemon.
    let spawnCalledOnMissingPort = false;
    const autoMissingHandler = createFamilySearchCommand({
      bridgeSpawner: async () => {
        spawnCalledOnMissingPort = true;
        return { pid: 1 };
      },
    });
    const missingPortEnv: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir,
      HOME: cfgDir,
      XDG_CONFIG_HOME: cfgDir,
    };
    const missingPortCap = makeTestContext(missingPortEnv);
    const missingPortRes = await autoMissingHandler(
      ['person', 'KWC1-234', '--cdp-url', 'auto', '--json'],
      missingPortCap.ctx
    );
    expect(missingPortRes.exitCode).toBe(1);
    expect(spawnCalledOnMissingPort).toBe(false);
    expect(JSON.parse(missingPortCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'BROWSER_UNAVAILABLE',
    });

    // KINLOOM_FAMILYSEARCH_NO_BRIDGE=1 bypasses the bridge daemon even in CDP mode.
    let spawnCalledWhenDisabled = false;
    const disabledBridgeHandler = createFamilySearchCommand({
      bridgeSpawner: async () => {
        spawnCalledWhenDisabled = true;
        return { pid: 1 };
      },
    });
    const disabledCap = makeTestContext({
      ...missingPortEnv,
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    });
    const disabledRes = await disabledBridgeHandler(
      ['person', 'KWC1-234', '--cdp-url', 'auto', '--json'],
      disabledCap.ctx
    );
    expect(disabledRes.exitCode).toBe(1);
    expect(spawnCalledWhenDisabled).toBe(false);

    // Cleanup of corrupt metadata file returns null cleanly.
    fs.writeFileSync(resolveBridgeMetadataPath(env), '{not json');
    expect(readBridgeMetadata(env)).toBeNull();
    fs.writeFileSync(resolveBridgeMetadataPath(env), JSON.stringify({ schema: 2 }));
    expect(readBridgeMetadata(env)).toBeNull();
    fs.writeFileSync(
      resolveBridgeMetadataPath(env),
      JSON.stringify({ schema: 1, pid: 1, env: 'invalid-env', socket_path: 'x', auth_token: 'y' })
    );
    expect(readBridgeMetadata(env)).toBeNull();
    expect(cleanupBridgeFiles(env)).toBe(true);
    expect(cleanupBridgeFiles(env)).toBe(false);
  });

  it('propagates FamilySearchError and generic errors, handles chunked RPC, protects owned files, and enforces timeouts', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };

    // Propagate both FamilySearchError and generic Error across IPC without crashing the daemon.
    const errBrowser = createFakeBridgeBrowser({
      fetchHandler: (url) => {
        if (url.includes('throw-generic')) {
          throw new Error('generic page evaluation failure');
        }
        if (url.includes('throw-fs')) {
          throw new FamilySearchError('ANTI_BOT_CHALLENGE', 'challenge observed inside bridge', {
            exitCode: 1,
            requiresInteractiveHuman: true,
            status: 403,
          });
        }
        return makeJsonFetchResponse(url, { error: 'not found' }, 404);
      },
    });
    const errServer = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: errBrowser.factory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(errServer);

    const errClient = createBridgeClientHandle(errServer.metadata);
    await expect(
      errClient.fetchInContext('https://www.familysearch.org/throw-generic', 'application/json', 5_000)
    ).rejects.toThrow(/generic page evaluation failure/);
    await expect(
      errClient.fetchInContext('https://www.familysearch.org/throw-fs', 'application/json', 5_000)
    ).rejects.toMatchObject({
      errorCode: 'ANTI_BOT_CHALLENGE',
      requiresInteractiveHuman: true,
      status: 403,
    });

    // cleanupBridgeFiles with a different expectedAuthToken refuses to delete an active daemon's files.
    expect(cleanupBridgeFiles(env, { expectedAuthToken: 'different-token' })).toBe(false);
    expect(fs.existsSync(resolveBridgeMetadataPath(env))).toBe(true);

    // Send chunked request frames and non-object JSON frames over the UNIX socket.
    const nonObjRes = JSON.parse(await sendRawSocketLine(errServer.socketPath, '"just-a-string"\n')) as {
      readonly ok: boolean;
    };
    expect(nonObjRes.ok).toBe(false);

    const missingFieldsRes = JSON.parse(await sendRawSocketLine(errServer.socketPath, '{}\n')) as {
      readonly ok: boolean;
    };
    expect(missingFieldsRes.ok).toBe(false);

    const chunkedRes = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection(errServer.socketPath);
      const frame = `${JSON.stringify({ method: 'ping', auth_token: errServer.metadata.auth_token })}\n`;
      let out = '';
      sock.once('error', reject);
      sock.once('connect', () => {
        sock.write(frame.slice(0, 10));
        setTimeout(() => sock.write(frame.slice(10)), 10);
      });
      sock.on('data', (c) => {
        out += c.toString('utf8');
      });
      sock.once('end', () => resolve(out.trim()));
    });
    expect(JSON.parse(chunkedRes)).toMatchObject({ ok: true, result: { pid: process.pid } });

    await errServer.stop();

    // ensureBridgeRunning cleans stale bridge.json + bridge.sock directly on startup.
    const staleSock = resolveBridgeSocketPathForDir(resolveConfigDir(env), 'kinloom-fs-');
    writeBridgeMetadataFile(resolveBridgeMetadataPath(env), {
      schema: 1,
      pid: 999_999,
      socket_path: staleSock,
      auth_token: 'dead-token',
      env: 'production',
      cdp_target: 'http://127.0.0.1:9222/',
      started_at: '2026-12-04T00:00:00.000Z',
      idle_timeout_ms: 60_000,
      last_activity_at: '2026-12-04T00:00:00.000Z',
      expires_at: '2026-12-04T00:01:00.000Z',
    });
    fs.writeFileSync(staleSock, 'dead');

    const recoveredBrowser = createFakeBridgeBrowser();
    const recoveredHandle = await ensureBridgeRunning({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      pollIntervalMs: 10,
      readyTimeoutMs: 5_000,
      spawnDaemon: async ({ familySearchEnv, cdpTarget }) => {
        const srv = await startFamilySearchBridgeServer({
          env,
          familySearchEnv,
          cdpTarget,
          resolvedCdpUrl: cdpTarget,
          browserFactory: recoveredBrowser.factory,
          idleTimeoutMs: 60_000,
        });
        activeServers.push(srv);
        return { pid: process.pid };
      },
    });
    expect((await recoveredHandle.currentState()).url).toBe('https://www.familysearch.org/tree/overview');
    await stopRunningBridge(env);

    // Corrupt bridge.lock files (bad JSON, non-object, invalid pid) are treated as stale and recovered,
    // while an active peer lock owned by a live PID waits until timeout without spawning a second daemon.
    // Fake timers decouple both deadline branches from host CPU scheduling jitter.
    vi.useFakeTimers();
    try {
      const lockPath = resolveBridgeLockPathForDir(resolveConfigDir(env));
      for (const badLock of ['{bad', '"str"', JSON.stringify({ pid: -1, started_at: Date.now() })]) {
        fs.writeFileSync(lockPath, badLock);
        let spawnCalls = 0;
        const pending = ensureBridgeRunning({
          env,
          familySearchEnv: 'production',
          cdpTarget: 'http://127.0.0.1:9222/',
          pollIntervalMs: 10,
          readyTimeoutMs: 45,
          spawnDaemon: async () => {
            spawnCalls += 1;
            return { pid: 1 };
          },
        });
        const expectedRejection = expect(pending).rejects.toThrow(
          /Timed out after 45ms waiting for the FamilySearch CDP bridge daemon/
        );
        await vi.advanceTimersByTimeAsync(100);
        await expectedRejection;
        expect(spawnCalls).toBe(1);
        expect(fs.existsSync(lockPath)).toBe(false);
      }

      // Active peer lock owned by live process.pid causes peer startup wait to time out cleanly.
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, started_at: Date.now() }));
      let peerSpawnCalls = 0;
      const pendingPeer = ensureBridgeRunning({
        env,
        familySearchEnv: 'production',
        cdpTarget: 'http://127.0.0.1:9222/',
        pollIntervalMs: 10,
        readyTimeoutMs: 45,
        spawnDaemon: async () => {
          peerSpawnCalls += 1;
          return { pid: 1 };
        },
      });
      const expectedPeerRejection = expect(pendingPeer).rejects.toThrow(
        /waiting for another FamilySearch CDP bridge startup/
      );
      await vi.advanceTimersByTimeAsync(100);
      await expectedPeerRejection;
      expect(peerSpawnCalls).toBe(0);
      fs.rmSync(lockPath, { force: true });
    } finally {
      vi.useRealTimers();
    }

    // Malformed / empty / timed-out / invalid-shape responses from a raw socket server are rejected cleanly.
    const rawSockPath = path.join(cfgDir, 'raw-rpc.sock');
    let nextRawReply:
      | 'bad-json'
      | 'bad-envelope'
      | 'bad-error'
      | 'empty'
      | 'bad-page'
      | 'bad-fetch'
      | 'hang' = 'bad-json';
    const rawServer = net.createServer((sock) => {
      sock.once('data', () => {
        if (nextRawReply === 'bad-json') {
          sock.end('{broken\n');
        } else if (nextRawReply === 'bad-envelope') {
          sock.end('{"nope":1}\n');
        } else if (nextRawReply === 'bad-error') {
          sock.end('{"ok":false,"error":{}}\n');
        } else if (nextRawReply === 'empty') {
          sock.end();
        } else if (nextRawReply === 'bad-page') {
          sock.end('{"ok":true,"result":{"wrong":1}}\n');
        } else if (nextRawReply === 'bad-fetch') {
          sock.end('{"ok":true,"result":{"status":"bad"}}\n');
        }
        // 'hang' intentionally leaves the socket open to trigger client timeout.
      });
    });
    await new Promise<void>((resolve) => rawServer.listen(rawSockPath, () => resolve()));
    try {
      const fakeMeta = {
        schema: 1 as const,
        pid: process.pid,
        socket_path: rawSockPath,
        auth_token: 'tok',
        env: 'production' as const,
        cdp_target: 'http://127.0.0.1:9222/',
        started_at: '2026-12-04T00:00:00.000Z',
        idle_timeout_ms: 60_000,
        last_activity_at: '2026-12-04T00:00:00.000Z',
        expires_at: '2026-12-04T00:01:00.000Z',
      };
      const rawClient = createBridgeClientHandle(fakeMeta);

      nextRawReply = 'bad-json';
      await expect(callBridgeRpc(rawSockPath, 'tok', { method: 'ping' }, 1_000)).rejects.toThrow(
        /Malformed bridge RPC response/
      );

      nextRawReply = 'bad-envelope';
      await expect(callBridgeRpc(rawSockPath, 'tok', { method: 'ping' }, 1_000)).rejects.toThrow(
        /Malformed bridge RPC response envelope/
      );

      nextRawReply = 'bad-error';
      await expect(callBridgeRpc(rawSockPath, 'tok', { method: 'ping' }, 1_000)).rejects.toThrow(
        /unspecified error/
      );

      nextRawReply = 'empty';
      await expect(callBridgeRpc(rawSockPath, 'tok', { method: 'ping' }, 1_000)).rejects.toThrow(
        /closed before returning a response/
      );

      nextRawReply = 'bad-page';
      await expect(rawClient.currentState()).rejects.toThrow(/Malformed page state/);
      expect(await pingBridge(fakeMeta, 1_000)).toBeNull();

      nextRawReply = 'bad-fetch';
      await expect(rawClient.fetchInContext('https://www.familysearch.org', '*/*', 1_000)).rejects.toThrow(
        /Malformed fetch response/
      );

      nextRawReply = 'hang';
      await expect(callBridgeRpc(rawSockPath, 'tok', { method: 'ping' }, 100)).rejects.toThrow(/Timed out/);
    } finally {
      await new Promise<void>((resolve) => rawServer.close(() => resolve()));
      fs.rmSync(rawSockPath, { force: true });
    }
  });

  it('answers ping out-of-band while fetchInContext is stalled and serves 6 concurrent callers without respawning', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };

    let notifyStallEntered: (() => void) | undefined;
    const stallEntered = new Promise<void>((resolve) => {
      notifyStallEntered = resolve;
    });
    let releaseSlowFetch: (() => void) | undefined;
    const slowFetchGate = new Promise<void>((resolve) => {
      releaseSlowFetch = resolve;
    });

    const browser = createFakeBridgeBrowser({
      fetchHandler: async (url) => {
        if (url.endsWith('/slow-initial')) {
          notifyStallEntered?.();
          await slowFetchGate;
          return makeJsonFetchResponse(url, { ok: true, slow: true });
        }
        const workerId = url.split('/').pop() ?? '';
        return makeJsonFetchResponse(url, { ok: true, worker: workerId });
      },
    });

    const server = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: browser.factory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(server);

    const metaPath = resolveBridgeMetadataPath(env);
    const socketPath = resolveBridgeSocketPathForDir(resolveConfigDir(env), 'kinloom-fs-');
    const initialToken = server.metadata.auth_token;

    const slowClient = createBridgeClientHandle(server.metadata);
    let slowFetchSettled = false;
    const slowFetchPromise = slowClient
      .fetchInContext('https://www.familysearch.org/slow-initial', 'application/json', 5_000)
      .finally(() => {
        slowFetchSettled = true;
      });
    try {
      await stallEntered;

      const immediatePing = await pingBridge(server.metadata, 2_000);
      expect(immediatePing).toMatchObject({
        pid: process.pid,
        env: 'production',
        cdp_target: 'http://127.0.0.1:9222/',
      });
      // Proves ping answered out-of-band while slowFetch is deterministically still blocked on slowFetchGate.
      expect(slowFetchSettled).toBe(false);

      let extraSpawnCalls = 0;
      let workersPinged = 0;
      const workerResults = await Promise.all(
        Array.from({ length: 6 }, async (_, idx) => {
          const handle = await ensureBridgeRunning({
            env,
            familySearchEnv: 'production',
            cdpTarget: 'http://127.0.0.1:9222/',
            pingTimeoutMs: 2_000,
            readyTimeoutMs: 2_000,
            pollIntervalMs: 10,
            spawnDaemon: async () => {
              extraSpawnCalls += 1;
              return { pid: process.pid };
            },
          });
          const ping = await pingBridge(server.metadata, 2_000);
          expect(ping?.pid).toBe(process.pid);
          expect(fs.existsSync(metaPath)).toBe(true);
          expect(fs.existsSync(socketPath)).toBe(true);

          workersPinged += 1;
          if (workersPinged === 6) {
            expect(slowFetchSettled).toBe(false);
            releaseSlowFetch?.();
          }

          const res = await handle.fetchInContext(
            `https://www.familysearch.org/worker/${idx}`,
            'application/json',
            5_000
          );
          return {
            status: res.status,
            body: JSON.parse(Buffer.from(res.bodyBase64, 'base64').toString('utf8')) as {
              readonly ok: boolean;
              readonly worker: string;
            },
          };
        })
      );

      const slowRes = await slowFetchPromise;
      expect(slowRes.status).toBe(200);
      expect(JSON.parse(Buffer.from(slowRes.bodyBase64, 'base64').toString('utf8'))).toEqual({
        ok: true,
        slow: true,
      });
      expect(workerResults).toEqual(
        Array.from({ length: 6 }, (_, idx) => ({
          status: 200,
          body: { ok: true, worker: String(idx) },
        }))
      );
      expect(extraSpawnCalls).toBe(0);
      expect(browser.getFactoryCalls()).toBe(1);
      expect(browser.getMaxConcurrency()).toBe(1);
      expect(fs.existsSync(metaPath)).toBe(true);
      expect(fs.existsSync(socketPath)).toBe(true);
      expect(readBridgeMetadata(env)?.auth_token).toBe(initialToken);
    } finally {
      releaseSlowFetch?.();
      await slowFetchPromise.catch(() => {});
    }
  });

  it('never unlinks bridge.sock or bridge.json or respawns when ping returns null while metadata.pid is alive', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };
    const metaPath = resolveBridgeMetadataPath(env);
    const sockPath = resolveBridgeSocketPathForDir(resolveConfigDir(env), 'kinloom-fs-');

    let pingAttempts = 0;
    let answerAfterAttempt = Number.POSITIVE_INFINITY;
    const rawSockets = new Set<net.Socket>();
    const busyServer = net.createServer((sock) => {
      rawSockets.add(sock);
      sock.on('close', () => {
        rawSockets.delete(sock);
      });
      sock.once('data', () => {
        pingAttempts += 1;
        if (pingAttempts >= answerAfterAttempt) {
          sock.end(
            `${JSON.stringify({
              ok: true,
              result: {
                pid: process.pid,
                env: 'production',
                cdp_target: 'http://127.0.0.1:9222/',
                started_at: '2026-12-05T00:00:00.000Z',
                idle_timeout_ms: 60_000,
                last_activity_at: '2026-12-05T00:00:00.000Z',
                expires_at: '2026-12-05T00:01:00.000Z',
              },
            })}\n`
          );
        }
      });
    });
    await new Promise<void>((resolve) => busyServer.listen(sockPath, () => resolve()));

    try {
      const liveMeta = {
        schema: 1 as const,
        pid: process.pid,
        socket_path: sockPath,
        auth_token: 'live-busy-token',
        env: 'production' as const,
        cdp_target: 'http://127.0.0.1:9222/',
        started_at: '2026-12-05T00:00:00.000Z',
        idle_timeout_ms: 60_000,
        last_activity_at: '2026-12-05T00:00:00.000Z',
        expires_at: '2026-12-05T00:01:00.000Z',
      };
      writeBridgeMetadataFile(metaPath, liveMeta);
      expect(await pingBridge(liveMeta, 100)).toBeNull();

      let spawnCalls = 0;
      await expect(
        ensureBridgeRunning({
          env,
          familySearchEnv: 'production',
          cdpTarget: 'http://127.0.0.1:9222/',
          pingTimeoutMs: 100,
          readyTimeoutMs: 220,
          pollIntervalMs: 15,
          spawnDaemon: async () => {
            spawnCalls += 1;
            return { pid: process.pid };
          },
        })
      ).rejects.toMatchObject({
        errorCode: 'BROWSER_UNAVAILABLE',
        message: expect.stringContaining(`pid ${process.pid}`),
      });

      expect(spawnCalls).toBe(0);
      expect(fs.existsSync(metaPath)).toBe(true);
      expect(fs.existsSync(sockPath)).toBe(true);
      expect(readBridgeMetadata(env)?.auth_token).toBe('live-busy-token');

      pingAttempts = 0;
      answerAfterAttempt = 2;
      const recoveredHandle = await ensureBridgeRunning({
        env,
        familySearchEnv: 'production',
        cdpTarget: 'http://127.0.0.1:9222/',
        pingTimeoutMs: 100,
        readyTimeoutMs: 1_500,
        pollIntervalMs: 15,
        spawnDaemon: async () => {
          spawnCalls += 1;
          return { pid: process.pid };
        },
      });
      expect(recoveredHandle.cdpUrl).toBe('http://127.0.0.1:9222/');
      expect(spawnCalls).toBe(0);
      expect(fs.existsSync(metaPath)).toBe(true);
      expect(fs.existsSync(sockPath)).toBe(true);
      expect(readBridgeMetadata(env)?.auth_token).toBe('live-busy-token');

      await expect(
        callBridgeRpc(path.join(cfgDir, 'missing.sock'), 'tok', { method: 'ping' }, 200)
      ).rejects.toMatchObject({
        errorCode: 'TRANSPORT_ERROR',
      });
    } finally {
      for (const sock of rawSockets) {
        sock.destroy();
      }
      await new Promise<void>((resolve) => busyServer.close(() => resolve()));
      fs.rmSync(sockPath, { force: true });
    }
  });
});

describe('FamilySearch dossier subcommand', () => {
  it('fetches person, sources, ancestry, and memories in one call through the shared bridge', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };
    const browser = createFakeBridgeBrowser();

    const handler = createFamilySearchCommand({
      bridgeSpawner: async ({ familySearchEnv, cdpTarget }) => {
        const srv = await startFamilySearchBridgeServer({
          env,
          familySearchEnv,
          cdpTarget,
          resolvedCdpUrl: cdpTarget,
          browserFactory: browser.factory,
          idleTimeoutMs: 60_000,
        });
        activeServers.push(srv);
        return { pid: process.pid };
      },
    });

    // dossier --help
    const helpCap = makeTestContext(env);
    expect((await handler(['dossier', '--help'], helpCap.ctx)).exitCode).toBe(0);
    expect(helpCap.stdout.join('\n')).toContain('kinloom familysearch dossier <PID>');

    // Full JSON dossier via CDP bridge (1 shared CDP connection for all 4 sub-fetches!).
    const jsonCap = makeTestContext(env);
    const jsonRes = await handler(
      [
        'dossier',
        'KWC1-234',
        '--generations',
        '2',
        '--source-limit',
        '10',
        '--memory-limit',
        '10',
        '--cdp-url',
        'http://127.0.0.1:9222',
        '--json',
      ],
      jsonCap.ctx
    );
    expect(jsonRes.exitCode, jsonCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(jsonCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      pid: 'KWC1-234',
      living: false,
      living_warning: null,
      person: { pid: 'KWC1-234', name: 'Alden Mercer' },
      sources: { pid: 'KWC1-234', total: 1 },
      ancestry: { pid: 'KWC1-234', generations: 2 },
      memories: { pid: 'KWC1-234', total: 1 },
      warnings: [],
      transport: 'browser',
    });
    expect(browser.getFactoryCalls()).toBe(1);

    // Living person dossier sets living_warning in JSON and plain text.
    const livingCap = makeTestContext(env);
    const livingRes = await handler(
      ['dossier', 'L7XY-890', '--cdp-url', 'http://127.0.0.1:9222'],
      livingCap.ctx
    );
    expect(livingRes.exitCode, livingCap.stderr.join('\n')).toBe(0);
    const livingText = livingCap.stdout.join('\n');
    expect(livingText).toContain('Dossier for L7XY-890: Clara Vance');
    expect(livingText).toContain(`WARNING: ${FAMILYSEARCH_LIVING_WARNING}`);
    expect(livingText).toContain('Sources:');
    expect(livingText).toContain('Ancestry:');
    expect(livingText).toContain('Memories:');
    expect(browser.getFactoryCalls()).toBe(1);
  });

  it('captures non-fatal sub-fetch failures in warnings while hard-stopping on challenges or auth errors', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };

    // Partial failure: person + ancestry succeed; sources fails with 500; memories fails with 404.
    const partialBrowser = createFakeBridgeBrowser({
      fetchHandler: (url) => {
        if (url.includes('/platform/tree/persons/KWC1-234/sources')) {
          return makeJsonFetchResponse(url, { error: 'upstream error' }, 500);
        }
        if (url.includes('/platform/tree/persons/KWC1-234/memories')) {
          return makeJsonFetchResponse(url, { error: 'not found' }, 404);
        }
        if (url.includes('/platform/tree/persons/KWC1-234')) {
          return makeJsonFetchResponse(url, PERSON_FIXTURE);
        }
        if (url.includes('/platform/tree/ancestry')) {
          return makeJsonFetchResponse(url, ANCESTRY_FIXTURE);
        }
        return makeJsonFetchResponse(url, {}, 404);
      },
    });
    const partialHandler = createFamilySearchCommand({ browserFactory: partialBrowser.factory });

    const partialCap = makeTestContext(env);
    const partialRes = await partialHandler(
      ['dossier', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      partialCap.ctx
    );
    expect(partialRes.exitCode, partialCap.stderr.join('\n')).toBe(0);
    const partialJson = JSON.parse(partialCap.stdout.join('\n')) as {
      readonly ok: boolean;
      readonly person: { readonly name: string } | null;
      readonly sources: unknown;
      readonly ancestry: { readonly generations: number } | null;
      readonly memories: unknown;
      readonly warnings: ReadonlyArray<{ readonly section: string; readonly error_code: string }>;
    };
    expect(partialJson.ok).toBe(true);
    expect(partialJson.person?.name).toBe('Alden Mercer');
    expect(partialJson.sources).toBeNull();
    expect(partialJson.ancestry?.generations).toBe(4);
    expect(partialJson.memories).toBeNull();
    expect(partialJson.warnings).toEqual([
      expect.objectContaining({ section: 'sources', error_code: 'TRANSPORT_ERROR' }),
      expect.objectContaining({ section: 'memories', error_code: 'NOT_FOUND' }),
    ]);

    // Plain-text output renders warnings cleanly.
    const partialTextCap = makeTestContext(env);
    expect(
      (
        await partialHandler(
          ['dossier', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222'],
          partialTextCap.ctx
        )
      ).exitCode
    ).toBe(0);
    expect(partialTextCap.stdout.join('\n')).toContain('Warning [sources]:');
    expect(partialTextCap.stdout.join('\n')).toContain('Warning [memories]:');

    // Fatal anti-bot challenge stops dossier immediately instead of swallowing into warnings.
    const challengeBrowser = createFakeBridgeBrowser({
      fetchHandler: (url) => {
        if (url.includes('/platform/tree/persons/KWC1-234/sources')) {
          return {
            status: 403,
            url,
            contentType: 'text/html',
            bodyBase64: Buffer.from(
              '<html><title>Pardon Our Interruption</title><body>_Incapsula_Resource</body></html>'
            ).toString('base64'),
          };
        }
        return makeJsonFetchResponse(url, PERSON_FIXTURE);
      },
    });
    const challengeHandler = createFamilySearchCommand({ browserFactory: challengeBrowser.factory });
    const chalCap = makeTestContext(env);
    const chalRes = await challengeHandler(
      ['dossier', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      chalCap.ctx
    );
    expect(chalRes.exitCode).toBe(1);
    expect(JSON.parse(chalCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'ANTI_BOT_CHALLENGE',
      requires_interactive_human: true,
    });

    // If every section fails with non-fatal 404, dossier fails with NOT_FOUND instead of returning an empty dossier.
    const all404Browser = createFakeBridgeBrowser({
      fetchHandler: (url) => makeJsonFetchResponse(url, { error: 'missing' }, 404),
    });
    const all404Handler = createFamilySearchCommand({ browserFactory: all404Browser.factory });
    const all404Cap = makeTestContext(env);
    const all404Res = await all404Handler(
      ['dossier', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      all404Cap.ctx
    );
    expect(all404Res.exitCode).toBe(1);
    expect(JSON.parse(all404Cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'NOT_FOUND',
    });
  });

  it('preserves retryAfter header and RATE_LIMITED error code across bridge RPC', async () => {
    const cfgDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir };
    const browser = createFakeBridgeBrowser({
      fetchHandler: (url) => {
        if (url.includes('/rate-limited-header')) {
          return {
            status: 429,
            url,
            contentType: 'application/json',
            bodyBase64: Buffer.from('{}').toString('base64'),
            retryAfter: '4',
          };
        }
        throw new FamilySearchError('RATE_LIMITED', 'Simulated bridge rate limit', { status: 429 });
      },
    });
    const srv = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222',
      resolvedCdpUrl: 'http://127.0.0.1:9222',
      browserFactory: browser.factory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(srv);
    const client = createBridgeClientHandle(srv.metadata);

    const fetched = await client.fetchInContext(
      'https://www.familysearch.org/service/search/hr/v2/personas/rate-limited-header',
      'application/json',
      5000
    );
    expect(fetched.status).toBe(429);
    expect(fetched.retryAfter).toBe('4');

    await expect(
      client.fetchInContext(
        'https://www.familysearch.org/service/search/hr/v2/personas/throw-rl',
        'application/json',
        5000
      )
    ).rejects.toMatchObject({
      errorCode: 'RATE_LIMITED',
      status: 429,
    });
  });

  it('defaults bridge startup handshake timeout to 300s and honors KINLOOM_FAMILYSEARCH_BRIDGE_START_TIMEOUT_MS', async () => {
    const defaultCfg = makeTempDir('kl-fsb-start-default-');
    const seenTimeouts: number[] = [];
    const baseBrowser = createFakeBridgeBrowser();
    const recordingFactory: HeadedBrowserFactory = async (opts) => {
      seenTimeouts.push(opts.timeoutMs);
      return baseBrowser.factory(opts);
    };

    const defaultSrv = await startFamilySearchBridgeServer({
      env: makeIsolatedTestEnv({ KINLOOM_FAMILYSEARCH_CONFIG_DIR: defaultCfg }),
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222',
      resolvedCdpUrl: 'http://127.0.0.1:9222',
      browserFactory: recordingFactory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(defaultSrv);
    expect(seenTimeouts[0]).toBe(300_000);

    const envCfg = makeTempDir('kl-fsb-start-env-');
    const envWithOverride = makeIsolatedTestEnv({
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: envCfg,
      [BRIDGE_ENV_START_TIMEOUT_MS_VAR]: '1200',
    });
    const envSrv = await startFamilySearchBridgeServer({
      env: envWithOverride,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222',
      resolvedCdpUrl: 'http://127.0.0.1:9222',
      browserFactory: recordingFactory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(envSrv);
    expect(seenTimeouts[1]).toBe(1_200);

    const timeoutCfg = makeTempDir('kl-fsb-start-timeout-');
    const timeoutEnv = makeIsolatedTestEnv({
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: timeoutCfg,
      [BRIDGE_ENV_START_TIMEOUT_MS_VAR]: '1000',
    });
    await expect(
      ensureBridgeRunning({
        env: timeoutEnv,
        familySearchEnv: 'production',
        cdpTarget: 'http://127.0.0.1:9222',
        pollIntervalMs: 25,
        spawnDaemon: async () => ({ pid: 1 }),
      })
    ).rejects.toThrow(/Timed out after 1000ms waiting for the FamilySearch CDP bridge daemon/);
  });

  it('reports authenticated browser_bridge status when warm CDP bridge is active without session.json or --verify', async () => {
    const cfgDir = makeTempDir('kl-fsb-status-bridge-');
    const env = makeIsolatedTestEnv({ KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir });
    const browser = createFakeBridgeBrowser();

    const srv = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: browser.factory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(srv);

    const handler = createFamilySearchCommand();

    // --mode browser --json without --verify or --cdp-url reports browser_bridge instead of authenticated: false.
    const browserStatusCap = makeTestContext(env);
    const browserStatusRes = await handler(['status', '--mode', 'browser', '--json'], browserStatusCap.ctx);
    expect(browserStatusRes.exitCode, browserStatusCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(browserStatusCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      verified: false,
      source: 'browser_bridge',
      mode: 'browser',
      env: 'production',
      cdp_url: 'http://127.0.0.1:9222/',
      expired: false,
      bridge: { active: true, pid: process.pid, cdp_target: 'http://127.0.0.1:9222/' },
    });

    // Plain-text output confirms active warm CDP bridge.
    const browserTextCap = makeTestContext(env);
    expect((await handler(['status', '--mode', 'browser'], browserTextCap.ctx)).exitCode).toBe(0);
    expect(browserTextCap.stdout.join('\n')).toContain('active via warm CDP bridge');
    expect(browserTextCap.stdout.join('\n')).toContain('CDP bridge: active');

    // --mode auto --json without session.json also recognizes the active warm bridge.
    const autoStatusCap = makeTestContext(env);
    expect((await handler(['status', '--json'], autoStatusCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(autoStatusCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      verified: false,
      source: 'browser_bridge',
      mode: 'browser',
    });

    // --mode oauth --json does not claim browser bridge auth.
    const oauthStatusCap = makeTestContext(env);
    expect((await handler(['status', '--mode', 'oauth', '--json'], oauthStatusCap.ctx)).exitCode).toBe(0);
    expect(JSON.parse(oauthStatusCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: false,
      verified: false,
      source: 'none',
      mode: null,
      bridge: { active: true },
    });

    // --mode browser --verify --json verifies live through the active warm bridge without --cdp-url.
    const verifyCap = makeTestContext(env);
    const verifyRes = await handler(['status', '--mode', 'browser', '--verify', '--json'], verifyCap.ctx);
    expect(verifyRes.exitCode, verifyCap.stderr.join('\n')).toBe(0);
    expect(JSON.parse(verifyCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      verified: true,
      mode: 'browser',
      env: 'production',
      user: { contact_name: 'Zhang Wei' },
      bridge: { active: true },
    });

    // Even when an OAuth session.json exists, --mode browser --json reports the active warm bridge.
    saveSession(env, {
      schema: 1,
      mode: 'oauth',
      env: 'production',
      client_id: 'cid-synthetic',
      access_token: 'tok-synthetic',
      token_type: 'Bearer',
      obtained_at: '2026-12-05T10:00:00Z',
    });
    const oauthFileBrowserStatusCap = makeTestContext(env);
    expect(
      (await handler(['status', '--mode', 'browser', '--json'], oauthFileBrowserStatusCap.ctx)).exitCode
    ).toBe(0);
    expect(JSON.parse(oauthFileBrowserStatusCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: true,
      verified: false,
      source: 'browser_bridge',
      mode: 'browser',
    });

    // After stopping the bridge, --mode browser --json with only an OAuth session reports authenticated: false.
    await srv.stop();
    const stoppedBrowserCap = makeTestContext(env);
    expect((await handler(['status', '--mode', 'browser', '--json'], stoppedBrowserCap.ctx)).exitCode).toBe(
      0
    );
    expect(JSON.parse(stoppedBrowserCap.stdout.join('\n'))).toMatchObject({
      ok: true,
      authenticated: false,
      verified: false,
      source: 'none',
      mode: null,
      bridge: { active: false },
    });
  });

  it('serializes concurrent download dgs --image requests through the bridge FIFO queue without stomping or premature idle shutdown', async () => {
    const cfgDir = makeTempDir('kl-fsb-concurrent-dl-');
    const outDir = makeTempDir('kl-fsb-concurrent-out-');
    const env = makeIsolatedTestEnv({ KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir });

    const payloadForFrame = (frameNum: number): Buffer =>
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, frameNum, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

    const browser = createFakeBridgeBrowser({
      delayMs: 40,
      fetchHandler: (url) => {
        const metaMatch = /\/das\/v2\/dgs%3A001122334\.001122334_(\d{5})$/.exec(url);
        if (metaMatch?.[1]) {
          const frameNum = Number.parseInt(metaMatch[1], 10);
          const apid = `TH-1-2-3-${frameNum}`;
          return makeJsonFetchResponse(url, {
            apid,
            name: `001122334_${String(frameNum).padStart(5, '0')}`,
            order: frameNum,
            ...(frameNum === 5 ? { ark: 'ark:/61903/3:1:33SQ-SYNTH-005' } : {}),
            links: {
              'image-stream-image-dist': {
                href: `https://www.familysearch.org/das/v2/${apid}/dist.jpg`,
              },
            },
          });
        }
        const imgMatch = /\/das\/v2\/TH-1-2-3-(\d+)\/dist\.jpg/.exec(url);
        if (imgMatch?.[1]) {
          const frameNum = Number.parseInt(imgMatch[1], 10);
          return {
            status: 200,
            url,
            contentType: 'image/jpeg',
            bodyBase64: payloadForFrame(frameNum).toString('base64'),
          };
        }
        return makeJsonFetchResponse(url, { error: 'not found' }, 404);
      },
    });

    const srv = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: browser.factory,
      idleTimeoutMs: 500,
    });
    activeServers.push(srv);

    const handler = createFamilySearchCommand();
    const frameNumbers = [1, 2, 3, 4, 5] as const;
    const runs = await Promise.all(
      frameNumbers.map(async (frameNum) => {
        const cap = makeTestContext(env);
        const outPath = path.join(outDir, `frame-${frameNum}.jpg`);
        const outcome = await handler(
          [
            'download',
            'dgs:001122334',
            '--image',
            String(frameNum),
            '--out',
            outPath,
            '--cdp-url',
            'http://127.0.0.1:9222',
            '--json',
          ],
          cap.ctx
        );
        return { frameNum, outPath, outcome, cap };
      })
    );

    for (const { frameNum, outPath, outcome, cap } of runs) {
      expect(outcome.exitCode, cap.stderr.join('\n')).toBe(0);
      expect(fs.readFileSync(outPath)).toEqual(payloadForFrame(frameNum));
      expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
        ok: true,
        dgs_number: '001122334',
        image_number: frameNum,
        bytes: 12,
        viewer_url:
          frameNum === 5
            ? 'https://www.familysearch.org/ark:/61903/3:1:33SQ-SYNTH-005'
            : `https://www.familysearch.org/search/film/001122334?i=${frameNum - 1}`,
      });
    }

    expect(browser.getFactoryCalls()).toBe(1);
    expect(browser.getMaxConcurrency()).toBe(1);
    expect(browser.getCloseCalls()).toBe(0);
  });

  it('retries transient bridge/CDP contention and 0-byte downloads while failing cleanly with non-zero exit and zero partial file on terminal errors', async () => {
    const cfgDir = makeTempDir('kl-fsb-retry-dl-');
    const outDir = makeTempDir('kl-fsb-retry-out-');
    const env = makeIsolatedTestEnv({ KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir });
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);

    expect(BRIDGE_TRANSIENT_MAX_RETRIES).toBe(2);
    expect(computeTransientRetryDelayMs(0, () => 0)).toBe(Math.round(BRIDGE_TRANSIENT_BASE_DELAY_MS * 0.75));
    expect(computeTransientRetryDelayMs(0, () => 1)).toBe(Math.round(BRIDGE_TRANSIENT_BASE_DELAY_MS * 1.25));
    expect(computeTransientRetryDelayMs(10, () => 0.5)).toBe(BRIDGE_TRANSIENT_MAX_DELAY_MS);
    expect(isTransientBridgeOrCdpError(new Error('Execution context was destroyed'))).toBe(true);
    expect(isTransientBridgeOrCdpError(new Error('Target page, context or browser has been closed'))).toBe(
      true
    );
    expect(
      isTransientBridgeOrCdpError(Object.assign(new Error('socket reset'), { code: 'ECONNRESET' }))
    ).toBe(true);
    expect(
      isTransientBridgeOrCdpError(
        new FamilySearchError('TRANSPORT_ERROR', 'Bridge RPC socket error: read ETIMEDOUT')
      )
    ).toBe(true);
    expect(
      isTransientBridgeOrCdpError(
        new FamilySearchError('TRANSPORT_ERROR', 'Download returned an empty 0-byte body')
      )
    ).toBe(true);
    expect(isTransientBridgeOrCdpError('Target closed')).toBe(true);
    expect(isTransientBridgeOrCdpError(new FamilySearchError('IMAGE_RESTRICTED', 'restricted'))).toBe(false);
    expect(isTransientBridgeOrCdpError(new FamilySearchError('NOT_FOUND', 'missing'))).toBe(false);
    expect(
      isTransientBridgeOrCdpError(new FamilySearchError('TRANSPORT_ERROR', 'HTTP 403', { status: 403 }))
    ).toBe(false);
    expect(isTransientBridgeOrCdpError(new Error('generic page evaluation failure'))).toBe(false);

    const attempts = new Map<string, number>();
    let stateCalls = 0;
    const browserFactory: HeadedBrowserFactory = async ({ cdpUrl }) => ({
      kind: 'cdp',
      cdpUrl,
      async currentState() {
        stateCalls += 1;
        if (stateCalls === 1) {
          throw new Error('read ECONNRESET');
        }
        return {
          url: 'https://www.familysearch.org/tree/overview',
          html: '<html><title>FamilySearch Tree</title></html>',
        };
      },
      async goto(url) {
        return { url, html: '<html><title>FamilySearch Tree</title></html>' };
      },
      async fetchInContext(url) {
        const count = (attempts.get(url) ?? 0) + 1;
        attempts.set(url, count);
        if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00001')) {
          if (count === 1) {
            throw new Error('Execution context was destroyed, most likely because of a navigation.');
          }
          return makeJsonFetchResponse(url, {
            apid: 'TH-1-2-3-1',
            name: '001122334_00001',
            order: 1,
            links: {
              'image-stream-image-dist': { href: 'https://www.familysearch.org/das/v2/TH-1-2-3-1/dist.jpg' },
            },
          });
        }
        if (url.includes('/TH-1-2-3-1/dist.jpg')) {
          if (count === 1) {
            return { status: 200, url, contentType: 'image/jpeg', bodyBase64: '' };
          }
          return {
            status: 200,
            url,
            contentType: 'image/jpeg',
            bodyBase64: jpegBytes.toString('base64'),
          };
        }
        if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00002')) {
          throw new Error('write EPIPE: broken pipe');
        }
        if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00003')) {
          return makeJsonFetchResponse(url, { error: 'restricted' }, 403);
        }
        if (url.endsWith('/das/v2/dgs%3A001122334.001122334_00004')) {
          return makeJsonFetchResponse(url, { error: 'missing' }, 404);
        }
        return makeJsonFetchResponse(url, { error: 'not found' }, 404);
      },
      async close() {},
    });

    const srv = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory,
      idleTimeoutMs: 60_000,
    });
    activeServers.push(srv);

    const handler = createFamilySearchCommand({ random: () => 0.5 });

    const recoveredOut = path.join(outDir, 'recovered.jpg');
    const recoveredCap = makeTestContext(env);
    const recoveredRes = await handler(
      [
        'download',
        'dgs:001122334',
        '--image',
        '1',
        '--out',
        recoveredOut,
        '--cdp-url',
        'http://127.0.0.1:9222',
        '--json',
      ],
      recoveredCap.ctx
    );
    expect(recoveredRes.exitCode, recoveredCap.stderr.join('\n')).toBe(0);
    expect(fs.readFileSync(recoveredOut)).toEqual(jpegBytes);
    expect(attempts.get('https://www.familysearch.org/das/v2/dgs%3A001122334.001122334_00001')).toBe(2);
    expect(attempts.get('https://www.familysearch.org/das/v2/TH-1-2-3-1/dist.jpg?redirect=false')).toBe(2);
    expect(stateCalls).toBe(2);

    // Exhausted broken-pipe transport error must NOT be treated as benign stdout EPIPE in either text or JSON mode.
    const pipeTextOut = path.join(outDir, 'pipe-text.jpg');
    const pipeTextCap = makeTestContext(env);
    const pipeTextRes = await handler(
      [
        'download',
        'dgs:001122334',
        '--image',
        '2',
        '--out',
        pipeTextOut,
        '--cdp-url',
        'http://127.0.0.1:9222',
      ],
      pipeTextCap.ctx
    );
    expect(pipeTextRes.exitCode).toBe(1);
    expect(pipeTextCap.stderr.join('\n')).toContain('Error [TRANSPORT_ERROR]:');
    expect(fs.existsSync(pipeTextOut)).toBe(false);
    expect(attempts.get('https://www.familysearch.org/das/v2/dgs%3A001122334.001122334_00002')).toBe(3);

    const pipeJsonOut = path.join(outDir, 'pipe-json.jpg');
    const pipeJsonCap = makeTestContext(env);
    const pipeJsonRes = await handler(
      [
        'download',
        'dgs:001122334',
        '--image',
        '2',
        '--out',
        pipeJsonOut,
        '--cdp-url',
        'http://127.0.0.1:9222',
        '--json',
      ],
      pipeJsonCap.ctx
    );
    expect(pipeJsonRes.exitCode).toBe(1);
    expect(JSON.parse(pipeJsonCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'TRANSPORT_ERROR',
    });
    expect(fs.existsSync(pipeJsonOut)).toBe(false);

    // Terminal 403 and 404 fail on the first attempt with zero retries and zero partial file.
    const restrictedOut = path.join(outDir, 'restricted.jpg');
    const restrictedCap = makeTestContext(env);
    const restrictedRes = await handler(
      [
        'download',
        'dgs:001122334',
        '--image',
        '3',
        '--out',
        restrictedOut,
        '--cdp-url',
        'http://127.0.0.1:9222',
      ],
      restrictedCap.ctx
    );
    expect(restrictedRes.exitCode).toBe(1);
    expect(restrictedCap.stderr.join('\n')).toContain('Error [IMAGE_RESTRICTED]:');
    expect(fs.existsSync(restrictedOut)).toBe(false);
    expect(attempts.get('https://www.familysearch.org/das/v2/dgs%3A001122334.001122334_00003')).toBe(1);

    const missingOut = path.join(outDir, 'missing.jpg');
    const missingCap = makeTestContext(env);
    const missingRes = await handler(
      [
        'download',
        'dgs:001122334',
        '--image',
        '4',
        '--out',
        missingOut,
        '--cdp-url',
        'http://127.0.0.1:9222',
        '--json',
      ],
      missingCap.ctx
    );
    expect(missingRes.exitCode).toBe(1);
    expect(JSON.parse(missingCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'NOT_FOUND',
    });
    expect(fs.existsSync(missingOut)).toBe(false);
    expect(attempts.get('https://www.familysearch.org/das/v2/dgs%3A001122334.001122334_00004')).toBe(1);
  });

  it('normalizes missing or blank cdpTarget to auto in ensureBridgeRunning so a live auto bridge is reused instead of stopped', async () => {
    const configDir = makeTempDir();
    const env: NodeJS.ProcessEnv = { KINLOOM_FAMILYSEARCH_CONFIG_DIR: configDir };
    const browser = createFakeBridgeBrowser();

    const server = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'auto',
      resolvedCdpUrl: 'ws://127.0.0.1:9222/devtools/browser/poka-yoke',
      idleTimeoutMs: 5_000,
      registerSignalHandlers: false,
      browserFactory: browser.factory,
    });
    activeServers.push(server);

    let spawnCalls = 0;
    const spawner: BridgeDaemonSpawner = () => {
      spawnCalls += 1;
      return { pid: 999999, exited: Promise.resolve(1) };
    };

    const blankHandle = await ensureBridgeRunning({
      env,
      familySearchEnv: 'production',
      cdpTarget: '',
      spawnDaemon: spawner,
    });
    const whitespaceHandle = await ensureBridgeRunning({
      env,
      familySearchEnv: 'production',
      cdpTarget: '   ',
      spawnDaemon: spawner,
    });
    const omittedHandle = await ensureBridgeRunning({
      env,
      spawnDaemon: spawner,
    });

    expect(blankHandle.cdpUrl).toBe('auto');
    expect(whitespaceHandle.cdpUrl).toBe('auto');
    expect(omittedHandle.cdpUrl).toBe('auto');
    expect(spawnCalls).toBe(0);

    const alive = await pingBridge(server.metadata, 2_000);
    expect(alive).toMatchObject({
      pid: process.pid,
      env: 'production',
      cdp_target: 'auto',
    });
  });

  it('defaults warm bridge idle timeout to 4 hours, accepts --idle-ms >= 4h, and marks Chrome-Allow startup timeout with requires_interactive_human: true', async () => {
    const cfgDir = makeTempDir('kl-fsb-p37-');
    const env = makeIsolatedTestEnv({ KINLOOM_FAMILYSEARCH_CONFIG_DIR: cfgDir });
    const browser = createFakeBridgeBrowser();

    // Default startFamilySearchBridgeServer idle timeout is 4 hours (14,400,000 ms).
    const defaultSrv = await startFamilySearchBridgeServer({
      env,
      familySearchEnv: 'production',
      cdpTarget: 'http://127.0.0.1:9222/',
      resolvedCdpUrl: 'http://127.0.0.1:9222/',
      browserFactory: browser.factory,
    });
    activeServers.push(defaultSrv);
    expect(defaultSrv.metadata.idle_timeout_ms).toBe(14_400_000);
    const defaultPing = await pingBridge(defaultSrv.metadata);
    expect(defaultPing?.idle_timeout_ms).toBe(14_400_000);
    await defaultSrv.stop();

    // _bridge accepts explicit --idle-ms 14400000 (4h) and rejects values above MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS.
    const bridgeHandler = createFamilySearchCommand({ browserFactory: browser.factory });
    const overMaxCap = makeTestContext(env);
    expect(
      (
        await bridgeHandler(
          [
            '_bridge',
            '--env',
            'production',
            '--cdp-url',
            'http://127.0.0.1:9222',
            '--idle-ms',
            String(MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS + 1),
          ],
          overMaxCap.ctx
        )
      ).exitCode
    ).toBe(2);

    const fourHourPromise = bridgeHandler(
      ['_bridge', '--env', 'production', '--cdp-url', 'http://127.0.0.1:9222', '--idle-ms', '14400000'],
      makeTestContext(env).ctx
    );
    const activeDeadline = Date.now() + 5_000;
    while (Date.now() < activeDeadline) {
      if ((await inspectBridgeStatus(env)).active) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const activeStatus = await inspectBridgeStatus(env);
    expect(activeStatus.active).toBe(true);
    expect(activeStatus.idle_timeout_ms).toBe(14_400_000);
    await stopRunningBridge(env);
    expect((await fourHourPromise).exitCode).toBe(0);

    // Chrome-Allow startup timeout emits BROWSER_UNAVAILABLE with requires_interactive_human: true in both API and CLI --json.
    const timeoutCfg = makeTempDir('kl-fsb-p37-allow-');
    const timeoutEnv = makeIsolatedTestEnv({
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: timeoutCfg,
      [BRIDGE_ENV_START_TIMEOUT_MS_VAR]: '1000',
    });
    vi.useFakeTimers();
    try {
      const apiTimeoutPending = ensureBridgeRunning({
        env: timeoutEnv,
        familySearchEnv: 'production',
        cdpTarget: 'http://127.0.0.1:9222/',
        pollIntervalMs: 25,
        readyTimeoutMs: 45,
        spawnDaemon: async () => ({ pid: 1 }),
      });
      const expectedApiTimeout = expect(apiTimeoutPending).rejects.toMatchObject({
        errorCode: 'BROWSER_UNAVAILABLE',
        requiresInteractiveHuman: true,
        message: expect.stringContaining("Select Allow on Chrome's remote debugging prompt and retry."),
      });
      await vi.advanceTimersByTimeAsync(100);
      await expectedApiTimeout;

      const cliTimeoutHandler = createFamilySearchCommand({
        bridgeSpawner: async () => ({ pid: 1 }),
      });
      const cliCap = makeTestContext(timeoutEnv);
      const cliPending = cliTimeoutHandler(
        ['person', 'KWC1-234', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
        cliCap.ctx
      );
      await vi.advanceTimersByTimeAsync(1_200);
      const cliRes = await cliPending;
      expect(cliRes.exitCode).toBe(1);
      expect(JSON.parse(cliCap.stdout.join('\n'))).toMatchObject({
        ok: false,
        error_code: 'BROWSER_UNAVAILABLE',
        requires_interactive_human: true,
        message: expect.stringContaining("Select Allow on Chrome's remote debugging prompt and retry."),
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
