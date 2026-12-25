import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensurePrivateDir, writePrivateJsonFile } from './cdp.js';
import type { HeadedPageState, PlaywrightFetchResponse } from './playwrightLifecycle.js';
import { isPlainRecord } from './primitives.js';

export const MAX_RPC_LINE_BYTES = 64 * 1024 * 1024;
export const DEFAULT_BRIDGE_PING_TIMEOUT_MS = 5_000;
export const DEFAULT_BRIDGE_SHUTDOWN_TIMEOUT_MS = 3_000;

export interface BaseBridgeMetadata {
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

export interface BaseBridgePingResult {
  readonly pid: number;
  readonly cdp_target: string;
  readonly started_at: string;
  readonly idle_timeout_ms: number;
  readonly last_activity_at: string;
  readonly expires_at: string;
}

export type BaseBridgeStatus =
  | {
      readonly active: true;
      readonly pid: number;
      readonly cdp_target: string;
      readonly idle_timeout_ms: number;
      readonly expires_at: string;
    }
  | {
      readonly active: false;
      readonly pid: null;
      readonly cdp_target: null;
      readonly idle_timeout_ms: null;
      readonly expires_at: null;
    };

export type BaseBridgeRpcPayload =
  | { readonly method: 'ping' }
  | { readonly method: 'currentState' }
  | { readonly method: 'goto'; readonly url: string; readonly timeoutMs: number }
  | {
      readonly method: 'fetchInContext';
      readonly url: string;
      readonly acceptHeader: string;
      readonly timeoutMs: number;
    }
  | { readonly method: 'shutdown' };

export interface BridgeSpawnResult {
  readonly pid?: number | undefined;
  readonly exited?: Promise<number | null> | undefined;
}

export interface CdpBridgeServerHandle<TMeta extends BaseBridgeMetadata = BaseBridgeMetadata> {
  readonly metadata: TMeta;
  readonly socketPath: string;
  readonly closed: Promise<void>;
  stop(): Promise<void>;
}

export interface CdpBridgeBrowserLike {
  goto(url: string, timeoutMs: number): Promise<HeadedPageState>;
  currentState(): Promise<HeadedPageState>;
  fetchInContext(url: string, acceptHeader: string, timeoutMs: number): Promise<PlaywrightFetchResponse>;
  close(): Promise<void>;
  readonly onDisconnected?: ((listener: () => void) => void) | undefined;
}

export interface CdpBridgeRpcErrorAdapter {
  readonly createTimeoutError: (timeoutMs: number) => Error;
  readonly createSocketError: (err: Error) => Error;
  readonly createClosedBeforeResponseError: () => Error;
  readonly createFrameTooLargeError: () => Error;
  readonly createMalformedJsonError: (err: unknown) => Error;
  readonly createMalformedEnvelopeError: () => Error;
  readonly deserializeRpcError: (errorField: unknown) => Error;
}

export type CdpBridgeProtocolErrorKind = 'malformed' | 'unauthorized' | 'shutting_down' | 'frame_too_large';

export interface CdpBridgeServerOptions<
  TMeta extends BaseBridgeMetadata,
  TBrowser extends CdpBridgeBrowserLike,
  TCustomPayload extends { readonly method: string } = never,
> {
  readonly configDir: string;
  readonly pipePrefix: string;
  readonly cdpTarget: string;
  readonly browserHandle: TBrowser;
  readonly idleTimeoutMs: number;
  readonly registerSignalHandlers?: boolean | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly buildMetadata: (base: BaseBridgeMetadata) => TMeta;
  readonly buildPingResult: (base: BaseBridgePingResult) => unknown;
  readonly readMetadataForCleanup?: (() => BaseBridgeMetadata | null) | undefined;
  readonly parseCustomRequest?:
    | ((
        method: string,
        parsed: Record<string, unknown>,
        authToken: string
      ) => (TCustomPayload & { readonly auth_token: string }) | null)
    | undefined;
  readonly handleCustomMethod?:
    | ((request: TCustomPayload, browserHandle: TBrowser) => Promise<unknown>)
    | undefined;
  readonly serializeError: (err: unknown) => unknown;
  readonly createProtocolError: (kind: CdpBridgeProtocolErrorKind) => unknown;
}

export type CdpBridgeProbeResult<TMeta extends BaseBridgeMetadata, TPing> =
  | { readonly kind: 'none' }
  | { readonly kind: 'stale'; readonly metadata: TMeta }
  | { readonly kind: 'busy'; readonly metadata: TMeta }
  | { readonly kind: 'matching'; readonly metadata: TMeta; readonly ping: TPing }
  | { readonly kind: 'mismatched'; readonly metadata: TMeta; readonly ping: TPing };

export interface StopCdpBridgeResult {
  readonly stopped: boolean;
  readonly hadActiveBridge: boolean;
  readonly cleanedStale: boolean;
  readonly pid: number | null;
}

export interface EnsureCdpBridgeRunningOptions<TMeta extends BaseBridgeMetadata, TPing, THandle> {
  readonly configDir: string;
  readonly pipePrefix: string;
  readonly platform?: NodeJS.Platform | undefined;
  readonly readyTimeoutMs: number;
  readonly pollIntervalMs: number;
  readonly sleepFn?: ((ms: number) => Promise<void>) | undefined;
  readonly probe: () => Promise<CdpBridgeProbeResult<TMeta, TPing>>;
  readonly stopMismatched: () => Promise<unknown>;
  readonly cleanupStale: (expectedAuthToken: string) => void;
  readonly createClientHandle: (metadata: TMeta) => THandle;
  readonly validateBeforeSpawn?: (() => void) | undefined;
  readonly spawnDaemon: () => BridgeSpawnResult | Promise<BridgeSpawnResult>;
  readonly createEarlyExitError: (exitCode: number | null) => Error;
  readonly createReadyTimeoutError: (readyTimeoutMs: number) => Error;
  readonly createBusyTimeoutError: (readyTimeoutMs: number, pid: number) => Error;
  readonly createPeerTimeoutError: (readyTimeoutMs: number) => Error;
}

export function resolveBridgeSocketPathForDir(
  configDir: string,
  pipePrefix: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === 'win32') {
    const hash = crypto.createHash('sha256').update(configDir).digest('hex').slice(0, 16);
    return `\\\\.\\pipe\\${pipePrefix}${hash}`;
  }
  return path.join(configDir, 'bridge.sock');
}

export function resolveBridgeMetadataPathForDir(configDir: string): string {
  return path.join(configDir, 'bridge.json');
}

export function resolveBridgeLockPathForDir(configDir: string): string {
  return path.join(configDir, 'bridge.lock');
}

export function verifyCdpBridgeAuthToken(expected: string, received: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(received, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

export function removeFileIfExists(filePath: string): boolean {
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

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

export function isStartupLockStale(lockPath: string, maxAgeMs: number): boolean {
  let rawText: string;
  try {
    rawText = fs.readFileSync(lockPath, 'utf8');
  } catch {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (!isPlainRecord(parsed)) {
      return true;
    }
    const pid = parsed['pid'];
    const startedAt = parsed['started_at'];
    if (typeof pid !== 'number' || typeof startedAt !== 'number') {
      return true;
    }
    if (!isProcessAlive(pid)) {
      return true;
    }
    return Date.now() - startedAt > maxAgeMs;
  } catch {
    return true;
  }
}

export function tryAcquireStartupLock(lockPath: string): boolean {
  try {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    try {
      const payload = JSON.stringify({ pid: process.pid, started_at: Date.now() });
      fs.writeSync(fd, payload);
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      return false;
    }
    throw err;
  }
}

export function readBridgeMetadataFile<TExtra extends Record<string, unknown> = Record<string, never>>(
  metaPath: string,
  parseExtra?: (parsed: Record<string, unknown>) => TExtra | null
): (BaseBridgeMetadata & TExtra) | null {
  let rawText: string;
  try {
    rawText = fs.readFileSync(metaPath, 'utf8');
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
    socketPath.trim().length === 0 ||
    typeof authToken !== 'string' ||
    authToken.trim().length === 0 ||
    typeof cdpTarget !== 'string' ||
    cdpTarget.trim().length === 0 ||
    typeof startedAt !== 'string' ||
    startedAt.trim().length === 0 ||
    typeof idleTimeoutMs !== 'number' ||
    !Number.isInteger(idleTimeoutMs) ||
    idleTimeoutMs <= 0 ||
    typeof lastActivityAt !== 'string' ||
    lastActivityAt.trim().length === 0 ||
    typeof expiresAt !== 'string' ||
    expiresAt.trim().length === 0
  ) {
    return null;
  }

  const base: BaseBridgeMetadata = {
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

  if (!parseExtra) {
    return base as BaseBridgeMetadata & TExtra;
  }
  const extra = parseExtra(parsed);
  if (!extra) {
    return null;
  }
  return { ...base, ...extra };
}

export function writeBridgeMetadataFile<TMeta extends BaseBridgeMetadata>(
  metaPath: string,
  metadata: TMeta
): string {
  return writePrivateJsonFile(metaPath, metadata);
}

export function cleanupBridgeFilesForDir(options: {
  readonly configDir: string;
  readonly pipePrefix: string;
  readonly expectedAuthToken?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly readMetadata?: (() => BaseBridgeMetadata | null) | undefined;
}): boolean {
  const platform = options.platform ?? process.platform;
  const metaPath = resolveBridgeMetadataPathForDir(options.configDir);
  const socketPath = resolveBridgeSocketPathForDir(options.configDir, options.pipePrefix, platform);

  if (options.expectedAuthToken !== undefined) {
    const current = options.readMetadata ? options.readMetadata() : readBridgeMetadataFile(metaPath);
    if (current && !verifyCdpBridgeAuthToken(options.expectedAuthToken, current.auth_token)) {
      return false;
    }
  }

  const removedMeta = removeFileIfExists(metaPath);
  const removedSock = platform !== 'win32' && removeFileIfExists(socketPath);
  return removedMeta || removedSock;
}

export function resolveCdpBridgeCliEntry(argv1: string | undefined = process.argv[1]): string {
  const builtEntry = fileURLToPath(new URL('../../../cli.js', import.meta.url));
  if (import.meta.url.endsWith('.js') && fs.existsSync(builtEntry)) {
    return builtEntry;
  }
  if (argv1 && argv1.trim().length > 0) {
    return argv1;
  }
  return builtEntry;
}

export function spawnDetachedBridgeDaemon(options: {
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}): BridgeSpawnResult {
  const child = spawn(process.execPath, [...options.args], {
    env: options.env,
    detached: true,
    stdio: 'ignore',
  });
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
    child.once('error', () => resolve(1));
  });
  child.unref();
  return { pid: child.pid, exited };
}

export function parseBaseBridgeRpcRequest<TCustomPayload extends { readonly method: string } = never>(
  rawLine: string,
  parseCustom?: (
    method: string,
    parsed: Record<string, unknown>,
    authToken: string
  ) => (TCustomPayload & { readonly auth_token: string }) | null
): ((BaseBridgeRpcPayload | TCustomPayload) & { readonly auth_token: string }) | null {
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
      return parseCustom ? parseCustom(method, parsed, authToken) : null;
  }
}

export function callCdpBridgeRpc(
  socketPath: string,
  authToken: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
  errorAdapter: CdpBridgeRpcErrorAdapter
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finishError = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      reject(err);
    };

    const finishLine = (line: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (err: unknown) {
        reject(errorAdapter.createMalformedJsonError(err));
        return;
      }
      if (!isPlainRecord(parsed) || typeof parsed['ok'] !== 'boolean') {
        reject(errorAdapter.createMalformedEnvelopeError());
        return;
      }
      if (parsed['ok'] === true) {
        resolve(parsed['result']);
        return;
      }
      reject(errorAdapter.deserializeRpcError(parsed['error']));
    };

    socket.setTimeout(Math.max(100, timeoutMs));
    socket.once('timeout', () => {
      finishError(errorAdapter.createTimeoutError(timeoutMs));
    });
    socket.once('error', (err: Error) => {
      finishError(errorAdapter.createSocketError(err));
    });
    socket.once('close', () => {
      if (!settled) {
        finishError(errorAdapter.createClosedBeforeResponseError());
      }
    });
    socket.once('connect', () => {
      const requestFrame = { ...payload, auth_token: authToken };
      socket.write(`${JSON.stringify(requestFrame)}\n`);
    });
    socket.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_RPC_LINE_BYTES) {
        finishError(errorAdapter.createFrameTooLargeError());
        return;
      }
      const nlIdx = chunk.indexOf(0x0a);
      if (nlIdx !== -1) {
        chunks.push(chunk.subarray(0, nlIdx));
        finishLine(Buffer.concat(chunks).toString('utf8'));
        return;
      }
      chunks.push(chunk);
    });
    socket.once('end', () => {
      if (settled) {
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (raw.length === 0) {
        finishError(errorAdapter.createClosedBeforeResponseError());
        return;
      }
      finishLine(raw);
    });
  });
}

export function parseBridgePageState(raw: unknown, createMalformedError: () => Error): HeadedPageState {
  if (!isPlainRecord(raw) || typeof raw['url'] !== 'string' || typeof raw['html'] !== 'string') {
    throw createMalformedError();
  }
  return { url: raw['url'], html: raw['html'] };
}

export function parseBridgeFetchResponse(
  raw: unknown,
  createMalformedError: () => Error
): PlaywrightFetchResponse {
  if (
    !isPlainRecord(raw) ||
    typeof raw['status'] !== 'number' ||
    typeof raw['url'] !== 'string' ||
    typeof raw['contentType'] !== 'string' ||
    typeof raw['bodyBase64'] !== 'string'
  ) {
    throw createMalformedError();
  }
  const cfMitigated = typeof raw['cfMitigated'] === 'string' ? raw['cfMitigated'] : undefined;
  const retryAfter = typeof raw['retryAfter'] === 'string' ? raw['retryAfter'] : undefined;
  const location = typeof raw['location'] === 'string' ? raw['location'] : undefined;
  const xEntityForwardedId =
    typeof raw['xEntityForwardedId'] === 'string' ? raw['xEntityForwardedId'] : undefined;
  return {
    status: raw['status'],
    url: raw['url'],
    contentType: raw['contentType'],
    bodyBase64: raw['bodyBase64'],
    ...(cfMitigated !== undefined ? { cfMitigated } : {}),
    ...(retryAfter !== undefined ? { retryAfter } : {}),
    ...(location !== undefined ? { location } : {}),
    ...(xEntityForwardedId !== undefined ? { xEntityForwardedId } : {}),
  };
}

function defaultSleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function probeCdpBridge<TMeta extends BaseBridgeMetadata, TPing>(options: {
  readonly readMetadata: () => TMeta | null;
  readonly ping: (metadata: TMeta) => Promise<TPing | null>;
  readonly isMatch: (ping: TPing, metadata: TMeta) => boolean;
}): Promise<CdpBridgeProbeResult<TMeta, TPing>> {
  const metadata = options.readMetadata();
  if (!metadata) {
    return { kind: 'none' };
  }
  const ping = await options.ping(metadata);
  if (!ping) {
    // Keep bridge.json and bridge.sock intact while the recorded daemon PID is still alive.
    if (isProcessAlive(metadata.pid)) {
      return { kind: 'busy', metadata };
    }
    return { kind: 'stale', metadata };
  }
  if (options.isMatch(ping, metadata)) {
    return { kind: 'matching', metadata, ping };
  }
  return { kind: 'mismatched', metadata, ping };
}

export async function inspectCdpBridgeStatus<
  TMeta extends BaseBridgeMetadata,
  TPing extends {
    readonly pid: number;
    readonly cdp_target: string;
    readonly idle_timeout_ms: number;
    readonly expires_at: string;
  },
>(options: {
  readonly readMetadata: () => TMeta | null;
  readonly ping: (metadata: TMeta) => Promise<TPing | null>;
}): Promise<BaseBridgeStatus> {
  const inactive: BaseBridgeStatus = {
    active: false,
    pid: null,
    cdp_target: null,
    idle_timeout_ms: null,
    expires_at: null,
  };
  const metadata = options.readMetadata();
  if (!metadata) {
    return inactive;
  }
  const ping = await options.ping(metadata);
  if (!ping) {
    return inactive;
  }
  return {
    active: true,
    pid: ping.pid,
    cdp_target: ping.cdp_target,
    idle_timeout_ms: ping.idle_timeout_ms,
    expires_at: ping.expires_at,
  };
}

export async function stopCdpBridge<TMeta extends BaseBridgeMetadata>(options: {
  readonly configDir: string;
  readonly pipePrefix: string;
  readonly platform?: NodeJS.Platform | undefined;
  readonly readMetadata: () => TMeta | null;
  readonly sendShutdown: (metadata: TMeta) => Promise<void>;
  readonly waitForShutdownMs?: number | undefined;
}): Promise<StopCdpBridgeResult> {
  const platform = options.platform ?? process.platform;
  const metadata = options.readMetadata();
  if (!metadata) {
    const cleanedOrphanSocket =
      platform !== 'win32' &&
      removeFileIfExists(resolveBridgeSocketPathForDir(options.configDir, options.pipePrefix, platform));
    return {
      stopped: false,
      hadActiveBridge: false,
      cleanedStale: cleanedOrphanSocket,
      pid: null,
    };
  }

  let shutdownSent = false;
  try {
    await options.sendShutdown(metadata);
    shutdownSent = true;
  } catch {
    shutdownSent = false;
  }

  if (shutdownSent) {
    const waitMs = options.waitForShutdownMs ?? 3_000;
    if (waitMs > 0) {
      const deadline = Date.now() + waitMs;
      while (Date.now() < deadline) {
        const remaining = options.readMetadata();
        if (!remaining || !verifyCdpBridgeAuthToken(metadata.auth_token, remaining.auth_token)) {
          break;
        }
        await defaultSleepMs(40);
      }
    }
    cleanupBridgeFilesForDir({
      configDir: options.configDir,
      pipePrefix: options.pipePrefix,
      expectedAuthToken: metadata.auth_token,
      platform,
      readMetadata: options.readMetadata,
    });
    return {
      stopped: true,
      hadActiveBridge: true,
      cleanedStale: false,
      pid: metadata.pid,
    };
  }

  const cleaned = cleanupBridgeFilesForDir({
    configDir: options.configDir,
    pipePrefix: options.pipePrefix,
    expectedAuthToken: metadata.auth_token,
    platform,
    readMetadata: options.readMetadata,
  });
  return {
    stopped: false,
    hadActiveBridge: false,
    cleanedStale: cleaned,
    pid: metadata.pid,
  };
}

export async function ensureCdpBridgeRunning<TMeta extends BaseBridgeMetadata, TPing, THandle>(
  options: EnsureCdpBridgeRunningOptions<TMeta, TPing, THandle>
): Promise<THandle> {
  const platform = options.platform ?? process.platform;
  const sleep = options.sleepFn ?? defaultSleepMs;
  const { readyTimeoutMs, pollIntervalMs } = options;

  const initial = await options.probe();
  if (initial.kind === 'matching') {
    return options.createClientHandle(initial.metadata);
  }

  ensurePrivateDir(options.configDir);
  const lockPath = resolveBridgeLockPathForDir(options.configDir);
  const deadline = Date.now() + readyTimeoutMs;
  let latestProbe: CdpBridgeProbeResult<TMeta, TPing> = initial;
  let busyAttempt = 0;

  while (Date.now() < deadline) {
    if (latestProbe.kind === 'busy') {
      const backoffMs = Math.min(pollIntervalMs * 2 ** Math.min(busyAttempt, 4), 1_000);
      busyAttempt += 1;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        break;
      }
      await sleep(Math.min(backoffMs, remainingMs));
      latestProbe = await options.probe();
      if (latestProbe.kind === 'matching') {
        return options.createClientHandle(latestProbe.metadata);
      }
      continue;
    }

    const acquired = tryAcquireStartupLock(lockPath);
    if (acquired) {
      let shouldRetryBusy = false;
      try {
        const recheck = await options.probe();
        switch (recheck.kind) {
          case 'matching':
            return options.createClientHandle(recheck.metadata);
          case 'busy':
            latestProbe = recheck;
            shouldRetryBusy = true;
            break;
          case 'mismatched':
            await options.stopMismatched();
            break;
          case 'stale':
            options.cleanupStale(recheck.metadata.auth_token);
            break;
          case 'none':
            if (platform !== 'win32') {
              removeFileIfExists(
                resolveBridgeSocketPathForDir(options.configDir, options.pipePrefix, platform)
              );
            }
            break;
          default: {
            const _exhaustive: never = recheck;
            return _exhaustive;
          }
        }

        if (!shouldRetryBusy) {
          options.validateBeforeSpawn?.();

          const spawnResult = await options.spawnDaemon();

          let daemonExited = false;
          let daemonExitCode: number | null = null;
          if (spawnResult.exited) {
            void spawnResult.exited
              .then((code) => {
                daemonExited = true;
                daemonExitCode = code;
              })
              .catch(() => {
                daemonExited = true;
              });
          }

          while (Date.now() < deadline) {
            const ready = await options.probe();
            if (ready.kind === 'matching') {
              return options.createClientHandle(ready.metadata);
            }
            if (daemonExited) {
              const finalProbe = await options.probe();
              if (finalProbe.kind === 'matching') {
                return options.createClientHandle(finalProbe.metadata);
              }
              throw options.createEarlyExitError(daemonExitCode);
            }
            await sleep(pollIntervalMs);
          }

          throw options.createReadyTimeoutError(readyTimeoutMs);
        }
      } finally {
        removeFileIfExists(lockPath);
      }
      if (shouldRetryBusy) {
        continue;
      }
    }

    if (isStartupLockStale(lockPath, readyTimeoutMs + 5_000)) {
      removeFileIfExists(lockPath);
      continue;
    }

    const peerReady = await options.probe();
    if (peerReady.kind === 'matching') {
      return options.createClientHandle(peerReady.metadata);
    }
    latestProbe = peerReady;
    await sleep(pollIntervalMs);
  }

  const finalCheck = await options.probe();
  if (finalCheck.kind === 'matching') {
    return options.createClientHandle(finalCheck.metadata);
  }
  if (finalCheck.kind === 'busy') {
    throw options.createBusyTimeoutError(readyTimeoutMs, finalCheck.metadata.pid);
  }

  throw options.createPeerTimeoutError(readyTimeoutMs);
}

export async function startCdpBridgeServer<
  TMeta extends BaseBridgeMetadata,
  TBrowser extends CdpBridgeBrowserLike,
  TCustomPayload extends { readonly method: string } = never,
>(options: CdpBridgeServerOptions<TMeta, TBrowser, TCustomPayload>): Promise<CdpBridgeServerHandle<TMeta>> {
  const { configDir, pipePrefix, cdpTarget, browserHandle, idleTimeoutMs } = options;
  const platform = options.platform ?? process.platform;
  const nowMs = options.nowMs ?? Date.now;

  ensurePrivateDir(configDir);
  const socketPath = resolveBridgeSocketPathForDir(configDir, pipePrefix, platform);
  const metaPath = resolveBridgeMetadataPathForDir(configDir);
  const authToken = crypto.randomBytes(32).toString('hex');
  const startedAtMs = nowMs();
  let lastActivityMs = startedAtMs;

  const buildBaseMetadata = (): BaseBridgeMetadata => ({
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

  const buildMetadata = (): TMeta => options.buildMetadata(buildBaseMetadata());

  const buildPing = (): unknown =>
    options.buildPingResult({
      pid: process.pid,
      cdp_target: cdpTarget,
      started_at: new Date(startedAtMs).toISOString(),
      idle_timeout_ms: idleTimeoutMs,
      last_activity_at: new Date(lastActivityMs).toISOString(),
      expires_at: new Date(lastActivityMs + idleTimeoutMs).toISOString(),
    });

  type LifecycleState = 'running' | 'stopping' | 'stopped';
  let state: LifecycleState = 'running';
  let inFlightCount = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let queueTail: Promise<void> = Promise.resolve();
  const activeSockets = new Set<net.Socket>();

  let resolveClosed: (() => void) | undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const clearIdleTimer = (): void => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const armIdleTimer = (): void => {
    clearIdleTimer();
    if (state !== 'running' || inFlightCount > 0) {
      return;
    }
    idleTimer = setTimeout(() => {
      if (state === 'running' && inFlightCount === 0) {
        void stop();
      }
    }, idleTimeoutMs);
  };

  const touchActivity = (): void => {
    lastActivityMs = nowMs();
    if (state === 'running') {
      try {
        writeBridgeMetadataFile(metaPath, buildMetadata());
      } catch {
        // Best-effort metadata refresh.
      }
    }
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
  ): Promise<{ readonly response: unknown; readonly shouldShutdown: boolean }> => {
    const parsed = parseBaseBridgeRpcRequest<TCustomPayload>(rawLine, options.parseCustomRequest);
    if (!parsed) {
      return {
        response: { ok: false, error: options.createProtocolError('malformed') },
        shouldShutdown: false,
      };
    }

    if (!verifyCdpBridgeAuthToken(authToken, parsed.auth_token)) {
      return {
        response: { ok: false, error: options.createProtocolError('unauthorized') },
        shouldShutdown: false,
      };
    }

    if (parsed.method === 'ping') {
      if (state !== 'running') {
        return {
          response: { ok: false, error: options.createProtocolError('shutting_down') },
          shouldShutdown: false,
        };
      }
      return { response: { ok: true, result: buildPing() }, shouldShutdown: false };
    }

    inFlightCount += 1;
    clearIdleTimer();

    return enqueue(async () => {
      let shouldShutdown = false;

      try {
        if (state !== 'running') {
          return {
            response: { ok: false, error: options.createProtocolError('shutting_down') },
            shouldShutdown: false,
          };
        }

        touchActivity();
        switch (parsed.method) {
          case 'currentState': {
            const pageState = await browserHandle.currentState();
            return { response: { ok: true, result: pageState }, shouldShutdown: false };
          }
          case 'goto': {
            const req = parsed as Extract<BaseBridgeRpcPayload, { readonly method: 'goto' }>;
            const pageState = await browserHandle.goto(req.url, req.timeoutMs);
            return { response: { ok: true, result: pageState }, shouldShutdown: false };
          }
          case 'fetchInContext': {
            const req = parsed as Extract<BaseBridgeRpcPayload, { readonly method: 'fetchInContext' }>;
            const fetchRes = await browserHandle.fetchInContext(req.url, req.acceptHeader, req.timeoutMs);
            return { response: { ok: true, result: fetchRes }, shouldShutdown: false };
          }
          case 'shutdown':
            shouldShutdown = true;
            return { response: { ok: true, result: { stopping: true } }, shouldShutdown: true };
          default: {
            if (!options.handleCustomMethod) {
              return {
                response: { ok: false, error: options.createProtocolError('malformed') },
                shouldShutdown: false,
              };
            }
            const customResult = await options.handleCustomMethod(parsed as TCustomPayload, browserHandle);
            return { response: { ok: true, result: customResult }, shouldShutdown: false };
          }
        }
      } catch (err: unknown) {
        return {
          response: { ok: false, error: options.serializeError(err) },
          shouldShutdown: false,
        };
      } finally {
        inFlightCount -= 1;
        if (!shouldShutdown && state === 'running') {
          touchActivity();
          if (inFlightCount === 0) {
            armIdleTimer();
          }
        }
      }
    });
  };

  const server = net.createServer((socket) => {
    activeSockets.add(socket);
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let handled = false;

    socket.on('close', () => {
      activeSockets.delete(socket);
    });
    socket.on('error', () => {
      // Client disconnects must not crash the daemon.
    });

    const dispatchLine = (line: string): void => {
      if (handled) {
        return;
      }
      handled = true;
      void handleRequestLine(line)
        .then(({ response, shouldShutdown }) => {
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
        })
        .catch((err: unknown) => {
          if (!socket.destroyed) {
            socket.end(`${JSON.stringify({ ok: false, error: options.serializeError(err) })}\n`);
          }
        });
    };

    socket.on('data', (chunk: Buffer) => {
      if (handled) {
        return;
      }
      totalBytes += chunk.length;
      if (totalBytes > MAX_RPC_LINE_BYTES) {
        handled = true;
        socket.end(
          `${JSON.stringify({
            ok: false,
            error: options.createProtocolError('frame_too_large'),
          })}\n`
        );
        return;
      }
      const nlIdx = chunk.indexOf(0x0a);
      if (nlIdx !== -1) {
        chunks.push(chunk.subarray(0, nlIdx));
        dispatchLine(Buffer.concat(chunks).toString('utf8'));
        return;
      }
      chunks.push(chunk);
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
      state = 'stopping';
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

      try {
        await browserHandle.close();
      } catch {
        // Best-effort browser disconnect on shutdown.
      }

      cleanupBridgeFilesForDir({
        configDir,
        pipePrefix,
        expectedAuthToken: authToken,
        platform,
        readMetadata: options.readMetadataForCleanup,
      });
      state = 'stopped';
      resolveClosed?.();
    })();
    return stopPromise;
  };

  if (platform !== 'win32') {
    removeFileIfExists(socketPath);
  }

  let initialMetadata: TMeta;
  try {
    await new Promise<void>((resolve, reject) => {
      const onListenError = (err: Error): void => {
        reject(err);
      };
      server.once('error', onListenError);
      server.listen(socketPath, () => {
        server.off('error', onListenError);
        resolve();
      });
    });
    if (platform !== 'win32') {
      try {
        fs.chmodSync(socketPath, 0o600);
      } catch {
        // Ignore chmod failure on non-POSIX filesystems.
      }
    }
    initialMetadata = buildMetadata();
    writeBridgeMetadataFile(metaPath, initialMetadata);
  } catch (err) {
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
    cleanupBridgeFilesForDir({
      configDir,
      pipePrefix,
      expectedAuthToken: authToken,
      platform,
      readMetadata: options.readMetadataForCleanup,
    });
    try {
      await browserHandle.close();
    } catch {
      // Best-effort browser cleanup on bind or metadata failure.
    }
    throw err;
  }

  browserHandle.onDisconnected?.(() => {
    void stop();
  });

  if (options.registerSignalHandlers) {
    process.on('SIGTERM', onSignal);
    process.on('SIGINT', onSignal);
  }

  armIdleTimer();

  return {
    metadata: initialMetadata,
    socketPath,
    closed,
    stop,
  };
}
