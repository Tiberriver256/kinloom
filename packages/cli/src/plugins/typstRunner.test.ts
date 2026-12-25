import fs from 'node:fs';
import { mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  acquireTypstSlotAsync,
  acquireTypstSlotSync,
  buildBoundedTypstCommand,
  buildTypstSlotPaths,
  enrichTypstExecError,
  formatTypstCgroupOomHint,
  parseSystemdMemoryBytes,
  readLinuxCgroupMemoryLimitBytes,
  resolveEffectiveTotalMemBytes,
  resolveTypstConcurrency,
  resolveTypstJobs,
  resolveTypstMemoryMax,
  resolveTypstSlotMemoryMax,
  runTypstAsync,
  runTypstSync,
  supportsSystemdMemoryScope,
} from './typstRunner.js';

const GIB = 1024 ** 3;

describe('resolveTypstMemoryMax', () => {
  it('returns KINLOOM_TYPST_MEMORY_MAX verbatim regardless of CI flags', () => {
    expect(resolveTypstMemoryMax({ KINLOOM_TYPST_MEMORY_MAX: '8G' }, 16 * GIB)).toBe('8G');
    expect(
      resolveTypstMemoryMax({ KINLOOM_TYPST_MEMORY_MAX: '10240M', GITHUB_ACTIONS: 'true' }, 16 * GIB)
    ).toBe('10240M');
    expect(resolveTypstMemoryMax({ KINLOOM_TYPST_MEMORY_MAX: '  6G  ', CI: 'true' }, 16 * GIB)).toBe('6G');
  });

  it('ignores empty or whitespace-only KINLOOM_TYPST_MEMORY_MAX overrides', () => {
    expect(resolveTypstMemoryMax({ KINLOOM_TYPST_MEMORY_MAX: '', GITHUB_ACTIONS: 'true' }, 16 * GIB)).toBe(
      '12G'
    );
    expect(resolveTypstMemoryMax({ KINLOOM_TYPST_MEMORY_MAX: '   ' }, 16 * GIB)).toBe('3G');
  });

  it('scales to 75% of host RAM clamped to [3G, 12G] when GITHUB_ACTIONS=true', () => {
    expect(resolveTypstMemoryMax({ GITHUB_ACTIONS: 'true' }, 16 * GIB)).toBe('12G');
    expect(resolveTypstMemoryMax({ GITHUB_ACTIONS: 'true' }, 8 * GIB)).toBe('6G');
    expect(resolveTypstMemoryMax({ GITHUB_ACTIONS: 'true' }, 7 * GIB)).toBe('5G');
    expect(resolveTypstMemoryMax({ GITHUB_ACTIONS: 'true' }, 4 * GIB)).toBe('3G');
    expect(resolveTypstMemoryMax({ GITHUB_ACTIONS: 'true' }, 2 * GIB)).toBe('3G');
    expect(resolveTypstMemoryMax({ GITHUB_ACTIONS: 'true' }, 32 * GIB)).toBe('12G');
    expect(resolveTypstMemoryMax({ GITHUB_ACTIONS: 'true' }, 0)).toBe('3G');
    expect(resolveTypstMemoryMax({ GITHUB_ACTIONS: 'true' }, Number.NaN)).toBe('3G');
  });

  it('scales to 75% of host RAM clamped to [3G, 12G] when CI=true', () => {
    expect(resolveTypstMemoryMax({ CI: 'true' }, 16 * GIB)).toBe('12G');
    expect(resolveTypstMemoryMax({ CI: 'true' }, 8 * GIB)).toBe('6G');
    expect(resolveTypstMemoryMax({ CI: 'true' }, 4 * GIB)).toBe('3G');
  });

  it('keeps the 3G workstation default when CI is unset or false', () => {
    expect(resolveTypstMemoryMax({}, 16 * GIB)).toBe('3G');
    expect(resolveTypstMemoryMax({}, 64 * GIB)).toBe('3G');
    expect(resolveTypstMemoryMax({ CI: 'false', GITHUB_ACTIONS: 'false' }, 16 * GIB)).toBe('3G');
  });
});

describe('buildBoundedTypstCommand memory resolution', () => {
  it('uses resolved CI and local memory caps when options.memoryMax is omitted', () => {
    const ghaCmd = buildBoundedTypstCommand('typst', ['compile', 'in.typ', 'out.pdf'], {
      useSystemdScope: true,
      env: { GITHUB_ACTIONS: 'true' },
      totalMemBytes: 16 * GIB,
    });
    expect(ghaCmd.cmd).toBe('systemd-run');
    expect(ghaCmd.args).toContain('MemoryMax=12G');

    const ciCmd = buildBoundedTypstCommand('typst', ['compile', 'in.typ', 'out.pdf'], {
      useSystemdScope: true,
      env: { CI: 'true' },
      totalMemBytes: 16 * GIB,
    });
    expect(ciCmd.args).toContain('MemoryMax=12G');

    const localCmd = buildBoundedTypstCommand('typst', ['compile', 'in.typ', 'out.pdf'], {
      useSystemdScope: true,
      env: {},
      totalMemBytes: 16 * GIB,
    });
    expect(localCmd.args).toContain('MemoryMax=3G');

    const overrideCmd = buildBoundedTypstCommand('typst', ['compile', 'in.typ', 'out.pdf'], {
      useSystemdScope: true,
      env: { GITHUB_ACTIONS: 'true', KINLOOM_TYPST_MEMORY_MAX: '9G' },
      totalMemBytes: 16 * GIB,
    });
    expect(overrideCmd.args).toContain('MemoryMax=9G');
  });
});

describe('formatTypstCgroupOomHint and enrichTypstExecError', () => {
  it('surfaces a diagnostic hint on SIGKILL under a cgroup scope', () => {
    const raw = Object.assign(new Error('Command failed: systemd-run ...'), {
      status: null,
      signal: 'SIGKILL',
      stderr: '',
    });
    const hint = formatTypstCgroupOomHint(raw, '3G');
    expect(hint).toContain('signal SIGKILL');
    expect(hint).toContain('MemoryMax=3G');
    expect(hint).toContain('KINLOOM_TYPST_MEMORY_MAX');

    const enriched = enrichTypstExecError(raw, '3G') as Error & { stderr?: string; signal?: string };
    expect(enriched).toBeInstanceOf(Error);
    expect(enriched.message).toContain('Command failed: systemd-run ...');
    expect(enriched.message).toContain('MemoryMax=3G');
    expect(enriched.message).toContain('KINLOOM_TYPST_MEMORY_MAX');
    expect(enriched.stderr).toBe(hint);
    expect(enriched.signal).toBe('SIGKILL');
    expect(enriched.cause).toBe(raw);
  });

  it('surfaces a diagnostic hint on exit code 137 for both sync status and async code', () => {
    const syncErr = Object.assign(new Error('Command failed'), {
      status: 137,
      signal: null,
      stderr: Buffer.from('Killed\n', 'utf8'),
    });
    const syncEnriched = enrichTypstExecError(syncErr, '12G') as Error & {
      status?: number;
      stderr?: string;
    };
    expect(syncEnriched.message).toContain('exit code 137 (SIGKILL)');
    expect(syncEnriched.message).toContain('MemoryMax=12G');
    expect(syncEnriched.status).toBe(137);
    expect(syncEnriched.stderr).toContain('Killed');
    expect(syncEnriched.stderr).toContain('KINLOOM_TYPST_MEMORY_MAX');

    const asyncErr = Object.assign(new Error('Command failed'), {
      code: 137,
      signal: null,
      stderr: '',
    });
    const asyncEnriched = enrichTypstExecError(asyncErr, '6G') as Error & { code?: number };
    expect(asyncEnriched.message).toContain('exit code 137 (SIGKILL)');
    expect(asyncEnriched.message).toContain('MemoryMax=6G');
    expect(asyncEnriched.code).toBe(137);
  });

  it('surfaces a diagnostic hint on non-zero exit with empty stderr under a cgroup scope', () => {
    const silentErr = Object.assign(new Error('Command failed'), {
      code: 1,
      signal: null,
      stderr: '   \n',
    });
    const hint = formatTypstCgroupOomHint(silentErr, '3G');
    expect(hint).toContain('exit code 1 with empty stderr');
    expect(hint).toContain('MemoryMax=3G');
    expect(hint).toContain('KINLOOM_TYPST_MEMORY_MAX');

    const plainObjectErr = { status: 1, stderr: undefined };
    const enrichedPlain = enrichTypstExecError(plainObjectErr, '3G') as Error;
    expect(enrichedPlain).toBeInstanceOf(Error);
    expect(enrichedPlain.message).toContain('MemoryMax=3G');
  });

  it('does not add an OOM hint for normal compile errors, spawn errnos, unscoped runs, or primitives', () => {
    const compileErr = Object.assign(new Error('Command failed'), {
      status: 1,
      signal: null,
      stderr: 'error: unknown variable: foo\n',
    });
    expect(formatTypstCgroupOomHint(compileErr, '3G')).toBeNull();
    expect(enrichTypstExecError(compileErr, '3G')).toBe(compileErr);

    const compileBufErr = Object.assign(new Error('Command failed'), {
      code: 1,
      signal: null,
      stderr: Buffer.from('error: file not found\n', 'utf8'),
    });
    expect(formatTypstCgroupOomHint(compileBufErr, '3G')).toBeNull();

    const enoentErr = Object.assign(new Error('spawn systemd-run ENOENT'), {
      code: 'ENOENT',
      stderr: '',
    });
    expect(formatTypstCgroupOomHint(enoentErr, '3G')).toBeNull();
    expect(enrichTypstExecError(enoentErr, '3G')).toBe(enoentErr);

    const sigkillErr = Object.assign(new Error('killed'), { signal: 'SIGKILL', stderr: '' });
    expect(formatTypstCgroupOomHint(sigkillErr, null)).toBeNull();
    expect(enrichTypstExecError(sigkillErr, null)).toBe(sigkillErr);

    expect(formatTypstCgroupOomHint(null, '3G')).toBeNull();
    expect(formatTypstCgroupOomHint('raw-error', '3G')).toBeNull();
    expect(enrichTypstExecError('raw-error', '3G')).toBe('raw-error');
  });
});

describe('runTypstSync and runTypstAsync cgroup OOM diagnostics', () => {
  it('leaves unscoped non-zero exits untouched and enriches scoped SIGKILL/137 exits', async () => {
    const lockDir = await mkdtemp(path.join(tmpdir(), 'kinloom-typst-runner-test-'));
    const lockPath = path.join(lockDir, 'typst.lock');
    try {
      let unscopedSyncErr: unknown;
      try {
        runTypstSync(process.execPath, ['-e', 'process.exit(137)'], {
          lockPath,
          useSystemdScope: false,
        });
      } catch (err) {
        unscopedSyncErr = err;
      }
      expect(unscopedSyncErr).toBeInstanceOf(Error);
      expect((unscopedSyncErr as Error).message).not.toContain('KINLOOM_TYPST_MEMORY_MAX');

      let unscopedAsyncErr: unknown;
      try {
        await runTypstAsync(process.execPath, ['-e', 'process.exit(137)'], {
          lockPath,
          useSystemdScope: false,
        });
      } catch (err) {
        unscopedAsyncErr = err;
      }
      expect(unscopedAsyncErr).toBeInstanceOf(Error);
      expect((unscopedAsyncErr as Error).message).not.toContain('KINLOOM_TYPST_MEMORY_MAX');

      if (supportsSystemdMemoryScope()) {
        let scopedSyncErr: unknown;
        try {
          runTypstSync(process.execPath, ['-e', 'process.kill(process.pid, "SIGKILL")'], {
            lockPath,
            useSystemdScope: true,
            memoryMax: '3G',
          });
        } catch (err) {
          scopedSyncErr = err;
        }
        expect(scopedSyncErr).toBeInstanceOf(Error);
        expect((scopedSyncErr as Error).message).toContain('signal SIGKILL');
        expect((scopedSyncErr as Error).message).toContain('MemoryMax=3G');
        expect((scopedSyncErr as Error).message).toContain('KINLOOM_TYPST_MEMORY_MAX');

        let scopedAsyncErr: unknown;
        try {
          await runTypstAsync(process.execPath, ['-e', 'process.exit(137)'], {
            lockPath,
            useSystemdScope: true,
            memoryMax: '4G',
          });
        } catch (err) {
          scopedAsyncErr = err;
        }
        expect(scopedAsyncErr).toBeInstanceOf(Error);
        expect((scopedAsyncErr as Error).message).toContain('exit code 137 (SIGKILL)');
        expect((scopedAsyncErr as Error).message).toContain('MemoryMax=4G');
        expect((scopedAsyncErr as Error).message).toContain('KINLOOM_TYPST_MEMORY_MAX');

        let scopedCompileErr: unknown;
        try {
          await runTypstAsync(
            process.execPath,
            ['-e', 'process.stderr.write("error: bad syntax\\n"); process.exit(1)'],
            {
              lockPath,
              useSystemdScope: true,
              memoryMax: '4G',
            }
          );
        } catch (err) {
          scopedCompileErr = err;
        }
        expect(scopedCompileErr).toBeInstanceOf(Error);
        expect((scopedCompileErr as Error).message).not.toContain('KINLOOM_TYPST_MEMORY_MAX');
      }
    } finally {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }
  });
});

describe('Linux cgroup memory detection and effective RAM resolution', () => {
  it('reads cgroup v2 memory.max, falls back to cgroup v1 on max/missing, and clamps totalmem', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'kinloom-cgroup-test-'));
    try {
      const v2Path = path.join(dir, 'memory.max');
      const v1Path = path.join(dir, 'memory.limit_in_bytes');
      await writeFile(v2Path, `${6 * GIB}\n`, 'utf8');
      await writeFile(v1Path, `${8 * GIB}\n`, 'utf8');

      // Non-linux platforms always return null
      expect(readLinuxCgroupMemoryLimitBytes({ platform: 'darwin', v2Path, v1Path })).toBeNull();

      // Cgroup v2 numeric limit wins over v1
      expect(readLinuxCgroupMemoryLimitBytes({ platform: 'linux', v2Path, v1Path })).toBe(6 * GIB);
      expect(resolveEffectiveTotalMemBytes(64 * GIB, 6 * GIB)).toBe(6 * GIB);
      expect(resolveEffectiveTotalMemBytes(4 * GIB, 6 * GIB)).toBe(4 * GIB);

      // Cgroup v2 'max' falls back to cgroup v1
      await writeFile(v2Path, 'max\n', 'utf8');
      expect(readLinuxCgroupMemoryLimitBytes({ platform: 'linux', v2Path, v1Path })).toBe(8 * GIB);

      // Missing files return null and preserve host RAM
      expect(
        readLinuxCgroupMemoryLimitBytes({
          platform: 'linux',
          v2Path: path.join(dir, 'missing-v2'),
          v1Path: path.join(dir, 'missing-v1'),
        })
      ).toBeNull();
      expect(resolveEffectiveTotalMemBytes(16 * GIB, null)).toBe(16 * GIB);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('resolveTypstConcurrency, resolveTypstSlotMemoryMax, and resolveTypstJobs', () => {
  it('defaults to 1 on <=12 GiB hosts/containers, caps default concurrency at 2 on 16+ GiB hosts, and respects per-slot KINLOOM_TYPST_MEMORY_MAX', () => {
    // <= 12 GiB hosts/containers always default to 1 slot to avoid OOM spikes
    expect(resolveTypstConcurrency({}, 2 * GIB, 8)).toBe(1);
    expect(resolveTypstConcurrency({}, 4 * GIB, 8)).toBe(1);
    expect(resolveTypstConcurrency({}, 6 * GIB, 8)).toBe(1);
    expect(resolveTypstConcurrency({}, 7 * GIB, 8)).toBe(1);
    expect(resolveTypstConcurrency({}, 8 * GIB, 4)).toBe(1);
    expect(resolveTypstConcurrency({}, 12 * GIB, 4)).toBe(1);
    expect(resolveTypstConcurrency({}, 0, 8)).toBe(1);
    expect(resolveTypstConcurrency({}, Number.NaN, 8)).toBe(1);

    // 16+ GiB hosts cap default concurrency at 2 (>=6 GiB/slot on CI) and respect CPU count
    expect(resolveTypstConcurrency({ GITHUB_ACTIONS: 'true' }, 16 * GIB, 4)).toBe(2);
    expect(resolveTypstConcurrency({ GITHUB_ACTIONS: 'true' }, 16 * GIB, 2)).toBe(2);
    expect(resolveTypstConcurrency({ GITHUB_ACTIONS: 'true' }, 16 * GIB, 1)).toBe(1);
    expect(resolveTypstConcurrency({}, 32 * GIB, 8)).toBe(2);

    // Raising KINLOOM_TYPST_MEMORY_MAX as a per-slot cap reduces auto-concurrency instead of dividing back to 3G
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_MEMORY_MAX: '3G' }, 16 * GIB, 8)).toBe(2);
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_MEMORY_MAX: '6G' }, 16 * GIB, 8)).toBe(2);
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_MEMORY_MAX: '9G' }, 16 * GIB, 8)).toBe(1);
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_MEMORY_MAX: '12G' }, 16 * GIB, 8)).toBe(1);
  });

  it('honors positive integer KINLOOM_TYPST_CONCURRENCY overrides and ignores invalid values', () => {
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_CONCURRENCY: '1' }, 32 * GIB, 8)).toBe(1);
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_CONCURRENCY: '3' }, 4 * GIB, 2)).toBe(3);
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_CONCURRENCY: '  2  ' }, 4 * GIB, 1)).toBe(2);
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_CONCURRENCY: '0' }, 16 * GIB, 4)).toBe(2);
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_CONCURRENCY: '-2' }, 16 * GIB, 4)).toBe(2);
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_CONCURRENCY: 'abc' }, 16 * GIB, 4)).toBe(2);
    expect(resolveTypstConcurrency({ KINLOOM_TYPST_CONCURRENCY: '2.5' }, 16 * GIB, 4)).toBe(2);
  });

  it('parses systemd memory strings and computes per-slot MemoryMax without dividing explicit overrides', () => {
    expect(parseSystemdMemoryBytes('3G')).toBe(3 * GIB);
    expect(parseSystemdMemoryBytes('1536M')).toBe(1536 * 1024 ** 2);
    expect(parseSystemdMemoryBytes('2.5GiB')).toBe(Math.floor(2.5 * GIB));
    expect(parseSystemdMemoryBytes('1024K')).toBe(1024 * 1024);
    expect(parseSystemdMemoryBytes('1T')).toBe(1024 ** 4);
    expect(parseSystemdMemoryBytes('50%')).toBeNull();
    expect(parseSystemdMemoryBytes('0G')).toBeNull();

    // Single slot keeps exact resolveTypstMemoryMax behavior
    expect(resolveTypstSlotMemoryMax({}, 16 * GIB, 1)).toBe('3G');
    expect(resolveTypstSlotMemoryMax({ GITHUB_ACTIONS: 'true' }, 16 * GIB, 1)).toBe('12G');
    expect(resolveTypstSlotMemoryMax({ KINLOOM_TYPST_MEMORY_MAX: '8G' }, 16 * GIB, 1)).toBe('8G');

    // Multi-slot keeps >=6G on 16 GiB CI (concurrency=2), caps local workstation per-slot at 3G,
    // and treats KINLOOM_TYPST_MEMORY_MAX as a per-slot cap rather than dividing it.
    expect(resolveTypstSlotMemoryMax({ GITHUB_ACTIONS: 'true' }, 16 * GIB, 2)).toBe('6G');
    expect(resolveTypstSlotMemoryMax({ GITHUB_ACTIONS: 'true' }, 16 * GIB, 4)).toBe('3G');
    expect(resolveTypstSlotMemoryMax({ GITHUB_ACTIONS: 'true' }, 8 * GIB, 2)).toBe('3G');
    expect(resolveTypstSlotMemoryMax({ GITHUB_ACTIONS: 'true' }, 8 * GIB, 4)).toBe('1536M');
    expect(resolveTypstSlotMemoryMax({}, 16 * GIB, 2)).toBe('3G');
    expect(resolveTypstSlotMemoryMax({}, 4 * GIB, 2)).toBe('1536M');
    expect(resolveTypstSlotMemoryMax({ KINLOOM_TYPST_MEMORY_MAX: '10G' }, 16 * GIB, 2)).toBe('10G');
    expect(resolveTypstSlotMemoryMax({ KINLOOM_TYPST_MEMORY_MAX: '12G' }, 16 * GIB, 2)).toBe('12G');
    expect(resolveTypstSlotMemoryMax({ KINLOOM_TYPST_MEMORY_MAX: 'infinity' }, 16 * GIB, 2)).toBe('infinity');
  });

  it('adjusts per-process -j thread counts so concurrent slots do not oversubscribe CPU cores', () => {
    expect(resolveTypstJobs({}, 1, 4)).toBe('2');
    expect(resolveTypstJobs({ KINLOOM_TYPST_JOBS: '4' }, 1, 4)).toBe('4');
    expect(resolveTypstJobs({ KINLOOM_TYPST_JOBS: '2' }, 4, 4)).toBe('1');
    expect(resolveTypstJobs({ KINLOOM_TYPST_JOBS: '2' }, 2, 4)).toBe('2');
    expect(resolveTypstJobs({}, 2, 2)).toBe('1');
    expect(resolveTypstJobs({}, 4, 8)).toBe('2');

    const cmd = buildBoundedTypstCommand('typst', ['compile', 'in.typ', 'out.pdf'], {
      useSystemdScope: true,
      env: { GITHUB_ACTIONS: 'true', KINLOOM_TYPST_JOBS: '2' },
      totalMemBytes: 16 * GIB,
      cpuCount: 4,
      concurrency: 2,
    });
    expect(cmd.cmd).toBe('systemd-run');
    expect(cmd.args).toContain('MemoryMax=6G');
    expect(cmd.args).toContain('-j');
    const jIdx = cmd.args.indexOf('-j');
    expect(cmd.args[jIdx + 1]).toBe('2');
  });
});

describe('host-wide slot semaphore acquisition and stale-slot recovery', () => {
  it('allows up to concurrency slots simultaneously, blocks additional callers until release, and cleans up slot files', async () => {
    const lockDir = await mkdtemp(path.join(tmpdir(), 'kinloom-slot-pool-test-'));
    try {
      const expectedPaths = buildTypstSlotPaths(2, lockDir);
      expect(expectedPaths).toEqual([
        path.join(lockDir, 'kinloom-typst-slot-0.lock'),
        path.join(lockDir, 'kinloom-typst-slot-1.lock'),
      ]);

      const release0 = acquireTypstSlotSync({ lockDir, concurrency: 2 });
      const release1 = await acquireTypstSlotAsync({ lockDir, concurrency: 2 });
      expect(fs.existsSync(expectedPaths[0]!)).toBe(true);
      expect(fs.existsSync(expectedPaths[1]!)).toBe(true);

      // A third caller must time out when all 2 slots are held by a live PID
      await expect(acquireTypstSlotAsync({ lockDir, concurrency: 2, timeoutMs: 120 })).rejects.toThrow(
        /Timed out waiting for Typst execution slot/
      );

      // Release slot 0 asynchronously while a third caller waits
      let acquiredThird = false;
      const waiter = acquireTypstSlotAsync({ lockDir, concurrency: 2, timeoutMs: 2000 }).then((rel) => {
        acquiredThird = true;
        return rel;
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(acquiredThird).toBe(false);
      release0();
      const release2 = await waiter;
      expect(acquiredThird).toBe(true);

      release1();
      release2();
      expect(fs.existsSync(expectedPaths[0]!)).toBe(false);
      expect(fs.existsSync(expectedPaths[1]!)).toBe(false);
    } finally {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }
  });

  it('recovers dead-PID and stale corrupt locks without stealing active live-PID slots or unlinking another owner', async () => {
    const lockDir = await mkdtemp(path.join(tmpdir(), 'kinloom-slot-stale-test-'));
    try {
      const [slot0, slot1] = buildTypstSlotPaths(2, lockDir);
      // Slot 0: dead PID -> should be recovered
      await writeFile(slot0!, '99999999\n0\n', { encoding: 'utf8', mode: 0o600 });
      // Slot 1: live PID (current process) with >20 min mtime -> MUST NOT be stolen
      await writeFile(slot1!, `${process.pid}\n0\nactive-owner-token\n`, { encoding: 'utf8', mode: 0o600 });
      const oldDate = new Date(Date.now() - 20 * 60 * 1000);
      await utimes(slot1!, oldDate, oldDate);

      const relA = acquireTypstSlotSync({ lockDir, concurrency: 2 });
      expect(fs.existsSync(slot0!)).toBe(true);
      // Slot 1 is held by a live PID, so a second caller must NOT steal it even though mtime > 10m
      await expect(acquireTypstSlotAsync({ lockDir, concurrency: 2, timeoutMs: 120 })).rejects.toThrow(
        /Timed out waiting for Typst execution slot/
      );
      expect(fs.readFileSync(slot1!, 'utf8')).toContain('active-owner-token');

      // Replace slot 1 with a corrupt (no valid PID) lock older than 10m -> should be recovered
      await writeFile(slot1!, 'corrupt-lock-without-pid\n', { encoding: 'utf8', mode: 0o600 });
      await utimes(slot1!, oldDate, oldDate);
      const relB = await acquireTypstSlotAsync({ lockDir, concurrency: 2 });
      expect(fs.existsSync(slot1!)).toBe(true);

      // Verify release() does not unlink if another owner replaced the lock file
      const replacementPayload = `${process.pid}\n${Date.now()}\nother-owner\n`;
      await writeFile(slot0!, replacementPayload, { encoding: 'utf8', mode: 0o600 });
      relA();
      expect(fs.existsSync(slot0!)).toBe(true);
      expect(fs.readFileSync(slot0!, 'utf8')).toBe(replacementPayload);

      relB();
      expect(fs.existsSync(slot1!)).toBe(false);
    } finally {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }
  });

  it('aborts waiting slot acquisition and kills running child processes when AbortSignal fires', async () => {
    const lockDir = await mkdtemp(path.join(tmpdir(), 'kinloom-slot-abort-test-'));
    try {
      const release0 = acquireTypstSlotSync({ lockDir, concurrency: 1 });
      const waitController = new AbortController();
      const waitPromise = acquireTypstSlotAsync({
        lockDir,
        concurrency: 1,
        timeoutMs: 10_000,
        signal: waitController.signal,
      });
      waitController.abort(new Error('cancelled-while-waiting'));
      await expect(waitPromise).rejects.toThrow(/cancelled-while-waiting/);
      release0();

      const execController = new AbortController();
      const runPromise = runTypstAsync(
        process.execPath,
        ['-e', 'setTimeout(() => process.stdout.write("never"), 30000)'],
        {
          lockDir,
          concurrency: 1,
          useSystemdScope: false,
          signal: execController.signal,
        }
      );
      setTimeout(() => execController.abort(new Error('cancelled-in-flight')), 30);
      await expect(runPromise).rejects.toThrow();
      // Slot must be released after abort
      for (const p of buildTypstSlotPaths(1, lockDir)) {
        expect(fs.existsSync(p)).toBe(false);
      }
    } finally {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }
  });

  it('runs multiple runTypstAsync invocations concurrently across distinct slots', async () => {
    const lockDir = await mkdtemp(path.join(tmpdir(), 'kinloom-slot-run-async-'));
    try {
      const script = 'setTimeout(() => process.stdout.write("done"), 60)';
      const [r1, r2] = await Promise.all([
        runTypstAsync(process.execPath, ['-e', script], {
          lockDir,
          concurrency: 2,
          useSystemdScope: false,
        }),
        runTypstAsync(process.execPath, ['-e', script], {
          lockDir,
          concurrency: 2,
          useSystemdScope: false,
        }),
      ]);
      expect(r1.stdout).toBe('done');
      expect(r2.stdout).toBe('done');
      for (const p of buildTypstSlotPaths(2, lockDir)) {
        expect(fs.existsSync(p)).toBe(false);
      }
    } finally {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }
  });
});
