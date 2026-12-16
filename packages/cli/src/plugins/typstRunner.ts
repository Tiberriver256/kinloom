import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const LOCK_PATH = path.join(os.tmpdir(), 'kinloom-typst-exec.lock');
const STALE_LOCK_MS = 10 * 60 * 1000;
const LOCK_WAIT_TIMEOUT_MS = 10 * 60 * 1000;
const GIB = 1024 ** 3;
const DEFAULT_MEMORY_MAX = '3G';
const CI_MEMORY_MAX_MIN_GIB = 3;
const CI_MEMORY_MAX_MAX_GIB = 12;
const CI_MEMORY_MAX_RATIO = 0.75;
const DEFAULT_JOBS = '2';

let cachedSystemdScopeSupport: boolean | null = null;

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function tryClearStaleLock(lockPath: string): void {
  try {
    const stat = fs.statSync(lockPath);
    const raw = fs.readFileSync(lockPath, 'utf8');
    const holderPid = Number.parseInt(raw.split('\n')[0] ?? '', 10);
    if ((Number.isFinite(holderPid) && !isPidAlive(holderPid)) || Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
      fs.unlinkSync(lockPath);
    }
  } catch {
    // Lock disappeared or could not be read; caller will retry.
  }
}

function tryAcquireLockOnce(lockPath: string): (() => void) | null {
  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeFileSync(fd, `${process.pid}\n${Date.now()}\n`, 'utf8');
    fs.closeSync(fd);
    return () => {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // Ignore cleanup race.
      }
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    tryClearStaleLock(lockPath);
    return null;
  }
}

function acquireTypstLockSync(lockPath = LOCK_PATH): () => void {
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
  while (true) {
    const release = tryAcquireLockOnce(lockPath);
    if (release) return release;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for serialized Typst lock at ${lockPath}`);
    }
    Atomics.wait(sleepBuf, 0, 0, 150);
  }
}

async function acquireTypstLockAsync(lockPath = LOCK_PATH): Promise<() => void> {
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  while (true) {
    const release = tryAcquireLockOnce(lockPath);
    if (release) return release;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for serialized Typst lock at ${lockPath}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

export function supportsSystemdMemoryScope(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  if (process.platform !== 'linux' || env['KINLOOM_TYPST_DISABLE_CGROUP'] === '1') {
    return false;
  }
  if (cachedSystemdScopeSupport !== null) {
    return cachedSystemdScopeSupport;
  }
  try {
    execFileSync('systemd-run', ['--user', '--scope', '-q', '-p', 'MemoryMax=3G', '--', 'true'], {
      stdio: 'ignore',
      timeout: 3000,
    });
    cachedSystemdScopeSupport = true;
  } catch {
    cachedSystemdScopeSupport = false;
  }
  return cachedSystemdScopeSupport;
}

export function resolveTypstMemoryMax(
  env: Readonly<Record<string, string | undefined>> = process.env,
  totalMemBytes: number = os.totalmem()
): string {
  const override = env['KINLOOM_TYPST_MEMORY_MAX']?.trim();
  if (override) {
    return override;
  }
  if (env['GITHUB_ACTIONS'] === 'true' || env['CI'] === 'true') {
    const totalGib = Number.isFinite(totalMemBytes) && totalMemBytes > 0 ? totalMemBytes / GIB : 0;
    const boundedGib = Math.max(
      CI_MEMORY_MAX_MIN_GIB,
      Math.min(CI_MEMORY_MAX_MAX_GIB, Math.floor(totalGib * CI_MEMORY_MAX_RATIO))
    );
    return `${boundedGib}G`;
  }
  return DEFAULT_MEMORY_MAX;
}

function readStderrText(err: object): string {
  const rawStderr: unknown = Reflect.get(err, 'stderr');
  if (typeof rawStderr === 'string') {
    return rawStderr;
  }
  if (Buffer.isBuffer(rawStderr)) {
    return rawStderr.toString('utf8');
  }
  return '';
}

export function formatTypstCgroupOomHint(err: unknown, memoryMax: string | null): string | null {
  if (!memoryMax || err === null || typeof err !== 'object') {
    return null;
  }
  const rawCode: unknown = Reflect.get(err, 'code');
  if (typeof rawCode === 'string') {
    return null;
  }
  const rawStatus: unknown = Reflect.get(err, 'status');
  const rawSignal: unknown = Reflect.get(err, 'signal');
  const signal = typeof rawSignal === 'string' ? rawSignal : null;
  const exitCode = typeof rawStatus === 'number' ? rawStatus : typeof rawCode === 'number' ? rawCode : null;
  const stderrText = readStderrText(err);

  const isLikelyOom =
    signal === 'SIGKILL' ||
    exitCode === 137 ||
    (exitCode !== null && exitCode !== 0 && stderrText.trim().length === 0);

  if (!isLikelyOom) {
    return null;
  }

  const exitDetail =
    signal === 'SIGKILL'
      ? 'signal SIGKILL'
      : exitCode === 137
        ? 'exit code 137 (SIGKILL)'
        : `exit code ${exitCode} with empty stderr`;

  return (
    `Typst terminated with ${exitDetail} inside systemd cgroup scope (MemoryMax=${memoryMax}, MemorySwapMax=0). ` +
    `This usually indicates a cgroup out-of-memory kill. ` +
    `Set KINLOOM_TYPST_MEMORY_MAX (for example KINLOOM_TYPST_MEMORY_MAX=12G) or KINLOOM_TYPST_DISABLE_CGROUP=1 to raise or disable the limit.`
  );
}

export function enrichTypstExecError(err: unknown, memoryMax: string | null): unknown {
  if (err === null || typeof err !== 'object') {
    return err;
  }
  const hint = formatTypstCgroupOomHint(err, memoryMax);
  if (!hint) {
    return err;
  }
  const baseMessage = err instanceof Error ? err.message : String(err);
  const existingStderr = readStderrText(err).trimEnd();
  const enriched = new Error(`${baseMessage}\n${hint}`, { cause: err });
  Object.assign(enriched, {
    code: Reflect.get(err, 'code'),
    status: Reflect.get(err, 'status'),
    signal: Reflect.get(err, 'signal'),
    stderr: existingStderr ? `${existingStderr}\n${hint}` : hint,
  });
  return enriched;
}

export function buildBoundedTypstCommand(
  typstBin: string,
  typstArgs: readonly string[],
  options?: {
    readonly memoryMax?: string | undefined;
    readonly jobs?: string | undefined;
    readonly useSystemdScope?: boolean | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly totalMemBytes?: number | undefined;
  }
): { readonly cmd: string; readonly args: readonly string[] } {
  const env = options?.env ?? process.env;
  const subcommand = typstArgs[0];
  const hasJobsFlag = typstArgs.includes('-j') || typstArgs.includes('--jobs');
  const jobs = options?.jobs ?? env['KINLOOM_TYPST_JOBS'] ?? DEFAULT_JOBS;
  const augmentedArgs =
    !hasJobsFlag && (subcommand === 'compile' || subcommand === 'eval' || subcommand === 'query')
      ? [subcommand, '-j', jobs, ...typstArgs.slice(1)]
      : [...typstArgs];

  const useScope = options?.useSystemdScope ?? supportsSystemdMemoryScope(env);
  if (!useScope) {
    return { cmd: typstBin, args: augmentedArgs };
  }
  const memoryMax = options?.memoryMax ?? resolveTypstMemoryMax(env, options?.totalMemBytes);
  return {
    cmd: 'systemd-run',
    args: [
      '--user',
      '--scope',
      '-q',
      '-p',
      `MemoryMax=${memoryMax}`,
      '-p',
      'MemorySwapMax=0',
      '--',
      typstBin,
      ...augmentedArgs,
    ],
  };
}

export function runTypstSync(
  typstBin: string,
  typstArgs: readonly string[],
  options?: {
    readonly maxBuffer?: number | undefined;
    readonly memoryMax?: string | undefined;
    readonly jobs?: string | undefined;
    readonly lockPath?: string | undefined;
    readonly useSystemdScope?: boolean | undefined;
  }
): string {
  const release = acquireTypstLockSync(options?.lockPath);
  try {
    const useScope = options?.useSystemdScope ?? supportsSystemdMemoryScope();
    const activeMemoryMax = useScope ? (options?.memoryMax ?? resolveTypstMemoryMax()) : null;
    const { cmd, args } = buildBoundedTypstCommand(typstBin, typstArgs, {
      memoryMax: activeMemoryMax ?? undefined,
      jobs: options?.jobs,
      useSystemdScope: useScope,
    });
    try {
      return execFileSync(cmd, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: options?.maxBuffer ?? 64 * 1024 * 1024,
      });
    } catch (err) {
      throw enrichTypstExecError(err, activeMemoryMax);
    }
  } finally {
    release();
  }
}

export async function runTypstAsync(
  typstBin: string,
  typstArgs: readonly string[],
  options?: {
    readonly maxBuffer?: number | undefined;
    readonly memoryMax?: string | undefined;
    readonly jobs?: string | undefined;
    readonly lockPath?: string | undefined;
    readonly useSystemdScope?: boolean | undefined;
  }
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const release = await acquireTypstLockAsync(options?.lockPath);
  try {
    const useScope = options?.useSystemdScope ?? supportsSystemdMemoryScope();
    const activeMemoryMax = useScope ? (options?.memoryMax ?? resolveTypstMemoryMax()) : null;
    const { cmd, args } = buildBoundedTypstCommand(typstBin, typstArgs, {
      memoryMax: activeMemoryMax ?? undefined,
      jobs: options?.jobs,
      useSystemdScope: useScope,
    });
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, {
        encoding: 'utf8',
        maxBuffer: options?.maxBuffer ?? 64 * 1024 * 1024,
      });
      return { stdout, stderr };
    } catch (err) {
      throw enrichTypstExecError(err, activeMemoryMax);
    }
  } finally {
    release();
  }
}
