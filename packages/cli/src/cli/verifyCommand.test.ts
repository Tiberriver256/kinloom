import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CliValidationError, EXIT_ERROR, EXIT_USAGE } from '../errors.js';
import { extractRepoFlagFromArgs, runVerify } from './verifyCommand.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createCaptureIo() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (line: string) => stdout.push(line),
      stderr: (line: string) => stderr.push(line),
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('verifyCommand CLI arg parsing and error handling', () => {
  it('extracts --repo in separated, equals, blank-equals, and fallback forms', () => {
    expect(extractRepoFlagFromArgs(['--repo', '/tmp/archive-a'], '/fallback')).toBe(
      path.resolve('/tmp/archive-a')
    );
    expect(extractRepoFlagFromArgs(['--repo=/tmp/archive-b'], '/fallback')).toBe(
      path.resolve('/tmp/archive-b')
    );
    expect(extractRepoFlagFromArgs(['--repo=   '], '/fallback')).toBe(path.resolve('/fallback'));
    expect(extractRepoFlagFromArgs(['--json'], '/fallback')).toBe(path.resolve('/fallback'));
  });

  it('returns structured JSON errors for invalid flags and archive load errors, and rethrows in text mode', async () => {
    const emptyDir = createTempDir('kinloom-verify-cmd-');

    const badFlagJson = createCaptureIo();
    const badFlagCode = await runVerify(['--unknown-flag', '--json'], {
      cwd: emptyDir,
      io: badFlagJson.io,
    });
    expect(badFlagCode).toBe(EXIT_USAGE);
    expect(JSON.parse(badFlagJson.stdout.join('\n')).error_code).toBe('INVALID_ARGUMENT');

    const badFlagText = createCaptureIo();
    await expect(runVerify(['--unknown-flag'], { cwd: emptyDir, io: badFlagText.io })).rejects.toBeInstanceOf(
      CliValidationError
    );

    // Malformed YAML triggers ArchiveLoadError in both text and --json modes.
    fs.mkdirSync(path.join(emptyDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(emptyDir, 'kinloom.config.yaml'), 'site: [unclosed\n', 'utf8');

    const loadErrText = createCaptureIo();
    const loadErrTextCode = await runVerify(['--repo', emptyDir], {
      cwd: emptyDir,
      io: loadErrText.io,
    });
    expect(loadErrTextCode).toBe(EXIT_ERROR);
    expect(loadErrText.stderr.join('\n')).toContain('Verify [FAIL]');

    const loadErrJson = createCaptureIo();
    const loadErrJsonCode = await runVerify(['--repo', emptyDir, '--json'], {
      cwd: emptyDir,
      io: loadErrJson.io,
    });
    expect(loadErrJsonCode).toBe(EXIT_ERROR);
    expect(JSON.parse(loadErrJson.stdout.join('\n')).error_code).toBe('YAML_SYNTAX_ERROR');
  });
});
