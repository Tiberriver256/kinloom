import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { CliValidationError } from '../../errors.js';
import { indexDirectorySha256 } from './shared/mediaFiles.js';

export const DEFAULT_MEDIA_OPTIMIZE_MAX_DIM = 2000;
export const DEFAULT_MEDIA_OPTIMIZE_QUALITY = 88;

export interface MediaOptimizeCommandOptions {
  readonly inputs: readonly string[];
  readonly outDir: string;
  readonly maxDim?: number | undefined;
  readonly quality?: number | undefined;
  readonly dedupDir?: string | undefined;
  readonly json?: boolean | undefined;
}

export interface MediaOptimizeItemBase {
  readonly inputPath: string;
  readonly bytesBefore: number;
  readonly bytesAfter: number;
  readonly widthBefore: number | null;
  readonly heightBefore: number | null;
  readonly widthAfter: number;
  readonly heightAfter: number;
  readonly sha256Before: string;
  readonly sha256After: string;
  readonly exifStripped: boolean;
}

export type MediaOptimizeItemResult =
  | (MediaOptimizeItemBase & {
      readonly status: 'optimized';
      readonly outputPath: string;
    })
  | (MediaOptimizeItemBase & {
      readonly status: 'skipped_duplicate';
      readonly outputPath: null;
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

function writeBufferAtomic(filePath: string, data: Buffer): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const suffix = randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${suffix}`);
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, filePath);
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
      'Missing input image path(s). Usage: `kinloom media optimize <input...> --out-dir <dir> [--max-dim <px>] [--quality <1-100>] [--dedup-dir <dir>] [--json]`.'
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

  let dedupDir: string | null = null;
  let dedupByHash: Map<string, string[]> | null = null;
  const trimmedDedupDir = options.dedupDir?.trim() ?? '';
  if (trimmedDedupDir) {
    dedupDir = path.resolve(trimmedDedupDir);
    const dedupStat = fs.statSync(dedupDir, { throwIfNoEntry: false });
    if (!dedupStat?.isDirectory()) {
      throw new CliValidationError(`Dedup directory does not exist: ${dedupDir}`);
    }
    dedupByHash = indexDirectorySha256(dedupDir);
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

  const items: MediaOptimizeItemResult[] = [];
  let optimizedCount = 0;
  let skippedDuplicateCount = 0;
  let totalBytesBefore = 0;
  let totalBytesAfter = 0;

  for (const { inputPath, outPath } of resolvedInputs) {
    const inputBuf = fs.readFileSync(inputPath);
    const sha256Before = createHash('sha256').update(inputBuf).digest('hex');
    const inputMeta = await sharp(inputBuf, { limitInputPixels: false }).metadata();
    const { data: outputBuf, info: outInfo } = await sharp(inputBuf, { limitInputPixels: false })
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
    totalBytesBefore += inputBuf.byteLength;

    const base: MediaOptimizeItemBase = {
      inputPath,
      bytesBefore: inputBuf.byteLength,
      bytesAfter: outputBuf.byteLength,
      widthBefore: inputMeta.width ?? null,
      heightBefore: inputMeta.height ?? null,
      widthAfter: outInfo.width,
      heightAfter: outInfo.height,
      sha256Before,
      sha256After,
      exifStripped: true,
    };

    const inputMatch = dedupByHash?.get(sha256Before)?.[0];
    const outputMatch = inputMatch === undefined ? dedupByHash?.get(sha256After)?.[0] : undefined;
    const matchedPath = inputMatch ?? outputMatch;

    if (matchedPath !== undefined) {
      skippedDuplicateCount += 1;
      items.push({
        ...base,
        status: 'skipped_duplicate',
        outputPath: null,
        duplicateOf: matchedPath,
        duplicateMatchKind: inputMatch !== undefined ? 'input_sha256' : 'output_sha256',
      });
      continue;
    }

    writeBufferAtomic(outPath, outputBuf);
    optimizedCount += 1;
    totalBytesAfter += outputBuf.byteLength;
    items.push({
      ...base,
      status: 'optimized',
      outputPath: outPath,
    });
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
