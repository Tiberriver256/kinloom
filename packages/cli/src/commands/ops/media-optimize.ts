import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { CliValidationError } from '../../errors.js';
import { runWithConcurrency } from '../records/runtime/primitives.js';
import { inspectImageBuffer } from './shared/imageHeader.js';
import { createDirectorySizeDedupIndex, type DirectorySizeDedupIndex } from './shared/mediaFiles.js';

export const DEFAULT_MEDIA_OPTIMIZE_MAX_DIM = 2000;
export const DEFAULT_MEDIA_OPTIMIZE_QUALITY = 88;
export const DEFAULT_MEDIA_OPTIMIZE_MAX_CONCURRENCY = 4;
export const MAX_MEDIA_OPTIMIZE_CONCURRENCY = 16;

export interface MediaOptimizeCommandOptions {
  readonly inputs: readonly string[];
  readonly outDir: string;
  readonly maxDim?: number | undefined;
  readonly quality?: number | undefined;
  readonly dedupDir?: string | undefined;
  readonly concurrency?: number | undefined;
  readonly json?: boolean | undefined;
}

export interface MediaOptimizeItemBase {
  readonly inputPath: string;
  readonly bytesBefore: number;
  readonly widthBefore: number | null;
  readonly heightBefore: number | null;
  readonly sha256Before: string;
  readonly exifStripped: boolean;
}

export type MediaOptimizeItemResult =
  | (MediaOptimizeItemBase & {
      readonly status: 'optimized';
      readonly outputPath: string;
      readonly bytesAfter: number;
      readonly widthAfter: number;
      readonly heightAfter: number;
      readonly sha256After: string;
    })
  | (MediaOptimizeItemBase & {
      readonly status: 'skipped_duplicate';
      readonly outputPath: null;
      readonly bytesAfter: number;
      readonly widthAfter: number;
      readonly heightAfter: number;
      readonly sha256After: string;
      readonly duplicateOf: string;
      readonly duplicateMatchKind: 'input_sha256' | 'output_sha256';
    });

export interface MediaOptimizeCommandResult {
  readonly ok: true;
  readonly outDir: string;
  readonly maxDim: number;
  readonly quality: number;
  readonly dedupDir: string | null;
  readonly totalInputs: number;
  readonly optimizedCount: number;
  readonly skippedDuplicateCount: number;
  readonly totalBytesBefore: number;
  readonly totalBytesAfter: number;
  readonly items: readonly MediaOptimizeItemResult[];
  readonly rendered: string;
}

async function writeBufferAtomic(filePath: string, data: Buffer): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const suffix = randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${suffix}`);
  try {
    await fs.promises.writeFile(tmpPath, data);
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export function formatMediaOptimizeTextReport(result: Omit<MediaOptimizeCommandResult, 'rendered'>): string {
  const lines: string[] = [
    `Media optimize OK: inputs=${result.totalInputs}, optimized=${result.optimizedCount}, skipped_duplicates=${result.skippedDuplicateCount}, maxDim=${result.maxDim}, quality=${result.quality}`,
  ];
  for (const item of result.items) {
    const baseName = path.basename(item.inputPath);
    if (item.status === 'skipped_duplicate') {
      lines.push(
        `  SKIP [duplicate:${item.duplicateMatchKind}] ${baseName} -> matches ${item.duplicateOf} (sha256=${item.sha256Before.slice(0, 12)})`
      );
    } else {
      lines.push(
        `  OK ${baseName} -> ${item.outputPath} (${item.widthAfter}x${item.heightAfter}, ${item.bytesBefore} -> ${item.bytesAfter} bytes, sha256=${item.sha256After.slice(0, 12)})`
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

export async function runMediaOptimizeCommand(
  options: MediaOptimizeCommandOptions
): Promise<MediaOptimizeCommandResult> {
  const rawInputs = options.inputs.map((item) => item.trim()).filter((item) => item.length > 0);
  if (rawInputs.length === 0) {
    throw new CliValidationError(
      'Missing input image path(s). Usage: `kinloom media optimize <input...> --out-dir <dir> [--max-dim <px>] [--quality <1-100>] [--dedup-dir <dir>] [--concurrency <1-16>] [--json]`.'
    );
  }

  const trimmedOutDir = options.outDir.trim();
  if (!trimmedOutDir) {
    throw new CliValidationError('Missing required option `--out-dir <dir>`.');
  }
  const outDir = path.resolve(trimmedOutDir);

  const maxDim = options.maxDim ?? DEFAULT_MEDIA_OPTIMIZE_MAX_DIM;
  if (!Number.isInteger(maxDim) || maxDim < 1) {
    throw new CliValidationError('Option `--max-dim` must be a positive integer.');
  }

  const quality = options.quality ?? DEFAULT_MEDIA_OPTIMIZE_QUALITY;
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
    throw new CliValidationError('Option `--quality` must be an integer between 1 and 100.');
  }

  const concurrency =
    options.concurrency ??
    Math.min(DEFAULT_MEDIA_OPTIMIZE_MAX_CONCURRENCY, Math.max(1, os.availableParallelism()));
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_MEDIA_OPTIMIZE_CONCURRENCY) {
    throw new CliValidationError(
      `Option \`--concurrency\` must be an integer between 1 and ${MAX_MEDIA_OPTIMIZE_CONCURRENCY}.`
    );
  }

  let dedupDir: string | null = null;
  let dedupIndex: DirectorySizeDedupIndex | null = null;
  const trimmedDedupDir = options.dedupDir?.trim() ?? '';
  if (trimmedDedupDir) {
    dedupDir = path.resolve(trimmedDedupDir);
    const dedupStat = fs.statSync(dedupDir, { throwIfNoEntry: false });
    if (!dedupStat?.isDirectory()) {
      throw new CliValidationError(`Dedup directory does not exist: ${dedupDir}`);
    }
    dedupIndex = createDirectorySizeDedupIndex(dedupDir);
  }

  const resolvedInputs: Array<{ inputPath: string; outPath: string }> = [];
  const seenOutPaths = new Set<string>();
  for (const rawInput of rawInputs) {
    const inputPath = path.resolve(rawInput);
    const stat = fs.statSync(inputPath, { throwIfNoEntry: false });
    if (!stat?.isFile()) {
      throw new CliValidationError(`Input image file does not exist: ${inputPath}`);
    }
    const stem = path.parse(inputPath).name;
    const outPath = path.join(outDir, `${stem}.jpg`);
    if (seenOutPaths.has(outPath)) {
      throw new CliValidationError(
        `Output filename collision: multiple inputs map to '${outPath}'. Rename one input or process separately.`
      );
    }
    seenOutPaths.add(outPath);
    resolvedInputs.push({ inputPath, outPath });
  }

  if (typeof sharp.cache === 'function') {
    sharp.cache(false);
  }

  const items = await runWithConcurrency(
    resolvedInputs,
    concurrency,
    async ({ inputPath, outPath }): Promise<MediaOptimizeItemResult> => {
      const inputBuf = await fs.promises.readFile(inputPath);
      const sha256Before = createHash('sha256').update(inputBuf).digest('hex');
      const header = inspectImageBuffer(inputBuf);
      const headerWidth = header.valid && header.width !== null && header.width > 0 ? header.width : null;
      const headerHeight = header.valid && header.height !== null && header.height > 0 ? header.height : null;

      const inputMatch = dedupIndex?.findMatchBySizeAndSha256(inputBuf.byteLength, sha256Before);
      if (inputMatch !== undefined && headerWidth !== null && headerHeight !== null) {
        return {
          inputPath,
          bytesBefore: inputBuf.byteLength,
          bytesAfter: inputBuf.byteLength,
          widthBefore: headerWidth,
          heightBefore: headerHeight,
          widthAfter: headerWidth,
          heightAfter: headerHeight,
          sha256Before,
          sha256After: sha256Before,
          exifStripped: true,
          status: 'skipped_duplicate',
          outputPath: null,
          duplicateOf: inputMatch,
          duplicateMatchKind: 'input_sha256',
        };
      }

      const inputMeta =
        headerWidth !== null && headerHeight !== null ? null : await sharp(inputBuf).metadata();
      const widthBefore = headerWidth ?? inputMeta?.width ?? null;
      const heightBefore = headerHeight ?? inputMeta?.height ?? null;
      const { data: outputBuf, info: outInfo } = await sharp(inputBuf)
        .rotate()
        .resize({
          width: maxDim,
          height: maxDim,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .toColorspace('srgb')
        .jpeg({ quality })
        .toBuffer({ resolveWithObject: true });

      const sha256After = createHash('sha256').update(outputBuf).digest('hex');
      const outputMatch = dedupIndex?.findMatchBySizeAndSha256(outputBuf.byteLength, sha256After);
      const duplicateOf = inputMatch ?? outputMatch;

      if (duplicateOf !== undefined) {
        return {
          inputPath,
          bytesBefore: inputBuf.byteLength,
          bytesAfter: outputBuf.byteLength,
          widthBefore,
          heightBefore,
          widthAfter: outInfo.width,
          heightAfter: outInfo.height,
          sha256Before,
          sha256After,
          exifStripped: true,
          status: 'skipped_duplicate',
          outputPath: null,
          duplicateOf,
          duplicateMatchKind: inputMatch !== undefined ? 'input_sha256' : 'output_sha256',
        };
      }

      await writeBufferAtomic(outPath, outputBuf);
      return {
        inputPath,
        bytesBefore: inputBuf.byteLength,
        bytesAfter: outputBuf.byteLength,
        widthBefore,
        heightBefore,
        widthAfter: outInfo.width,
        heightAfter: outInfo.height,
        sha256Before,
        sha256After,
        exifStripped: true,
        status: 'optimized',
        outputPath: outPath,
      };
    }
  );

  let optimizedCount = 0;
  let skippedDuplicateCount = 0;
  let totalBytesBefore = 0;
  let totalBytesAfter = 0;
  for (const item of items) {
    totalBytesBefore += item.bytesBefore;
    if (item.status === 'optimized') {
      optimizedCount += 1;
      totalBytesAfter += item.bytesAfter;
    } else {
      skippedDuplicateCount += 1;
    }
  }

  const baseResult: Omit<MediaOptimizeCommandResult, 'rendered'> = {
    ok: true,
    outDir,
    maxDim,
    quality,
    dedupDir,
    totalInputs: resolvedInputs.length,
    optimizedCount,
    skippedDuplicateCount,
    totalBytesBefore,
    totalBytesAfter,
    items,
  };

  const rendered = options.json
    ? `${JSON.stringify(baseResult, null, 2)}\n`
    : formatMediaOptimizeTextReport(baseResult);

  return {
    ...baseResult,
    rendered,
  };
}
