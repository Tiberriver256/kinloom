import fs from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildBoundedTypstCommand,
  enrichTypstExecError,
  formatTypstCgroupOomHint,
  resolveTypstMemoryMax,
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
