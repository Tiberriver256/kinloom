import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensurePrivateDir, writePrivateJsonFile } from '../../runtime/cdp.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import { resolveGrplConfigDir, resolveGrplProfileDir } from './session.js';
import {
  type GrplBridgeDaemonSpawner,
  type GrplBridgeSpawnResult,
  type GrplBridgeStatus,
  type GrplBrowserFactory,
  type GrplBrowserFetchResponse,
  type GrplBrowserHandle,
  GrplError,
  type GrplErrorCode,
} from './types.js';

export const GRPL_DEFAULT_BRIDGE_IDLE_TIMEOUT_MS = 4 * 60 * 60 * 1000;
export const GRPL_MIN_BRIDGE_IDLE_TIMEOUT_MS = 10;
export const GRPL_MAX_BRIDGE_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const GRPL_DEFAULT_BRIDGE_READY_TIMEOUT_MS = 120_000;
export const GRPL_BRIDGE_ENV_NO_BRIDGE_VAR = 'KINLOOM_GRPL_NO_BRIDGE';

const MAX_RPC_LINE_BYTES = 64 * 1024 * 1024;
const PING_TIMEOUT_MS = 5_000;
const SHUTDOWN_TIMEOUT_MS = 3_000;
const MIN_RPC_TIMEOUT_MS = 60_000;

export interface GrplBridgeMetadata {
  readonly schema: 1;
  readonly pid: number;
  readonly socket_path: string;
  readonly auth_token: string;
  readonly cdp_target: string;
  readonly started_at: string;
  readonly idle_timeout_ms: number;
  readonly last_activity_at: string;
  readonly expires_at: string;
}

export type GrplBridgeRpcPayload =
  | { readonly method: 'ping' }
  | { readonly method: 'currentState' }
  | { readonly method: 'hasCookie'; readonly name: string }
  | { readonly method: 'goto'; readonly url: string; readonly timeoutMs: number }
  | {
      readonly method: 'fetchInContext';
      readonly url: string;
      readonly acceptHeader: string;
      readonly timeoutMs: number;
    }
  | { readonly method: 'shutdown' };

type GrplBridgeRpcRequest = GrplBridgeRpcPayload & { readonly auth_token: string };

interface GrplBridgeSerializedError {
  readonly message: string;
  readonly errorCode?: GrplErrorCode | undefined;
  readonly exitCode?: number | undefined;
  readonly status?: number | undefined;
}

type GrplBridgeRpcResponse =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: GrplBridgeSerializedError };

export interface GrplBridgeServerHandle {
  readonly metadata: GrplBridgeMetadata;
  readonly socketPath: string;
  readonly closed: Promise<void>;
  stop(): Promise<void>;
}

export function resolveGrplBridgeSocketPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string {
  const dir = resolveGrplConfigDir(env);
  if (platform === 'win32') {
    const hash = crypto.createHash('sha256').update(dir).digest('hex').slice(0, 16);
    return `\\\\.\\pipe\\kinloom-grpl-${hash}`;
  }
  return path.join(dir, 'bridge.sock');
}

export function resolveGrplBridgeMetadataPath(env: NodeJS.ProcessEnv): string {
  return path.join(resolveGrplConfigDir(env), 'bridge.json');
}

export function isGrplBridgeDisabled(env: NodeJS.ProcessEnv): boolean {
  return env[GRPL_BRIDGE_ENV_NO_BRIDGE_VAR]?.trim() === '1';
}

export function verifyGrplBridgeAuthToken(expected: string, received: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function readGrplBridgeMetadata(env: NodeJS.ProcessEnv): GrplBridgeMetadata | null {
  let rawText: string;
  try {
    rawText = fs.readFileSync(resolveGrplBridgeMetadataPath(env), 'utf8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed) || parsed['schema'] !== 1) {
    return null;
  }
  const pid = parsed['pid'];
  const socketPath = parsed['socket_path'];
  const authToken = parsed['auth_token'];
  const cdpTarget = parsed['cdp_target'];
  const startedAt = parsed['started_at'];
  const idleTimeoutMs = parsed['idle_timeout_ms'];
  const lastActivityAt = parsed['last_activity_at'];
  const expiresAt = parsed['expires_at'];
  if (
    typeof pid !== 'number' ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    typeof socketPath !== 'string' ||
    !socketPath.trim() ||
    typeof authToken !== 'string' ||
    !authToken.trim() ||
    typeof cdpTarget !== 'string' ||
    !cdpTarget.trim() ||
    typeof startedAt !== 'string' ||
    typeof idleTimeoutMs !== 'number' ||
    !Number.isInteger(idleTimeoutMs) ||
    idleTimeoutMs <= 0 ||
    typeof lastActivityAt !== 'string' ||
    typeof expiresAt !== 'string'
  ) {
    return null;
  }
  return {
    schema: 1,
    pid,
    socket_path: socketPath,
    auth_token: authToken,
    cdp_target: cdpTarget,
    started_at: startedAt,
    idle_timeout_ms: idleTimeoutMs,
    last_activity_at: lastActivityAt,
    expires_at: expiresAt,
  };
}

function removeFileIfExists(filePath: string): boolean {
  if (!fs.existsSync(filePath)) {
    return false;
  }
  try {
    fs.rmSync(filePath, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function cleanupGrplBridgeFiles(
  env: NodeJS.ProcessEnv,
  options: {
    readonly expectedAuthToken?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {}
): boolean {
  const platform = options.platform ?? process.platform;
  if (options.expectedAuthToken !== undefined) {
    const current = readGrplBridgeMetadata(env);
    if (current && !verifyGrplBridgeAuthToken(options.expectedAuthToken, current.auth_token)) {
      return false;
    }
  }
  const removedMeta = removeFileIfExists(resolveGrplBridgeMetadataPath(env));
  const removedSock = platform !== 'win32' && removeFileIfExists(resolveGrplBridgeSocketPath(env, platform));
  return removedMeta || removedSock;
}

function parseRpcRequest(rawLine: string): GrplBridgeRpcRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawLine);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) {
    return null;
  }
  const authToken = parsed['auth_token'];
  const method = parsed['method'];
  if (typeof authToken !== 'string' || typeof method !== 'string') {
    return null;
  }
  switch (method) {
    case 'ping':
      return { method: 'ping', auth_token: authToken };
    case 'currentState':
      return { method: 'currentState', auth_token: authToken };
    case 'shutdown':
      return { method: 'shutdown', auth_token: authToken };
    case 'hasCookie': {
      const name = parsed['name'];
      if (typeof name !== 'string' || !name.trim()) {
        return null;
      }
      return { method: 'hasCookie', name, auth_token: authToken };
    }
    case 'goto': {
      const url = parsed['url'];
      const timeoutMs = parsed['timeoutMs'];
      if (typeof url !== 'string' || typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) {
        return null;
      }
      return { method: 'goto', url, timeoutMs, auth_token: authToken };
    }
    case 'fetchInContext': {
      const url = parsed['url'];
      const acceptHeader = parsed['acceptHeader'];
      const timeoutMs = parsed['timeoutMs'];
      if (
        typeof url !== 'string' ||
        typeof acceptHeader !== 'string' ||
        typeof timeoutMs !== 'number' ||
        !Number.isFinite(timeoutMs)
      ) {
        return null;
      }
      return { method: 'fetchInContext', url, acceptHeader, timeoutMs, auth_token: authToken };
    }
    default:
      return null;
  }
}

export function callGrplBridgeRpc(
  socketPath: string,
  authToken: string,
  payload: GrplBridgeRpcPayload,
  timeoutMs: number
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      reject(err);
    };

    const complete = (line: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (err: unknown) {
        reject(new GrplError('TRANSPORT_ERROR', `Malformed GRPL bridge response: ${String(err)}`));
        return;
      }
      if (!isPlainRecord(parsed) || typeof parsed['ok'] !== 'boolean') {
        reject(new GrplError('TRANSPORT_ERROR', 'Malformed GRPL bridge response envelope.'));
        return;
      }
      if (parsed['ok'] === true) {
        resolve(parsed['result']);
        return;
      }
      const errRec = isPlainRecord(parsed['error']) ? parsed['error'] : {};
      const message = typeof errRec['message'] === 'string' ? errRec['message'] : 'GRPL bridge RPC failed.';
      const code = (
        typeof errRec['errorCode'] === 'string' ? errRec['errorCode'] : 'TRANSPORT_ERROR'
      ) as GrplErrorCode;
      reject(
        new GrplError(code, message, {
          exitCode: typeof errRec['exitCode'] === 'number' ? errRec['exitCode'] : undefined,
          status: typeof errRec['status'] === 'number' ? errRec['status'] : undefined,
        })
      );
    };

    socket.setTimeout(Math.max(100, timeoutMs));
    socket.once('timeout', () => {
      fail(new GrplError('TRANSPORT_ERROR', `Timed out after ${timeoutMs}ms waiting for GRPL CDP bridge.`));
    });
    socket.once('error', (err) => {
      fail(new GrplError('TRANSPORT_ERROR', `GRPL bridge socket error: ${err.message}`));
    });
    socket.once('close', () => {
      if (!settled) {
        fail(new GrplError('TRANSPORT_ERROR', 'GRPL bridge socket closed before returning a response.'));
      }
    });
    socket.once('connect', () => {
      const frame: GrplBridgeRpcRequest = { ...payload, auth_token: authToken };
      socket.write(`${JSON.stringify(frame)}\n`);
    });
    socket.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_RPC_LINE_BYTES) {
        fail(new GrplError('TRANSPORT_ERROR', 'GRPL bridge response exceeded maximum frame size.'));
        return;
      }
      const nlIdx = chunk.indexOf(0x0a);
      if (nlIdx !== -1) {
        chunks.push(chunk.subarray(0, nlIdx));
        complete(Buffer.concat(chunks).toString('utf8'));
        return;
      }
      chunks.push(chunk);
    });
    socket.once('end', () => {
      if (settled) {
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        fail(new GrplError('TRANSPORT_ERROR', 'GRPL bridge socket closed before returning a response.'));
        return;
      }
      complete(raw);
    });
  });
}

export async function inspectGrplBridgeStatus(env: NodeJS.ProcessEnv): Promise<GrplBridgeStatus> {
  const inactive: GrplBridgeStatus = {
    active: false,
    pid: null,
    cdp_target: null,
    idle_timeout_ms: null,
    expires_at: null,
  };
  const metadata = readGrplBridgeMetadata(env);
  if (!metadata) {
    return inactive;
  }
  try {
    const raw = await callGrplBridgeRpc(
      metadata.socket_path,
      metadata.auth_token,
      { method: 'ping' },
      PING_TIMEOUT_MS
    );
    if (!isPlainRecord(raw)) {
      return inactive;
    }
    const pid = raw['pid'];
    const cdpTarget = raw['cdp_target'];
    const idleTimeoutMs = raw['idle_timeout_ms'];
    const expiresAt = raw['expires_at'];
    if (
      typeof pid !== 'number' ||
      typeof cdpTarget !== 'string' ||
      typeof idleTimeoutMs !== 'number' ||
      typeof expiresAt !== 'string'
    ) {
      return inactive;
    }
    return {
      active: true,
      pid,
      cdp_target: cdpTarget,
      idle_timeout_ms: idleTimeoutMs,
      expires_at: expiresAt,
    };
  } catch {
    return inactive;
  }
}

export async function stopGrplBridge(
  env: NodeJS.ProcessEnv,
  options: { readonly platform?: NodeJS.Platform | undefined } = {}
): Promise<{ readonly stopped: boolean; readonly cleanedStale: boolean; readonly pid: number | null }> {
  const platform = options.platform ?? process.platform;
  const metadata = readGrplBridgeMetadata(env);
  if (!metadata) {
    const cleanedStale =
      platform !== 'win32' && removeFileIfExists(resolveGrplBridgeSocketPath(env, platform));
    return { stopped: false, cleanedStale, pid: null };
  }
  try {
    await callGrplBridgeRpc(
      metadata.socket_path,
      metadata.auth_token,
      { method: 'shutdown' },
      SHUTDOWN_TIMEOUT_MS
    );
    cleanupGrplBridgeFiles(env, { expectedAuthToken: metadata.auth_token, platform });
    return { stopped: true, cleanedStale: false, pid: metadata.pid };
  } catch {
    const cleanedStale = cleanupGrplBridgeFiles(env, { expectedAuthToken: metadata.auth_token, platform });
    return { stopped: false, cleanedStale, pid: metadata.pid };
  }
}

export function createGrplBridgeClientHandle(metadata: GrplBridgeMetadata): GrplBrowserHandle {
  const parsePageState = (raw: unknown): { readonly url: string; readonly html: string } => {
    if (!isPlainRecord(raw) || typeof raw['url'] !== 'string' || typeof raw['html'] !== 'string') {
      throw new GrplError('TRANSPORT_ERROR', 'Malformed page state returned by GRPL CDP bridge.');
    }
    return { url: raw['url'], html: raw['html'] };
  };

  return {
    kind: 'cdp',
    cdpUrl: metadata.cdp_target,

    async currentState() {
      const raw = await callGrplBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'currentState' },
        MIN_RPC_TIMEOUT_MS
      );
      return parsePageState(raw);
    },

    async hasCookie(name: string) {
      const raw = await callGrplBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'hasCookie', name },
        MIN_RPC_TIMEOUT_MS
      );
      return raw === true;
    },

    async goto(url: string, timeoutMs: number) {
      const raw = await callGrplBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'goto', url, timeoutMs },
        Math.max(MIN_RPC_TIMEOUT_MS, timeoutMs + 30_000)
      );
      return parsePageState(raw);
    },

    async fetchInContext(url: string, acceptHeader: string, timeoutMs: number) {
      const raw = await callGrplBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'fetchInContext', url, acceptHeader, timeoutMs },
        Math.max(MIN_RPC_TIMEOUT_MS, timeoutMs + 30_000)
      );
      if (
        !isPlainRecord(raw) ||
        typeof raw['status'] !== 'number' ||
        typeof raw['url'] !== 'string' ||
        typeof raw['contentType'] !== 'string' ||
        typeof raw['bodyBase64'] !== 'string'
      ) {
        throw new GrplError('TRANSPORT_ERROR', 'Malformed fetch response returned by GRPL CDP bridge.');
      }
      return {
        status: raw['status'],
        url: raw['url'],
        contentType: raw['contentType'],
        bodyBase64: raw['bodyBase64'],
        cfMitigated: typeof raw['cfMitigated'] === 'string' ? raw['cfMitigated'] : undefined,
        retryAfter: typeof raw['retryAfter'] === 'string' ? raw['retryAfter'] : undefined,
        location: typeof raw['location'] === 'string' ? raw['location'] : undefined,
      } satisfies GrplBrowserFetchResponse;
    },

    async close() {
      // Keep shared bridge daemon alive until idle timeout or explicit `grpl auth --stop`.
    },
  };
}

export function resolveGrplBridgeCliEntry(argv1: string | undefined = process.argv[1]): string {
  const builtEntry = fileURLToPath(new URL('../../../../cli.js', import.meta.url));
  if (import.meta.url.endsWith('.js') && fs.existsSync(builtEntry)) {
    return builtEntry;
  }
  return argv1?.trim() ? argv1 : builtEntry;
}

export const defaultSpawnGrplBridgeDaemon: GrplBridgeDaemonSpawner = (options): GrplBridgeSpawnResult => {
  const cliEntry = resolveGrplBridgeCliEntry();
  const child = spawn(
    process.execPath,
    [cliEntry, 'grpl', '_bridge', '--cdp-url', options.cdpTarget, '--idle-ms', String(options.idleTimeoutMs)],
    {
      env: options.env,
      detached: true,
      stdio: 'ignore',
    }
  );
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
    child.once('error', () => resolve(1));
  });
  child.unref();
  return { pid: child.pid, exited };
};

export async function ensureGrplBridgeRunning(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly cdpTarget: string;
  readonly idleTimeoutMs?: number | undefined;
  readonly readyTimeoutMs?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly spawnDaemon?: GrplBridgeDaemonSpawner | undefined;
  readonly validateBeforeSpawn?: (() => void) | undefined;
  readonly sleepFn?: ((ms: number) => Promise<void>) | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): Promise<GrplBrowserHandle> {
  const { env, cdpTarget } = options;
  const idleTimeoutMs = options.idleTimeoutMs ?? GRPL_DEFAULT_BRIDGE_IDLE_TIMEOUT_MS;
  const readyTimeoutMs = options.readyTimeoutMs ?? GRPL_DEFAULT_BRIDGE_READY_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? 50;
  const sleep = options.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const spawner = options.spawnDaemon ?? defaultSpawnGrplBridgeDaemon;

  const existingStatus = await inspectGrplBridgeStatus(env);
  if (existingStatus.active && existingStatus.cdp_target === cdpTarget) {
    const meta = readGrplBridgeMetadata(env);
    if (meta) {
      return createGrplBridgeClientHandle(meta);
    }
  }
  if (existingStatus.active && existingStatus.cdp_target !== cdpTarget) {
    await stopGrplBridge(env, { platform: options.platform });
  } else {
    cleanupGrplBridgeFiles(env, { platform: options.platform });
  }

  options.validateBeforeSpawn?.();
  const spawnResult = await spawner({ env, cdpTarget, idleTimeoutMs });
  let daemonExited = false;
  let daemonExitCode: number | null = null;
  if (spawnResult.exited) {
    void spawnResult.exited.then((code) => {
      daemonExited = true;
      daemonExitCode = code;
    });
  }

  const deadline = Date.now() + readyTimeoutMs;
  while (Date.now() < deadline) {
    const status = await inspectGrplBridgeStatus(env);
    if (status.active && status.cdp_target === cdpTarget) {
      const meta = readGrplBridgeMetadata(env);
      if (meta) {
        return createGrplBridgeClientHandle(meta);
      }
    }
    if (daemonExited) {
      throw new GrplError(
        'BROWSER_UNAVAILABLE',
        `GRPL CDP bridge daemon exited before becoming ready (exit code ${String(daemonExitCode ?? 'unknown')}). Verify Chrome remote debugging is enabled.`
      );
    }
    await sleep(pollIntervalMs);
  }

  throw new GrplError(
    'BROWSER_UNAVAILABLE',
    `Timed out after ${readyTimeoutMs}ms waiting for GRPL CDP bridge daemon to connect to Chrome.`,
    { requiresInteractiveHuman: true }
  );
}

export async function startGrplBridgeServer(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly cdpTarget: string;
  readonly resolvedCdpUrl: string;
  readonly browserFactory: GrplBrowserFactory;
  readonly idleTimeoutMs?: number | undefined;
  readonly connectTimeoutMs?: number | undefined;
  readonly registerSignalHandlers?: boolean | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): Promise<GrplBridgeServerHandle> {
  const { env, cdpTarget, resolvedCdpUrl, browserFactory } = options;
  const platform = options.platform ?? process.platform;
  const nowMs = options.nowMs ?? Date.now;
  const idleTimeoutMs = options.idleTimeoutMs ?? GRPL_DEFAULT_BRIDGE_IDLE_TIMEOUT_MS;
  const connectTimeoutMs = options.connectTimeoutMs ?? 60_000;

  ensurePrivateDir(resolveGrplConfigDir(env));
  const socketPath = resolveGrplBridgeSocketPath(env, platform);
  const browserHandle = await browserFactory({
    env,
    profileDir: resolveGrplProfileDir(env),
    cdpUrl: resolvedCdpUrl,
    timeoutMs: connectTimeoutMs,
  });

  const authToken = crypto.randomBytes(32).toString('hex');
  const startedAtMs = nowMs();
  let lastActivityMs = startedAtMs;
  let stopped = false;
  let inFlightCount = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let queueTail: Promise<void> = Promise.resolve();
  const activeSockets = new Set<net.Socket>();
  let resolveClosed: (() => void) | undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const buildMetadata = (): GrplBridgeMetadata => ({
    schema: 1,
    pid: process.pid,
    socket_path: socketPath,
    auth_token: authToken,
    cdp_target: cdpTarget,
    started_at: new Date(startedAtMs).toISOString(),
    idle_timeout_ms: idleTimeoutMs,
    last_activity_at: new Date(lastActivityMs).toISOString(),
    expires_at: new Date(lastActivityMs + idleTimeoutMs).toISOString(),
  });

  const clearIdleTimer = (): void => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const armIdleTimer = (): void => {
    clearIdleTimer();
    if (stopped || inFlightCount > 0) {
      return;
    }
    idleTimer = setTimeout(() => {
      if (!stopped && inFlightCount === 0) {
        void stop();
      }
    }, idleTimeoutMs);
  };

  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queueTail.then(work, work);
    queueTail = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const handleRequestLine = async (
    rawLine: string
  ): Promise<{ readonly response: GrplBridgeRpcResponse; readonly shouldShutdown: boolean }> => {
    const parsed = parseRpcRequest(rawLine);
    if (!parsed) {
      return {
        response: {
          ok: false,
          error: {
            errorCode: 'INVALID_ARGUMENT',
            message: 'Malformed GRPL bridge RPC request.',
            exitCode: 2,
          },
        },
        shouldShutdown: false,
      };
    }
    if (!verifyGrplBridgeAuthToken(authToken, parsed.auth_token)) {
      return {
        response: {
          ok: false,
          error: {
            errorCode: 'INVALID_ARGUMENT',
            message: 'Unauthorized GRPL bridge RPC request.',
            exitCode: 1,
          },
        },
        shouldShutdown: false,
      };
    }
    if (parsed.method === 'ping') {
      return {
        response: {
          ok: true,
          result: {
            pid: process.pid,
            cdp_target: cdpTarget,
            idle_timeout_ms: idleTimeoutMs,
            expires_at: new Date(lastActivityMs + idleTimeoutMs).toISOString(),
          },
        },
        shouldShutdown: false,
      };
    }

    inFlightCount += 1;
    clearIdleTimer();
    return enqueue(async () => {
      let shouldShutdown = false;
      try {
        lastActivityMs = nowMs();
        writePrivateJsonFile(resolveGrplBridgeMetadataPath(env), buildMetadata());
        switch (parsed.method) {
          case 'currentState':
            return {
              response: { ok: true, result: await browserHandle.currentState() },
              shouldShutdown: false,
            };
          case 'hasCookie':
            return {
              response: { ok: true, result: await browserHandle.hasCookie(parsed.name) },
              shouldShutdown: false,
            };
          case 'goto':
            return {
              response: { ok: true, result: await browserHandle.goto(parsed.url, parsed.timeoutMs) },
              shouldShutdown: false,
            };
          case 'fetchInContext':
            return {
              response: {
                ok: true,
                result: await browserHandle.fetchInContext(parsed.url, parsed.acceptHeader, parsed.timeoutMs),
              },
              shouldShutdown: false,
            };
          case 'shutdown':
            shouldShutdown = true;
            return { response: { ok: true, result: { stopping: true } }, shouldShutdown: true };
          default: {
            const _exhaustive: never = parsed;
            return _exhaustive;
          }
        }
      } catch (err: unknown) {
        const error: GrplBridgeSerializedError =
          err instanceof GrplError
            ? { errorCode: err.errorCode, message: err.message, exitCode: err.exitCode, status: err.status }
            : { message: err instanceof Error ? err.message : String(err) };
        return { response: { ok: false, error }, shouldShutdown: false };
      } finally {
        inFlightCount -= 1;
        if (!shouldShutdown && !stopped) {
          lastActivityMs = nowMs();
          armIdleTimer();
        }
      }
    });
  };

  const server = net.createServer((socket) => {
    activeSockets.add(socket);
    const chunks: Buffer[] = [];
    let handled = false;
    socket.on('close', () => {
      activeSockets.delete(socket);
    });
    socket.on('error', () => {
      // Ignore client disconnects.
    });
    socket.on('data', (chunk: Buffer) => {
      if (handled) {
        return;
      }
      const nlIdx = chunk.indexOf(0x0a);
      if (nlIdx === -1) {
        chunks.push(chunk);
        return;
      }
      handled = true;
      chunks.push(chunk.subarray(0, nlIdx));
      const line = Buffer.concat(chunks).toString('utf8');
      void handleRequestLine(line).then(({ response, shouldShutdown }) => {
        const frame = `${JSON.stringify(response)}\n`;
        if (!socket.destroyed) {
          socket.end(frame, () => {
            if (shouldShutdown) {
              void stop();
            }
          });
        } else if (shouldShutdown) {
          void stop();
        }
      });
    });
  });

  const onSignal = (): void => {
    void stop();
  };

  let stopPromise: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    if (stopPromise) {
      return stopPromise;
    }
    stopPromise = (async () => {
      stopped = true;
      clearIdleTimer();
      if (options.registerSignalHandlers) {
        process.off('SIGTERM', onSignal);
        process.off('SIGINT', onSignal);
      }
      for (const sock of activeSockets) {
        sock.destroy();
      }
      activeSockets.clear();
      await new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
      });
      await browserHandle.close().catch(() => undefined);
      cleanupGrplBridgeFiles(env, { expectedAuthToken: authToken, platform });
      resolveClosed?.();
    })();
    return stopPromise;
  };

  if (platform !== 'win32') {
    removeFileIfExists(socketPath);
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });
  if (platform !== 'win32') {
    try {
      fs.chmodSync(socketPath, 0o600);
    } catch {
      // Ignore chmod failure on non-POSIX filesystems.
    }
  }

  const initialMetadata = buildMetadata();
  writePrivateJsonFile(resolveGrplBridgeMetadataPath(env), initialMetadata);
  browserHandle.onDisconnected?.(() => {
    void stop();
  });
  if (options.registerSignalHandlers) {
    process.on('SIGTERM', onSignal);
    process.on('SIGINT', onSignal);
  }
  armIdleTimer();

  return { metadata: initialMetadata, socketPath, closed, stop };
}
