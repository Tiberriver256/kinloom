import { CliValidationError } from '../../../../errors.js';
import {
  type BaseBridgeMetadata,
  type BaseBridgePingResult,
  type BaseBridgeRpcPayload,
  type CdpBridgeProtocolErrorKind,
  type CdpBridgeRpcErrorAdapter,
  type CdpBridgeServerHandle,
  callCdpBridgeRpc,
  cleanupBridgeFilesForDir,
  DEFAULT_BRIDGE_PING_TIMEOUT_MS,
  DEFAULT_BRIDGE_SHUTDOWN_TIMEOUT_MS,
  ensureCdpBridgeRunning,
  inspectCdpBridgeStatus,
  parseBridgeFetchResponse,
  parseBridgePageState,
  probeCdpBridge,
  readBridgeMetadataFile,
  resolveBridgeLockPathForDir,
  resolveBridgeMetadataPathForDir,
  resolveBridgeSocketPathForDir,
  resolveCdpBridgeCliEntry,
  spawnDetachedBridgeDaemon,
  startCdpBridgeServer,
  stopCdpBridge,
  verifyCdpBridgeAuthToken,
  writeBridgeMetadataFile,
} from '../../runtime/cdpBridge.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import { resolveBrowserProfileDir, resolveConfigDir } from './session.js';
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

const FAMILYSEARCH_PIPE_PREFIX = 'kinloom-fs-';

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

export interface BridgeMetadata extends BaseBridgeMetadata {
  readonly env: FamilySearchEnv;
}

export interface BridgePingResult extends BaseBridgePingResult {
  readonly env: FamilySearchEnv;
}

export type BridgeRpcPayload = BaseBridgeRpcPayload;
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

export type BridgeServerHandle = CdpBridgeServerHandle<BridgeMetadata>;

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
  return resolveBridgeSocketPathForDir(resolveConfigDir(env), FAMILYSEARCH_PIPE_PREFIX, platform);
}

export function resolveBridgeMetadataPath(env: NodeJS.ProcessEnv): string {
  return resolveBridgeMetadataPathForDir(resolveConfigDir(env));
}

export function resolveBridgeLockPath(env: NodeJS.ProcessEnv): string {
  return resolveBridgeLockPathForDir(resolveConfigDir(env));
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
  return verifyCdpBridgeAuthToken(expected, received);
}

function parseFamilySearchEnvValue(raw: unknown): FamilySearchEnv | null {
  if (typeof raw !== 'string' || !VALID_ENVS.has(raw)) {
    return null;
  }
  return raw as FamilySearchEnv;
}

export function readBridgeMetadata(env: NodeJS.ProcessEnv): BridgeMetadata | null {
  return readBridgeMetadataFile(resolveBridgeMetadataPath(env), (parsed) => {
    const fsEnv = parseFamilySearchEnvValue(parsed['env']);
    return fsEnv ? { env: fsEnv } : null;
  });
}

export function writeBridgeMetadata(env: NodeJS.ProcessEnv, metadata: BridgeMetadata): string {
  return writeBridgeMetadataFile(resolveBridgeMetadataPath(env), metadata);
}

export function cleanupBridgeFiles(
  env: NodeJS.ProcessEnv,
  options: {
    readonly expectedAuthToken?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {}
): boolean {
  return cleanupBridgeFilesForDir({
    configDir: resolveConfigDir(env),
    pipePrefix: FAMILYSEARCH_PIPE_PREFIX,
    expectedAuthToken: options.expectedAuthToken,
    platform: options.platform,
    readMetadata: () => readBridgeMetadata(env),
  });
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

function createFamilySearchProtocolError(kind: CdpBridgeProtocolErrorKind): BridgeSerializedError {
  switch (kind) {
    case 'malformed':
      return {
        kind: 'familysearch',
        errorCode: 'INVALID_ARGUMENT',
        message: 'Malformed bridge RPC request.',
        exitCode: 2,
        requiresInteractiveHuman: false,
      };
    case 'unauthorized':
      return {
        kind: 'familysearch',
        errorCode: 'INVALID_ARGUMENT',
        message: 'Unauthorized bridge RPC request.',
        exitCode: 1,
        requiresInteractiveHuman: false,
      };
    case 'shutting_down':
      return {
        kind: 'familysearch',
        errorCode: 'TRANSPORT_ERROR',
        message: 'FamilySearch CDP bridge daemon is shutting down.',
        exitCode: 1,
        requiresInteractiveHuman: false,
      };
    case 'frame_too_large':
      return {
        kind: 'familysearch',
        errorCode: 'INVALID_ARGUMENT',
        message: 'Bridge RPC request exceeded maximum frame size.',
        exitCode: 2,
        requiresInteractiveHuman: false,
      };
  }
}

const FAMILYSEARCH_RPC_ERROR_ADAPTER: CdpBridgeRpcErrorAdapter = {
  createTimeoutError: (timeoutMs) =>
    new FamilySearchError('TRANSPORT_ERROR', `Timed out after ${timeoutMs}ms waiting for CDP bridge RPC.`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
    }),
  createSocketError: (err) =>
    err instanceof FamilySearchError
      ? err
      : new FamilySearchError('TRANSPORT_ERROR', `Bridge RPC socket error: ${err.message}`, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        }),
  createClosedBeforeResponseError: () =>
    new FamilySearchError('TRANSPORT_ERROR', 'Bridge socket closed before returning a response.', {
      exitCode: 1,
      requiresInteractiveHuman: false,
    }),
  createFrameTooLargeError: () =>
    new FamilySearchError('TRANSPORT_ERROR', 'Bridge RPC response exceeded maximum frame size.', {
      exitCode: 1,
      requiresInteractiveHuman: false,
    }),
  createMalformedJsonError: (err) => {
    const detail = err instanceof Error ? err.message : String(err);
    return new FamilySearchError('TRANSPORT_ERROR', `Malformed bridge RPC response: ${detail}`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  },
  createMalformedEnvelopeError: () =>
    new FamilySearchError('TRANSPORT_ERROR', 'Malformed bridge RPC response envelope.', {
      exitCode: 1,
      requiresInteractiveHuman: false,
    }),
  deserializeRpcError: (errObj) => {
    if (!isPlainRecord(errObj) || typeof errObj['message'] !== 'string') {
      return new FamilySearchError('TRANSPORT_ERROR', 'Bridge RPC returned an unspecified error.', {
        exitCode: 1,
        requiresInteractiveHuman: false,
      });
    }
    const rawCode = typeof errObj['errorCode'] === 'string' ? errObj['errorCode'] : undefined;
    const errorCode =
      rawCode && VALID_ERROR_CODES.has(rawCode) ? (rawCode as FamilySearchErrorCode) : undefined;
    if (errObj['kind'] === 'familysearch' && errorCode) {
      return new FamilySearchError(errorCode, errObj['message'], {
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
      });
    }
    return new FamilySearchError('TRANSPORT_ERROR', errObj['message'], {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  },
};

export function callBridgeRpc(
  socketPath: string,
  authToken: string,
  payload: BridgeRpcPayload,
  timeoutMs: number
): Promise<unknown> {
  return callCdpBridgeRpc(socketPath, authToken, payload, timeoutMs, FAMILYSEARCH_RPC_ERROR_ADAPTER);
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
  timeoutMs: number = DEFAULT_BRIDGE_PING_TIMEOUT_MS
): Promise<BridgePingResult | null> {
  try {
    const raw = await callBridgeRpc(metadata.socket_path, metadata.auth_token, { method: 'ping' }, timeoutMs);
    return parsePingResult(raw);
  } catch {
    return null;
  }
}

function createMalformedPageStateError(): FamilySearchError {
  return new FamilySearchError('TRANSPORT_ERROR', 'Malformed page state returned by CDP bridge.', {
    exitCode: 1,
    requiresInteractiveHuman: false,
  });
}

function createMalformedFetchError(): FamilySearchError {
  return new FamilySearchError('TRANSPORT_ERROR', 'Malformed fetch response returned by CDP bridge.', {
    exitCode: 1,
    requiresInteractiveHuman: false,
  });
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
      return parseBridgePageState(result, createMalformedPageStateError);
    },

    async goto(url: string, timeoutMs: number) {
      const result = await callBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'goto', url, timeoutMs },
        computeQueuedRpcTimeoutMs(timeoutMs)
      );
      return parseBridgePageState(result, createMalformedPageStateError);
    },

    async fetchInContext(url: string, acceptHeader: string, timeoutMs: number) {
      const result = await callBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'fetchInContext', url, acceptHeader, timeoutMs },
        computeQueuedRpcTimeoutMs(timeoutMs)
      );
      const parsed = parseBridgeFetchResponse(result, createMalformedFetchError);
      return {
        status: parsed.status,
        url: parsed.url,
        contentType: parsed.contentType,
        bodyBase64: parsed.bodyBase64,
        ...(parsed.retryAfter !== undefined ? { retryAfter: parsed.retryAfter } : {}),
        ...(parsed.location !== undefined ? { location: parsed.location } : {}),
        ...(parsed.xEntityForwardedId !== undefined ? { xEntityForwardedId: parsed.xEntityForwardedId } : {}),
      } satisfies HeadedBrowserFetchResponse;
    },

    async close() {
      // No-op: keep the shared bridge daemon alive until the idle cool-off period expires.
    },
  };
}

export async function inspectBridgeStatus(env: NodeJS.ProcessEnv): Promise<FsBridgeStatus> {
  return inspectCdpBridgeStatus({
    readMetadata: () => readBridgeMetadata(env),
    ping: (metadata) => pingBridge(metadata, DEFAULT_BRIDGE_PING_TIMEOUT_MS),
  });
}

export async function stopRunningBridge(
  env: NodeJS.ProcessEnv,
  options: { readonly platform?: NodeJS.Platform | undefined } = {}
): Promise<StopRunningBridgeResult> {
  return stopCdpBridge({
    configDir: resolveConfigDir(env),
    pipePrefix: FAMILYSEARCH_PIPE_PREFIX,
    platform: options.platform,
    readMetadata: () => readBridgeMetadata(env),
    sendShutdown: async (metadata) => {
      await callBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'shutdown' },
        DEFAULT_BRIDGE_SHUTDOWN_TIMEOUT_MS
      );
    },
    waitForShutdownMs: 3_000,
  });
}

export function resolveBridgeCliEntry(argv1: string | undefined = process.argv[1]): string {
  return resolveCdpBridgeCliEntry(argv1);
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
  return spawnDetachedBridgeDaemon({ args, env: options.env });
};

export async function ensureBridgeRunning(options: EnsureBridgeRunningOptions): Promise<HeadedBrowserHandle> {
  const { env } = options;
  const familySearchEnv: FamilySearchEnv = options.familySearchEnv ?? 'production';
  const cdpTarget = options.cdpTarget?.trim() || 'auto';
  const platform = options.platform ?? process.platform;
  const idleTimeoutMs = resolveBridgeIdleTimeoutMs(env, options.idleTimeoutMs);
  const readyTimeoutMs = resolveBridgeStartTimeoutMs(env, options.readyTimeoutMs);
  const pingTimeoutMs = options.pingTimeoutMs ?? DEFAULT_BRIDGE_PING_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? 100;
  const spawner = options.spawnDaemon ?? defaultSpawnBridgeDaemon;

  return ensureCdpBridgeRunning({
    configDir: resolveConfigDir(env),
    pipePrefix: FAMILYSEARCH_PIPE_PREFIX,
    platform,
    readyTimeoutMs,
    pollIntervalMs,
    probe: () =>
      probeCdpBridge({
        readMetadata: () => readBridgeMetadata(env),
        ping: (metadata) => pingBridge(metadata, pingTimeoutMs),
        isMatch: (ping) => ping.env === familySearchEnv && ping.cdp_target === cdpTarget,
      }),
    stopMismatched: () => stopRunningBridge(env, { platform }),
    cleanupStale: (expectedAuthToken) => cleanupBridgeFiles(env, { expectedAuthToken, platform }),
    createClientHandle: createBridgeClientHandle,
    validateBeforeSpawn: options.validateBeforeSpawn,
    spawnDaemon: () => spawner({ env, familySearchEnv, cdpTarget, idleTimeoutMs }),
    createEarlyExitError: (exitCode) =>
      new FamilySearchError(
        'BROWSER_UNAVAILABLE',
        `FamilySearch CDP bridge daemon exited before becoming ready (exit code ${String(exitCode ?? 'unknown')}). Verify Chrome remote debugging is enabled and Allow was selected.`,
        { exitCode: 1, requiresInteractiveHuman: false }
      ),
    createReadyTimeoutError: (timeoutMs) =>
      new FamilySearchError(
        'BROWSER_UNAVAILABLE',
        `Timed out after ${timeoutMs}ms waiting for the FamilySearch CDP bridge daemon to connect to Chrome. Select Allow on Chrome's remote debugging prompt and retry.`,
        { exitCode: 1, requiresInteractiveHuman: true }
      ),
    createBusyTimeoutError: (timeoutMs, pid) =>
      new FamilySearchError(
        'BROWSER_UNAVAILABLE',
        `Timed out after ${timeoutMs}ms waiting for active FamilySearch CDP bridge daemon (pid ${pid}) to respond.`,
        { exitCode: 1, requiresInteractiveHuman: false }
      ),
    createPeerTimeoutError: (timeoutMs) =>
      new FamilySearchError(
        'BROWSER_UNAVAILABLE',
        `Timed out after ${timeoutMs}ms waiting for another FamilySearch CDP bridge startup to finish.`,
        { exitCode: 1, requiresInteractiveHuman: false }
      ),
  });
}

export async function startFamilySearchBridgeServer(
  options: StartBridgeServerOptions
): Promise<BridgeServerHandle> {
  const { env, familySearchEnv, cdpTarget, resolvedCdpUrl, browserFactory } = options;
  const idleTimeoutMs = resolveBridgeIdleTimeoutMs(env, options.idleTimeoutMs);
  const connectTimeoutMs = resolveBridgeStartTimeoutMs(env, options.connectTimeoutMs);
  const endpoints = FAMILYSEARCH_ENDPOINTS[familySearchEnv];
  const profileDir = resolveBrowserProfileDir(env);

  const browserHandle = await browserFactory({
    env,
    profileDir,
    cdpUrl: resolvedCdpUrl,
    webOrigin: endpoints.webOrigin,
    timeoutMs: connectTimeoutMs,
  });

  return startCdpBridgeServer({
    configDir: resolveConfigDir(env),
    pipePrefix: FAMILYSEARCH_PIPE_PREFIX,
    cdpTarget,
    browserHandle,
    idleTimeoutMs,
    registerSignalHandlers: options.registerSignalHandlers,
    nowMs: options.nowMs,
    platform: options.platform,
    buildMetadata: (base) => ({ ...base, env: familySearchEnv }),
    buildPingResult: (base): BridgePingResult => ({ ...base, env: familySearchEnv }),
    readMetadataForCleanup: () => readBridgeMetadata(env),
    serializeError: serializeBridgeError,
    createProtocolError: createFamilySearchProtocolError,
  });
}
