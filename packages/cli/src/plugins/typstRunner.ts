import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const LOCK_PATH = path.join(os.tmpdir(), 'kinloom-typst-exec.lock');
const STALE_LOCK_MS = 10 * 60 * 1000;
const LOCK_WAIT_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_MEMORY_MAX = '3G';
const DEFAULT_JOBS = '2';

let cachedSystemdScopeSupport: boolean | null = null;

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

function tryClearStaleLock(lockPath: string): void {
  try {
    const stat = fs.statSync(lockPath);
    const raw = fs.readFileSync(lockPath, 'utf8');
    const holderPid = Number.parseInt(raw.split('\n')[0] ?? '', 10);
    const ageMs = Date.now() - stat.mtimeMs;
    if ((Number.isFinite(holderPid) && !isPidAlive(holderPid)) || ageMs > STALE_LOCK_MS) {
      fs.unlinkSync(lockPath);
    }
  } catch {
    // Lock disappeared or could not be read; caller will retry.
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function acquireTypstLockSync(lockPath = LOCK_PATH): () => void {
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  while (true) {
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
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw err;
      tryClearStaleLock(lockPath);
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for serialized Typst lock at ${lockPath}`);
      }
      sleepSync(150);
    }
  }
}

async function acquireTypstLockAsync(lockPath = LOCK_PATH): Promise<() => void> {
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  while (true) {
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
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw err;
      tryClearStaleLock(lockPath);
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for serialized Typst lock at ${lockPath}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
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

export function buildBoundedTypstCommand(
  typstBin: string,
  typstArgs: readonly string[],
  options?: {
    readonly memoryMax?: string | undefined;
    readonly jobs?: string | undefined;
    readonly useSystemdScope?: boolean | undefined;
  }
): { readonly cmd: string; readonly args: readonly string[] } {
  const subcommand = typstArgs[0];
  const hasJobsFlag = typstArgs.includes('-j') || typstArgs.includes('--jobs');
  const jobs = options?.jobs ?? process.env['KINLOOM_TYPST_JOBS'] ?? DEFAULT_JOBS;
  const augmentedArgs =
    !hasJobsFlag && (subcommand === 'compile' || subcommand === 'eval' || subcommand === 'query')
      ? [subcommand, '-j', jobs, ...typstArgs.slice(1)]
      : [...typstArgs];

  const useScope = options?.useSystemdScope ?? supportsSystemdMemoryScope();
  if (!useScope) {
    return { cmd: typstBin, args: augmentedArgs };
  }
  const memoryMax = options?.memoryMax ?? process.env['KINLOOM_TYPST_MEMORY_MAX'] ?? DEFAULT_MEMORY_MAX;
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
  }
): string {
  const release = acquireTypstLockSync();
  try {
    const { cmd, args } = buildBoundedTypstCommand(typstBin, typstArgs, {
      memoryMax: options?.memoryMax,
      jobs: options?.jobs,
    });
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: options?.maxBuffer ?? 64 * 1024 * 1024,
    });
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
  }
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const release = await acquireTypstLockAsync();
  try {
    const { cmd, args } = buildBoundedTypstCommand(typstBin, typstArgs, {
      memoryMax: options?.memoryMax,
      jobs: options?.jobs,
    });
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      encoding: 'utf8',
      maxBuffer: options?.maxBuffer ?? 64 * 1024 * 1024,
    });
    return { stdout, stderr };
  } finally {
    release();
  }
}
