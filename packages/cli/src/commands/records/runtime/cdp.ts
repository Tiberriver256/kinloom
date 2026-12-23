import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { expandHomePath } from './cache.js';

export const DEFAULT_CDP_CONNECT_TIMEOUT_MS = 60_000;

export type CdpTargetSpec = { readonly kind: 'auto' } | { readonly kind: 'explicit'; readonly url: string };

export interface ResolveCdpEndpointOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly candidatePaths?: readonly string[] | undefined;
  readonly readFileSync?: ((filePath: string) => string) | undefined;
}

export type CdpEndpointErrorCode = 'UNSUPPORTED_HOST' | 'BROWSER_UNAVAILABLE';

export class CdpEndpointError extends Error {
  readonly code: CdpEndpointErrorCode;
  readonly exitCode: number;

  constructor(code: CdpEndpointErrorCode, message: string, exitCode?: number) {
    super(message);
    this.name = 'CdpEndpointError';
    this.code = code;
    this.exitCode = exitCode ?? (code === 'UNSUPPORTED_HOST' ? 2 : 1);
  }
}

export interface PlaywrightCookieLike {
  readonly name: string;
  readonly value: string;
  readonly domain?: string | undefined;
  readonly path?: string | undefined;
}

export interface PlaywrightPageLike {
  goto(
    url: string,
    options?: { waitUntil?: 'domcontentloaded' | 'load'; timeout?: number }
  ): Promise<unknown>;
  url(): string;
  content(): Promise<string>;
  evaluate<R, A>(fn: (arg: A) => Promise<R> | R, arg: A): Promise<R>;
  close(): Promise<void>;
}

export interface PlaywrightContextLike {
  pages(): PlaywrightPageLike[];
  newPage(): Promise<PlaywrightPageLike>;
  cookies?(urls?: string | readonly string[]): Promise<PlaywrightCookieLike[]>;
  close(): Promise<void>;
}

export interface PlaywrightBrowserLike {
  contexts(): PlaywrightContextLike[];
  newContext(): Promise<PlaywrightContextLike>;
  close(): Promise<void>;
  on?(event: 'disconnected', listener: () => void): void;
}

export interface PlaywrightHeadedModule {
  readonly chromium: {
    launchPersistentContext(
      userDataDir: string,
      options: {
        readonly headless: false;
        readonly args?: string[];
        readonly timeout?: number;
      }
    ): Promise<PlaywrightContextLike>;
    connectOverCDP(
      endpointURL: string,
      options?: { readonly timeout?: number }
    ): Promise<PlaywrightBrowserLike>;
  };
}

export function validateLocalhostCdpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new CdpEndpointError('UNSUPPORTED_HOST', `Malformed --cdp-url '${rawUrl}'.`, 2);
  }
  const allowedSchemes = new Set(['http:', 'https:', 'ws:', 'wss:']);
  if (!allowedSchemes.has(parsed.protocol)) {
    throw new CdpEndpointError(
      'UNSUPPORTED_HOST',
      `Unsupported --cdp-url scheme '${parsed.protocol}'; expected http(s) or ws(s) on localhost.`,
      2
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]' && host !== '::1') {
    throw new CdpEndpointError(
      'UNSUPPORTED_HOST',
      `Refused remote --cdp-url host '${host}'; CDP attachment is restricted to localhost / 127.0.0.1.`,
      2
    );
  }
  return parsed.toString();
}

export function parseCdpTargetSpec(rawUrl: string): CdpTargetSpec {
  const trimmed = rawUrl.trim();
  if (trimmed.toLowerCase() === 'auto') {
    return { kind: 'auto' };
  }
  return { kind: 'explicit', url: validateLocalhostCdpUrl(trimmed) };
}

export function formatStoredCdpTarget(spec: CdpTargetSpec): string {
  switch (spec.kind) {
    case 'auto':
      return 'auto';
    case 'explicit':
      return spec.url;
  }
}

export function getDefaultDevToolsActivePortPaths(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string[] {
  const home = path.resolve(env['HOME']?.trim() || os.homedir());
  const candidates: string[] = [];

  if (platform === 'darwin') {
    candidates.push(
      path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'DevToolsActivePort'),
      path.join(home, 'Library', 'Application Support', 'Chromium', 'DevToolsActivePort')
    );
  } else {
    const xdg = env['XDG_CONFIG_HOME']?.trim();
    if (xdg) {
      const xdgDir = path.resolve(expandHomePath(xdg, env));
      candidates.push(
        path.join(xdgDir, 'google-chrome', 'DevToolsActivePort'),
        path.join(xdgDir, 'chromium', 'DevToolsActivePort'),
        path.join(xdgDir, 'BraveSoftware', 'Brave-Browser', 'DevToolsActivePort')
      );
    }
    const defaultConfigDir = path.join(home, '.config');
    candidates.push(
      path.join(defaultConfigDir, 'google-chrome', 'DevToolsActivePort'),
      path.join(defaultConfigDir, 'chromium', 'DevToolsActivePort'),
      path.join(defaultConfigDir, 'BraveSoftware', 'Brave-Browser', 'DevToolsActivePort')
    );
  }

  return [...new Set(candidates)];
}

type DevToolsPortParseResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly error: CdpEndpointError };

export function parseDevToolsActivePortContent(content: string, sourcePath: string): DevToolsPortParseResult {
  const lines = content.split(/\r?\n/);
  const portRaw = (lines[0] ?? '').trim();
  const wsPath = (lines[1] ?? '').trim();

  if (!/^\d+$/.test(portRaw)) {
    return {
      ok: false,
      error: new CdpEndpointError(
        'BROWSER_UNAVAILABLE',
        `Malformed DevToolsActivePort file at '${sourcePath}': line 1 must be a numeric port (1..65535). Enable chrome://inspect/#remote-debugging in Chrome or pass an explicit --cdp-url.`,
        1
      ),
    };
  }
  const port = Number.parseInt(portRaw, 10);
  if (port < 1 || port > 65535) {
    return {
      ok: false,
      error: new CdpEndpointError(
        'BROWSER_UNAVAILABLE',
        `Malformed DevToolsActivePort file at '${sourcePath}': port ${port} is out of range (1..65535). Enable chrome://inspect/#remote-debugging in Chrome or pass an explicit --cdp-url.`,
        1
      ),
    };
  }
  if (
    !wsPath.startsWith('/devtools/browser/') ||
    wsPath.length <= '/devtools/browser/'.length ||
    /\s/.test(wsPath)
  ) {
    return {
      ok: false,
      error: new CdpEndpointError(
        'BROWSER_UNAVAILABLE',
        `Malformed DevToolsActivePort file at '${sourcePath}': line 2 must start with '/devtools/browser/'. Enable chrome://inspect/#remote-debugging in Chrome or pass an explicit --cdp-url.`,
        1
      ),
    };
  }

  return { ok: true, url: validateLocalhostCdpUrl(`ws://127.0.0.1:${port}${wsPath}`) };
}

export function resolveLocalhostCdpEndpoint(rawUrl: string, options: ResolveCdpEndpointOptions = {}): string {
  const spec = parseCdpTargetSpec(rawUrl);
  if (spec.kind === 'explicit') {
    return spec.url;
  }

  const candidates =
    options.candidatePaths ?? getDefaultDevToolsActivePortPaths(options.env ?? {}, options.platform);
  const readFile = options.readFileSync ?? ((filePath: string) => fs.readFileSync(filePath, 'utf8'));
  let lastMalformedError: CdpEndpointError | undefined;

  for (const candidatePath of candidates) {
    let rawContent: string;
    try {
      rawContent = readFile(candidatePath);
    } catch {
      continue;
    }
    const parsed = parseDevToolsActivePortContent(rawContent, candidatePath);
    if (parsed.ok) {
      return parsed.url;
    }
    lastMalformedError = parsed.error;
  }

  if (lastMalformedError) {
    throw lastMalformedError;
  }

  throw new CdpEndpointError(
    'BROWSER_UNAVAILABLE',
    'No Chrome DevToolsActivePort file found for --cdp-url auto. Enable remote debugging at chrome://inspect/#remote-debugging in Chrome or pass an explicit localhost --cdp-url (for example, http://127.0.0.1:9222).',
    1
  );
}

export async function loadOptionalPlaywrightHeaded(
  loader?: (() => Promise<PlaywrightHeadedModule>) | undefined
): Promise<PlaywrightHeadedModule> {
  try {
    const fn =
      loader ??
      (async () => {
        const moduleName = 'playwright-core';
        return (await import(moduleName)) as PlaywrightHeadedModule;
      });
    return await fn();
  } catch {
    throw new CdpEndpointError(
      'BROWSER_UNAVAILABLE',
      'Browser mode requires the optional `playwright-core` package (`npm install -g playwright-core` or install alongside `@kinloom/cli`).',
      1
    );
  }
}

export function isInteractiveTerminal(
  env: NodeJS.ProcessEnv,
  override?: (env: NodeJS.ProcessEnv) => boolean
): boolean {
  if (override) {
    return override(env);
  }
  const ci = (env['CI'] ?? '').trim().toLowerCase();
  if (ci === 'true' || ci === '1') {
    return false;
  }
  const nonInteractive = (env['KINLOOM_NON_INTERACTIVE'] ?? '').trim().toLowerCase();
  if (nonInteractive === 'true' || nonInteractive === '1') {
    return false;
  }
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export function ensurePrivateDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Platforms without POSIX chmod semantics ignore permission updates.
  }
}

export function writePrivateJsonFile(filePath: string, payload: unknown): string {
  const dir = path.dirname(filePath);
  ensurePrivateDir(dir);
  const base = path.basename(filePath);
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${process.hrtime.bigint()}.tmp`);
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // Ignore chmod failure on non-POSIX filesystems.
    }
    fs.renameSync(tmpPath, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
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
  return filePath;
}

export async function waitForTerminalEnter(prompt: string): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    await rl.question(prompt);
  } finally {
    rl.close();
  }
}
