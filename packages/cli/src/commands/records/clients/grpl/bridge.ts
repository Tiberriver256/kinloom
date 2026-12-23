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
} from '../../runtime/cdpBridge.js';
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

const GRPL_PIPE_PREFIX = 'kinloom-grpl-';
const MIN_RPC_TIMEOUT_MS = 60_000;

export type GrplBridgeMetadata = BaseBridgeMetadata;

type GrplCustomRpcPayload = { readonly method: 'hasCookie'; readonly name: string };
export type GrplBridgeRpcPayload = BaseBridgeRpcPayload | GrplCustomRpcPayload;

interface GrplBridgeSerializedError {
  readonly message: string;
  readonly errorCode?: GrplErrorCode | undefined;
  readonly exitCode?: number | undefined;
  readonly status?: number | undefined;
}

export type GrplBridgeServerHandle = CdpBridgeServerHandle<GrplBridgeMetadata>;

export function resolveGrplBridgeSocketPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string {
  return resolveBridgeSocketPathForDir(resolveGrplConfigDir(env), GRPL_PIPE_PREFIX, platform);
}

export function resolveGrplBridgeMetadataPath(env: NodeJS.ProcessEnv): string {
  return resolveBridgeMetadataPathForDir(resolveGrplConfigDir(env));
}

export function resolveGrplBridgeLockPath(env: NodeJS.ProcessEnv): string {
  return resolveBridgeLockPathForDir(resolveGrplConfigDir(env));
}

export function isGrplBridgeDisabled(env: NodeJS.ProcessEnv): boolean {
  return env[GRPL_BRIDGE_ENV_NO_BRIDGE_VAR]?.trim() === '1';
}

export function verifyGrplBridgeAuthToken(expected: string, received: string): boolean {
  return verifyCdpBridgeAuthToken(expected, received);
}

export function readGrplBridgeMetadata(env: NodeJS.ProcessEnv): GrplBridgeMetadata | null {
  return readBridgeMetadataFile(resolveGrplBridgeMetadataPath(env));
}

export function cleanupGrplBridgeFiles(
  env: NodeJS.ProcessEnv,
  options: {
    readonly expectedAuthToken?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {}
): boolean {
  return cleanupBridgeFilesForDir({
    configDir: resolveGrplConfigDir(env),
    pipePrefix: GRPL_PIPE_PREFIX,
    expectedAuthToken: options.expectedAuthToken,
    platform: options.platform,
    readMetadata: () => readGrplBridgeMetadata(env),
  });
}

function serializeGrplBridgeError(err: unknown): GrplBridgeSerializedError {
  if (err instanceof GrplError) {
    return {
      errorCode: err.errorCode,
      message: err.message,
      exitCode: err.exitCode,
      status: err.status,
    };
  }
  return { message: err instanceof Error ? err.message : String(err) };
}

function createGrplProtocolError(kind: CdpBridgeProtocolErrorKind): GrplBridgeSerializedError {
  switch (kind) {
    case 'malformed':
      return {
        errorCode: 'INVALID_ARGUMENT',
        message: 'Malformed GRPL bridge RPC request.',
        exitCode: 2,
      };
    case 'unauthorized':
      return {
        errorCode: 'INVALID_ARGUMENT',
        message: 'Unauthorized GRPL bridge RPC request.',
        exitCode: 1,
      };
    case 'shutting_down':
      return {
        errorCode: 'TRANSPORT_ERROR',
        message: 'GRPL CDP bridge daemon is shutting down.',
        exitCode: 1,
      };
    case 'frame_too_large':
      return {
        errorCode: 'INVALID_ARGUMENT',
        message: 'GRPL bridge RPC request exceeded maximum frame size.',
        exitCode: 2,
      };
  }
}

const GRPL_RPC_ERROR_ADAPTER: CdpBridgeRpcErrorAdapter = {
  createTimeoutError: (timeoutMs) =>
    new GrplError('TRANSPORT_ERROR', `Timed out after ${timeoutMs}ms waiting for GRPL CDP bridge.`),
  createSocketError: (err) => new GrplError('TRANSPORT_ERROR', `GRPL bridge socket error: ${err.message}`),
  createClosedBeforeResponseError: () =>
    new GrplError('TRANSPORT_ERROR', 'GRPL bridge socket closed before returning a response.'),
  createFrameTooLargeError: () =>
    new GrplError('TRANSPORT_ERROR', 'GRPL bridge response exceeded maximum frame size.'),
  createMalformedJsonError: (err) =>
    new GrplError('TRANSPORT_ERROR', `Malformed GRPL bridge response: ${String(err)}`),
  createMalformedEnvelopeError: () =>
    new GrplError('TRANSPORT_ERROR', 'Malformed GRPL bridge response envelope.'),
  deserializeRpcError: (errorField) => {
    const errRec = isPlainRecord(errorField) ? errorField : {};
    const message = typeof errRec['message'] === 'string' ? errRec['message'] : 'GRPL bridge RPC failed.';
    const code = (
      typeof errRec['errorCode'] === 'string' ? errRec['errorCode'] : 'TRANSPORT_ERROR'
    ) as GrplErrorCode;
    return new GrplError(code, message, {
      exitCode: typeof errRec['exitCode'] === 'number' ? errRec['exitCode'] : undefined,
      status: typeof errRec['status'] === 'number' ? errRec['status'] : undefined,
    });
  },
};

export function callGrplBridgeRpc(
  socketPath: string,
  authToken: string,
  payload: GrplBridgeRpcPayload,
  timeoutMs: number
): Promise<unknown> {
  return callCdpBridgeRpc(socketPath, authToken, payload, timeoutMs, GRPL_RPC_ERROR_ADAPTER);
}

interface GrplPingResult {
  readonly pid: number;
  readonly cdp_target: string;
  readonly idle_timeout_ms: number;
  readonly expires_at: string;
}

async function pingGrplBridge(
  metadata: GrplBridgeMetadata,
  timeoutMs: number = DEFAULT_BRIDGE_PING_TIMEOUT_MS
): Promise<GrplPingResult | null> {
  try {
    const raw = await callGrplBridgeRpc(
      metadata.socket_path,
      metadata.auth_token,
      { method: 'ping' },
      timeoutMs
    );
    if (!isPlainRecord(raw)) {
      return null;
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
      return null;
    }
    return {
      pid,
      cdp_target: cdpTarget,
      idle_timeout_ms: idleTimeoutMs,
      expires_at: expiresAt,
    };
  } catch {
    return null;
  }
}

export async function inspectGrplBridgeStatus(env: NodeJS.ProcessEnv): Promise<GrplBridgeStatus> {
  return inspectCdpBridgeStatus({
    readMetadata: () => readGrplBridgeMetadata(env),
    ping: (metadata) => pingGrplBridge(metadata, DEFAULT_BRIDGE_PING_TIMEOUT_MS),
  });
}

export async function stopGrplBridge(
  env: NodeJS.ProcessEnv,
  options: { readonly platform?: NodeJS.Platform | undefined } = {}
): Promise<{ readonly stopped: boolean; readonly cleanedStale: boolean; readonly pid: number | null }> {
  const result = await stopCdpBridge({
    configDir: resolveGrplConfigDir(env),
    pipePrefix: GRPL_PIPE_PREFIX,
    platform: options.platform,
    readMetadata: () => readGrplBridgeMetadata(env),
    sendShutdown: async (metadata) => {
      await callGrplBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'shutdown' },
        DEFAULT_BRIDGE_SHUTDOWN_TIMEOUT_MS
      );
    },
    waitForShutdownMs: 3_000,
  });
  return {
    stopped: result.stopped,
    cleanedStale: result.cleanedStale,
    pid: result.pid,
  };
}

function createMalformedGrplPageStateError(): GrplError {
  return new GrplError('TRANSPORT_ERROR', 'Malformed page state returned by GRPL CDP bridge.');
}

function createMalformedGrplFetchError(): GrplError {
  return new GrplError('TRANSPORT_ERROR', 'Malformed fetch response returned by GRPL CDP bridge.');
}

export function createGrplBridgeClientHandle(metadata: GrplBridgeMetadata): GrplBrowserHandle {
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
      return parseBridgePageState(raw, createMalformedGrplPageStateError);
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
      return parseBridgePageState(raw, createMalformedGrplPageStateError);
    },

    async fetchInContext(url: string, acceptHeader: string, timeoutMs: number) {
      const raw = await callGrplBridgeRpc(
        metadata.socket_path,
        metadata.auth_token,
        { method: 'fetchInContext', url, acceptHeader, timeoutMs },
        Math.max(MIN_RPC_TIMEOUT_MS, timeoutMs + 30_000)
      );
      const parsed = parseBridgeFetchResponse(raw, createMalformedGrplFetchError);
      return {
        status: parsed.status,
        url: parsed.url,
        contentType: parsed.contentType,
        bodyBase64: parsed.bodyBase64,
        cfMitigated: parsed.cfMitigated,
        retryAfter: parsed.retryAfter,
        location: parsed.location,
      } satisfies GrplBrowserFetchResponse;
    },

    async close() {
      // Keep shared bridge daemon alive until idle timeout or explicit `grpl auth --stop`.
    },
  };
}

export function resolveGrplBridgeCliEntry(argv1: string | undefined = process.argv[1]): string {
  return resolveCdpBridgeCliEntry(argv1);
}

export const defaultSpawnGrplBridgeDaemon: GrplBridgeDaemonSpawner = (options): GrplBridgeSpawnResult => {
  const cliEntry = resolveGrplBridgeCliEntry();
  return spawnDetachedBridgeDaemon({
    args: [
      cliEntry,
      'grpl',
      '_bridge',
      '--cdp-url',
      options.cdpTarget,
      '--idle-ms',
      String(options.idleTimeoutMs),
    ],
    env: options.env,
  });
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
  const platform = options.platform ?? process.platform;
  const idleTimeoutMs = options.idleTimeoutMs ?? GRPL_DEFAULT_BRIDGE_IDLE_TIMEOUT_MS;
  const readyTimeoutMs = options.readyTimeoutMs ?? GRPL_DEFAULT_BRIDGE_READY_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? 50;
  const spawner = options.spawnDaemon ?? defaultSpawnGrplBridgeDaemon;

  return ensureCdpBridgeRunning({
    configDir: resolveGrplConfigDir(env),
    pipePrefix: GRPL_PIPE_PREFIX,
    platform,
    readyTimeoutMs,
    pollIntervalMs,
    sleepFn: options.sleepFn,
    probe: () =>
      probeCdpBridge({
        readMetadata: () => readGrplBridgeMetadata(env),
        ping: (metadata) => pingGrplBridge(metadata, DEFAULT_BRIDGE_PING_TIMEOUT_MS),
        isMatch: (ping) => ping.cdp_target === cdpTarget,
      }),
    stopMismatched: () => stopGrplBridge(env, { platform }),
    cleanupStale: (expectedAuthToken) => cleanupGrplBridgeFiles(env, { expectedAuthToken, platform }),
    createClientHandle: createGrplBridgeClientHandle,
    validateBeforeSpawn: options.validateBeforeSpawn,
    spawnDaemon: () => spawner({ env, cdpTarget, idleTimeoutMs }),
    createEarlyExitError: (exitCode) =>
      new GrplError(
        'BROWSER_UNAVAILABLE',
        `GRPL CDP bridge daemon exited before becoming ready (exit code ${String(exitCode ?? 'unknown')}). Verify Chrome remote debugging is enabled.`
      ),
    createReadyTimeoutError: (timeoutMs) =>
      new GrplError(
        'BROWSER_UNAVAILABLE',
        `Timed out after ${timeoutMs}ms waiting for GRPL CDP bridge daemon to connect to Chrome.`,
        { requiresInteractiveHuman: true }
      ),
    createBusyTimeoutError: (timeoutMs, pid) =>
      new GrplError(
        'BROWSER_UNAVAILABLE',
        `Timed out after ${timeoutMs}ms waiting for active GRPL CDP bridge daemon (pid ${pid}) to respond.`
      ),
    createPeerTimeoutError: (timeoutMs) =>
      new GrplError(
        'BROWSER_UNAVAILABLE',
        `Timed out after ${timeoutMs}ms waiting for another GRPL CDP bridge startup to finish.`
      ),
  });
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
  const idleTimeoutMs = options.idleTimeoutMs ?? GRPL_DEFAULT_BRIDGE_IDLE_TIMEOUT_MS;
  const connectTimeoutMs = options.connectTimeoutMs ?? 60_000;

  const browserHandle = await browserFactory({
    env,
    profileDir: resolveGrplProfileDir(env),
    cdpUrl: resolvedCdpUrl,
    timeoutMs: connectTimeoutMs,
  });

  return startCdpBridgeServer<GrplBridgeMetadata, GrplBrowserHandle, GrplCustomRpcPayload>({
    configDir: resolveGrplConfigDir(env),
    pipePrefix: GRPL_PIPE_PREFIX,
    cdpTarget,
    browserHandle,
    idleTimeoutMs,
    registerSignalHandlers: options.registerSignalHandlers,
    nowMs: options.nowMs,
    platform: options.platform,
    buildMetadata: (base) => base,
    buildPingResult: (base: BaseBridgePingResult): GrplPingResult => ({
      pid: base.pid,
      cdp_target: base.cdp_target,
      idle_timeout_ms: base.idle_timeout_ms,
      expires_at: base.expires_at,
    }),
    readMetadataForCleanup: () => readGrplBridgeMetadata(env),
    parseCustomRequest: (method, parsed, authToken) => {
      if (method !== 'hasCookie') {
        return null;
      }
      const name = parsed['name'];
      if (typeof name !== 'string' || !name.trim()) {
        return null;
      }
      return { method: 'hasCookie', name, auth_token: authToken };
    },
    handleCustomMethod: async (req, handle) => handle.hasCookie(req.name),
    serializeError: serializeGrplBridgeError,
    createProtocolError: createGrplProtocolError,
  });
}
