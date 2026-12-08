import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliValidationError } from '../../../../errors.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import { ensurePrivateDir, resolveBrowserProfileDir, resolveConfigDir } from './session.js';
import {
  type BridgeDaemonSpawner,
  type BridgeSpawnResult,
  FAMILYSEARCH_ENDPOINTS,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchErrorCode,
  type FsBridgeStatus,
  type HeadedBrowserFactory,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
} from './types.js';

export const DEFAULT_BRIDGE_IDLE_TIMEOUT_MS = 4 * 60 * 60 * 1000;
export const MIN_ENV_BRIDGE_IDLE_TIMEOUT_MS = 5_000;
export const MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const MIN_INJECTABLE_BRIDGE_IDLE_TIMEOUT_MS = 10;
export const DEFAULT_BRIDGE_READY_TIMEOUT_MS = 300_000;
export const MIN_ENV_BRIDGE_START_TIMEOUT_MS = 1_000;
export const MAX_ENV_BRIDGE_START_TIMEOUT_MS = 1_800_000;
export const MIN_INJECTABLE_BRIDGE_START_TIMEOUT_MS = 10;
export const BRIDGE_ENV_IDLE_MS_VAR = 'KINLOOM_FAMILYSEARCH_BRIDGE_IDLE_MS';
export const BRIDGE_ENV_START_TIMEOUT_MS_VAR = 'KINLOOM_FAMILYSEARCH_BRIDGE_START_TIMEOUT_MS';
export const BRIDGE_ENV_NO_BRIDGE_VAR = 'KINLOOM_FAMILYSEARCH_NO_BRIDGE';
export const BRIDGE_TRANSIENT_MAX_RETRIES = 2;
export const BRIDGE_TRANSIENT_BASE_DELAY_MS = 150;
export const BRIDGE_TRANSIENT_MAX_DELAY_MS = 1_500;

const TRANSIENT_ERRNO_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ECONNABORTED',
]);

const TRANSIENT_BRIDGE_OR_CDP_ERROR_RE =
  /\b(?:ECONNRESET|ETIMEDOUT|EPIPE|ECONNABORTED|AbortError)\b|broken pipe|Bridge socket closed before returning a response|Timed out after \d+ms waiting for CDP bridge RPC|Execution context was destroyed|Target(?: page, context or browser has been)? closed|Cannot find context with specified id|Session closed|Protocol error|Failed to fetch|net::ERR_|empty 0-byte/i;

export function isTransientBridgeOrCdpError(err: unknown): boolean {
  if (err instanceof FamilySearchError) {
    if (err.errorCode !== 'TRANSPORT_ERROR') {
      return false;
    }
    if (err.status !== undefined && err.status >= 400 && err.status < 500) {
      return false;
    }
    return TRANSIENT_BRIDGE_OR_CDP_ERROR_RE.test(err.message);
  }
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { readonly code?: unknown }).code;
    if (typeof code === 'string' && TRANSIENT_ERRNO_CODES.has(code)) {
      return true;
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  return TRANSIENT_BRIDGE_OR_CDP_ERROR_RE.test(message);
}

export function computeTransientRetryDelayMs(retryIndex: number, random: () => number = Math.random): number {
  const baseMs = Math.min(
    BRIDGE_TRANSIENT_MAX_DELAY_MS,
    BRIDGE_TRANSIENT_BASE_DELAY_MS * 2 ** Math.max(0, retryIndex)
  );
  const clampedRandom = Math.min(1, Math.max(0, random()));
  const jitterFactor = 0.75 + clampedRandom * 0.5;
  return Math.max(1, Math.round(baseMs * jitterFactor));
}

const MAX_RPC_LINE_BYTES = 64 * 1024 * 1024;
const PING_TIMEOUT_MS = 5_000;
const SHUTDOWN_TIMEOUT_MS = 3_000;
const QUEUED_RPC_TIMEOUT_SLACK_MS = 60_000;
const MIN_QUEUED_RPC_TIMEOUT_MS = 120_000;

function computeQueuedRpcTimeoutMs(timeoutMs: number): number {
  return Math.max(MIN_QUEUED_RPC_TIMEOUT_MS, timeoutMs + QUEUED_RPC_TIMEOUT_SLACK_MS);
}

const VALID_ENVS: ReadonlySet<string> = new Set(['production', 'beta', 'integration']);
const VALID_ERROR_CODES: ReadonlySet<string> = new Set<FamilySearchErrorCode>([
  'INTERACTIVE_HUMAN_AUTH_REQUIRED',
  'SESSION_EXPIRED',
  'ANTI_BOT_CHALLENGE',
  'INVALID_IDENTIFIER',
  'INVALID_ARGUMENT',
  'UNSUPPORTED_HOST',
  'NOT_FOUND',
  'IMAGE_RESTRICTED',
  'IMAGE_UNAVAILABLE',
  'RATE_LIMITED',
  'TRANSPORT_ERROR',
  'OAUTH_STATE_MISMATCH',
  'OAUTH_ERROR',
  'BROWSER_UNAVAILABLE',
]);

export interface BridgeMetadata {
  readonly schema: 1;
  readonly pid: number;
  readonly socket_path: string;
  readonly auth_token: string;
  readonly env: FamilySearchEnv;
  readonly cdp_target: string;
  readonly started_at: string;
  readonly idle_timeout_ms: number;
  readonly last_activity_at: string;
  readonly expires_at: string;
}

export interface BridgePingResult {
  readonly pid: number;
  readonly env: FamilySearchEnv;
  readonly cdp_target: string;
  readonly started_at: string;
  readonly idle_timeout_ms: number;
  readonly last_activity_at: string;
  readonly expires_at: string;
}

export type BridgeRpcPayload =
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

export type BridgeRpcRequest = BridgeRpcPayload & { readonly auth_token: string };

interface BridgeSerializedError {
  readonly kind: 'familysearch' | 'generic';
  readonly message: string;
  readonly errorCode?: FamilySearchErrorCode | undefined;
  readonly exitCode?: number | undefined;
  readonly requiresInteractiveHuman?: boolean | undefined;
  readonly actionRequired?: string | undefined;
  readonly status?: number | undefined;
}

type BridgeRpcResponse =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: BridgeSerializedError };

export interface BridgeServerHandle {
  readonly metadata: BridgeMetadata;
  readonly socketPath: string;
  readonly closed: Promise<void>;
  stop(): Promise<void>;
}

export interface StartBridgeServerOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly familySearchEnv: FamilySearchEnv;
  readonly cdpTarget: string;
  readonly resolvedCdpUrl: string;
  readonly browserFactory: HeadedBrowserFactory;
  readonly idleTimeoutMs?: number | undefined;
  readonly connectTimeoutMs?: number | undefined;
  readonly registerSignalHandlers?: boolean | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export interface EnsureBridgeRunningOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly familySearchEnv?: FamilySearchEnv | undefined;
  readonly cdpTarget?: string | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly readyTimeoutMs?: number | undefined;
  readonly pingTimeoutMs?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly spawnDaemon?: BridgeDaemonSpawner | undefined;
  readonly validateBeforeSpawn?: (() => void) | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export interface StopRunningBridgeResult {
  readonly stopped: boolean;
  readonly hadActiveBridge: boolean;
  readonly cleanedStale: boolean;
  readonly pid: number | null;
}

export function resolveBridgeSocketPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string {
  const configDir = resolveConfigDir(env);
  if (platform === 'win32') {
    const hash = crypto.createHash('sha256').update(configDir).digest('hex').slice(0, 16);
    return `\\\\.\\pipe\\kinloom-fs-${hash}`;
  }
  return path.join(configDir, 'bridge.sock');
}

export function resolveBridgeMetadataPath(env: NodeJS.ProcessEnv): string {
  return path.join(resolveConfigDir(env), 'bridge.json');
}

export function resolveBridgeLockPath(env: NodeJS.ProcessEnv): string {
  return path.join(resolveConfigDir(env), 'bridge.lock');
}

export function resolveBridgeIdleTimeoutMs(env: NodeJS.ProcessEnv, injectableMs?: number): number {
  if (injectableMs !== undefined) {
    if (
      !Number.isInteger(injectableMs) ||
      injectableMs < MIN_INJECTABLE_BRIDGE_IDLE_TIMEOUT_MS ||
      injectableMs > MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS
    ) {
      throw new CliValidationError(
        `Invalid bridge idle timeout '${String(injectableMs)}'. Expected an integer between ${MIN_INJECTABLE_BRIDGE_IDLE_TIMEOUT_MS} and ${MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS} ms.`
      );
    }
    return injectableMs;
  }

  const raw = env[BRIDGE_ENV_IDLE_MS_VAR]?.trim();
  if (!raw) {
    return DEFAULT_BRIDGE_IDLE_TIMEOUT_MS;
  }
  if (!/^\d+$/.test(raw)) {
    throw new CliValidationError(
      `Invalid ${BRIDGE_ENV_IDLE_MS_VAR} value '${raw}'. Expected an integer between ${MIN_ENV_BRIDGE_IDLE_TIMEOUT_MS} and ${MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS} ms.`
    );
  }
  const parsed = Number.parseInt(raw, 10);
  if (parsed < MIN_ENV_BRIDGE_IDLE_TIMEOUT_MS || parsed > MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS) {
    throw new CliValidationError(
      `Invalid ${BRIDGE_ENV_IDLE_MS_VAR} value '${raw}'. Expected an integer between ${MIN_ENV_BRIDGE_IDLE_TIMEOUT_MS} and ${MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS} ms.`
    );
  }
  return parsed;
}

export function resolveBridgeStartTimeoutMs(env: NodeJS.ProcessEnv, injectableMs?: number): number {
  if (injectableMs !== undefined) {
    if (
      !Number.isInteger(injectableMs) ||
      injectableMs < MIN_INJECTABLE_BRIDGE_START_TIMEOUT_MS ||
      injectableMs > MAX_ENV_BRIDGE_START_TIMEOUT_MS
    ) {
      throw new CliValidationError(
        `Invalid bridge start timeout '${String(injectableMs)}'. Expected an integer between ${MIN_INJECTABLE_BRIDGE_START_TIMEOUT_MS} and ${MAX_ENV_BRIDGE_START_TIMEOUT_MS} ms.`
      );
    }
    return injectableMs;
  }

  const raw = env[BRIDGE_ENV_START_TIMEOUT_MS_VAR]?.trim();
  if (!raw) {
    return DEFAULT_BRIDGE_READY_TIMEOUT_MS;
  }
  if (!/^\d+$/.test(raw)) {
    throw new CliValidationError(
      `Invalid ${BRIDGE_ENV_START_TIMEOUT_MS_VAR} value '${raw}'. Expected an integer between ${MIN_ENV_BRIDGE_START_TIMEOUT_MS} and ${MAX_ENV_BRIDGE_START_TIMEOUT_MS} ms.`
    );
  }
  const parsed = Number.parseInt(raw, 10);
  if (parsed < MIN_ENV_BRIDGE_START_TIMEOUT_MS || parsed > MAX_ENV_BRIDGE_START_TIMEOUT_MS) {
    throw new CliValidationError(
      `Invalid ${BRIDGE_ENV_START_TIMEOUT_MS_VAR} value '${raw}'. Expected an integer between ${MIN_ENV_BRIDGE_START_TIMEOUT_MS} and ${MAX_ENV_BRIDGE_START_TIMEOUT_MS} ms.`
    );
  }
  return parsed;
}

export function isBridgeDisabled(env: NodeJS.ProcessEnv): boolean {
  return env[BRIDGE_ENV_NO_BRIDGE_VAR]?.trim() === '1';
}

export function verifyBridgeAuthToken(expected: string, received: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(received, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

function parseFamilySearchEnvValue(raw: unknown): FamilySearchEnv | null {
  if (typeof raw !== 'string' || !VALID_ENVS.has(raw)) {
    return null;
  }
  return raw as FamilySearchEnv;
}

export function readBridgeMetadata(env: NodeJS.ProcessEnv): BridgeMetadata | null {
  const metaPath = resolveBridgeMetadataPath(env);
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
  const fsEnv = parseFamilySearchEnvValue(parsed['env']);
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
    !fsEnv ||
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

  return {
    schema: 1,
    pid,
    socket_path: socketPath,
    auth_token: authToken,
    env: fsEnv,
    cdp_target: cdpTarget,
    started_at: startedAt,
    idle_timeout_ms: idleTimeoutMs,
    last_activity_at: lastActivityAt,
    expires_at: expiresAt,
  };
}

export function writeBridgeMetadata(env: NodeJS.ProcessEnv, metadata: BridgeMetadata): string {
  const dir = resolveConfigDir(env);
  ensurePrivateDir(dir);
  const metaPath = path.join(dir, 'bridge.json');
  const tmpPath = path.join(dir, `.bridge.${process.pid}.${process.hrtime.bigint()}.tmp`);
  const payload = `${JSON.stringify(metadata, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // Ignore chmod failure on non-POSIX filesystems.
    }
    fs.renameSync(tmpPath, metaPath);
    try {
      fs.chmodSync(metaPath, 0o600);
    } catch {
      // Ignore chmod failure on non-POSIX filesystems.
    }
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
    throw err;
  }
  return metaPath;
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

export function cleanupBridgeFiles(
  env: NodeJS.ProcessEnv,
  options: {
    readonly expectedAuthToken?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {}
): boolean {
  const platform = options.platform ?? process.platform;
  const metaPath = resolveBridgeMetadataPath(env);
  const socketPath = resolveBridgeSocketPath(env, platform);

  if (options.expectedAuthToken !== undefined) {
    const current = readBridgeMetadata(env);
    if (current && !verifyBridgeAuthToken(options.expectedAuthToken, current.auth_token)) {
      return false;
    }
  }

  let removed = false;
  if (removeFileIfExists(metaPath)) {
    removed = true;
  }
  if (platform !== 'win32' && removeFileIfExists(socketPath)) {
    removed = true;
  }
  return removed;
}

function serializeBridgeError(err: unknown): BridgeSerializedError {
  if (err instanceof FamilySearchError) {
    return {
      kind: 'familysearch',
      message: err.message,
      errorCode: err.errorCode,
      exitCode: err.exitCode,
      requiresInteractiveHuman: err.requiresInteractiveHuman,
      actionRequired: err.actionRequired,
      status: err.status,
    };
  }
  return {
    kind: 'generic',
    message: err instanceof Error ? err.message : String(err),
  };
}

function deserializeBridgeError(err: BridgeSerializedError): Error {
  if (err.kind === 'familysearch' && err.errorCode && VALID_ERROR_CODES.has(err.errorCode)) {
    return new FamilySearchError(err.errorCode, err.message, {
      exitCode: err.exitCode,
      requiresInteractiveHuman: err.requiresInteractiveHuman,
      actionRequired: err.actionRequired,
      status: err.status,
    });
  }
  return new FamilySearchError('TRANSPORT_ERROR', err.message, {
    exitCode: 1,
    requiresInteractiveHuman: false,
  });
}

function parseBridgeRpcRequest(rawLine: string): BridgeRpcRequest | null {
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
      return null;
  }
}

function parseBridgeRpcResponse(rawLine: string): BridgeRpcResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawLine);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new FamilySearchError('TRANSPORT_ERROR', `Malformed bridge RPC response: ${detail}`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  }
  if (!isPlainRecord(parsed) || typeof parsed['ok'] !== 'boolean') {
    throw new FamilySearchError('TRANSPORT_ERROR', 'Malformed bridge RPC response envelope.', {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  }
  if (parsed['ok'] === true) {
    return { ok: true, result: parsed['result'] };
  }
  const errObj = parsed['error'];
  if (!isPlainRecord(errObj) || typeof errObj['message'] !== 'string') {
    throw new FamilySearchError('TRANSPORT_ERROR', 'Bridge RPC returned an unspecified error.', {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  }
  const rawCode = typeof errObj['errorCode'] === 'string' ? errObj['errorCode'] : undefined;
  return {
    ok: false,
    error: {
      kind: errObj['kind'] === 'familysearch' ? 'familysearch' : 'generic',
      message: errObj['message'],
      errorCode: rawCode && VALID_ERROR_CODES.has(rawCode) ? (rawCode as FamilySearchErrorCode) : undefined,
      exitCode:
        typeof errObj['exitCode'] === 'number' &&
        Number.isInteger(errObj['exitCode']) &&
        errObj['exitCode'] > 0
          ? errObj['exitCode']
          : undefined,
      requiresInteractiveHuman:
        typeof errObj['requiresInteractiveHuman'] === 'boolean'
          ? errObj['requiresInteractiveHuman']
          : undefined,
      actionRequired: typeof errObj['actionRequired'] === 'string' ? errObj['actionRequired'] : undefined,
      status: typeof errObj['status'] === 'number' ? errObj['status'] : undefined,
    },
  };
}

export function callBridgeRpc(
  socketPath: string,
  authToken: string,
  payload: BridgeRpcPayload,
  timeoutMs: number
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
      try {
        const parsed = parseBridgeRpcResponse(line);
        if (parsed.ok) {
          resolve(parsed.result);
        } else {
          reject(deserializeBridgeError(parsed.error));
        }
      } catch (err: unknown) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };

    socket.setTimeout(Math.max(100, timeoutMs));
    socket.once('timeout', () => {
      finishError(
        new FamilySearchError(
          'TRANSPORT_ERROR',
          `Timed out after ${timeoutMs}ms waiting for CDP bridge RPC.`,
          {
            exitCode: 1,
            requiresInteractiveHuman: false,
          }
        )
      );
    });
    socket.once('error', (err: Error) => {
      finishError(
        err instanceof FamilySearchError
          ? err
          : new FamilySearchError('TRANSPORT_ERROR', `Bridge RPC socket error: ${err.message}`, {
              exitCode: 1,
              requiresInteractiveHuman: false,
            })
      );
    });
    socket.once('close', () => {
      if (!settled) {
        finishError(
          new FamilySearchError('TRANSPORT_ERROR', 'Bridge socket closed before returning a response.', {
            exitCode: 1,
            requiresInteractiveHuman: false,
          })
        );
      }
    });
    socket.once('connect', () => {
      const requestFrame: BridgeRpcRequest = { ...payload, auth_token: authToken };
      socket.write(`${JSON.stringify(requestFrame)}\n`);
    });
    socket.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_RPC_LINE_BYTES) {
        finishError(
          new FamilySearchError('TRANSPORT_ERROR', 'Bridge RPC response exceeded maximum frame size.', {
            exitCode: 1,
            requiresInteractiveHuman: false,
          })
        );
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
        finishError(
          new FamilySearchError('TRANSPORT_ERROR', 'Bridge socket closed before returning a response.', {
            exitCode: 1,
            requiresInteractiveHuman: false,
          })
        );
        return;
      }
      finishLine(raw);
    });
  });
}

function parsePingResult(raw: unknown): BridgePingResult | null {
  if (!isPlainRecord(raw)) {
    return null;
  }
  const pid = raw['pid'];
  const fsEnv = parseFamilySearchEnvValue(raw['env']);
  const cdpTarget = raw['cdp_target'];
  const startedAt = raw['started_at'];
  const idleTimeoutMs = raw['idle_timeout_ms'];
  const lastActivityAt = raw['last_activity_at'];
  const expiresAt = raw['expires_at'];
  if (
    typeof pid !== 'number' ||
    !fsEnv ||
    typeof cdpTarget !== 'string' ||
    typeof startedAt !== 'string' ||
    typeof idleTimeoutMs !== 'number' ||
    typeof lastActivityAt !== 'string' ||
    typeof expiresAt !== 'string'
  ) {
    return null;
  }
  return {
    pid,
    env: fsEnv,
    cdp_target: cdpTarget,
    started_at: startedAt,
    idle_timeout_ms: idleTimeoutMs,
    last_activity_at: lastActivityAt,
    expires_at: expiresAt,
  };
}

export async function pingBridge(
  metadata: BridgeMetadata,
  timeoutMs: number = PING_TIMEOUT_MS
): Promise<BridgePingResult | null> {
  try {
    const raw = await callBridgeRpc(metadata.socket_path, metadata.auth_token, { method: 'ping' }, timeoutMs);
    return parsePingResult(raw);
  } catch {
    return null;
  }
}

function parsePageStateResult(raw: unknown): { readonly url: string; readonly html: string } {
  if (!isPlainRecord(raw) || typeof raw['url'] !== 'string' || typeof raw['html'] !== 'string') {
    throw new FamilySearchError('TRANSPORT_ERROR', 'Malformed page state returned by CDP bridge.', {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  }
  return { url: raw['url'], html: raw['html'] };
}

function parseFetchInContextResult(raw: unknown): HeadedBrowserFetchResponse {
  if (
    !isPlainRecord(raw) ||
    typeof raw['status'] !== 'number' ||
    typeof raw['url'] !== 'string' ||
    typeof raw['contentType'] !== 'string' ||
    typeof raw['bodyBase64'] !== 'string'
  ) {
    throw new FamilySearchError('TRANSPORT_ERROR', 'Malformed fetch response returned by CDP bridge.', {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  }
  const retryAfter = typeof raw['retryAfter'] === 'string' ? raw['retryAfter'] : undefined;
  const location = typeof raw['location'] === 'string' ? raw['location'] : undefined;
  const xEntityForwardedId =
    typeof raw['xEntityForwardedId'] === 'string' ? raw['xEntityForwardedId'] : undefined;
  return {
    status: raw['status'],
    url: raw['url'],
    contentType: raw['contentType'],
    bodyBase64: raw['bodyBase64'],
    ...(retryAfter !== undefined ? { retryAfter } : {}),
    ...(location !== undefined ? { location } : {}),
    ...(xEntityForwardedId !== undefined ? { xEntityForwardedId } : {}),
  };
}

export function createBridgeClientHandle(metadata: BridgeMetadata): HeadedBrowserHandle {
  return {
    kind: 'cdp',
    cdpUrl: metadata.cdp_target,

    async currentState() {
      const result = await callBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'currentState' },
        MIN_QUEUED_RPC_TIMEOUT_MS
      );
      return parsePageStateResult(result);
    },

    async goto(url: string, timeoutMs: number) {
      const result = await callBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'goto', url, timeoutMs },
        computeQueuedRpcTimeoutMs(timeoutMs)
      );
      return parsePageStateResult(result);
    },

    async fetchInContext(url: string, acceptHeader: string, timeoutMs: number) {
      const result = await callBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'fetchInContext', url, acceptHeader, timeoutMs },
        computeQueuedRpcTimeoutMs(timeoutMs)
      );
      return parseFetchInContextResult(result);
    },

    async close() {
      // No-op: keep the shared bridge daemon alive until the idle cool-off period expires.
    },
  };
}

export async function inspectBridgeStatus(env: NodeJS.ProcessEnv): Promise<FsBridgeStatus> {
  const inactive: FsBridgeStatus = {
    active: false,
    pid: null,
    cdp_target: null,
    idle_timeout_ms: null,
    expires_at: null,
  };
  const metadata = readBridgeMetadata(env);
  if (!metadata) {
    return inactive;
  }
  const ping = await pingBridge(metadata, PING_TIMEOUT_MS);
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

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function stopRunningBridge(
  env: NodeJS.ProcessEnv,
  options: { readonly platform?: NodeJS.Platform | undefined } = {}
): Promise<StopRunningBridgeResult> {
  const platform = options.platform ?? process.platform;
  const metadata = readBridgeMetadata(env);
  if (!metadata) {
    const cleanedOrphanSocket =
      platform !== 'win32' && removeFileIfExists(resolveBridgeSocketPath(env, platform));
    return {
      stopped: false,
      hadActiveBridge: false,
      cleanedStale: cleanedOrphanSocket,
      pid: null,
    };
  }

  let shutdownSent = false;
  try {
    await callBridgeRpc(
      metadata.socket_path,
      metadata.auth_token,
      { method: 'shutdown' },
      SHUTDOWN_TIMEOUT_MS
    );
    shutdownSent = true;
  } catch {
    shutdownSent = false;
  }

  if (shutdownSent) {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const remaining = readBridgeMetadata(env);
      if (!remaining || !verifyBridgeAuthToken(metadata.auth_token, remaining.auth_token)) {
        break;
      }
      await sleepMs(40);
    }
    cleanupBridgeFiles(env, { expectedAuthToken: metadata.auth_token, platform });
    return {
      stopped: true,
      hadActiveBridge: true,
      cleanedStale: false,
      pid: metadata.pid,
    };
  }

  const cleaned = cleanupBridgeFiles(env, { expectedAuthToken: metadata.auth_token, platform });
  return {
    stopped: false,
    hadActiveBridge: false,
    cleanedStale: cleaned,
    pid: metadata.pid,
  };
}

type BridgeProbeResult =
  | { readonly kind: 'none' }
  | { readonly kind: 'stale'; readonly metadata: BridgeMetadata }
  | { readonly kind: 'busy'; readonly metadata: BridgeMetadata }
  | { readonly kind: 'matching'; readonly metadata: BridgeMetadata; readonly ping: BridgePingResult }
  | { readonly kind: 'mismatched'; readonly metadata: BridgeMetadata; readonly ping: BridgePingResult };

async function probeBridge(
  env: NodeJS.ProcessEnv,
  familySearchEnv: FamilySearchEnv,
  cdpTarget: string,
  pingTimeoutMs: number = PING_TIMEOUT_MS
): Promise<BridgeProbeResult> {
  const metadata = readBridgeMetadata(env);
  if (!metadata) {
    return { kind: 'none' };
  }
  const ping = await pingBridge(metadata, pingTimeoutMs);
  if (!ping) {
    // Keep bridge.json and bridge.sock intact while the recorded daemon PID is still alive.
    if (isProcessAlive(metadata.pid)) {
      return { kind: 'busy', metadata };
    }
    return { kind: 'stale', metadata };
  }
  if (ping.env === familySearchEnv && ping.cdp_target === cdpTarget) {
    return { kind: 'matching', metadata, ping };
  }
  return { kind: 'mismatched', metadata, ping };
}

function isProcessAlive(pid: number): boolean {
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

function isStartupLockStale(lockPath: string, maxAgeMs: number): boolean {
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

function tryAcquireStartupLock(lockPath: string): boolean {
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

export function resolveBridgeCliEntry(argv1: string | undefined = process.argv[1]): string {
  const builtEntry = fileURLToPath(new URL('../../../../cli.js', import.meta.url));
  if (import.meta.url.endsWith('.js') && fs.existsSync(builtEntry)) {
    return builtEntry;
  }
  if (argv1 && argv1.trim().length > 0) {
    return argv1;
  }
  return builtEntry;
}

export function buildBridgeSpawnArgs(options: {
  readonly cliEntry: string;
  readonly familySearchEnv: FamilySearchEnv;
  readonly cdpTarget: string;
  readonly idleTimeoutMs: number;
}): string[] {
  return [
    options.cliEntry,
    'familysearch',
    '_bridge',
    '--env',
    options.familySearchEnv,
    '--cdp-url',
    options.cdpTarget,
    '--idle-ms',
    String(options.idleTimeoutMs),
  ];
}

export const defaultSpawnBridgeDaemon: BridgeDaemonSpawner = (options): BridgeSpawnResult => {
  const cliEntry = resolveBridgeCliEntry();
  const args = buildBridgeSpawnArgs({
    cliEntry,
    familySearchEnv: options.familySearchEnv,
    cdpTarget: options.cdpTarget,
    idleTimeoutMs: options.idleTimeoutMs,
  });
  const child = spawn(process.execPath, args, {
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
};

export async function ensureBridgeRunning(options: EnsureBridgeRunningOptions): Promise<HeadedBrowserHandle> {
  const { env } = options;
  const familySearchEnv: FamilySearchEnv = options.familySearchEnv ?? 'production';
  const cdpTarget = options.cdpTarget?.trim() || 'auto';
  const platform = options.platform ?? process.platform;
  const idleTimeoutMs = resolveBridgeIdleTimeoutMs(env, options.idleTimeoutMs);
  const readyTimeoutMs = resolveBridgeStartTimeoutMs(env, options.readyTimeoutMs);
  const pingTimeoutMs = options.pingTimeoutMs ?? PING_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? 100;
  const spawner = options.spawnDaemon ?? defaultSpawnBridgeDaemon;

  const initial = await probeBridge(env, familySearchEnv, cdpTarget, pingTimeoutMs);
  if (initial.kind === 'matching') {
    return createBridgeClientHandle(initial.metadata);
  }

  ensurePrivateDir(resolveConfigDir(env));
  const lockPath = resolveBridgeLockPath(env);
  const deadline = Date.now() + readyTimeoutMs;
  let latestProbe: BridgeProbeResult = initial;
  let busyAttempt = 0;

  while (Date.now() < deadline) {
    if (latestProbe.kind === 'busy') {
      const backoffMs = Math.min(pollIntervalMs * 2 ** Math.min(busyAttempt, 4), 1_000);
      busyAttempt += 1;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        break;
      }
      await sleepMs(Math.min(backoffMs, remainingMs));
      latestProbe = await probeBridge(env, familySearchEnv, cdpTarget, pingTimeoutMs);
      if (latestProbe.kind === 'matching') {
        return createBridgeClientHandle(latestProbe.metadata);
      }
      continue;
    }

    const acquired = tryAcquireStartupLock(lockPath);
    if (acquired) {
      let shouldRetryBusy = false;
      try {
        const recheck = await probeBridge(env, familySearchEnv, cdpTarget, pingTimeoutMs);
        switch (recheck.kind) {
          case 'matching':
            return createBridgeClientHandle(recheck.metadata);
          case 'busy':
            latestProbe = recheck;
            shouldRetryBusy = true;
            break;
          case 'mismatched':
            await stopRunningBridge(env, { platform });
            break;
          case 'stale':
            cleanupBridgeFiles(env, { expectedAuthToken: recheck.metadata.auth_token, platform });
            break;
          case 'none':
            if (platform !== 'win32') {
              removeFileIfExists(resolveBridgeSocketPath(env, platform));
            }
            break;
          default: {
            const _exhaustive: never = recheck;
            return _exhaustive;
          }
        }

        if (!shouldRetryBusy) {
          options.validateBeforeSpawn?.();

          const spawnResult = await spawner({
            env,
            familySearchEnv,
            cdpTarget,
            idleTimeoutMs,
          });

          let daemonExited = false;
          let daemonExitCode: number | null = null;
          if (spawnResult.exited) {
            void spawnResult.exited.then((code) => {
              daemonExited = true;
              daemonExitCode = code;
            });
          }

          while (Date.now() < deadline) {
            const ready = await probeBridge(env, familySearchEnv, cdpTarget, pingTimeoutMs);
            if (ready.kind === 'matching') {
              return createBridgeClientHandle(ready.metadata);
            }
            if (daemonExited) {
              const finalProbe = await probeBridge(env, familySearchEnv, cdpTarget, pingTimeoutMs);
              if (finalProbe.kind === 'matching') {
                return createBridgeClientHandle(finalProbe.metadata);
              }
              throw new FamilySearchError(
                'BROWSER_UNAVAILABLE',
                `FamilySearch CDP bridge daemon exited before becoming ready (exit code ${String(daemonExitCode ?? 'unknown')}). Verify Chrome remote debugging is enabled and Allow was selected.`,
                { exitCode: 1, requiresInteractiveHuman: false }
              );
            }
            await sleepMs(pollIntervalMs);
          }

          throw new FamilySearchError(
            'BROWSER_UNAVAILABLE',
            `Timed out after ${readyTimeoutMs}ms waiting for the FamilySearch CDP bridge daemon to connect to Chrome. Select Allow on Chrome's remote debugging prompt and retry.`,
            { exitCode: 1, requiresInteractiveHuman: true }
          );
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

    const peerReady = await probeBridge(env, familySearchEnv, cdpTarget, pingTimeoutMs);
    if (peerReady.kind === 'matching') {
      return createBridgeClientHandle(peerReady.metadata);
    }
    latestProbe = peerReady;
    await sleepMs(pollIntervalMs);
  }

  const finalCheck = await probeBridge(env, familySearchEnv, cdpTarget, pingTimeoutMs);
  if (finalCheck.kind === 'matching') {
    return createBridgeClientHandle(finalCheck.metadata);
  }
  if (finalCheck.kind === 'busy') {
    throw new FamilySearchError(
      'BROWSER_UNAVAILABLE',
      `Timed out after ${readyTimeoutMs}ms waiting for active FamilySearch CDP bridge daemon (pid ${finalCheck.metadata.pid}) to respond.`,
      { exitCode: 1, requiresInteractiveHuman: false }
    );
  }

  throw new FamilySearchError(
    'BROWSER_UNAVAILABLE',
    `Timed out after ${readyTimeoutMs}ms waiting for another FamilySearch CDP bridge startup to finish.`,
    { exitCode: 1, requiresInteractiveHuman: false }
  );
}

export async function startFamilySearchBridgeServer(
  options: StartBridgeServerOptions
): Promise<BridgeServerHandle> {
  const { env, familySearchEnv, cdpTarget, resolvedCdpUrl, browserFactory } = options;
  const platform = options.platform ?? process.platform;
  const nowMs = options.nowMs ?? Date.now;
  const idleTimeoutMs = resolveBridgeIdleTimeoutMs(env, options.idleTimeoutMs);
  const connectTimeoutMs = resolveBridgeStartTimeoutMs(env, options.connectTimeoutMs);
  const endpoints = FAMILYSEARCH_ENDPOINTS[familySearchEnv];
  const profileDir = resolveBrowserProfileDir(env);

  ensurePrivateDir(resolveConfigDir(env));
  const socketPath = resolveBridgeSocketPath(env, platform);

  const browserHandle = await browserFactory({
    env,
    profileDir,
    cdpUrl: resolvedCdpUrl,
    webOrigin: endpoints.webOrigin,
    timeoutMs: connectTimeoutMs,
  });

  const authToken = crypto.randomBytes(32).toString('hex');
  const startedAtMs = nowMs();
  let lastActivityMs = startedAtMs;

  const buildMetadata = (): BridgeMetadata => ({
    schema: 1,
    pid: process.pid,
    socket_path: socketPath,
    auth_token: authToken,
    env: familySearchEnv,
    cdp_target: cdpTarget,
    started_at: new Date(startedAtMs).toISOString(),
    idle_timeout_ms: idleTimeoutMs,
    last_activity_at: new Date(lastActivityMs).toISOString(),
    expires_at: new Date(lastActivityMs + idleTimeoutMs).toISOString(),
  });

  const buildPing = (): BridgePingResult => ({
    pid: process.pid,
    env: familySearchEnv,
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
        writeBridgeMetadata(env, buildMetadata());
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
  ): Promise<{ readonly response: BridgeRpcResponse; readonly shouldShutdown: boolean }> => {
    const parsed = parseBridgeRpcRequest(rawLine);
    if (!parsed) {
      return {
        response: {
          ok: false,
          error: {
            kind: 'familysearch',
            errorCode: 'INVALID_ARGUMENT',
            message: 'Malformed bridge RPC request.',
            exitCode: 2,
            requiresInteractiveHuman: false,
          },
        },
        shouldShutdown: false,
      };
    }

    if (!verifyBridgeAuthToken(authToken, parsed.auth_token)) {
      return {
        response: {
          ok: false,
          error: {
            kind: 'familysearch',
            errorCode: 'INVALID_ARGUMENT',
            message: 'Unauthorized bridge RPC request.',
            exitCode: 1,
            requiresInteractiveHuman: false,
          },
        },
        shouldShutdown: false,
      };
    }

    if (parsed.method === 'ping') {
      if (state !== 'running') {
        return {
          response: {
            ok: false,
            error: {
              kind: 'familysearch',
              errorCode: 'TRANSPORT_ERROR',
              message: 'FamilySearch CDP bridge daemon is shutting down.',
              exitCode: 1,
              requiresInteractiveHuman: false,
            },
          },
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
            response: {
              ok: false,
              error: {
                kind: 'familysearch',
                errorCode: 'TRANSPORT_ERROR',
                message: 'FamilySearch CDP bridge daemon is shutting down.',
                exitCode: 1,
                requiresInteractiveHuman: false,
              },
            },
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
            const pageState = await browserHandle.goto(parsed.url, parsed.timeoutMs);
            return { response: { ok: true, result: pageState }, shouldShutdown: false };
          }
          case 'fetchInContext': {
            const fetchRes = await browserHandle.fetchInContext(
              parsed.url,
              parsed.acceptHeader,
              parsed.timeoutMs
            );
            return { response: { ok: true, result: fetchRes }, shouldShutdown: false };
          }
          case 'shutdown':
            shouldShutdown = true;
            return { response: { ok: true, result: { stopping: true } }, shouldShutdown: true };
          default: {
            const _exhaustive: never = parsed;
            return _exhaustive;
          }
        }
      } catch (err: unknown) {
        return {
          response: { ok: false, error: serializeBridgeError(err) },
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
            error: {
              kind: 'familysearch',
              errorCode: 'INVALID_ARGUMENT',
              message: 'Bridge RPC request exceeded maximum frame size.',
              exitCode: 2,
              requiresInteractiveHuman: false,
            },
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

      cleanupBridgeFiles(env, { expectedAuthToken: authToken, platform });
      state = 'stopped';
      resolveClosed?.();
    })();
    return stopPromise;
  };

  if (platform !== 'win32') {
    removeFileIfExists(socketPath);
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', (err) => reject(err));
      server.listen(socketPath, () => resolve());
    });
    if (platform !== 'win32') {
      try {
        fs.chmodSync(socketPath, 0o600);
      } catch {
        // Ignore chmod failure on non-POSIX filesystems.
      }
    }
  } catch (err) {
    try {
      await browserHandle.close();
    } catch {
      // Best-effort browser cleanup on bind failure.
    }
    throw err;
  }

  const initialMetadata = buildMetadata();
  writeBridgeMetadata(env, initialMetadata);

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
