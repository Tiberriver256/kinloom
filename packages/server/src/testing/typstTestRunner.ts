import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOCK_PATH = path.join(os.tmpdir(), 'kinloom-typst-slot-0.lock');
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
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function tryClearStaleLock(): void {
  let fd: number | null = null;
  try {
    fd = fs.openSync(LOCK_PATH, 'r');
    const stat = fs.fstatSync(fd);
    const raw = fs.readFileSync(fd, 'utf8');
    fs.closeSync(fd);
    fd = null;
    const holderPid = Number.parseInt(raw.split('\n')[0] ?? '', 10);
    const hasValidPid = Number.isFinite(holderPid) && holderPid > 0;
    const isStale = hasValidPid ? !isPidAlive(holderPid) : Date.now() - stat.mtimeMs > STALE_LOCK_MS;
    if (!isStale) {
      return;
    }
    const currentStat = fs.lstatSync(LOCK_PATH);
    if (stat.ino !== 0 && (currentStat.ino !== stat.ino || currentStat.dev !== stat.dev)) {
      return;
    }
    if (fs.readFileSync(LOCK_PATH, 'utf8') !== raw) {
      return;
    }
    fs.unlinkSync(LOCK_PATH);
  } catch {
    // Ignore race.
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
  }
}

function acquireLock(): () => void {
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
  while (true) {
    try {
      const lockPayload = `${process.pid}\n${Date.now()}\n${randomUUID()}\n`;
      const fd = fs.openSync(LOCK_PATH, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, lockPayload, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return () => {
        try {
          if (fs.readFileSync(LOCK_PATH, 'utf8') === lockPayload) {
            fs.unlinkSync(LOCK_PATH);
          }
        } catch {
          // Ignore race.
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      tryClearStaleLock();
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for serialized Typst lock at ${LOCK_PATH}`);
      }
      Atomics.wait(sleepBuf, 0, 0, 150);
    }
  }
}

function supportsSystemdScope(): boolean {
  if (process.platform !== 'linux' || process.env['KINLOOM_TYPST_DISABLE_CGROUP'] === '1') {
    return false;
  }
  if (cachedSystemdScopeSupport !== null) return cachedSystemdScopeSupport;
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

/**
 * Executes Typst strictly one process at a time across the entire host (via a
 * shared lockfile) and caps physical RAM (`MemoryMax=3G`, swap disabled) inside
 * a systemd user scope on Linux so runaway jobs fail fast instead of triggering
 * host-wide OOM kills.
 */
export function runTypstBoundedSync(
  typstBin: string,
  typstArgs: readonly string[],
  options?: {
    readonly maxBuffer?: number | undefined;
    readonly memoryMax?: string | undefined;
    readonly jobs?: string | undefined;
  }
): string {
  const release = acquireLock();
  try {
    const subcommand = typstArgs[0];
    const hasJobs = typstArgs.includes('-j') || typstArgs.includes('--jobs');
    const jobs = options?.jobs ?? process.env['KINLOOM_TYPST_JOBS'] ?? DEFAULT_JOBS;
    const args =
      !hasJobs && (subcommand === 'compile' || subcommand === 'eval' || subcommand === 'query')
        ? [subcommand, '-j', jobs, ...typstArgs.slice(1)]
        : [...typstArgs];

    if (supportsSystemdScope()) {
      const mem = options?.memoryMax ?? process.env['KINLOOM_TYPST_MEMORY_MAX'] ?? DEFAULT_MEMORY_MAX;
      return execFileSync(
        'systemd-run',
        [
          '--user',
          '--scope',
          '-q',
          '-p',
          `MemoryMax=${mem}`,
          '-p',
          'MemorySwapMax=0',
          '--',
          typstBin,
          ...args,
        ],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: options?.maxBuffer ?? 32 * 1024 * 1024,
        }
      );
    }
    return execFileSync(typstBin, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: options?.maxBuffer ?? 32 * 1024 * 1024,
    });
  } finally {
    release();
  }
}
