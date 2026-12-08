import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../../../cli/runCli.js';
import { createRecordContext, RecordRuntimeError } from '../../runtime/types.js';
import { createFamilySearchCommand, runFamilySearchCommand } from '../familysearch.js';
import { FamilySearchError, normalizeNonZeroExitCode } from './types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createCaptureCtx(options?: { env?: NodeJS.ProcessEnv; cwd?: string; fetchImpl?: typeof fetch }) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = createRecordContext({
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    env: options?.env ?? {},
    cwd: options?.cwd ?? process.cwd(),
    fetchImpl: options?.fetchImpl ?? globalThis.fetch,
    sleepFn: async () => undefined,
    nowMs: () => 1_750_000_000_000,
  });
  return { ctx, stdout, stderr };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('familysearch download exit-code and --out write invariants', () => {
  it('never allows FamilySearchError or RecordRuntimeError with exitCode 0 to exit 0', async () => {
    expect(normalizeNonZeroExitCode(0, 1)).toBe(1);
    expect(normalizeNonZeroExitCode(-3, 2)).toBe(2);
    expect(normalizeNonZeroExitCode(Number.NaN, 1)).toBe(1);
    expect(normalizeNonZeroExitCode(2, 1)).toBe(2);

    const fsErrZero = new FamilySearchError('IMAGE_RESTRICTED', 'Restricted scan', { exitCode: 0 });
    expect(fsErrZero.exitCode).toBe(1);

    const tmpDir = makeTempDir('kinloom-fs-exitcode-');
    const outPath = path.join(tmpDir, 'never-written.jpg');

    // Even if a downstream layer throws a RecordRuntimeError constructed with exitCode 0,
    // createFamilySearchCommand normalizes it to exitCode 1 and emits ok: false JSON.
    const runtimeZeroHandler = createFamilySearchCommand({
      browserFactory: async () => {
        throw new RecordRuntimeError('Simulated zero-exit runtime error', 0);
      },
    });
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };
    const cap = createCaptureCtx({ env, cwd: tmpDir });
    const outcome = await runtimeZeroHandler(
      [
        'download',
        '--ark',
        'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        '--out',
        outPath,
        '--mode',
        'browser',
        '--json',
      ],
      cap.ctx
    );
    expect(outcome.exitCode).toBe(1);
    expect(fs.existsSync(outPath)).toBe(false);
    expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'TRANSPORT_ERROR',
      message: 'Simulated zero-exit runtime error',
    });
  });

  it('exits non-zero when transport throws EPIPE during download instead of swallowing it as exit 0', async () => {
    const tmpDir = makeTempDir('kinloom-fs-epipe-');
    const outPath = path.join(tmpDir, 'epipe-not-written.jpg');

    const epipeHandler = createFamilySearchCommand({
      browserFactory: async () => {
        const err = new Error('write EPIPE broken pipe on bridge socket') as Error & { code?: string };
        err.code = 'EPIPE';
        throw err;
      },
    });
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
    };
    const cap = createCaptureCtx({ env, cwd: tmpDir });
    const outcome = await epipeHandler(
      [
        'download',
        '--ark',
        'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        '--out',
        outPath,
        '--mode',
        'browser',
        '--json',
      ],
      cap.ctx
    );
    expect(outcome.exitCode).toBe(1);
    expect(fs.existsSync(outPath)).toBe(false);
    expect(JSON.parse(cap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'TRANSPORT_ERROR',
    });

    // Broken pipe originating from ctx.io.stdout still exits 0 cleanly (e.g. `--help | head -n 1`).
    const stdoutPipeCap = createCaptureCtx({ env, cwd: tmpDir });
    stdoutPipeCap.ctx.io.stdout = () => {
      const err = new Error('write EPIPE') as Error & { code?: string };
      err.code = 'EPIPE';
      throw err;
    };
    const helpOutcome = await runFamilySearchCommand(['--help'], stdoutPipeCap.ctx);
    expect(helpOutcome.exitCode).toBe(0);
  });

  it('exits non-zero when download receives restricted image, empty 0-byte payload, or unwritable --out target', async () => {
    const tmpDir = makeTempDir('kinloom-fs-dl-fail-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'example-synthetic-token',
    };

    // 1. Restricted 3:1 image ARK via --ark flag exits 1 and does not write --out.
    const restrictedOut = path.join(tmpDir, 'restricted.jpg');
    const restrictedFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          sourceDescriptions: [
            {
              rights: [
                'http://familysearch.org/accessControl?restricted=true&allowDownload=false&authorized=false',
              ],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
      );
    const restrictedCap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: restrictedFetch });
    const restrictedRes = await runFamilySearchCommand(
      [
        'download',
        '--ark',
        'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        '--out',
        restrictedOut,
        '--mode',
        'oauth',
        '--json',
      ],
      restrictedCap.ctx
    );
    expect(restrictedRes.exitCode).toBe(1);
    expect(fs.existsSync(restrictedOut)).toBe(false);
    expect(JSON.parse(restrictedCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'IMAGE_RESTRICTED',
    });

    // 2. HTTP 200 with 0-byte body fails non-zero and does not write --out.
    const emptyOut = path.join(tmpDir, 'empty.jpg');
    const emptyFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/ark:/61903/3:1:')) {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              {
                rights: [
                  'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
                ],
              },
            ],
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-999-00001-00001-1/dist.jpg',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      return new Response(new Uint8Array(0), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    };
    const emptyCap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: emptyFetch });
    const emptyRes = await runFamilySearchCommand(
      [
        'download',
        '--ark',
        'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        '--out',
        emptyOut,
        '--mode',
        'oauth',
        '--json',
      ],
      emptyCap.ctx
    );
    expect(emptyRes.exitCode).toBe(1);
    expect(fs.existsSync(emptyOut)).toBe(false);
    expect(JSON.parse(emptyCap.stdout.join('\n'))).toMatchObject({
      ok: false,
    });

    // 3. When --out points to an existing directory, write fails and CLI exits non-zero (never 0).
    const dirTarget = path.join(tmpDir, 'existing-dir');
    fs.mkdirSync(dirTarget);
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const validFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/ark:/61903/3:1:')) {
        return new Response(
          JSON.stringify({
            sourceDescriptions: [
              {
                rights: [
                  'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
                ],
              },
            ],
            links: {
              'image-stream-image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-999-00001-00001-1/dist.jpg',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/x-gedcomx-v1+json' } }
        );
      }
      return new Response(jpegBytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    };
    const dirCap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: validFetch });
    const dirRes = await runFamilySearchCommand(
      [
        'download',
        '--ark',
        'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        '--out',
        dirTarget,
        '--mode',
        'oauth',
        '--json',
      ],
      dirCap.ctx
    );
    expect(dirRes.exitCode).toBe(1);
    expect(JSON.parse(dirCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'TRANSPORT_ERROR',
    });

    // 4. End-to-end through top-level runCli preserves non-zero exit code on download error.
    const cliStdout: string[] = [];
    const cliStderr: string[] = [];
    const cliOut = path.join(tmpDir, 'cli-restricted.jpg');
    const prevToken = process.env['KINLOOM_FAMILYSEARCH_ACCESS_TOKEN'];
    const prevCfg = process.env['KINLOOM_FAMILYSEARCH_CONFIG_DIR'];
    process.env['KINLOOM_FAMILYSEARCH_ACCESS_TOKEN'] = 'example-synthetic-token';
    process.env['KINLOOM_FAMILYSEARCH_CONFIG_DIR'] = tmpDir;
    try {
      const cliCode = await runCli(
        [
          'familysearch',
          'download',
          '--ark',
          'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
          '--out',
          cliOut,
          '--mode',
          'oauth',
          '--json',
        ],
        {
          io: {
            stdout: (line) => cliStdout.push(line),
            stderr: (line) => cliStderr.push(line),
          },
          cwd: tmpDir,
          fetchImpl: restrictedFetch,
        }
      );
      expect(cliCode).toBe(1);
      expect(fs.existsSync(cliOut)).toBe(false);
      expect(JSON.parse(cliStdout.join('\n'))).toMatchObject({
        ok: false,
        error_code: 'IMAGE_RESTRICTED',
      });
    } finally {
      if (prevToken === undefined) {
        delete process.env['KINLOOM_FAMILYSEARCH_ACCESS_TOKEN'];
      } else {
        process.env['KINLOOM_FAMILYSEARCH_ACCESS_TOKEN'] = prevToken;
      }
      if (prevCfg === undefined) {
        delete process.env['KINLOOM_FAMILYSEARCH_CONFIG_DIR'];
      } else {
        process.env['KINLOOM_FAMILYSEARCH_CONFIG_DIR'] = prevCfg;
      }
    }
  });
});
