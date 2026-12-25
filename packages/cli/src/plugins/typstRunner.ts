import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SLOT_LOCK_PREFIX = 'kinloom-typst-slot-';
const SLOT_LOCK_SUFFIX = '.lock';
const STALE_LOCK_MS = 10 * 60 * 1000;
const LOCK_WAIT_TIMEOUT_MS = 10 * 60 * 1000;
const LOCK_POLL_INTERVAL_MS = 50;
const KIB = 1024;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const TIB = 1024 ** 4;
const DEFAULT_MEMORY_MAX = '3G';
const MIN_SLOT_MEMORY_GIB = 6;
const LOCAL_SLOT_MEMORY_CAP_GIB = 3;
const CONCURRENCY_MIN_TOTAL_MEM_BYTES = 12 * GIB;
const DEFAULT_MAX_CONCURRENCY = 2;
const HOST_MEMORY_BUDGET_MIN_GIB = 3;
const HOST_MEMORY_BUDGET_MAX_GIB = 12;
const HOST_MEMORY_BUDGET_RATIO = 0.75;
const DEFAULT_JOBS = '2';
const CGROUP_V2_MEMORY_MAX_PATH = '/sys/fs/cgroup/memory.max';
const CGROUP_V1_MEMORY_LIMIT_PATH = '/sys/fs/cgroup/memory/memory.limit_in_bytes';

let cachedSystemdScopeSupport: boolean | null = null;

function getDefaultCpuCount(): number {
  if (typeof os.availableParallelism === 'function') {
    return Math.max(1, os.availableParallelism());
  }
  return Math.max(1, os.cpus().length);
}

export function readLinuxCgroupMemoryLimitBytes(options?: {
  readonly platform?: NodeJS.Platform | undefined;
  readonly v2Path?: string | undefined;
  readonly v1Path?: string | undefined;
}): number | null {
  if ((options?.platform ?? process.platform) !== 'linux') {
    return null;
  }
  const v2Path = options?.v2Path ?? CGROUP_V2_MEMORY_MAX_PATH;
  try {
    const rawV2 = fs.readFileSync(v2Path, 'utf8').trim();
    if (rawV2 !== 'max' && /^\d+$/.test(rawV2)) {
      const parsed = Number.parseInt(rawV2, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  } catch {
    // Cgroup v2 file unavailable; fall back to cgroup v1.
  }

  const v1Path = options?.v1Path ?? CGROUP_V1_MEMORY_LIMIT_PATH;
  try {
    const rawV1 = fs.readFileSync(v1Path, 'utf8').trim();
    if (/^\d+$/.test(rawV1)) {
      const parsed = Number.parseInt(rawV1, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  } catch {
    // Cgroup v1 file unavailable.
  }

  return null;
}

export function resolveEffectiveTotalMemBytes(
  hostTotalMemBytes: number = os.totalmem(),
  cgroupLimitBytes: number | null = readLinuxCgroupMemoryLimitBytes()
): number {
  if (cgroupLimitBytes !== null && Number.isFinite(cgroupLimitBytes) && cgroupLimitBytes > 0) {
    return Math.min(hostTotalMemBytes, cgroupLimitBytes);
  }
  return hostTotalMemBytes;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function createAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const err = new Error(
    typeof reason === 'string' && reason.length > 0 ? reason : 'The operation was aborted'
  );
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError(signal);
  }
}

function waitForPollInterval(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(createAbortError(signal as AbortSignal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function tryClearStaleLock(lockPath: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(lockPath, 'r');
    const stat = fs.fstatSync(fd);
    const raw = fs.readFileSync(fd, 'utf8');
    fs.closeSync(fd);
    fd = null;

    const holderPid = Number.parseInt(raw.split('\n')[0] ?? '', 10);
    const hasValidPid = Number.isFinite(holderPid) && holderPid > 0;
    // Never steal a slot held by a live PID, even on compiles exceeding STALE_LOCK_MS.
    // Only clear locks owned by a dead PID, or corrupt/unparseable lock files older than STALE_LOCK_MS.
    const isStale = hasValidPid ? !isPidAlive(holderPid) : Date.now() - stat.mtimeMs > STALE_LOCK_MS;
    if (!isStale) {
      return false;
    }

    // Re-verify inode and payload immediately before unlinking to minimize TOCTOU races.
    const currentStat = fs.lstatSync(lockPath);
    if (stat.ino !== 0 && (currentStat.ino !== stat.ino || currentStat.dev !== stat.dev)) {
      return false;
    }
    const currentRaw = fs.readFileSync(lockPath, 'utf8');
    if (currentRaw !== raw) {
      return false;
    }
    fs.unlinkSync(lockPath);
    return true;
  } catch {
    // Lock disappeared or could not be read; caller will retry.
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
  }
  return false;
}

function tryCreateLockFile(lockPath: string): (() => void) | null {
  const token = randomUUID();
  const lockPayload = `${process.pid}\n${Date.now()}\n${token}\n`;
  const fd = fs.openSync(lockPath, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, lockPayload, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  return () => {
    try {
      const current = fs.readFileSync(lockPath, 'utf8');
      if (current === lockPayload) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      // Ignore cleanup race.
    }
  };
}

function tryAcquireLockOnce(lockPath: string): (() => void) | null {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return tryCreateLockFile(lockPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const cleared = tryClearStaleLock(lockPath);
      if (!cleared) {
        return null;
      }
    }
  }
  return null;
}

export function buildTypstSlotPaths(slotCount: number, lockDir: string = os.tmpdir()): readonly string[] {
  const safeCount = Math.max(1, Math.floor(slotCount));
  return Array.from({ length: safeCount }, (_, idx) =>
    path.join(lockDir, `${SLOT_LOCK_PREFIX}${idx}${SLOT_LOCK_SUFFIX}`)
  );
}

export interface AcquireTypstSlotOptions {
  readonly lockPath?: string | undefined;
  readonly lockDir?: string | undefined;
  readonly concurrency?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly totalMemBytes?: number | undefined;
  readonly cpuCount?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

function resolveSlotPaths(options?: AcquireTypstSlotOptions): readonly string[] {
  if (options?.lockPath) {
    return [options.lockPath];
  }
  const slotCount =
    options?.concurrency !== undefined
      ? Math.max(1, Math.floor(options.concurrency))
      : resolveTypstConcurrency(options?.env, options?.totalMemBytes, options?.cpuCount);
  return buildTypstSlotPaths(slotCount, options?.lockDir);
}

export function acquireTypstSlotSync(options?: AcquireTypstSlotOptions): () => void {
  const slotPaths = resolveSlotPaths(options);
  const timeoutMs = options?.timeoutMs ?? LOCK_WAIT_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
  while (true) {
    for (const slotPath of slotPaths) {
      const release = tryAcquireLockOnce(slotPath);
      if (release) return release;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for Typst execution slot (${slotPaths.length} slot(s) at ${path.dirname(slotPaths[0] ?? os.tmpdir())})`
      );
    }
    Atomics.wait(sleepBuf, 0, 0, LOCK_POLL_INTERVAL_MS);
  }
}

export async function acquireTypstSlotAsync(options?: AcquireTypstSlotOptions): Promise<() => void> {
  const slotPaths = resolveSlotPaths(options);
  const timeoutMs = options?.timeoutMs ?? LOCK_WAIT_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const signal = options?.signal;
  while (true) {
    throwIfAborted(signal);
    for (const slotPath of slotPaths) {
      const release = tryAcquireLockOnce(slotPath);
      if (release) return release;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for Typst execution slot (${slotPaths.length} slot(s) at ${path.dirname(slotPaths[0] ?? os.tmpdir())})`
      );
    }
    await waitForPollInterval(LOCK_POLL_INTERVAL_MS, signal);
  }
}

export function parseSystemdMemoryBytes(raw: string): number | null {
  const trimmed = raw.trim();
  const match = /^(\d+(?:\.\d+)?)[ \t]*([KMGT]?)(?:i?B)?$/i.exec(trimmed);
  if (!match) {
    return null;
  }
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) {
    return null;
  }
  const unit = (match[2] ?? '').toUpperCase();
  const multiplier = unit === 'T' ? TIB : unit === 'G' ? GIB : unit === 'M' ? MIB : unit === 'K' ? KIB : 1;
  const bytes = Math.floor(amount * multiplier);
  return Number.isFinite(bytes) && bytes > 0 ? bytes : null;
}

function formatSystemdMemoryBytes(bytes: number): string {
  const safeBytes = Math.max(MIB, Math.floor(bytes));
  if (safeBytes >= GIB && safeBytes % GIB === 0) {
    return `${safeBytes / GIB}G`;
  }
  return `${Math.max(1, Math.floor(safeBytes / MIB))}M`;
}

function resolveHostMemoryBudgetGib(totalMemBytes: number): number {
  const totalGib = Number.isFinite(totalMemBytes) && totalMemBytes > 0 ? totalMemBytes / GIB : 0;
  return Math.max(
    HOST_MEMORY_BUDGET_MIN_GIB,
    Math.min(HOST_MEMORY_BUDGET_MAX_GIB, Math.floor(totalGib * HOST_MEMORY_BUDGET_RATIO))
  );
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
  totalMemBytes?: number
): string {
  const override = env['KINLOOM_TYPST_MEMORY_MAX']?.trim();
  if (override) {
    return override;
  }
  const effectiveTotalMem = totalMemBytes ?? resolveEffectiveTotalMemBytes();
  if (env['GITHUB_ACTIONS'] === 'true' || env['CI'] === 'true') {
    return `${resolveHostMemoryBudgetGib(effectiveTotalMem)}G`;
  }
  return DEFAULT_MEMORY_MAX;
}

export function resolveTypstConcurrency(
  env: Readonly<Record<string, string | undefined>> = process.env,
  totalMemBytes?: number,
  cpuCount: number = getDefaultCpuCount()
): number {
  const overrideRaw = env['KINLOOM_TYPST_CONCURRENCY']?.trim();
  if (overrideRaw && /^\d+$/.test(overrideRaw)) {
    const parsed = Number.parseInt(overrideRaw, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      return parsed;
    }
  }

  const effectiveTotalMem = totalMemBytes ?? resolveEffectiveTotalMemBytes();
  if (!Number.isFinite(effectiveTotalMem) || effectiveTotalMem <= CONCURRENCY_MIN_TOTAL_MEM_BYTES) {
    return 1;
  }

  const hostBudgetBytes = resolveHostMemoryBudgetGib(effectiveTotalMem) * GIB;
  const memOverride = env['KINLOOM_TYPST_MEMORY_MAX']?.trim();
  const parsedMemOverride = memOverride ? parseSystemdMemoryBytes(memOverride) : null;
  // Treat KINLOOM_TYPST_MEMORY_MAX as a per-slot cap and maintain at least MIN_SLOT_MEMORY_GIB per slot.
  const slotMemoryBytes = Math.max(MIN_SLOT_MEMORY_GIB * GIB, parsedMemOverride ?? 0);
  const memSlots = Math.max(1, Math.floor(hostBudgetBytes / slotMemoryBytes));
  const cpuSlots = Number.isFinite(cpuCount) && cpuCount >= 1 ? Math.floor(cpuCount) : 1;
  return Math.max(1, Math.min(DEFAULT_MAX_CONCURRENCY, memSlots, cpuSlots));
}

export function resolveTypstSlotMemoryMax(
  env: Readonly<Record<string, string | undefined>> = process.env,
  totalMemBytes?: number,
  concurrency = 1
): string {
  // Treat explicit KINLOOM_TYPST_MEMORY_MAX as a per-slot cap rather than dividing it across slots.
  const override = env['KINLOOM_TYPST_MEMORY_MAX']?.trim();
  if (override) {
    return override;
  }
  const effectiveTotalMem = totalMemBytes ?? resolveEffectiveTotalMemBytes();
  const safeConcurrency = Math.max(1, Math.floor(concurrency));
  if (safeConcurrency <= 1) {
    return resolveTypstMemoryMax(env, effectiveTotalMem);
  }
  const hostBudgetBytes = resolveHostMemoryBudgetGib(effectiveTotalMem) * GIB;
  const perSlotBytes = Math.floor(hostBudgetBytes / safeConcurrency);
  if (env['GITHUB_ACTIONS'] === 'true' || env['CI'] === 'true') {
    return formatSystemdMemoryBytes(perSlotBytes);
  }
  return formatSystemdMemoryBytes(Math.min(LOCAL_SLOT_MEMORY_CAP_GIB * GIB, perSlotBytes));
}

export function resolveTypstJobs(
  env: Readonly<Record<string, string | undefined>> = process.env,
  concurrency = 1,
  cpuCount: number = getDefaultCpuCount()
): string {
  const safeConcurrency = Math.max(1, Math.floor(concurrency));
  const envJobs = env['KINLOOM_TYPST_JOBS']?.trim();
  if (safeConcurrency <= 1) {
    return envJobs && envJobs.length > 0 ? envJobs : DEFAULT_JOBS;
  }
  const safeCpuCount = Number.isFinite(cpuCount) && cpuCount >= 1 ? Math.floor(cpuCount) : 1;
  const parsedEnvJobs = envJobs && /^\d+$/.test(envJobs) ? Number.parseInt(envJobs, 10) : Number.NaN;
  const baseJobs =
    Number.isFinite(parsedEnvJobs) && parsedEnvJobs >= 1 ? parsedEnvJobs : Number(DEFAULT_JOBS);
  const maxJobsPerSlot = Math.max(1, Math.floor(safeCpuCount / safeConcurrency));
  return String(Math.max(1, Math.min(baseJobs, maxJobsPerSlot)));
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
    readonly cpuCount?: number | undefined;
    readonly concurrency?: number | undefined;
  }
): { readonly cmd: string; readonly args: readonly string[] } {
  const env = options?.env ?? process.env;
  const effectiveConcurrency =
    options?.concurrency !== undefined ? Math.max(1, Math.floor(options.concurrency)) : 1;
  const subcommand = typstArgs[0];
  const hasJobsFlag = typstArgs.includes('-j') || typstArgs.includes('--jobs');
  const jobs = options?.jobs ?? resolveTypstJobs(env, effectiveConcurrency, options?.cpuCount);
  const augmentedArgs =
    !hasJobsFlag && (subcommand === 'compile' || subcommand === 'eval' || subcommand === 'query')
      ? [subcommand, '-j', jobs, ...typstArgs.slice(1)]
      : [...typstArgs];

  const useScope = options?.useSystemdScope ?? supportsSystemdMemoryScope(env);
  if (!useScope) {
    return { cmd: typstBin, args: augmentedArgs };
  }
  const memoryMax =
    options?.memoryMax ?? resolveTypstSlotMemoryMax(env, options?.totalMemBytes, effectiveConcurrency);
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

export interface RunTypstOptions {
  readonly maxBuffer?: number | undefined;
  readonly memoryMax?: string | undefined;
  readonly jobs?: string | undefined;
  readonly lockPath?: string | undefined;
  readonly lockDir?: string | undefined;
  readonly concurrency?: number | undefined;
  readonly useSystemdScope?: boolean | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly totalMemBytes?: number | undefined;
  readonly cpuCount?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export function runTypstSync(
  typstBin: string,
  typstArgs: readonly string[],
  options?: RunTypstOptions
): string {
  const env = options?.env ?? process.env;
  const totalMemBytes = options?.totalMemBytes ?? resolveEffectiveTotalMemBytes();
  const cpuCount = options?.cpuCount ?? getDefaultCpuCount();
  const effectiveConcurrency =
    options?.concurrency !== undefined
      ? Math.max(1, Math.floor(options.concurrency))
      : options?.lockPath
        ? 1
        : resolveTypstConcurrency(env, totalMemBytes, cpuCount);

  const release = acquireTypstSlotSync({
    lockPath: options?.lockPath,
    lockDir: options?.lockDir,
    concurrency: effectiveConcurrency,
    env,
    totalMemBytes,
    cpuCount,
  });
  try {
    const useScope = options?.useSystemdScope ?? supportsSystemdMemoryScope(env);
    const activeMemoryMax = useScope
      ? (options?.memoryMax ?? resolveTypstSlotMemoryMax(env, totalMemBytes, effectiveConcurrency))
      : null;
    const { cmd, args } = buildBoundedTypstCommand(typstBin, typstArgs, {
      memoryMax: activeMemoryMax ?? undefined,
      jobs: options?.jobs,
      useSystemdScope: useScope,
      env,
      totalMemBytes,
      cpuCount,
      concurrency: effectiveConcurrency,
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
  options?: RunTypstOptions
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const env = options?.env ?? process.env;
  const totalMemBytes = options?.totalMemBytes ?? resolveEffectiveTotalMemBytes();
  const cpuCount = options?.cpuCount ?? getDefaultCpuCount();
  const effectiveConcurrency =
    options?.concurrency !== undefined
      ? Math.max(1, Math.floor(options.concurrency))
      : options?.lockPath
        ? 1
        : resolveTypstConcurrency(env, totalMemBytes, cpuCount);

  const release = await acquireTypstSlotAsync({
    lockPath: options?.lockPath,
    lockDir: options?.lockDir,
    concurrency: effectiveConcurrency,
    env,
    totalMemBytes,
    cpuCount,
    signal: options?.signal,
  });
  try {
    throwIfAborted(options?.signal);
    const useScope = options?.useSystemdScope ?? supportsSystemdMemoryScope(env);
    const activeMemoryMax = useScope
      ? (options?.memoryMax ?? resolveTypstSlotMemoryMax(env, totalMemBytes, effectiveConcurrency))
      : null;
    const { cmd, args } = buildBoundedTypstCommand(typstBin, typstArgs, {
      memoryMax: activeMemoryMax ?? undefined,
      jobs: options?.jobs,
      useSystemdScope: useScope,
      env,
      totalMemBytes,
      cpuCount,
      concurrency: effectiveConcurrency,
    });
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, {
        encoding: 'utf8',
        maxBuffer: options?.maxBuffer ?? 64 * 1024 * 1024,
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      return { stdout, stderr };
    } catch (err) {
      throw enrichTypstExecError(err, activeMemoryMax);
    }
  } finally {
    release();
  }
}
