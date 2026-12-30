import { describe, expect, it, vi } from 'vitest';
import { parseCommandArgs } from '../../runtime/args.js';
import { createRecordContext } from '../../runtime/types.js';
import { parseFamilySearchArgsOrHelp, STATUS_SPEC } from './commandArgs.js';
import {
  type FamilySearchBatchFailure,
  readFamilySearchRuntimeOptions,
  resolveAuthenticatedTransportFromArgs,
  runFamilySearchBatch,
} from './commandRuntime.js';
import { FamilySearchError, type FamilySearchTransport } from './types.js';

function createCaptureCtx(env: Record<string, string | undefined> = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env,
    cwd: process.cwd(),
    fetchImpl: globalThis.fetch,
    sleepFn: async () => undefined,
    nowMs: () => 1_750_000_000_000,
  });
  return { ctx, stdout, stderr };
}

function createStubTransport(withSession?: FamilySearchTransport['withSession']): FamilySearchTransport {
  return {
    mode: 'oauth',
    env: 'production',
    ...(withSession ? { withSession } : {}),
    verifyStatus: vi.fn(),
    getPerson: vi.fn(),
    getSources: vi.fn(),
    getAncestry: vi.fn(),
    getMemories: vi.fn(),
    downloadMemory: vi.fn(),
    search: vi.fn(),
    getRecord: vi.fn(),
    getFilm: vi.fn(),
    searchCatalog: vi.fn(),
    getCatalogItem: vi.fn(),
  };
}

describe('runFamilySearchBatch', () => {
  it('redacts FamilySearch secrets from caught batch errors and falls back to UNKNOWN_ERROR for non-FamilySearchError values', async () => {
    const { ctx, stdout } = createCaptureCtx();
    const transport = createStubTransport();

    const outcome = await runFamilySearchBatch({
      transport,
      ctx,
      targets: ['T-1', 'T-2', 'T-3', 'T-4'],
      continueOnError: true,
      asJson: true,
      batchLabel: 'Test batch',
      fetchItem: async (target) => {
        if (target === 'T-1') {
          return { label: 'ok-1' };
        }
        if (target === 'T-2') {
          throw new FamilySearchError(
            'NOT_FOUND',
            'Request failed with Authorization: Bearer secret-token-123 and fssessionid=sess-secret-456'
          );
        }
        if (target === 'T-3') {
          throw new Error('Unexpected failure access_token=tok-789');
        }
        throw 'raw string failure Bearer raw-secret-999';
      },
      buildSuccessItem: (target, result) => ({ target, ok: true, result }),
      buildFailureItem: (target, failure) => ({
        target,
        ok: false,
        error_code: failure.errorCode,
        message: failure.message,
      }),
      formatSuccessLines: (result) => [result.label],
      formatFailureLine: (item) => `Item ${item.target}: ERROR [${item.error_code}] ${item.message}`,
    });

    expect(outcome.exitCode).toBe(0);
    const payload = JSON.parse(stdout.join('\n')) as {
      ok: boolean;
      batch: true;
      requested: number;
      succeeded: number;
      failed: number;
      results: Array<
        | { target: string; ok: true; result: { label: string } }
        | { target: string; ok: false; error_code: string; message: string }
      >;
    };

    expect(payload.ok).toBe(true);
    expect(payload.batch).toBe(true);
    expect(payload.requested).toBe(4);
    expect(payload.succeeded).toBe(1);
    expect(payload.failed).toBe(3);

    expect(payload.results[0]).toEqual({ target: 'T-1', ok: true, result: { label: 'ok-1' } });

    const r1 = payload.results[1];
    expect(r1?.ok).toBe(false);
    if (r1 && !r1.ok) {
      expect(r1.error_code).toBe('NOT_FOUND');
      expect(r1.message).not.toContain('secret-token-123');
      expect(r1.message).not.toContain('sess-secret-456');
      expect(r1.message).toContain('[REDACTED]');
    }

    const r2 = payload.results[2];
    expect(r2?.ok).toBe(false);
    if (r2 && !r2.ok) {
      expect(r2.error_code).toBe('UNKNOWN_ERROR');
      expect(r2.message).not.toContain('tok-789');
      expect(r2.message).toContain('[REDACTED]');
    }

    const r3 = payload.results[3];
    expect(r3?.ok).toBe(false);
    if (r3 && !r3.ok) {
      expect(r3.error_code).toBe('UNKNOWN_ERROR');
      expect(r3.message).not.toContain('raw-secret-999');
      expect(r3.message).toContain('[REDACTED]');
    }
  });

  it('preserves pre-parsed failure items in order without calling fetchItem and formats text output', async () => {
    const { ctx, stdout } = createCaptureCtx();
    const withSessionSpy = vi.fn();
    const transport = createStubTransport(async (fn) => {
      withSessionSpy();
      return fn();
    });
    const fetched: string[] = [];

    type Entry =
      | { readonly target: string; readonly failure?: undefined }
      | { readonly target: string; readonly failure: FamilySearchBatchFailure };

    const targets: readonly Entry[] = [
      { target: 'ark:/61903/1:1:AAAA-111' },
      {
        target: 'ark:/61903/3:1:33SQ-GYZ9-123',
        failure: {
          errorCode: 'INVALID_IDENTIFIER',
          message: 'Expected a 1:1 or 1:2 record ARK',
        },
      },
      { target: 'ark:/61903/1:1:BBBB-222' },
    ];

    const outcome = await runFamilySearchBatch({
      transport,
      ctx,
      targets,
      continueOnError: true,
      asJson: false,
      batchLabel: 'Record batch',
      getPreparsedFailure: (entry) => entry.failure,
      fetchItem: async (entry) => {
        fetched.push(entry.target);
        return `Title for ${entry.target}`;
      },
      buildSuccessItem: (entry, result) => ({ target: entry.target, ok: true, result }),
      buildFailureItem: (entry, failure) => ({
        target: entry.target,
        ok: false,
        error_code: failure.errorCode,
        message: failure.message,
      }),
      formatSuccessLines: (result) => [result],
      formatFailureLine: (item) => `Record ${item.target}: ERROR [${item.error_code}] ${item.message}`,
    });

    expect(withSessionSpy).toHaveBeenCalledTimes(1);
    expect(fetched).toEqual(['ark:/61903/1:1:AAAA-111', 'ark:/61903/1:1:BBBB-222']);
    expect(outcome.exitCode).toBe(0);
    expect(stdout.join('\n')).toBe(
      [
        'Record batch: 2/3 succeeded (1 failed)',
        '',
        'Title for ark:/61903/1:1:AAAA-111',
        '',
        'Record ark:/61903/3:1:33SQ-GYZ9-123: ERROR [INVALID_IDENTIFIER] Expected a 1:1 or 1:2 record ARK',
        '',
        'Title for ark:/61903/1:1:BBBB-222',
      ].join('\n')
    );
  });

  it('rethrows fatal batch errors immediately and stops iterating remaining targets', async () => {
    const { ctx } = createCaptureCtx();
    const transport = createStubTransport();
    const visited: string[] = [];

    await expect(
      runFamilySearchBatch({
        transport,
        ctx,
        targets: ['PID-1', 'PID-2', 'PID-3'],
        continueOnError: true,
        asJson: true,
        batchLabel: 'Person batch',
        fetchItem: async (pid) => {
          visited.push(pid);
          if (pid === 'PID-2') {
            throw new FamilySearchError('ANTI_BOT_CHALLENGE', 'Captcha required');
          }
          return pid;
        },
        buildSuccessItem: (pid, result) => ({ target: pid, pid, ok: true, result }),
        buildFailureItem: (pid, failure) => ({
          target: pid,
          pid,
          ok: false,
          error_code: failure.errorCode,
          message: failure.message,
        }),
        formatSuccessLines: (result) => [result],
        formatFailureLine: (item) => `Person ${item.pid}: ERROR [${item.error_code}] ${item.message}`,
      })
    ).rejects.toMatchObject({ errorCode: 'ANTI_BOT_CHALLENGE' });

    expect(visited).toEqual(['PID-1', 'PID-2']);
  });

  it('rethrows non-fatal errors immediately when continueOnError is false', async () => {
    const { ctx } = createCaptureCtx();
    const transport = createStubTransport();
    const visited: string[] = [];

    await expect(
      runFamilySearchBatch({
        transport,
        ctx,
        targets: ['PID-1', 'PID-2'],
        continueOnError: false,
        asJson: true,
        batchLabel: 'Person batch',
        fetchItem: async (pid) => {
          visited.push(pid);
          throw new FamilySearchError('NOT_FOUND', `Missing ${pid}`);
        },
        buildSuccessItem: (pid, result) => ({ target: pid, pid, ok: true, result }),
        buildFailureItem: (pid, failure) => ({
          target: pid,
          pid,
          ok: false,
          error_code: failure.errorCode,
          message: failure.message,
        }),
        formatSuccessLines: (result) => [result],
        formatFailureLine: (item) => `Person ${item.pid}: ERROR [${item.error_code}] ${item.message}`,
      })
    ).rejects.toMatchObject({ errorCode: 'NOT_FOUND' });

    expect(visited).toEqual(['PID-1']);
  });

  it('returns ok: false and exitCode 1 when every target in the batch fails', async () => {
    const { ctx, stdout } = createCaptureCtx();
    const transport = createStubTransport();

    const outcome = await runFamilySearchBatch({
      transport,
      ctx,
      targets: ['PID-1', 'PID-2'],
      continueOnError: true,
      asJson: true,
      batchLabel: 'Sources batch',
      fetchItem: async (pid) => {
        throw new FamilySearchError('NOT_FOUND', `Not found: ${pid}`);
      },
      buildSuccessItem: (pid, result) => ({ target: pid, pid, ok: true, result }),
      buildFailureItem: (pid, failure) => ({
        target: pid,
        pid,
        ok: false,
        error_code: failure.errorCode,
        message: failure.message,
      }),
      formatSuccessLines: (result) => [String(result)],
      formatFailureLine: (item) => `Sources for ${item.pid}: ERROR [${item.error_code}] ${item.message}`,
    });

    expect(outcome.exitCode).toBe(1);
    const payload = JSON.parse(stdout.join('\n')) as {
      ok: boolean;
      requested: number;
      succeeded: number;
      failed: number;
    };
    expect(payload.ok).toBe(false);
    expect(payload.requested).toBe(2);
    expect(payload.succeeded).toBe(0);
    expect(payload.failed).toBe(2);
  });
});

describe('parseFamilySearchArgsOrHelp', () => {
  it('emits formatted usage defaulting options to spec.options when --help is requested', () => {
    const { ctx, stdout } = createCaptureCtx();

    const result = parseFamilySearchArgsOrHelp(
      ['--help'],
      STATUS_SPEC,
      {
        usage:
          'kinloom familysearch status [--mode auto|oauth|browser] [--cdp-url URL|auto] [--verify] [--json]',
        summary: 'Inspect saved FamilySearch session metadata.',
      },
      ctx
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.outcome.exitCode).toBe(0);
      expect(result.outcome.bytesOut).toBeGreaterThan(0);
    }
    const output = stdout.join('\n');
    expect(output).toContain('Usage: kinloom familysearch status');
    expect(output).toContain('Inspect saved FamilySearch session metadata.');
    expect(output).toContain('--verify');
    expect(output).toContain('--cdp-url');
  });

  it('uses explicit usage.options when provided', () => {
    const { ctx, stdout } = createCaptureCtx();

    const result = parseFamilySearchArgsOrHelp(
      ['--help'],
      STATUS_SPEC,
      {
        usage: 'kinloom familysearch status',
        summary: 'Custom options summary.',
        options: [
          {
            key: 'custom',
            kind: 'boolean',
            flags: ['--custom-flag'],
            help: 'Custom help line.',
          },
        ],
      },
      ctx
    );

    expect(result.ok).toBe(false);
    const output = stdout.join('\n');
    expect(output).toContain('--custom-flag');
    expect(output).not.toContain('--verify');
  });

  it('returns parsed args when help is not requested and preserves typo hints on unknown flags', () => {
    const { ctx } = createCaptureCtx();

    const okResult = parseFamilySearchArgsOrHelp(
      ['--mode', 'browser', '--json'],
      STATUS_SPEC,
      {
        usage: 'kinloom familysearch status',
        summary: 'Inspect session.',
      },
      ctx
    );

    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.parsed.values['mode']).toBe('browser');
      expect(okResult.parsed.values['asJson']).toBe(true);
    }

    expect(() =>
      parseFamilySearchArgsOrHelp(
        ['--verfiy'],
        STATUS_SPEC,
        {
          usage: 'kinloom familysearch status',
          summary: 'Inspect session.',
        },
        ctx
      )
    ).toThrowError(FamilySearchError);
  });
});

describe('readFamilySearchRuntimeOptions', () => {
  it('defaults mode to auto, cdpUrl to undefined, and asJson to false', () => {
    const parsed = parseCommandArgs([], { options: [], allowPositionals: false });
    expect(readFamilySearchRuntimeOptions(parsed)).toEqual({
      mode: 'auto',
      cdpUrl: undefined,
      asJson: false,
    });
  });

  it('reads explicit mode, cdpUrl, and asJson flags', () => {
    const parsed = parseCommandArgs(
      ['--mode', 'browser', '--cdp-url', 'http://127.0.0.1:9222', '--json'],
      STATUS_SPEC
    );
    expect(readFamilySearchRuntimeOptions(parsed)).toEqual({
      mode: 'browser',
      cdpUrl: 'http://127.0.0.1:9222',
      asJson: true,
    });
  });
});

describe('resolveAuthenticatedTransportFromArgs', () => {
  it('resolves OAuth transport from environment token, tracks secrets, and returns runtime options', () => {
    const { ctx } = createCaptureCtx({
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'env-test-token-123',
      KINLOOM_FAMILYSEARCH_SESSION_FILE: '/tmp/nonexistent-kinloom-fs-session.json',
    });
    const parsed = parseCommandArgs(['--mode', 'oauth', '--json'], STATUS_SPEC);
    const tracked: (string | undefined)[] = [];

    const resolved = resolveAuthenticatedTransportFromArgs({
      parsed,
      ctx,
      overrides: undefined,
      trackSecret: (secret) => tracked.push(secret),
    });

    expect(resolved.mode).toBe('oauth');
    expect(resolved.cdpUrl).toBeUndefined();
    expect(resolved.asJson).toBe(true);
    expect(resolved.transport.mode).toBe('oauth');
    expect(tracked).toContain('env-test-token-123');
  });

  it('prefers cdpUrlOverride over parsed --cdp-url when resolving browser transport', () => {
    const { ctx } = createCaptureCtx({
      KINLOOM_FAMILYSEARCH_SESSION_FILE: '/tmp/nonexistent-kinloom-fs-session.json',
    });
    const parsed = parseCommandArgs(['--mode', 'browser'], STATUS_SPEC);

    const resolved = resolveAuthenticatedTransportFromArgs({
      parsed,
      cdpUrlOverride: 'http://127.0.0.1:9222',
      ctx,
      overrides: undefined,
      trackSecret: () => undefined,
    });

    expect(resolved.mode).toBe('browser');
    expect(resolved.cdpUrl).toBeUndefined();
    expect(resolved.asJson).toBe(false);
    expect(resolved.transport.mode).toBe('browser');
  });
});
