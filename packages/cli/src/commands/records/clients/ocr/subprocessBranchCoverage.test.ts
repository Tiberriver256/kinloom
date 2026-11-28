import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultExecFile,
  nextWorkDir,
  resolveExecutable,
  runSubprocessWithTimeout,
} from './subprocess.js';
import { OcrTimeoutError } from './types.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-ocr-subproc-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('ocr subprocess behavioral branch coverage', () => {
  it('generates unique work dirs and resolves executables by explicit path and PATH lookup', () => {
    const dir = makeTempDir();
    const w1 = nextWorkDir(dir, 'ocr');
    const w2 = nextWorkDir(dir, 'ocr');
    expect(w1).not.toBe(w2);

    const fakeBin = path.join(dir, 'fake-tool');
    fs.writeFileSync(fakeBin, '#!/bin/sh\necho ok\n', { mode: 0o755 });

    expect(resolveExecutable(fakeBin, {})).toBe(fakeBin);
    expect(resolveExecutable(path.join(dir, 'missing-tool'), {})).toBeNull();
    expect(resolveExecutable('fake-tool', { PATH: dir })).toBe(fakeBin);
    expect(resolveExecutable('definitely-not-on-path-xyz', { PATH: dir })).toBeNull();
  });

  it('handles execFileImpl success, non-zero exit code, timeout signal, race timeout, and unexpected errors', async () => {
    const ok = await runSubprocessWithTimeout({
      bin: 'mock',
      args: ['--ok'],
      env: {},
      timeoutSeconds: 2,
      fileForError: '/tmp/page.png',
      timeoutLabel: 'OCR',
      execFileImpl: vi.fn().mockResolvedValue({ stdout: Buffer.from('hello'), stderr: Buffer.from('') }),
    });
    expect(ok).toEqual({ exitCode: 0, stdout: 'hello', stderr: '' });

    const nonZero = await runSubprocessWithTimeout({
      bin: 'mock',
      args: [],
      env: {},
      timeoutSeconds: 2,
      fileForError: '/tmp/page.png',
      timeoutLabel: 'OCR',
      execFileImpl: vi.fn().mockRejectedValue({
        code: 2,
        stdout: 'partial',
        stderr: Buffer.from('warn'),
      }),
    });
    expect(nonZero).toEqual({ exitCode: 2, stdout: 'partial', stderr: 'warn' });

    await expect(
      runSubprocessWithTimeout({
        bin: 'mock',
        args: [],
        env: {},
        timeoutSeconds: 2,
        fileForError: '/tmp/page.png',
        timeoutLabel: 'OCR',
        execFileImpl: vi.fn().mockRejectedValue({ killed: true, signal: 'SIGKILL' }),
      })
    ).rejects.toBeInstanceOf(OcrTimeoutError);

    await expect(
      runSubprocessWithTimeout({
        bin: 'mock',
        args: [],
        env: {},
        timeoutSeconds: 0.02,
        fileForError: '/tmp/page.png',
        timeoutLabel: 'OCR',
        execFileImpl: () => new Promise(() => {}),
      })
    ).rejects.toBeInstanceOf(OcrTimeoutError);

    await expect(
      runSubprocessWithTimeout({
        bin: 'mock',
        args: [],
        env: {},
        timeoutSeconds: 2,
        fileForError: '/tmp/page.png',
        timeoutLabel: 'OCR',
        execFileImpl: vi.fn().mockRejectedValue(new Error('ENOENT')),
      })
    ).rejects.toThrow(/ENOENT/);
  });

  it('executes real subprocesses via createDefaultExecFile and spawn path including timeout', async () => {
    const execFn = createDefaultExecFile();
    const res = await execFn(process.execPath, ['-e', 'process.stdout.write("hi")'], {});
    expect(res.stdout.toString('utf8')).toBe('hi');

    await expect(
      execFn(process.execPath, ['-e', 'process.stderr.write("err"); process.exit(3)'], {})
    ).rejects.toThrow();

    const spawned = await runSubprocessWithTimeout({
      bin: process.execPath,
      args: ['-e', 'process.stdout.write("out"); process.stderr.write("err")'],
      env: process.env,
      timeoutSeconds: 5,
      fileForError: '/tmp/page.png',
      timeoutLabel: 'OCR',
    });
    expect(spawned).toEqual({ exitCode: 0, stdout: 'out', stderr: 'err' });

    await expect(
      runSubprocessWithTimeout({
        bin: process.execPath,
        args: ['-e', 'setTimeout(() => {}, 5000)'],
        env: process.env,
        timeoutSeconds: 0.05,
        fileForError: '/tmp/page.png',
        timeoutLabel: 'OCR',
      })
    ).rejects.toBeInstanceOf(OcrTimeoutError);
  });
});
