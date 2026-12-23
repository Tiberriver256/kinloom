import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type BaseBridgeMetadata,
  type CdpBridgeBrowserLike,
  type CdpBridgeRpcErrorAdapter,
  callCdpBridgeRpc,
  cleanupBridgeFilesForDir,
  ensureCdpBridgeRunning,
  isProcessAlive,
  isStartupLockStale,
  MAX_RPC_LINE_BYTES,
  probeCdpBridge,
  readBridgeMetadataFile,
  resolveBridgeLockPathForDir,
  resolveBridgeMetadataPathForDir,
  resolveBridgeSocketPathForDir,
  startCdpBridgeServer,
  stopCdpBridge,
  tryAcquireStartupLock,
  verifyCdpBridgeAuthToken,
  writeBridgeMetadataFile,
} from './cdpBridge.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const TEST_RPC_ERROR_ADAPTER: CdpBridgeRpcErrorAdapter = {
  createTimeoutError: (ms) => new Error(`timeout:${ms}`),
  createSocketError: (err) => new Error(`socket:${err.message}`),
  createClosedBeforeResponseError: () => new Error('closed'),
  createFrameTooLargeError: () => new Error('too-large'),
  createMalformedJsonError: (err) => new Error(`bad-json:${String(err)}`),
  createMalformedEnvelopeError: () => new Error('bad-envelope'),
  deserializeRpcError: (errObj) =>
    new Error(
      typeof errObj === 'object' && errObj !== null && 'message' in errObj
        ? String((errObj as { readonly message?: unknown }).message)
        : 'rpc-error'
    ),
};

describe('records runtime cdpBridge', () => {
  it('resolves socket/pipe paths, verifies auth tokens, and validates schema-1 metadata with 0o600 permissions', () => {
    const dir = makeTempDir('kinloom-rt-bridge-');
    expect(resolveBridgeSocketPathForDir(dir, 'kinloom-test-', 'linux')).toBe(path.join(dir, 'bridge.sock'));
    expect(resolveBridgeSocketPathForDir(dir, 'kinloom-test-', 'win32')).toMatch(
      /^\\\\\.\\pipe\\kinloom-test-[a-f0-9]{16}$/
    );

    expect(verifyCdpBridgeAuthToken('secret-token', 'secret-token')).toBe(true);
    expect(verifyCdpBridgeAuthToken('secret-token', 'secret-tokeN')).toBe(false);
    expect(verifyCdpBridgeAuthToken('short', 'longer')).toBe(false);

    const metaPath = resolveBridgeMetadataPathForDir(dir);
    const meta: BaseBridgeMetadata & { readonly extraTag: string } = {
      schema: 1,
      pid: process.pid,
      socket_path: path.join(dir, 'bridge.sock'),
      auth_token: 'tok-abc',
      cdp_target: 'auto',
      started_at: '2026-01-01T00:00:00.000Z',
      idle_timeout_ms: 60_000,
      last_activity_at: '2026-01-01T00:00:00.000Z',
      expires_at: '2026-01-01T01:00:00.000Z',
      extraTag: 'alpha',
    };
    writeBridgeMetadataFile(metaPath, meta);
    if (process.platform !== 'win32') {
      expect(fs.statSync(metaPath).mode & 0o777).toBe(0o600);
    }

    const read = readBridgeMetadataFile(metaPath, (parsed) =>
      typeof parsed['extraTag'] === 'string' ? { extraTag: parsed['extraTag'] } : null
    );
    expect(read).toEqual(meta);

    // Mismatched expectedAuthToken must not delete another daemon's metadata.
    expect(
      cleanupBridgeFilesForDir({
        configDir: dir,
        pipePrefix: 'kinloom-test-',
        expectedAuthToken: 'wrong-token',
      })
    ).toBe(false);
    expect(fs.existsSync(metaPath)).toBe(true);

    expect(
      cleanupBridgeFilesForDir({
        configDir: dir,
        pipePrefix: 'kinloom-test-',
        expectedAuthToken: 'tok-abc',
      })
    ).toBe(true);
    expect(fs.existsSync(metaPath)).toBe(false);
  });

  it('acquires startup locks and detects stale lockfiles accurately', () => {
    const dir = makeTempDir('kinloom-rt-lock-');
    const lockPath = resolveBridgeLockPathForDir(dir);

    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(-1)).toBe(false);
    expect(isProcessAlive(999_999_999)).toBe(false);

    expect(tryAcquireStartupLock(lockPath)).toBe(true);
    expect(tryAcquireStartupLock(lockPath)).toBe(false);
    expect(isStartupLockStale(lockPath, 60_000)).toBe(false);

    // Expired lockfile is detected as stale.
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, started_at: Date.now() - 10_000 }));
    expect(isStartupLockStale(lockPath, 1_000)).toBe(true);

    // Dead PID lockfile is detected as stale.
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, started_at: Date.now() }));
    expect(isStartupLockStale(lockPath, 60_000)).toBe(true);
  });

  it('dispatches custom RPC methods, enforces 64 MiB frame cap, closes browser on bind failure, and serializes concurrent startups', async () => {
    const dir = makeTempDir('kinloom-rt-srv-');
    type CustomBrowser = CdpBridgeBrowserLike & { echo(value: string): Promise<string> };
    const closeSpy = vi.fn(async () => undefined);
    const makeBrowser = (): CustomBrowser => ({
      goto: async (url) => ({ url, html: '<html></html>' }),
      currentState: async () => ({ url: 'https://example.org', html: '<html></html>' }),
      fetchInContext: async (url) => ({
        status: 200,
        url,
        contentType: 'text/plain',
        bodyBase64: Buffer.from('ok').toString('base64'),
      }),
      echo: async (value) => `echo:${value}`,
      close: closeSpy,
    });

    // 1. Bind failure closes browserHandle cleanly.
    const badDir = path.join(dir, 'not-a-dir');
    fs.mkdirSync(path.join(badDir, 'bridge.sock'), { recursive: true });
    await expect(
      startCdpBridgeServer<BaseBridgeMetadata, CustomBrowser>({
        configDir: badDir,
        pipePrefix: 'kinloom-test-',
        cdpTarget: 'auto',
        browserHandle: makeBrowser(),
        idleTimeoutMs: 60_000,
        buildMetadata: (base) => base,
        buildPingResult: (base) => base,
        serializeError: (err) => ({ message: String(err) }),
        createProtocolError: (kind) => ({ message: kind }),
      })
    ).rejects.toThrow();
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // 2. Active server: custom method, 0o600 socket permissions, and 64 MiB frame cap.
    const server = await startCdpBridgeServer<
      BaseBridgeMetadata,
      CustomBrowser,
      { readonly method: 'echo'; readonly value: string }
    >({
      configDir: dir,
      pipePrefix: 'kinloom-test-',
      cdpTarget: 'auto',
      browserHandle: makeBrowser(),
      idleTimeoutMs: 60_000,
      buildMetadata: (base) => base,
      buildPingResult: (base) => base,
      parseCustomRequest: (method, parsed, authToken) => {
        if (method === 'echo' && typeof parsed['value'] === 'string') {
          return { method: 'echo', value: parsed['value'], auth_token: authToken };
        }
        return null;
      },
      handleCustomMethod: async (req, handle) => handle.echo(req.value),
      serializeError: (err) => ({ message: String(err) }),
      createProtocolError: (kind) => ({ message: `protocol:${kind}` }),
    });

    try {
      if (process.platform !== 'win32') {
        expect(fs.statSync(server.socketPath).mode & 0o777).toBe(0o600);
      }

      const echoRes = await callCdpBridgeRpc(
        server.socketPath,
        server.metadata.auth_token,
        { method: 'echo', value: 'hello' },
        2_000,
        TEST_RPC_ERROR_ADAPTER
      );
      expect(echoRes).toBe('echo:hello');

      // Send > MAX_RPC_LINE_BYTES without a newline; server must reject with frame_too_large.
      const oversizeResponse = await new Promise<string>((resolve, reject) => {
        const socket = net.createConnection(server.socketPath);
        const chunk = Buffer.alloc(1024 * 1024, 0x61);
        const chunksNeeded = Math.floor(MAX_RPC_LINE_BYTES / chunk.length) + 2;
        let received = '';
        let written = 0;
        const pump = (): void => {
          while (written < chunksNeeded && !socket.destroyed) {
            written += 1;
            if (!socket.write(chunk)) {
              socket.once('drain', pump);
              return;
            }
          }
        };
        socket.once('error', (err) => {
          if (received.length > 0) {
            resolve(received);
          } else {
            reject(err);
          }
        });
        socket.once('connect', pump);
        socket.on('data', (data) => {
          received += data.toString('utf8');
        });
        socket.once('end', () => resolve(received));
        socket.once('close', () => {
          if (received.length > 0) {
            resolve(received);
          }
        });
      });
      expect(JSON.parse(oversizeResponse.trim())).toMatchObject({
        ok: false,
        error: { message: 'protocol:frame_too_large' },
      });

      const stopRes = await stopCdpBridge({
        configDir: dir,
        pipePrefix: 'kinloom-test-',
        readMetadata: () => readBridgeMetadataFile(resolveBridgeMetadataPathForDir(dir)),
        sendShutdown: async (meta) => {
          await callCdpBridgeRpc(
            meta.socket_path,
            meta.auth_token,
            { method: 'shutdown' },
            2_000,
            TEST_RPC_ERROR_ADAPTER
          );
        },
      });
      expect(stopRes.stopped).toBe(true);
      await server.closed;
    } finally {
      await server.stop();
    }

    // 3. Concurrent ensureCdpBridgeRunning spawns only one daemon using bridge.lock.
    const lockDir = makeTempDir('kinloom-rt-concurrent-');
    let spawnCount = 0;
    let activeServer: Awaited<ReturnType<typeof startCdpBridgeServer>> | undefined;
    const probe = () =>
      probeCdpBridge({
        readMetadata: () => readBridgeMetadataFile(resolveBridgeMetadataPathForDir(lockDir)),
        ping: async (meta) => {
          try {
            return (await callCdpBridgeRpc(
              meta.socket_path,
              meta.auth_token,
              { method: 'ping' },
              1_000,
              TEST_RPC_ERROR_ADAPTER
            )) as { readonly cdp_target: string };
          } catch {
            return null;
          }
        },
        isMatch: (ping) => ping.cdp_target === 'auto',
      });

    try {
      const [h1, h2] = await Promise.all([
        ensureCdpBridgeRunning({
          configDir: lockDir,
          pipePrefix: 'kinloom-test-',
          readyTimeoutMs: 5_000,
          pollIntervalMs: 15,
          probe,
          stopMismatched: async () => undefined,
          cleanupStale: () => undefined,
          createClientHandle: (meta) => meta,
          spawnDaemon: async () => {
            spawnCount += 1;
            await new Promise((resolve) => setTimeout(resolve, 60));
            activeServer = await startCdpBridgeServer({
              configDir: lockDir,
              pipePrefix: 'kinloom-test-',
              cdpTarget: 'auto',
              browserHandle: makeBrowser(),
              idleTimeoutMs: 60_000,
              buildMetadata: (base) => base,
              buildPingResult: (base) => base,
              serializeError: (err) => ({ message: String(err) }),
              createProtocolError: (kind) => ({ message: kind }),
            });
            return { pid: process.pid };
          },
          createEarlyExitError: (code) => new Error(`exit:${String(code)}`),
          createReadyTimeoutError: (ms) => new Error(`ready:${ms}`),
          createBusyTimeoutError: (ms, pid) => new Error(`busy:${ms}:${pid}`),
          createPeerTimeoutError: (ms) => new Error(`peer:${ms}`),
        }),
        ensureCdpBridgeRunning({
          configDir: lockDir,
          pipePrefix: 'kinloom-test-',
          readyTimeoutMs: 5_000,
          pollIntervalMs: 15,
          probe,
          stopMismatched: async () => undefined,
          cleanupStale: () => undefined,
          createClientHandle: (meta) => meta,
          spawnDaemon: async () => {
            spawnCount += 1;
            return { pid: process.pid };
          },
          createEarlyExitError: (code) => new Error(`exit:${String(code)}`),
          createReadyTimeoutError: (ms) => new Error(`ready:${ms}`),
          createBusyTimeoutError: (ms, pid) => new Error(`busy:${ms}:${pid}`),
          createPeerTimeoutError: (ms) => new Error(`peer:${ms}`),
        }),
      ]);

      expect(spawnCount).toBe(1);
      expect(h1.auth_token).toBe(h2.auth_token);
    } finally {
      await activeServer?.stop();
    }
  });
});
