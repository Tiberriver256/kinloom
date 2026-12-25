import { execFile, execFileSync } from 'node:child_process';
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
const MIN_SLOT_MEMORY_GIB = 3;
const HOST_MEMORY_BUDGET_MIN_GIB = 3;
const HOST_MEMORY_BUDGET_MAX_GIB = 12;
const HOST_MEMORY_BUDGET_RATIO = 0.75;
const DEFAULT_JOBS = '2';

let cachedSystemdScopeSupport: boolean | null = null;

function getDefaultCpuCount(): number {
  if (typeof os.availableParallelism === 'function') {
    return Math.max(1, os.availableParallelism());
  }
  return Math.max(1, os.cpus().length);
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

function tryClearStaleLock(lockPath: string): boolean {
  try {
    const stat = fs.statSync(lockPath);
    const raw = fs.readFileSync(lockPath, 'utf8');
    const holderPid = Number.parseInt(raw.split('\n')[0] ?? '', 10);
    if ((Number.isFinite(holderPid) && !isPidAlive(holderPid)) || Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
      fs.unlinkSync(lockPath);
      return true;
    }
  } catch {
    // Lock disappeared or could not be read; caller will retry.
  }
  return false;
}

function tryCreateLockFile(lockPath: string): (() => void) | null {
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
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_INTERVAL_MS));
  }
}

export function parseSystemdMemoryBytes(raw: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([KMGT]?)(?:i?B)?\s*$/i.exec(raw);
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
  totalMemBytes: number = os.totalmem()
): string {
  const override = env['KINLOOM_TYPST_MEMORY_MAX']?.trim();
  if (override) {
    return override;
  }
  if (env['GITHUB_ACTIONS'] === 'true' || env['CI'] === 'true') {
    return `${resolveHostMemoryBudgetGib(totalMemBytes)}G`;
  }
  return DEFAULT_MEMORY_MAX;
}

export function resolveTypstConcurrency(
  env: Readonly<Record<string, string | undefined>> = process.env,
  totalMemBytes: number = os.totalmem(),
  cpuCount: number = getDefaultCpuCount()
): number {
  const overrideRaw = env['KINLOOM_TYPST_CONCURRENCY']?.trim();
  if (overrideRaw && /^\d+$/.test(overrideRaw)) {
    const parsed = Number.parseInt(overrideRaw, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      return parsed;
    }
  }

  const memOverride = env['KINLOOM_TYPST_MEMORY_MAX']?.trim();
  const parsedMemOverride = memOverride ? parseSystemdMemoryBytes(memOverride) : null;
  const totalBudgetBytes =
    parsedMemOverride !== null ? parsedMemOverride : resolveHostMemoryBudgetGib(totalMemBytes) * GIB;
  const memSlots = Math.max(1, Math.floor(totalBudgetBytes / (MIN_SLOT_MEMORY_GIB * GIB)));
  const cpuSlots = Number.isFinite(cpuCount) && cpuCount >= 1 ? Math.floor(cpuCount) : 1;
  return Math.max(1, Math.min(memSlots, cpuSlots));
}

export function resolveTypstSlotMemoryMax(
  env: Readonly<Record<string, string | undefined>> = process.env,
  totalMemBytes: number = os.totalmem(),
  concurrency = 1
): string {
  const safeConcurrency = Math.max(1, Math.floor(concurrency));
  if (safeConcurrency <= 1) {
    return resolveTypstMemoryMax(env, totalMemBytes);
  }
  const override = env['KINLOOM_TYPST_MEMORY_MAX']?.trim();
  if (override) {
    const parsedBytes = parseSystemdMemoryBytes(override);
    if (parsedBytes === null) {
      return override;
    }
    return formatSystemdMemoryBytes(Math.floor(parsedBytes / safeConcurrency));
  }
  const hostBudgetBytes = resolveHostMemoryBudgetGib(totalMemBytes) * GIB;
  const perSlotBytes = Math.floor(hostBudgetBytes / safeConcurrency);
  if (env['GITHUB_ACTIONS'] === 'true' || env['CI'] === 'true') {
    return formatSystemdMemoryBytes(perSlotBytes);
  }
  return formatSystemdMemoryBytes(Math.min(MIN_SLOT_MEMORY_GIB * GIB, perSlotBytes));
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
}

export function runTypstSync(
  typstBin: string,
  typstArgs: readonly string[],
  options?: RunTypstOptions
): string {
  const env = options?.env ?? process.env;
  const totalMemBytes = options?.totalMemBytes ?? os.totalmem();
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
  const totalMemBytes = options?.totalMemBytes ?? os.totalmem();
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
