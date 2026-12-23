import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../../cli.js';
import { CliValidationError, EXIT_OK, EXIT_USAGE } from '../../errors.js';
import {
  DEFAULT_MEDIA_OPTIMIZE_MAX_DIM,
  DEFAULT_MEDIA_OPTIMIZE_QUALITY,
  type MediaOptimizeCommandResult,
  runMediaOptimizeCommand,
} from './media-optimize.js';
import type { OpsIo } from './telemetry.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  delete process.env['KINLOOM_TELEMETRY_FILE'];
  delete process.env['KINLOOM_TELEMETRY_PARENT'];
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function createCaptureIo(): { io: OpsIo; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    stdout,
    stderr,
  };
}

describe('kinloom media optimize', () => {
  it('auto-orients EXIF images, strips EXIF metadata, caps longest edge, encodes sRGB JPEG, and computes SHA-256 before/after', async () => {
    const tmp = await makeTempDir('kinloom-media-opt-');
    const srcDir = path.join(tmp, 'raw');
    const outDir = path.join(tmp, 'optimized');
    await mkdir(srcDir, { recursive: true });

    // 400x200 JPEG tagged with EXIF Orientation 6 (rotate 90 deg CW -> 200x400) + EXIF Artist tag
    const orientedPath = path.join(srcDir, 'arthur-portrait.jpg');
    const orientedBuf = await sharp({
      create: { width: 400, height: 200, channels: 3, background: { r: 120, g: 80, b: 40 } },
    })
      .withMetadata({ orientation: 6 })
      .withExifMerge({
        IFD0: {
          Artist: 'Synthetic Studio',
        },
      })
      .jpeg({ quality: 95 })
      .toBuffer();
    await writeFile(orientedPath, orientedBuf);
    const beforeMeta = await sharp(orientedPath).metadata();
    expect(beforeMeta.orientation).toBe(6);
    expect(beforeMeta.exif).toBeDefined();

    // Oversized 2400x1200 PNG -> should downscale to 1000x500 when --max-dim 1000
    const largePath = path.join(srcDir, 'clara-census.png');
    const largeBuf = await sharp({
      create: { width: 2400, height: 1200, channels: 3, background: { r: 220, g: 210, b: 190 } },
    })
      .png()
      .toBuffer();
    await writeFile(largePath, largeBuf);

    const result = await runMediaOptimizeCommand({
      inputs: [orientedPath, largePath],
      outDir,
      maxDim: 1000,
      quality: 84,
    });

    expect(result.ok).toBe(true);
    expect(result.maxDim).toBe(1000);
    expect(result.quality).toBe(84);
    expect(result.totalInputs).toBe(2);
    expect(result.optimizedCount).toBe(2);
    expect(result.skippedDuplicateCount).toBe(0);
    expect(result.rendered).toContain('Media optimize OK: inputs=2, optimized=2, skipped_duplicates=0');

    const item0 = result.items[0];
    expect(item0?.status).toBe('optimized');
    if (item0?.status === 'optimized') {
      expect(item0.widthAfter).toBe(200);
      expect(item0.heightAfter).toBe(400);
      expect(item0.exifStripped).toBe(true);
      expect(item0.sha256Before).toBe(createHash('sha256').update(orientedBuf).digest('hex'));
      const outDiskBuf = await readFile(item0.outputPath);
      expect(item0.sha256After).toBe(createHash('sha256').update(outDiskBuf).digest('hex'));
      const outMeta = await sharp(outDiskBuf).metadata();
      expect(outMeta.format).toBe('jpeg');
      expect(outMeta.space).toBe('srgb');
      expect(outMeta.width).toBe(200);
      expect(outMeta.height).toBe(400);
      expect(outMeta.exif).toBeUndefined();
      expect(outMeta.orientation).toBeUndefined();
    }

    const item1 = result.items[1];
    expect(item1?.status).toBe('optimized');
    if (item1?.status === 'optimized') {
      expect(item1.widthBefore).toBe(2400);
      expect(item1.heightBefore).toBe(1200);
      expect(item1.widthAfter).toBe(1000);
      expect(item1.heightAfter).toBe(500);
      expect(path.basename(item1.outputPath)).toBe('clara-census.jpg');
    }
  });

  it('detects and skips exact SHA-256 duplicates in --dedup-dir for both input and optimized output hashes', async () => {
    const tmp = await makeTempDir('kinloom-media-dedup-');
    const srcDir = path.join(tmp, 'incoming');
    const archiveMediaDir = path.join(tmp, 'archive', 'media');
    const outDir = path.join(tmp, 'out');
    await mkdir(srcDir, { recursive: true });
    await mkdir(path.join(archiveMediaDir, 'nested'), { recursive: true });

    const imgA = await sharp({
      create: { width: 320, height: 200, channels: 3, background: { r: 60, g: 90, b: 120 } },
    })
      .png()
      .toBuffer();
    const imgB = await sharp({
      create: { width: 300, height: 240, channels: 3, background: { r: 150, g: 130, b: 100 } },
    })
      .png()
      .toBuffer();
    const imgC = await sharp({
      create: { width: 260, height: 180, channels: 3, background: { r: 80, g: 140, b: 90 } },
    })
      .png()
      .toBuffer();

    const pathA = path.join(srcDir, 'dup-input.png');
    const pathB = path.join(srcDir, 'dup-output.png');
    const pathC = path.join(srcDir, 'fresh-scan.png');
    await writeFile(pathA, imgA);
    await writeFile(pathB, imgB);
    await writeFile(pathC, imgC);

    // Seed archive media with raw copy of imgA (matches input_sha256)
    const existingRawPath = path.join(archiveMediaDir, 'existing-raw.png');
    await writeFile(existingRawPath, imgA);

    // Seed archive media with already-optimized JPEG of imgB (matches output_sha256)
    const preOptDir = path.join(tmp, 'pre-opt');
    const preOpt = await runMediaOptimizeCommand({ inputs: [pathB], outDir: preOptDir });
    const preOptItem = preOpt.items[0];
    expect(preOptItem?.status).toBe('optimized');
    const existingOptPath = path.join(archiveMediaDir, 'nested', 'existing-opt.jpg');
    if (preOptItem?.status === 'optimized') {
      await writeFile(existingOptPath, await readFile(preOptItem.outputPath));
    }

    // Run via CLI with relative paths, --dedup-dir, and --json
    const cap = createCaptureIo();
    const exitCode = await runCli(
      [
        'media',
        'optimize',
        path.relative(tmp, pathA),
        path.relative(tmp, pathB),
        path.relative(tmp, pathC),
        '--out-dir',
        path.relative(tmp, outDir),
        '--dedup-dir',
        path.relative(tmp, archiveMediaDir),
        '--json',
      ],
      { cwd: tmp, io: cap.io }
    );
    expect(exitCode, cap.stderr.join('\n')).toBe(EXIT_OK);

    const parsed = JSON.parse(cap.stdout.join('\n')) as Omit<MediaOptimizeCommandResult, 'rendered'>;
    expect(parsed.maxDim).toBe(DEFAULT_MEDIA_OPTIMIZE_MAX_DIM);
    expect(parsed.quality).toBe(DEFAULT_MEDIA_OPTIMIZE_QUALITY);
    expect(parsed.optimizedCount).toBe(1);
    expect(parsed.skippedDuplicateCount).toBe(2);

    expect(parsed.items[0]).toMatchObject({
      status: 'skipped_duplicate',
      outputPath: null,
      duplicateOf: existingRawPath,
      duplicateMatchKind: 'input_sha256',
    });
    expect(parsed.items[1]).toMatchObject({
      status: 'skipped_duplicate',
      outputPath: null,
      duplicateOf: existingOptPath,
      duplicateMatchKind: 'output_sha256',
    });
    expect(parsed.items[2]).toMatchObject({
      status: 'optimized',
      outputPath: path.join(outDir, 'fresh-scan.jpg'),
    });

    expect(fs.existsSync(path.join(outDir, 'dup-input.jpg'))).toBe(false);
    expect(fs.existsSync(path.join(outDir, 'dup-output.jpg'))).toBe(false);
    expect(fs.existsSync(path.join(outDir, 'fresh-scan.jpg'))).toBe(true);

    // Also verify text output formatting with skipped duplicate lines
    const textRes = await runMediaOptimizeCommand({
      inputs: [pathA],
      outDir,
      dedupDir: archiveMediaDir,
    });
    expect(textRes.rendered).toContain('SKIP [duplicate:input_sha256] dup-input.png');
  });

  it('validates CLI arguments, missing files, invalid bounds, and filename collisions cleanly', async () => {
    const tmp = await makeTempDir('kinloom-media-opt-err-');
    const dirA = path.join(tmp, 'a');
    const dirB = path.join(tmp, 'b');
    const outDir = path.join(tmp, 'out');
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });

    const samplePng = await sharp({
      create: { width: 40, height: 40, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();
    const fileA = path.join(dirA, 'scan.png');
    const fileB = path.join(dirB, 'scan.jpg');
    await writeFile(fileA, samplePng);
    await writeFile(fileB, samplePng);

    await expect(runMediaOptimizeCommand({ inputs: [], outDir })).rejects.toThrow(CliValidationError);
    await expect(runMediaOptimizeCommand({ inputs: [fileA], outDir: '   ' })).rejects.toThrow(/--out-dir/);
    await expect(runMediaOptimizeCommand({ inputs: [fileA], outDir, maxDim: 0 })).rejects.toThrow(
      /--max-dim/
    );
    await expect(runMediaOptimizeCommand({ inputs: [fileA], outDir, quality: 101 })).rejects.toThrow(
      /--quality/
    );
    await expect(
      runMediaOptimizeCommand({ inputs: [path.join(tmp, 'missing.png')], outDir })
    ).rejects.toThrow(/does not exist/);
    await expect(
      runMediaOptimizeCommand({ inputs: [fileA], outDir, dedupDir: path.join(tmp, 'no-such-dir') })
    ).rejects.toThrow(/Dedup directory does not exist/);
    await expect(runMediaOptimizeCommand({ inputs: [fileA, fileB], outDir })).rejects.toThrow(
      /Output filename collision/
    );

    // CLI boundary errors (non-integer --max-dim / --quality, unknown/missing subcommand)
    const badMaxDim = createCaptureIo();
    expect(
      await runCli(['media', 'optimize', fileA, '--out-dir', outDir, '--max-dim', 'abc'], {
        io: badMaxDim.io,
      })
    ).toBe(EXIT_USAGE);
    expect(badMaxDim.stderr.join('\n')).toContain('--max-dim');

    const badQuality = createCaptureIo();
    expect(
      await runCli(['media', 'optimize', fileA, '--out-dir', outDir, '--quality', '12.5'], {
        io: badQuality.io,
      })
    ).toBe(EXIT_USAGE);
    expect(badQuality.stderr.join('\n')).toContain('--quality');

    const badSub = createCaptureIo();
    expect(await runCli(['media', 'unknown'], { io: badSub.io })).toBe(EXIT_USAGE);
    expect(badSub.stderr.join('\n')).toContain('Expected `dedupe` or `optimize`');

    const noSub = createCaptureIo();
    expect(await runCli(['media'], { io: noSub.io })).toBe(EXIT_USAGE);
    expect(noSub.stderr.join('\n')).toContain('Missing media subcommand');

    // Concurrency bounds and CLI validation
    await expect(runMediaOptimizeCommand({ inputs: [fileA], outDir, concurrency: 0 })).rejects.toThrow(
      CliValidationError
    );
    await expect(runMediaOptimizeCommand({ inputs: [fileA], outDir, concurrency: 17 })).rejects.toThrow(
      /--concurrency/
    );
    await expect(runMediaOptimizeCommand({ inputs: [fileA], outDir, concurrency: 1.5 })).rejects.toThrow(
      /--concurrency/
    );

    for (const badVal of ['0', '17', 'abc', '2.5']) {
      const cap = createCaptureIo();
      expect(
        await runCli(['media', 'optimize', fileA, '--out-dir', outDir, '--concurrency', badVal], {
          io: cap.io,
        })
      ).toBe(EXIT_USAGE);
      expect(cap.stderr.join('\n')).toContain('--concurrency');
    }
  });

  it('short-circuits input_sha256 duplicates before calling sharp and returns nullable transcode fields', async () => {
    const tmp = await makeTempDir('kinloom-media-short-circuit-');
    const srcDir = path.join(tmp, 'src');
    const dedupDir = path.join(tmp, 'dedup');
    const outDir = path.join(tmp, 'out');
    await mkdir(srcDir, { recursive: true });
    await mkdir(dedupDir, { recursive: true });

    // Non-image payload that would fail sharp decode if sharp were invoked
    const rawNonImagePayload = Buffer.from('not-a-valid-image-payload-for-sharp-short-circuit');
    const dupNonImagePath = path.join(srcDir, 'corrupt-dup.png');
    const archivedNonImagePath = path.join(dedupDir, 'archived-corrupt.png');
    await writeFile(dupNonImagePath, rawNonImagePayload);
    await writeFile(archivedNonImagePath, rawNonImagePayload);

    const uniquePng = await sharp({
      create: { width: 120, height: 80, channels: 3, background: { r: 40, g: 120, b: 180 } },
    })
      .png()
      .toBuffer();
    const uniquePath = path.join(srcDir, 'unique.png');
    await writeFile(uniquePath, uniquePng);

    // Spy on sharp via isolated module reload to verify zero sharp calls for input_sha256 duplicates
    const sharpSpy = vi.fn((...args: Parameters<typeof sharp>) => sharp(...args));
    vi.resetModules();
    vi.doMock('sharp', () => ({ default: sharpSpy }));
    try {
      const { runMediaOptimizeCommand: runIsolated } = await import('./media-optimize.js');
      const result = await runIsolated({
        inputs: [dupNonImagePath, uniquePath],
        outDir,
        dedupDir,
      });

      expect(result.optimizedCount).toBe(1);
      expect(result.skippedDuplicateCount).toBe(1);
      // Only the 1 unique image should invoke sharp (metadata + transcode = 2 calls; 0 for the duplicate)
      expect(sharpSpy).toHaveBeenCalledTimes(2);

      const dupItem = result.items[0];
      expect(dupItem).toMatchObject({
        inputPath: dupNonImagePath,
        status: 'skipped_duplicate',
        outputPath: null,
        duplicateOf: archivedNonImagePath,
        duplicateMatchKind: 'input_sha256',
        bytesBefore: rawNonImagePayload.byteLength,
        bytesAfter: null,
        widthBefore: null,
        heightBefore: null,
        widthAfter: null,
        heightAfter: null,
        sha256Before: createHash('sha256').update(rawNonImagePayload).digest('hex'),
        sha256After: null,
        exifStripped: false,
      });

      const uniqueItem = result.items[1];
      expect(uniqueItem?.status).toBe('optimized');
      if (uniqueItem?.status === 'optimized') {
        expect(uniqueItem.bytesAfter).toBeGreaterThan(0);
        expect(uniqueItem.widthAfter).toBe(120);
        expect(uniqueItem.heightAfter).toBe(80);
        expect(uniqueItem.sha256After).toMatch(/^[0-9a-f]{64}$/);
        expect(uniqueItem.exifStripped).toBe(true);
      }

      expect(result.totalBytesBefore).toBe(rawNonImagePayload.byteLength + uniquePng.byteLength);
      expect(result.totalBytesAfter).toBe(uniqueItem?.status === 'optimized' ? uniqueItem.bytesAfter : -1);
    } finally {
      vi.doUnmock('sharp');
      vi.resetModules();
    }
  });

  it('bounds active workers to --concurrency and preserves deterministic input order when later items finish first', async () => {
    const tmp = await makeTempDir('kinloom-media-concurrency-');
    const srcDir = path.join(tmp, 'src');
    const outDir = path.join(tmp, 'out');
    await mkdir(srcDir, { recursive: true });

    const inputs: string[] = [];
    const delaysByPath = new Map<string, number>();
    const delays = [90, 60, 15, 5, 0];
    for (let i = 0; i < delays.length; i += 1) {
      const buf = await sharp({
        create: {
          width: 100 + i * 10,
          height: 80,
          channels: 3,
          background: { r: 20 + i * 30, g: 80, b: 140 },
        },
      })
        .png()
        .toBuffer();
      const filePath = path.join(srcDir, `scan-${String(i).padStart(2, '0')}.png`);
      await writeFile(filePath, buf);
      inputs.push(filePath);
      delaysByPath.set(filePath, delays[i] ?? 0);
    }

    const originalReadFile = fs.promises.readFile.bind(fs.promises);
    let activeWorkers = 0;
    let maxActiveWorkers = 0;
    const completionOrder: string[] = [];

    const readSpy = vi.spyOn(fs.promises, 'readFile').mockImplementation((async (
      targetPath: Parameters<typeof fs.promises.readFile>[0],
      options?: Parameters<typeof fs.promises.readFile>[1]
    ) => {
      const invokeOriginal = () =>
        options === undefined ? originalReadFile(targetPath) : originalReadFile(targetPath, options);
      const key = typeof targetPath === 'string' ? path.resolve(targetPath) : '';
      const delayMs = delaysByPath.get(key);
      if (delayMs === undefined) {
        return invokeOriginal();
      }
      activeWorkers += 1;
      if (activeWorkers > maxActiveWorkers) {
        maxActiveWorkers = activeWorkers;
      }
      try {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const data = await invokeOriginal();
        completionOrder.push(path.basename(key));
        return data;
      } finally {
        activeWorkers -= 1;
      }
    }) as typeof fs.promises.readFile);

    try {
      const cap = createCaptureIo();
      const exitCode = await runCli(
        ['media', 'optimize', ...inputs, '--out-dir', outDir, '--concurrency', '2', '--json'],
        { cwd: tmp, io: cap.io }
      );
      expect(exitCode, cap.stderr.join('\n')).toBe(EXIT_OK);

      expect(maxActiveWorkers).toBe(2);
      // With worker 0 sleeping 90ms and worker 1 sleeping 60ms -> 15ms -> 5ms -> 0ms,
      // scan-01 finishes before scan-00, proving out-of-order completion.
      expect(completionOrder[0]).not.toBe('scan-00.png');

      const parsed = JSON.parse(cap.stdout.join('\n')) as Omit<MediaOptimizeCommandResult, 'rendered'>;
      expect(parsed.optimizedCount).toBe(inputs.length);
      expect(parsed.items.map((item) => item.inputPath)).toEqual(inputs);

      // Also verify text report preserves exact input order
      const textResult = await runMediaOptimizeCommand({ inputs, outDir, concurrency: 2 });
      const okLines = textResult.rendered.trim().split('\n').slice(1);
      expect(okLines).toHaveLength(inputs.length);
      for (let i = 0; i < inputs.length; i += 1) {
        expect(okLines[i]).toContain(`OK scan-${String(i).padStart(2, '0')}.png ->`);
      }
    } finally {
      readSpy.mockRestore();
    }
  });

  it('cleans up temporary files when atomic write fails', async () => {
    const tmp = await makeTempDir('kinloom-media-cleanup-');
    const srcDir = path.join(tmp, 'src');
    const outDir = path.join(tmp, 'out');
    await mkdir(srcDir, { recursive: true });

    const imgPath = path.join(srcDir, 'photo.png');
    const buf = await sharp({
      create: { width: 80, height: 60, channels: 3, background: { r: 90, g: 90, b: 90 } },
    })
      .png()
      .toBuffer();
    await writeFile(imgPath, buf);

    const renameSpy = vi
      .spyOn(fs.promises, 'rename')
      .mockRejectedValueOnce(new Error('simulated rename failure'));
    try {
      await expect(runMediaOptimizeCommand({ inputs: [imgPath], outDir })).rejects.toThrow(
        'simulated rename failure'
      );
      const leftover = await readdir(outDir);
      expect(leftover).toEqual([]);
    } finally {
      renameSpy.mockRestore();
    }
  });
});
