import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CliValidationError, EXIT_ERROR, EXIT_OK } from '../errors.js';
import {
  bindSignedIntFlags,
  parseOptionalNonNegativeIntFlag,
  parseOptionalStrictIntFlag,
  runMeasuredRenderedCommand,
} from './researchOpsHelpers.js';
import { parseStatusFilter } from './statusCommand.js';
import { extractRepoFlagFromArgs } from './verifyCommand.js';

describe('researchOpsHelpers', () => {
  describe('bindSignedIntFlags', () => {
    it('binds signed integer values for specified flags and leaves other args unchanged', () => {
      expect(
        bindSignedIntFlags(['--limit', '-5', '--depth', '3', '--repo', '-1'], ['--limit', '--depth'])
      ).toEqual(['--limit=-5', '--depth=3', '--repo', '-1']);
      expect(bindSignedIntFlags(['--limit', 'abc', '--limit'], ['--limit'])).toEqual([
        '--limit',
        'abc',
        '--limit',
      ]);
    });
  });

  describe('parseOptionalStrictIntFlag', () => {
    it('parses optional signed integers and rejects non-integers', () => {
      expect(parseOptionalStrictIntFlag(undefined, '--quality')).toBeUndefined();
      expect(parseOptionalStrictIntFlag(' 42 ', '--quality')).toBe(42);
      expect(parseOptionalStrictIntFlag('-1', '--max-dim')).toBe(-1);
      expect(() => parseOptionalStrictIntFlag('1.5', '--concurrency')).toThrowError(
        new CliValidationError('Option `--concurrency` must be an integer.')
      );
    });
  });

  describe('parseOptionalNonNegativeIntFlag', () => {
    it('parses non-negative integers and preserves default or custom error messages', () => {
      expect(parseOptionalNonNegativeIntFlag(undefined, '--depth')).toBeUndefined();
      expect(parseOptionalNonNegativeIntFlag('0', '--depth')).toBe(0);
      expect(parseOptionalNonNegativeIntFlag(' 12 ', '--limit')).toBe(12);
      expect(() => parseOptionalNonNegativeIntFlag('-1', '--depth')).toThrowError(
        new CliValidationError('Option `--depth` must be a non-negative integer.')
      );
      expect(() =>
        parseOptionalNonNegativeIntFlag(
          '-1',
          '--limit',
          'Option `--limit` must be an integer greater than or equal to 0.'
        )
      ).toThrowError(
        new CliValidationError('Option `--limit` must be an integer greater than or equal to 0.')
      );
    });
  });

  describe('runMeasuredRenderedCommand', () => {
    it('writes rendered output, returns custom exit code, and records telemetry metadata', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-research-ops-helpers-'));
      const telemetryFile = path.join(tmpDir, 'calls.jsonl');
      const prevTelemetryFile = process.env['KINLOOM_TELEMETRY_FILE'];
      const prevSuppressed = process.env['KINLOOM_TELEMETRY_PARENT'];
      process.env['KINLOOM_TELEMETRY_FILE'] = telemetryFile;
      delete process.env['KINLOOM_TELEMETRY_PARENT'];

      const stdoutLines: string[] = [];
      const stderrLines: string[] = [];
      const io = {
        stdout: (line: string) => stdoutLines.push(line),
        stderr: (line: string) => stderrLines.push(line),
      };

      try {
        const exitCode = await runMeasuredRenderedCommand(
          io,
          {
            subcmd: 'context --audit',
            personId: 'sidney-jones',
            getExitCode: (res) => (res.ok ? EXIT_OK : EXIT_ERROR),
            getBytesOut: (res) => res.bytesOut,
          },
          async () => ({ rendered: 'hello world\n', ok: false, bytesOut: 99 })
        );

        expect(exitCode).toBe(EXIT_ERROR);
        expect(stdoutLines).toEqual(['hello world']);
        expect(stderrLines).toEqual([]);

        const lines = fs.readFileSync(telemetryFile, 'utf8').trim().split('\n');
        expect(lines).toHaveLength(1);
        const event = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
        expect(event['subcmd']).toBe('context --audit');
        expect(event['person_id']).toBe('sidney-jones');
        expect(event['exit_code']).toBe(EXIT_ERROR);
        expect(event['bytes_out']).toBe(99);
      } finally {
        if (prevTelemetryFile === undefined) {
          delete process.env['KINLOOM_TELEMETRY_FILE'];
        } else {
          process.env['KINLOOM_TELEMETRY_FILE'] = prevTelemetryFile;
        }
        if (prevSuppressed !== undefined) {
          process.env['KINLOOM_TELEMETRY_PARENT'] = prevSuppressed;
        }
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('per-family exported helpers', () => {
    it('extracts --repo flag from args or falls back to cwd', () => {
      expect(extractRepoFlagFromArgs(['--repo', '/tmp/archive'], '/tmp/cwd')).toBe(
        path.resolve('/tmp/archive')
      );
      expect(extractRepoFlagFromArgs(['--repo=/tmp/archive-eq'], '/tmp/cwd')).toBe(
        path.resolve('/tmp/archive-eq')
      );
      expect(extractRepoFlagFromArgs(['--repo=   ', '--json'], '/tmp/cwd')).toBe(path.resolve('/tmp/cwd'));
    });

    it('parses status filter values and rejects invalid values', () => {
      expect(parseStatusFilter(undefined)).toBeUndefined();
      expect(parseStatusFilter(' staged ')).toBe('staged');
      expect(() => parseStatusFilter('unknown')).toThrowError(
        new CliValidationError('Option `--filter` must be `pending`, `staged`, or `done_live`.')
      );
    });
  });
});
