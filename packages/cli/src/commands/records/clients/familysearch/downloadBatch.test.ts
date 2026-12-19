import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FAMILYSEARCH_GUIDE } from '../../../../guides/records/familysearch.js';
import { createRecordContext } from '../../runtime/types.js';
import { createFamilySearchCommand, runFamilySearchCommand } from '../familysearch.js';
import {
  parseDownloadImageSpec,
  parseMemoryDownloadTarget,
  resolveDownloadTargetsWithImages,
} from './dasFilm.js';
import { buildDownloadOutputFilename, inferDownloadExtension } from './rateLimitAndBinary.js';
import {
  FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE,
  FamilySearchError,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
} from './types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeJpegBytes(tag: number): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, tag & 0xff]);
}

function makePngBytes(tag: number): Buffer {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tag & 0xff]);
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

function jsonResponse(payload: unknown, status = 200, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': contentType },
  });
}

function browserJsonResponse(
  url: string,
  payload: unknown,
  status = 200,
  contentType = 'application/json'
): HeadedBrowserFetchResponse {
  return {
    status,
    url,
    contentType,
    bodyBase64: Buffer.from(JSON.stringify(payload), 'utf8').toString('base64'),
  };
}

function browserBinaryResponse(
  url: string,
  bytes: Buffer,
  contentType = 'image/jpeg',
  status = 200
): HeadedBrowserFetchResponse {
  return {
    status,
    url,
    contentType,
    bodyBase64: bytes.toString('base64'),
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

describe('familysearch download batch parsing and filename helpers', () => {
  it('parses single frames, comma lists, inclusive ranges (a-b and a..b), and deduplicates in order', () => {
    expect(parseDownloadImageSpec('10')).toEqual([10]);
    expect(parseDownloadImageSpec('10, 12, 15')).toEqual([10, 12, 15]);
    expect(parseDownloadImageSpec('15-18')).toEqual([15, 16, 17, 18]);
    expect(parseDownloadImageSpec('10..15')).toEqual([10, 11, 12, 13, 14, 15]);
    expect(parseDownloadImageSpec('10,12,10,15-17,16..18')).toEqual([10, 12, 15, 16, 17, 18]);
    expect(parseDownloadImageSpec('1-25')).toHaveLength(FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE);
  });

  it('rejects empty, malformed, zero, negative, reversed, out-of-range, and >25 image specs', () => {
    const invalidSpecs = [
      '',
      '   ',
      '10,,12',
      '10,',
      '0',
      '-1',
      '0-3',
      'abc',
      '10.5',
      '100001',
      '18-15',
      '15..10',
      '1-26',
      '1-100000',
      '1-20,21-26',
    ];
    for (const spec of invalidSpecs) {
      expect(() => parseDownloadImageSpec(spec)).toThrowError(FamilySearchError);
      try {
        parseDownloadImageSpec(spec);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(FamilySearchError);
        expect((err as FamilySearchError).errorCode).toBe('INVALID_ARGUMENT');
        expect((err as FamilySearchError).exitCode).toBe(2);
      }
    }
  });

  it('resolves bare DGS targets with --images and rejects non-bare or non-DGS targets', () => {
    const resolved = resolveDownloadTargetsWithImages('dgs:9999999', '10,12-13');
    expect(resolved.map((entry) => entry.target)).toEqual([
      'dgs:009999999:10',
      'dgs:009999999:12',
      'dgs:009999999:13',
    ]);

    expect(() => resolveDownloadTargetsWithImages('dgs:009999999.10', '10-12')).toThrow(
      /already specifies a film frame/
    );
    expect(() => resolveDownloadTargetsWithImages('dgs:not-valid', '10-12')).toThrow(
      /Invalid FamilySearch download target/
    );
    expect(() => resolveDownloadTargetsWithImages('ark:/61903/3:1:3Q9M-EXAMPLE-0001', '10-12')).toThrow(
      /only supported for bare DGS targets/
    );
  });

  it('infers canonical extensions and builds deterministic collision-free filenames across all target kinds', () => {
    expect(inferDownloadExtension('image/jpeg; charset=binary')).toBe('.jpg');
    expect(inferDownloadExtension('image/png')).toBe('.png');
    expect(inferDownloadExtension('application/pdf')).toBe('.pdf');
    expect(inferDownloadExtension('application/octet-stream')).toBe('.bin');

    const usedNames = new Set<string>();
    const dgsParsed = parseMemoryDownloadTarget('dgs:009999999:10');
    expect(
      buildDownloadOutputFilename({
        parsedTarget: dgsParsed,
        resolvedIdentity: { dgs_number: '009999999', image_number: 10 },
        ark: null,
        contentType: 'image/jpeg',
        usedNames,
      })
    ).toBe('dgs-009999999-img-0010.jpg');
    expect(
      buildDownloadOutputFilename({
        parsedTarget: dgsParsed,
        resolvedIdentity: { dgs_number: '009999999', image_number: 10 },
        ark: null,
        contentType: 'image/jpeg',
        usedNames,
      })
    ).toBe('dgs-009999999-img-0010-2.jpg');

    expect(
      buildDownloadOutputFilename({
        parsedTarget: parseMemoryDownloadTarget('dgs:009999999.coverA'),
        resolvedIdentity: { dgs_number: '009999999', image_number: null },
        ark: null,
        contentType: 'image/jpeg',
      })
    ).toBe('dgs-009999999-coverA.jpg');

    expect(
      buildDownloadOutputFilename({
        parsedTarget: parseMemoryDownloadTarget('ark:/61903/3:1:3Q9M-EXAMPLE-0001'),
        resolvedIdentity: { dgs_number: null, image_number: null },
        ark: 'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        contentType: 'image/jpeg',
      })
    ).toBe('ark-3-1-3Q9M-EXAMPLE-0001.jpg');

    expect(
      buildDownloadOutputFilename({
        parsedTarget: parseMemoryDownloadTarget('ark:/61903/3:2:9XYZ-EXAMPLE-0002'),
        resolvedIdentity: { dgs_number: null, image_number: null },
        ark: null,
        contentType: 'image/png',
      })
    ).toBe('ark-3-2-9XYZ-EXAMPLE-0002.png');

    expect(
      buildDownloadOutputFilename({
        parsedTarget: parseMemoryDownloadTarget('memory:98765432'),
        resolvedIdentity: { dgs_number: null, image_number: null },
        ark: null,
        contentType: 'application/pdf',
      })
    ).toBe('memory-98765432.pdf');

    expect(
      buildDownloadOutputFilename({
        parsedTarget: parseMemoryDownloadTarget('TH-999-00001-00001-1'),
        resolvedIdentity: { dgs_number: '009999999', image_number: 42 },
        ark: null,
        contentType: 'image/jpeg',
      })
    ).toBe('dgs-009999999-img-0042.jpg');

    expect(
      buildDownloadOutputFilename({
        parsedTarget: parseMemoryDownloadTarget('TH-999-00001-00001-1'),
        resolvedIdentity: { dgs_number: null, image_number: null },
        ark: null,
        contentType: 'image/jpeg',
      })
    ).toBe('apid-TH-999-00001-00001-1.jpg');

    expect(
      buildDownloadOutputFilename({
        parsedTarget: parseMemoryDownloadTarget(
          'https://sg30p0.familysearchcdn.org/service/memories/98765432.jpg'
        ),
        resolvedIdentity: { dgs_number: null, image_number: null },
        ark: null,
        contentType: 'image/jpeg',
        urlHash: 'abcdef123456',
      })
    ).toBe('artifact-abcdef123456.jpg');

    expect(
      buildDownloadOutputFilename({
        parsedTarget: parseMemoryDownloadTarget(
          'https://sg30p0.familysearchcdn.org/service/memories/98765432.jpg'
        ),
        resolvedIdentity: { dgs_number: null, image_number: null },
        ark: null,
        contentType: 'image/jpeg',
        urlHash: '---',
      })
    ).toBe('artifact-item.jpg');
  });
});

describe('familysearch download batch CLI validation and execution', () => {
  it('validates multi-target flags upfront without issuing network calls', async () => {
    const tmpDir = makeTempDir('kinloom-fs-dl-batch-val-');
    const existingFile = path.join(tmpDir, 'already-a-file.txt');
    fs.writeFileSync(existingFile, 'occupied', 'utf8');

    let fetchCalls = 0;
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'example-synthetic-token',
    };
    const countingFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response('unexpected', { status: 500 });
    };

    const runVal = async (args: string[]) => {
      const cap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: countingFetch });
      const outcome = await runFamilySearchCommand(['download', ...args, '--json'], cap.ctx);
      return {
        exitCode: outcome.exitCode,
        json: JSON.parse(cap.stdout.join('\n')) as Record<string, unknown>,
      };
    };

    // Reject --out on multi-target (--images and multi-positional) with message pointing to --out-dir.
    const multiOutImages = await runVal([
      '--dgs',
      '009999999',
      '--images',
      '10-12',
      '--out',
      path.join(tmpDir, 'single.jpg'),
    ]);
    expect(multiOutImages.exitCode).toBe(2);
    expect(multiOutImages.json['error_code']).toBe('INVALID_ARGUMENT');
    expect(String(multiOutImages.json['message'])).toContain('--out-dir');

    const multiOutPos = await runVal([
      'dgs:009999999.10',
      'dgs:009999999.11',
      '--out',
      path.join(tmpDir, 'single.jpg'),
    ]);
    expect(multiOutPos.exitCode).toBe(2);
    expect(multiOutPos.json['error_code']).toBe('INVALID_ARGUMENT');
    expect(String(multiOutPos.json['message'])).toContain('--out-dir');

    // Reject missing --out-dir on multi-target.
    const missingOutDir = await runVal(['dgs:009999999.10', 'dgs:009999999.11']);
    expect(missingOutDir.exitCode).toBe(2);
    expect(missingOutDir.json['error_code']).toBe('INVALID_ARGUMENT');
    expect(String(missingOutDir.json['message'])).toContain('--out-dir');

    // Reject combining --out and --out-dir.
    const bothOut = await runVal([
      'dgs:009999999.10',
      '--out',
      path.join(tmpDir, 'a.jpg'),
      '--out-dir',
      path.join(tmpDir, 'dir'),
    ]);
    expect(bothOut.exitCode).toBe(2);
    expect(bothOut.json['error_code']).toBe('INVALID_ARGUMENT');

    // Reject empty --out-dir and --out-dir pointing to an existing regular file.
    const emptyOutDir = await runVal(['dgs:009999999.10', '--out-dir', '   ']);
    expect(emptyOutDir.exitCode).toBe(2);
    expect(emptyOutDir.json['error_code']).toBe('INVALID_ARGUMENT');

    const fileAsOutDir = await runVal(['dgs:009999999.10', '--out-dir', existingFile]);
    expect(fileAsOutDir.exitCode).toBe(2);
    expect(fileAsOutDir.json['error_code']).toBe('INVALID_ARGUMENT');
    expect(String(fileAsOutDir.json['message'])).toContain('not a directory');

    // Reject combining --image and --images.
    const imageAndImages = await runVal([
      '--dgs',
      '009999999',
      '--image',
      '10',
      '--images',
      '10-12',
      '--out-dir',
      path.join(tmpDir, 'frames'),
    ]);
    expect(imageAndImages.exitCode).toBe(2);
    expect(imageAndImages.json['error_code']).toBe('INVALID_ARGUMENT');

    // Reject --images without target, with --ark, or with multiple positionals.
    const imagesNoTarget = await runVal(['--images', '10-12', '--out-dir', path.join(tmpDir, 'frames')]);
    expect(imagesNoTarget.exitCode).toBe(2);
    expect(imagesNoTarget.json['error_code']).toBe('INVALID_ARGUMENT');

    const imagesWithArk = await runVal([
      '--ark',
      'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
      '--images',
      '10-12',
      '--out-dir',
      path.join(tmpDir, 'frames'),
    ]);
    expect(imagesWithArk.exitCode).toBe(2);
    expect(imagesWithArk.json['error_code']).toBe('INVALID_ARGUMENT');

    const imagesMultiPos = await runVal([
      'dgs:009999999',
      'dgs:009999998',
      '--images',
      '10-12',
      '--out-dir',
      path.join(tmpDir, 'frames'),
    ]);
    expect(imagesMultiPos.exitCode).toBe(2);
    expect(imagesMultiPos.json['error_code']).toBe('INVALID_ARGUMENT');

    // Reject --image with multiple positionals, --offset with multi-target, and >25 positional targets.
    const imageMultiPos = await runVal([
      'dgs:009999999.10',
      'dgs:009999999.11',
      '--image',
      '10',
      '--out-dir',
      path.join(tmpDir, 'frames'),
    ]);
    expect(imageMultiPos.exitCode).toBe(2);
    expect(imageMultiPos.json['error_code']).toBe('INVALID_ARGUMENT');

    const offsetMulti = await runVal([
      'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
      'ark:/61903/3:1:3Q9M-EXAMPLE-0002',
      '--offset',
      '1',
      '--out-dir',
      path.join(tmpDir, 'frames'),
    ]);
    expect(offsetMulti.exitCode).toBe(2);
    expect(offsetMulti.json['error_code']).toBe('INVALID_ARGUMENT');

    const tooManyPos = await runVal([
      ...Array.from({ length: 26 }, (_, idx) => `dgs:009999999.${idx + 1}`),
      '--out-dir',
      path.join(tmpDir, 'frames'),
    ]);
    expect(tooManyPos.exitCode).toBe(2);
    expect(tooManyPos.json['error_code']).toBe('INVALID_ARGUMENT');
    expect(String(tooManyPos.json['message'])).toContain('25');

    // Reject missing both --out and --out-dir on single target.
    const missingDestSingle = await runVal(['dgs:009999999.10']);
    expect(missingDestSingle.exitCode).toBe(2);
    expect(missingDestSingle.json['error_code']).toBe('INVALID_ARGUMENT');

    // Option typo suggestions for new batch flags.
    const typoOutdir = await runVal(['dgs:009999999.10', '--outdir', tmpDir]);
    expect(typoOutdir.exitCode).toBe(2);
    expect(String(typoOutdir.json['message'])).toContain('--out-dir');

    const typoFrames = await runVal(['--dgs', '009999999', '--frames', '1-3', '--out-dir', tmpDir]);
    expect(typoFrames.exitCode).toBe(2);
    expect(String(typoFrames.json['message'])).toContain('--images');

    expect(fetchCalls).toBe(0);
  });

  it('downloads --dgs --images batches over one shared browser session and keeps single-target --out/--out-dir backwards compatible', async () => {
    const tmpDir = makeTempDir('kinloom-fs-dl-batch-browser-');
    let factoryCalls = 0;
    let closeCalls = 0;

    const handler = createFamilySearchCommand({
      browserFactory: async (): Promise<HeadedBrowserHandle> => {
        factoryCalls += 1;
        return {
          kind: 'cdp',
          cdpUrl: 'http://127.0.0.1:9222',
          goto: async (url) => ({ url, html: '<html><body>ok</body></html>' }),
          currentState: async () => ({
            url: 'https://www.familysearch.org/',
            html: '<html><body>ok</body></html>',
          }),
          fetchInContext: async (url) => {
            const decodedUrl = decodeURIComponent(url);
            const frameMatch = /dgs:009999999\.009999999_0*(\d+)/.exec(decodedUrl);
            if (frameMatch?.[1]) {
              const frameNum = Number.parseInt(frameMatch[1], 10);
              const apid = `TH-999-00001-00001-${frameNum}`;
              return browserJsonResponse(url, {
                apid,
                name: `009999999_${String(frameNum).padStart(5, '0')}`,
                order: frameNum,
                permission: 'ThemisPrmAnyone',
                links: {
                  'image-dist': {
                    href: `https://www.familysearch.org/das/v2/${apid}/dist.jpg`,
                  },
                },
              });
            }
            const distMatch = /\/das\/v2\/TH-999-00001-00001-(\d+)\/dist\.jpg/.exec(url);
            if (distMatch?.[1]) {
              const frameNum = Number.parseInt(distMatch[1], 10);
              return browserBinaryResponse(url, makeJpegBytes(frameNum), 'image/jpeg');
            }
            return browserJsonResponse(url, { error: 'not found' }, 404);
          },
          close: async () => {
            closeCalls += 1;
          },
        };
      },
    });

    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
      KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
    };

    // 1. Multi-frame batch via --dgs + --images (including comma-split spacing and inclusive range) shares 1 session.
    const nestedOutDir = path.join(tmpDir, 'nested', 'frames');
    const batchCap = createCaptureCtx({ env, cwd: tmpDir });
    const batchRes = await handler(
      [
        'download',
        '--dgs',
        '9999999',
        '--images',
        '10,',
        '12,14-15',
        '--out-dir',
        nestedOutDir,
        '--concurrency',
        '2',
        '--mode',
        'browser',
        '--json',
      ],
      batchCap.ctx
    );
    expect(batchRes.exitCode).toBe(0);
    expect(factoryCalls).toBe(1);
    expect(closeCalls).toBe(1);

    const batchJson = JSON.parse(batchCap.stdout.join('\n')) as {
      ok: boolean;
      batch: true;
      out_dir: string;
      requested: number;
      succeeded: number;
      failed: number;
      results: Array<{
        target: string;
        ok: true;
        result: {
          output_path: string;
          bytes: number;
          dgs_number: string;
          image_number: number;
        };
      }>;
    };
    expect(batchJson.ok).toBe(true);
    expect(batchJson.batch).toBe(true);
    expect(batchJson.out_dir).toBe(nestedOutDir);
    expect(batchJson.requested).toBe(4);
    expect(batchJson.succeeded).toBe(4);
    expect(batchJson.failed).toBe(0);
    expect(batchJson.results.map((item) => item.target)).toEqual([
      'dgs:009999999:10',
      'dgs:009999999:12',
      'dgs:009999999:14',
      'dgs:009999999:15',
    ]);
    for (const [idx, frameNum] of [10, 12, 14, 15].entries()) {
      const expectedPath = path.join(nestedOutDir, `dgs-009999999-img-00${frameNum}.jpg`);
      expect(batchJson.results[idx]?.result.output_path).toBe(expectedPath);
      expect(batchJson.results[idx]?.result.dgs_number).toBe('009999999');
      expect(batchJson.results[idx]?.result.image_number).toBe(frameNum);
      expect(fs.readFileSync(expectedPath)).toEqual(makeJpegBytes(frameNum));
    }

    // 2. Single-target --out keeps 100% backwards-compatible JSON shape (no batch property).
    const singleOut = path.join(tmpDir, 'single-frame.jpg');
    const singleOutCap = createCaptureCtx({ env, cwd: tmpDir });
    const singleOutRes = await handler(
      ['download', '--dgs', '009999999', '--image', '10', '--out', singleOut, '--mode', 'browser', '--json'],
      singleOutCap.ctx
    );
    expect(singleOutRes.exitCode).toBe(0);
    const singleOutJson = JSON.parse(singleOutCap.stdout.join('\n')) as Record<string, unknown>;
    expect(singleOutJson['batch']).toBeUndefined();
    expect(singleOutJson['ok']).toBe(true);
    expect(singleOutJson['output_path']).toBe(singleOut);
    expect(singleOutJson['dgs_number']).toBe('009999999');
    expect(singleOutJson['image_number']).toBe(10);
    expect(fs.readFileSync(singleOut)).toEqual(makeJpegBytes(10));

    // 3. Single-target --out-dir (and single-frame --images 10) creates directory recursively and keeps single-target JSON shape.
    const singleDir = path.join(tmpDir, 'single-dir', 'deep');
    const singleDirCap = createCaptureCtx({ env, cwd: tmpDir });
    const singleDirRes = await handler(
      [
        'download',
        '--dgs',
        '009999999',
        '--images',
        '10',
        '--out-dir',
        singleDir,
        '--mode',
        'browser',
        '--json',
      ],
      singleDirCap.ctx
    );
    expect(singleDirRes.exitCode).toBe(0);
    const singleDirJson = JSON.parse(singleDirCap.stdout.join('\n')) as Record<string, unknown>;
    const expectedSingleDirPath = path.join(singleDir, 'dgs-009999999-img-0010.jpg');
    expect(singleDirJson['batch']).toBeUndefined();
    expect(singleDirJson['ok']).toBe(true);
    expect(singleDirJson['output_path']).toBe(expectedSingleDirPath);
    expect(fs.readFileSync(expectedSingleDirPath)).toEqual(makeJpegBytes(10));
  });

  it('supports mixed multi-positional targets with bounded concurrency, collision-free filenames, partial failures, all-failed exit 1, and auth/anti-bot aborts', async () => {
    const tmpDir = makeTempDir('kinloom-fs-dl-batch-oauth-');
    const env: NodeJS.ProcessEnv = {
      KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
      KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'example-synthetic-token',
    };

    let activeRequests = 0;
    let peakActiveRequests = 0;
    const requestedUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = decodeURIComponent(String(input));
      requestedUrls.push(url);
      activeRequests += 1;
      peakActiveRequests = Math.max(peakActiveRequests, activeRequests);
      await new Promise((resolve) => setTimeout(resolve, 15));
      try {
        if (url.includes('dgs:009999999.009999999_00010')) {
          return jsonResponse({
            apid: 'TH-999-00001-00001-10',
            name: '009999999_00010',
            order: 10,
            permission: 'ThemisPrmAnyone',
            links: {
              'image-dist': {
                href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-999-00001-00001-10/dist.jpg',
              },
            },
          });
        }
        if (url.includes('TH-999-00001-00001-10/dist.jpg')) {
          return new Response(makeJpegBytes(10), {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          });
        }
        if (url.includes('dgs:009999999.009999999_00011')) {
          return jsonResponse({ message: 'Forbidden' }, 403);
        }
        if (url.includes('dgs:009999999.009999999_00012')) {
          return jsonResponse({ message: 'Not Found' }, 404);
        }
        if (url.includes('dgs:009999999.009999999_00013')) {
          return jsonResponse({ message: 'Unauthorized' }, 401);
        }
        if (url.includes('dgs:009999999.009999999_00014')) {
          return new Response('<html><title>Pardon Our Interruption</title><body>Incapsula</body></html>', {
            status: 403,
            headers: { 'content-type': 'text/html' },
          });
        }
        if (url.includes('/ark:/61903/3:1:3Q9M-EXAMPLE-0001')) {
          return jsonResponse(
            {
              sourceDescriptions: [
                {
                  rights: [
                    'http://familysearch.org/accessControl?restricted=false&allowDownload=true&authorized=true',
                  ],
                },
              ],
              links: {
                'image-stream-image-dist': {
                  href: 'https://sg30p0.familysearch.org/service/records/storage/dascloud/das/v2/TH-999-00001-00001-99/dist.jpg',
                },
              },
            },
            200,
            'application/x-gedcomx-v1+json'
          );
        }
        if (url.includes('TH-999-00001-00001-99/dist.jpg')) {
          return new Response(makeJpegBytes(99), {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          });
        }
        if (url.includes('/platform/memories/memories/98765432')) {
          return jsonResponse(
            {
              sourceDescriptions: [
                {
                  about: 'https://sg30p0.familysearchcdn.org/service/memories/98765432.png',
                },
              ],
            },
            200,
            'application/x-gedcomx-v1+json'
          );
        }
        if (url.includes('familysearchcdn.org/service/memories/98765432.png')) {
          return new Response(makePngBytes(77), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          });
        }
        return jsonResponse({ error: 'unexpected url' }, 404);
      } finally {
        activeRequests -= 1;
      }
    };

    // 1. Mixed multi-positional targets including a duplicate target + concurrency 2.
    const mixedDir = path.join(tmpDir, 'mixed');
    const mixedCap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: mockFetch });
    const mixedRes = await runFamilySearchCommand(
      [
        'download',
        'dgs:009999999.10',
        'ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        'memory:98765432',
        'dgs:009999999.10',
        '--out-dir',
        mixedDir,
        '--concurrency',
        '2',
        '--mode',
        'oauth',
        '--json',
      ],
      mixedCap.ctx
    );
    expect(mixedRes.exitCode).toBe(0);
    expect(peakActiveRequests).toBeLessThanOrEqual(2);
    expect(peakActiveRequests).toBeGreaterThanOrEqual(2);
    const mixedJson = JSON.parse(mixedCap.stdout.join('\n')) as {
      ok: boolean;
      batch: true;
      requested: number;
      succeeded: number;
      failed: number;
      results: Array<{ target: string; ok: true; result: { output_path: string } }>;
    };
    expect(mixedJson.ok).toBe(true);
    expect(mixedJson.requested).toBe(4);
    expect(mixedJson.succeeded).toBe(4);
    expect(mixedJson.failed).toBe(0);
    const writtenPaths = mixedJson.results.map((item) => item.result.output_path);
    expect(new Set(writtenPaths).size).toBe(4);
    expect(fs.readFileSync(path.join(mixedDir, 'dgs-009999999-img-0010.jpg'))).toEqual(makeJpegBytes(10));
    expect(fs.readFileSync(path.join(mixedDir, 'dgs-009999999-img-0010-2.jpg'))).toEqual(makeJpegBytes(10));
    expect(fs.readFileSync(path.join(mixedDir, 'ark-3-1-3Q9M-EXAMPLE-0001.jpg'))).toEqual(makeJpegBytes(99));
    expect(fs.readFileSync(path.join(mixedDir, 'memory-98765432.png'))).toEqual(makePngBytes(77));

    // 2. Partial failure (IMAGE_RESTRICTED + NOT_FOUND + success) exits 0 with structured per-item errors and plain text.
    const partialDir = path.join(tmpDir, 'partial');
    const partialCap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: mockFetch });
    const partialRes = await runFamilySearchCommand(
      [
        'download',
        '--dgs',
        '009999999',
        '--images',
        '10-12',
        '--out-dir',
        partialDir,
        '--mode',
        'oauth',
        '--json',
      ],
      partialCap.ctx
    );
    expect(partialRes.exitCode).toBe(0);
    const partialJson = JSON.parse(partialCap.stdout.join('\n')) as {
      ok: boolean;
      batch: true;
      requested: number;
      succeeded: number;
      failed: number;
      results: Array<
        | { target: string; ok: true; result: { output_path: string } }
        | { target: string; ok: false; error_code: string; message: string }
      >;
    };
    expect(partialJson.ok).toBe(true);
    expect(partialJson.requested).toBe(3);
    expect(partialJson.succeeded).toBe(1);
    expect(partialJson.failed).toBe(2);
    expect(partialJson.results[0]).toMatchObject({ target: 'dgs:009999999:10', ok: true });
    expect(partialJson.results[1]).toMatchObject({
      target: 'dgs:009999999:11',
      ok: false,
      error_code: 'IMAGE_RESTRICTED',
    });
    expect(partialJson.results[2]).toMatchObject({
      target: 'dgs:009999999:12',
      ok: false,
      error_code: 'NOT_FOUND',
    });
    expect(fs.readdirSync(partialDir)).toEqual(['dgs-009999999-img-0010.jpg']);

    // Plain-text batch output renders summary, success line, and error line.
    const textDir = path.join(tmpDir, 'partial-text');
    const textCap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: mockFetch });
    const textRes = await runFamilySearchCommand(
      ['download', '--dgs', '009999999', '--images', '10,11', '--out-dir', textDir, '--mode', 'oauth'],
      textCap.ctx
    );
    expect(textRes.exitCode).toBe(0);
    const textOut = textCap.stdout.join('\n');
    expect(textOut).toContain('Download batch: 1/2 succeeded (1 failed)');
    expect(textOut).toContain('dgs:009999999:10');
    expect(textOut).toContain('ERROR [IMAGE_RESTRICTED]');

    // 3. All-failed batch exits 1 and sets ok: false.
    const allFailDir = path.join(tmpDir, 'all-fail');
    const allFailCap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: mockFetch });
    const allFailRes = await runFamilySearchCommand(
      [
        'download',
        '--dgs',
        '009999999',
        '--images',
        '11,12',
        '--out-dir',
        allFailDir,
        '--mode',
        'oauth',
        '--json',
      ],
      allFailCap.ctx
    );
    expect(allFailRes.exitCode).toBe(1);
    expect(JSON.parse(allFailCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      batch: true,
      requested: 2,
      succeeded: 0,
      failed: 2,
    });
    expect(fs.readdirSync(allFailDir)).toEqual([]);

    // 4. --no-continue-on-error fails fast without fetching subsequent frames.
    requestedUrls.length = 0;
    const failFastDir = path.join(tmpDir, 'fail-fast');
    const failFastCap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: mockFetch });
    const failFastRes = await runFamilySearchCommand(
      [
        'download',
        '--dgs',
        '009999999',
        '--images',
        '11,10',
        '--out-dir',
        failFastDir,
        '--no-continue-on-error',
        '--mode',
        'oauth',
        '--json',
      ],
      failFastCap.ctx
    );
    expect(failFastRes.exitCode).toBe(1);
    expect(JSON.parse(failFastCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'IMAGE_RESTRICTED',
    });
    expect(requestedUrls.some((url) => url.includes('00010'))).toBe(false);

    // 5. SESSION_EXPIRED aborts immediately even with --continue-on-error (concurrency 1 deterministic check).
    requestedUrls.length = 0;
    const expiredCap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: mockFetch });
    const expiredRes = await runFamilySearchCommand(
      [
        'download',
        '--dgs',
        '009999999',
        '--images',
        '13,10',
        '--out-dir',
        path.join(tmpDir, 'expired'),
        '--concurrency',
        '1',
        '--continue-on-error',
        '--mode',
        'oauth',
        '--json',
      ],
      expiredCap.ctx
    );
    expect(expiredRes.exitCode).toBe(1);
    expect(JSON.parse(expiredCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'SESSION_EXPIRED',
    });
    expect(requestedUrls.some((url) => url.includes('00010'))).toBe(false);

    // 6. ANTI_BOT_CHALLENGE aborts immediately even with --continue-on-error.
    requestedUrls.length = 0;
    const wafCap = createCaptureCtx({ env, cwd: tmpDir, fetchImpl: mockFetch });
    const wafRes = await runFamilySearchCommand(
      [
        'download',
        '--dgs',
        '009999999',
        '--images',
        '14,10',
        '--out-dir',
        path.join(tmpDir, 'waf'),
        '--concurrency',
        '1',
        '--continue-on-error',
        '--mode',
        'oauth',
        '--json',
      ],
      wafCap.ctx
    );
    expect(wafRes.exitCode).toBe(1);
    expect(JSON.parse(wafCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'ANTI_BOT_CHALLENGE',
    });
    expect(requestedUrls.some((url) => url.includes('00010'))).toBe(false);

    // 7. BROWSER_UNAVAILABLE aborts immediately on browser batch.
    const unavailableHandler = createFamilySearchCommand({
      browserFactory: async () => {
        throw new FamilySearchError('BROWSER_UNAVAILABLE', 'Chrome CDP endpoint unreachable', {
          exitCode: 1,
        });
      },
    });
    const unavailCap = createCaptureCtx({
      env: {
        KINLOOM_FAMILYSEARCH_CONFIG_DIR: tmpDir,
        KINLOOM_FAMILYSEARCH_CDP_URL: 'http://127.0.0.1:9222',
        KINLOOM_FAMILYSEARCH_NO_BRIDGE: '1',
      },
      cwd: tmpDir,
    });
    const unavailRes = await unavailableHandler(
      [
        'download',
        '--dgs',
        '009999999',
        '--images',
        '10,11',
        '--out-dir',
        path.join(tmpDir, 'unavail'),
        '--mode',
        'browser',
        '--json',
      ],
      unavailCap.ctx
    );
    expect(unavailRes.exitCode).toBe(1);
    expect(JSON.parse(unavailCap.stdout.join('\n'))).toMatchObject({
      ok: false,
      error_code: 'BROWSER_UNAVAILABLE',
    });
  });

  it('documents batch download flags in download --help and embedded FamilySearch guide', async () => {
    const cap = createCaptureCtx();
    const res = await runFamilySearchCommand(['download', '--help'], cap.ctx);
    expect(res.exitCode).toBe(0);
    const helpText = cap.stdout.join('\n');
    expect(helpText).toContain('--out-dir');
    expect(helpText).toContain('--images');
    expect(helpText).toContain('--concurrency');
    expect(helpText).toContain('--continue-on-error');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--out-dir');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--images');
    expect(FAMILYSEARCH_GUIDE.body).toContain('--concurrency');
  });
});
