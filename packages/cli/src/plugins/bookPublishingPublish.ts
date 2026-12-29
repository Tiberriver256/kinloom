import { createHash } from 'node:crypto';
import fs, { existsSync } from 'node:fs';
import { type FileHandle, mkdir, open as openFile, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  type ArchiveBundle,
  type BookIntermediateRepresentation,
  type BookIrFrontispiece,
  type BookIrGazetteerEntry,
  type BookIrVolume,
  compileArchive,
  EPUB_COVER_HEIGHT_PX,
  EPUB_COVER_WIDTH_PX,
  EPUB_IMAGE_MAX_BYTES,
  EPUB_KINDLE_HARD_CAP_BYTES,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import {
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE,
  BOOK_PUBLISHING_BUILD_CHECK_ROUTE,
  BOOK_PUBLISHING_BUNDLE_ROUTE,
  BOOK_PUBLISHING_CI_MEDIA_ROUTE,
  BOOK_TRIM_PRESETS,
  buildEpubBundleZip,
  buildFallbackEpubCoverPng,
  buildShelfCoverSvg,
  compileBookIr,
  computeContinuationTailAdjustments,
  computeCoverDimensionsOffline,
  computeTightenedOpenerBudgetScales,
  type EpubMediaMeasurement,
  type EpubResolvedMediaAsset,
  type EpubSvgPlateRasterizer,
  emitMultiVolumeEpubSetAsync,
  emitTypstCoverFromIr,
  emitTypstVolumeFromIr,
  extractSpilledOpenerColumns,
  INTERIOR_BLEED_IN,
  inchesToPoints,
  inspectPdfPrepress,
  normalizeBookPageCount,
  parseImageBytesDimensions,
  parseTypstPageMapEntries,
  stampPdfPrepressBoxes,
  validateEpubPackageAsync,
} from '@kinloom/server';
import { safeParseArgs } from '../cli/types.js';
import { loadLocalArchiveRepo } from '../commands/dataFiles.js';
import {
  canonicalExtensionForRasterFormat,
  detectRasterFormatFromMagicBytes,
  mimeTypeForRasterFormat,
  rasterFormatForExtension,
} from '../commands/ops/shared/imageHeader.js';
import { type CliExitCode, CliValidationError, EXIT_OK } from '../errors.js';
import type { KinloomCliPluginContext } from '../pluginTypes.js';
import { type RunTypstOptions, resolveTypstConcurrency, runTypstAsync } from './typstRunner.js';

export type TypstCompileFn = (params: {
  readonly typstBin: string;
  readonly inputPath: string;
  readonly outputPath: string;
  readonly rootDir?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}) => Promise<void>;

export type TypstIntrospectFn = (params: {
  readonly typstBin: string;
  readonly typPath: string;
  readonly rootDir?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}) => Promise<{
  readonly chartFolios: Record<string, string>;
  readonly personPages: Record<string, number>;
  readonly layoutReport: unknown;
  readonly totalPages?: number | undefined;
}>;

async function compileWithTypst(
  params: Parameters<TypstCompileFn>[0],
  runOptions?: RunTypstOptions
): Promise<void> {
  const { typstBin, inputPath, outputPath, rootDir, signal } = params;
  const args = rootDir
    ? ['compile', '--root', rootDir, inputPath, outputPath]
    : ['compile', inputPath, outputPath];
  await runTypstAsync(typstBin, args, {
    ...runOptions,
    ...(signal ? { signal } : {}),
    maxBuffer: 64 * 1024 * 1024,
  });
}

export const defaultTypstCompile: TypstCompileFn = async (params) => {
  await compileWithTypst(params);
};

async function queryTypstSingleLabelAsync(
  typstBin: string,
  typPath: string,
  label: string,
  extraArgs: readonly string[],
  runOptions?: RunTypstOptions
): Promise<unknown> {
  try {
    const { stdout } = await runTypstAsync(
      typstBin,
      ['query', typPath, label, '--field', 'value', '--one', ...extraArgs],
      { ...runOptions, maxBuffer: 64 * 1024 * 1024 }
    );
    return JSON.parse(stdout);
  } catch (err) {
    if (runOptions?.signal?.aborted) {
      throw err;
    }
    return [];
  }
}

async function introspectWithTypst(
  params: Parameters<TypstIntrospectFn>[0],
  runOptions?: RunTypstOptions
): Promise<Awaited<ReturnType<TypstIntrospectFn>>> {
  const { typstBin, typPath, rootDir, signal } = params;
  const effectiveRunOptions: RunTypstOptions = {
    ...runOptions,
    ...(signal ? { signal } : {}),
  };
  const extraArgs = ['--input', 'kinloom-stub-images=true', ...(rootDir ? ['--root', rootDir] : [])];
  try {
    const { stdout } = await runTypstAsync(
      typstBin,
      [
        'eval',
        '(pageMap: query(<kinloom-page-map>).first().value, layoutReport: query(<kinloom-layout-report>).first().value, totalPages: query(<kinloom-layout-report>).first().location().page())',
        '--in',
        typPath,
        ...extraArgs,
      ],
      { ...effectiveRunOptions, maxBuffer: 64 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout) as {
      readonly pageMap?: unknown;
      readonly layoutReport?: unknown;
      readonly totalPages?: unknown;
    };
    const { chartFolios, personPages } = parseTypstPageMapEntries(parsed.pageMap);
    const totalPages =
      typeof parsed.totalPages === 'number' && parsed.totalPages > 0 ? parsed.totalPages : undefined;
    return { chartFolios, personPages, layoutReport: parsed.layoutReport ?? [], totalPages };
  } catch (err) {
    if (effectiveRunOptions.signal?.aborted) {
      throw err;
    }
    // Strictly sequential fallback within a single introspection call.
    const rawPageMap = await queryTypstSingleLabelAsync(
      typstBin,
      typPath,
      '<kinloom-page-map>',
      extraArgs,
      effectiveRunOptions
    );
    const rawLayoutReport = await queryTypstSingleLabelAsync(
      typstBin,
      typPath,
      '<kinloom-layout-report>',
      extraArgs,
      effectiveRunOptions
    );
    const { chartFolios, personPages } = parseTypstPageMapEntries(rawPageMap);
    return { chartFolios, personPages, layoutReport: rawLayoutReport };
  }
}

export const defaultTypstIntrospect: TypstIntrospectFn = async (params) => {
  return introspectWithTypst(params);
};

function mimeForExtension(ext: string): string {
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    default:
      return 'image/jpeg';
  }
}

export const PRINT_DPI_MAX_EDGE_PX = 1400;
export const PRINT_DPI_JPEG_QUALITY = 84;
export const PRINT_DPI_PNG_COMPRESSION = 8;
export const PRINT_GAZETTEER_THUMB_MAX_EDGE_PX = 520;
export const PRINT_PORTRAIT_CAMEO_MAX_EDGE_PX = 760;
export const PRINT_INLINE_EXHIBIT_MAX_EDGE_PX = 1200;
export const PRINT_ADAPTIVE_MIN_EDGE_PX = 480;
export const PRINT_THUMB_MIN_EDGE_PX = 320;
/**
 * Upper bound on total decoded raster pixels per compiled Typst volume (~360 MP -> ~1.08 GiB
 * uncompressed RGB pixel cache in Typst 0.15.1), keeping peak RSS well below CI cgroup limits.
 */
export const TYPST_VOLUME_MAX_DECODED_PIXELS = 360_000_000;
export const DEFAULT_LOCAL_MEDIA_STAGE_CONCURRENCY = 4;

export const EPUB_DEFAULT_IMAGE_MAX_EDGE_PX = 1000;
export const EPUB_DEFAULT_IMAGE_QUALITY = 75;
export const EPUB_DEFAULT_MAX_MB = 45;
export const EPUB_PAPER_FLATTEN_BG = { r: 252, g: 249, b: 242 } as const;
const EPUB_COVER_BG = { r: 29, g: 45, b: 68 } as const;

type SharpModuleFn = typeof import('sharp')['default'];

let cachedSharpFn: SharpModuleFn | null | undefined;

async function loadDefaultSharp(): Promise<SharpModuleFn | null> {
  if (cachedSharpFn !== undefined) return cachedSharpFn;
  try {
    const mod = await import('sharp');
    const sharpFn = mod.default;
    sharpFn.cache(false);
    cachedSharpFn = sharpFn;
    return cachedSharpFn;
  } catch {
    cachedSharpFn = null;
    return null;
  }
}

const EPUB_RASTER_OPTIMIZABLE_EXTS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.avif',
  '.tif',
  '.tiff',
]);

export interface StageOptimizedEpubMediaOptions {
  readonly maxEdgePx?: number | undefined;
  readonly quality?: number | undefined;
  readonly maxImageBytes?: number | undefined;
  readonly sharpLoader?: (() => Promise<SharpModuleFn | null>) | undefined;
}

export interface StagedEpubMediaResult {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly sha256: string;
  readonly converted: boolean;
  readonly skipped: boolean;
}

/**
 * Re-encodes any archival raster image (JPEG, PNG, WebP, GIF, AVIF, TIFF) into a Kindle-safe
 * baseline sRGB JPEG (default <= 1000px longest edge, quality 75, flattened onto #FCF9F2 paper
 * so transparent PNGs never turn into black boxes in Kindle Dark Mode, stripped of EXIF/ICC
 * metadata, and zero WebP output).
 */
export async function stageOptimizedEpubMediaBytes(
  rawBytes: Uint8Array,
  ext: string,
  options: StageOptimizedEpubMediaOptions = {}
): Promise<StagedEpubMediaResult> {
  const normExt = ext.toLowerCase();
  const maxEdgePx = Math.max(200, Math.round(options.maxEdgePx ?? EPUB_DEFAULT_IMAGE_MAX_EDGE_PX));
  const quality = Math.max(30, Math.min(95, Math.round(options.quality ?? EPUB_DEFAULT_IMAGE_QUALITY)));
  const maxImageBytes = Math.max(64 * 1024, Math.round(options.maxImageBytes ?? EPUB_IMAGE_MAX_BYTES));
  const sharpLoader = options.sharpLoader ?? loadDefaultSharp;
  const detectedFormat = detectRasterFormatFromMagicBytes(rawBytes);
  const fallbackMime = detectedFormat ? mimeTypeForRasterFormat(detectedFormat) : mimeForExtension(normExt);

  if (!EPUB_RASTER_OPTIMIZABLE_EXTS.has(normExt) && detectedFormat === null) {
    return {
      bytes: rawBytes,
      mediaType: fallbackMime,
      sha256: sha256HexOfBytes(rawBytes),
      converted: false,
      skipped: false,
    };
  }

  const isWebpOrAvif =
    detectedFormat === 'webp' || (detectedFormat === null && (normExt === '.webp' || normExt === '.avif'));

  try {
    const sharpFn = await sharpLoader();
    if (!sharpFn) {
      if (isWebpOrAvif) {
        return { bytes: new Uint8Array(0), mediaType: '', sha256: '', converted: false, skipped: true };
      }
      return {
        bytes: rawBytes,
        mediaType: fallbackMime,
        sha256: sha256HexOfBytes(rawBytes),
        converted: false,
        skipped: false,
      };
    }

    const inputBuf = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    const encodeBaselineJpeg = async (edgePx: number, q: number): Promise<Uint8Array> => {
      const outBuf = await sharpFn(inputBuf, { limitInputPixels: false })
        .rotate()
        .resize({
          width: edgePx,
          height: edgePx,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .flatten({ background: EPUB_PAPER_FLATTEN_BG })
        .toColorspace('srgb')
        .jpeg({
          quality: q,
          progressive: false,
          chromaSubsampling: '4:2:0',
          mozjpeg: false,
        })
        .toBuffer();
      return new Uint8Array(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength);
    };

    let outBytes = await encodeBaselineJpeg(maxEdgePx, quality);
    if (outBytes.byteLength > maxImageBytes) {
      const lowerQuality = Math.max(55, Math.min(quality - 10, 65));
      outBytes = await encodeBaselineJpeg(maxEdgePx, lowerQuality);
    }
    if (outBytes.byteLength > maxImageBytes) {
      const compactEdge = Math.min(maxEdgePx, 800);
      outBytes = await encodeBaselineJpeg(compactEdge, 62);
    }

    return {
      bytes: outBytes,
      mediaType: 'image/jpeg',
      sha256: sha256HexOfBytes(outBytes),
      converted: true,
      skipped: false,
    };
  } catch {
    if (isWebpOrAvif) {
      return { bytes: new Uint8Array(0), mediaType: '', sha256: '', converted: false, skipped: true };
    }
    return {
      bytes: rawBytes,
      mediaType: fallbackMime,
      sha256: sha256HexOfBytes(rawBytes),
      converted: false,
      skipped: false,
    };
  }
}

/**
 * Creates a Sharp-backed SVG plate rasterizer for `emitMultiVolumeEpubSetAsync` so complex
 * pedigree, timeline, and migration-atlas SVGs rasterize cleanly to crisp PNG plates for Kindle KFX.
 */
export function createSharpEpubSvgPlateRasterizer(
  sharpLoader: () => Promise<SharpModuleFn | null> = loadDefaultSharp
): EpubSvgPlateRasterizer {
  return async (svg: string, widthPx: number, _heightPx: number): Promise<EpubResolvedMediaAsset | null> => {
    try {
      const sharpFn = await sharpLoader();
      if (!sharpFn) return null;
      const safeWidth = Number.isFinite(widthPx) && widthPx > 0 ? widthPx : 336;
      const scale = safeWidth <= 64 ? 2 : Math.min(3, Math.max(2, 1200 / safeWidth));
      const targetWidth = Math.min(1200, Math.max(64, Math.round(safeWidth * scale)));
      const density = Math.min(300, Math.max(96, Math.round(72 * scale)));
      const outBuf = await sharpFn(Buffer.from(svg, 'utf8'), {
        density,
        limitInputPixels: false,
      })
        .resize({ width: targetWidth })
        .flatten({ background: EPUB_PAPER_FLATTEN_BG })
        .toColorspace('srgb')
        .png({ compressionLevel: 9 })
        .toBuffer();
      const bytes = new Uint8Array(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength);
      if (bytes.byteLength < 24 || detectRasterFormatFromMagicBytes(bytes) !== 'png') {
        return null;
      }
      return {
        bytes,
        mediaType: 'image/png',
        sha256: sha256HexOfBytes(bytes),
      };
    } catch {
      return null;
    }
  };
}

/**
 * Rasterizes the 1000x1600 EPUB shelf cover SVG into a baseline sRGB JPEG (or falls back to
 * a deterministic 1000x1600 PNG cover when Sharp is unavailable).
 */
export async function rasterizeEpubShelfCoverJpeg(
  svg: string,
  sharpLoader: () => Promise<SharpModuleFn | null> = loadDefaultSharp
): Promise<EpubResolvedMediaAsset> {
  try {
    const sharpFn = await sharpLoader();
    if (sharpFn) {
      const outBuf = await sharpFn(Buffer.from(svg, 'utf8'), {
        density: 144,
        limitInputPixels: false,
      })
        .resize(EPUB_COVER_WIDTH_PX, EPUB_COVER_HEIGHT_PX, { fit: 'fill' })
        .flatten({ background: EPUB_COVER_BG })
        .toColorspace('srgb')
        .jpeg({ quality: 84, progressive: false, chromaSubsampling: '4:2:0', mozjpeg: false })
        .toBuffer();
      const bytes = new Uint8Array(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength);
      if (detectRasterFormatFromMagicBytes(bytes) === 'jpeg') {
        return {
          bytes,
          mediaType: 'image/jpeg',
          sha256: sha256HexOfBytes(bytes),
        };
      }
    }
  } catch {
    // Fall back to deterministic PNG cover below.
  }
  const fallbackBytes = buildFallbackEpubCoverPng(EPUB_COVER_WIDTH_PX, EPUB_COVER_HEIGHT_PX);
  return {
    bytes: fallbackBytes,
    mediaType: 'image/png',
    sha256: sha256HexOfBytes(fallbackBytes),
  };
}

/**
 * Resolves local archive media search roots in priority order so `--repo` builds locate images
 * across `mediaDir` overrides, `archive-media/` (with `media/` and `sources/`), `public/`, and repo root.
 */
export function resolveLocalArchiveMediaSearchDirs(
  repoDir: string,
  explicitMediaDir?: string | undefined
): readonly string[] {
  const candidates: string[] = [];
  const pushIfDir = (dirPath: string): void => {
    const resolved = path.resolve(dirPath);
    if (!candidates.includes(resolved) && existsSync(resolved)) {
      candidates.push(resolved);
    }
  };
  if (explicitMediaDir?.trim()) {
    pushIfDir(explicitMediaDir.trim());
  }
  pushIfDir(path.join(repoDir, 'archive-media'));
  pushIfDir(path.join(repoDir, 'public'));
  pushIfDir(repoDir);
  return candidates;
}

/**
 * Resolves a single `/media/...` or `/sources/...` archive reference against ordered local
 * media search directories while preventing directory traversal outside each search root.
 */
export function resolveLocalArchiveMediaSourcePath(
  fileRef: string,
  searchDirs: readonly string[]
): string | null {
  const cleanRef = stripQueryAndHash(fileRef.trim());
  if (!cleanRef.startsWith('/')) return null;
  const safeRel = cleanRef.replace(/^\/+/, '');
  if (!safeRel || safeRel.includes('..') || safeRel.includes('\\')) return null;
  const subMediaRel = safeRel.startsWith('media/') ? safeRel.slice('media/'.length) : null;

  for (const rootDir of searchDirs) {
    const resolvedRoot = path.resolve(rootDir);
    const rootPrefix = `${resolvedRoot}${path.sep}`;
    const candidateRelPaths = subMediaRel ? [safeRel, subMediaRel] : [safeRel];
    for (const rel of candidateRelPaths) {
      const candidate = path.resolve(resolvedRoot, rel);
      if (!candidate.startsWith(rootPrefix)) {
        continue;
      }
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export interface StagedPrintMediaResult {
  readonly bytes: Uint8Array;
  readonly downscaled: boolean;
  readonly ext: string;
  readonly formatNormalized: boolean;
}

export interface StageOptimizedPrintMediaOptions {
  readonly maxEdgePx?: number | undefined;
  readonly sharpLoader?: (() => Promise<SharpModuleFn | null>) | undefined;
}

const PRINT_RASTER_OPTIMIZABLE_EXTS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.avif',
  '.tif',
  '.tiff',
]);

/**
 * Normalizes archival raster images for Typst print compilation: downscales oversized images
 * (<= maxEdgePx longest side, auto-EXIF oriented) and transcodes non-JPEG rasters (PNG, WebP,
 * GIF, AVIF, TIFF) to baseline sRGB JPEG flattened onto `#FCF9F2` archival paper so Typst embeds
 * native DCTDecode streams instead of decoding and re-deflating multi-megabyte RGB/RGBA buffers.
 * Falls back to magic-byte canonical extension normalization when Sharp is unavailable.
 */
export async function stageOptimizedPrintMediaBytes(
  rawBytes: Uint8Array,
  ext: string,
  sharpLoaderOrOptions:
    | (() => Promise<SharpModuleFn | null>)
    | StageOptimizedPrintMediaOptions = loadDefaultSharp
): Promise<StagedPrintMediaResult> {
  const options: StageOptimizedPrintMediaOptions =
    typeof sharpLoaderOrOptions === 'function' ? { sharpLoader: sharpLoaderOrOptions } : sharpLoaderOrOptions;
  const maxEdgePx = Math.max(200, Math.round(options.maxEdgePx ?? PRINT_DPI_MAX_EDGE_PX));
  const sharpLoader = options.sharpLoader ?? loadDefaultSharp;

  const normExt = ext.toLowerCase();
  const detectedFormat = detectRasterFormatFromMagicBytes(rawBytes);
  const declaredFormat = rasterFormatForExtension(normExt);
  const magicMismatch = detectedFormat !== null && detectedFormat !== declaredFormat;
  const effectiveExt = magicMismatch ? canonicalExtensionForRasterFormat(detectedFormat) : normExt;

  if (!PRINT_RASTER_OPTIMIZABLE_EXTS.has(effectiveExt) && detectedFormat === null) {
    return { bytes: rawBytes, downscaled: false, ext: effectiveExt, formatNormalized: magicMismatch };
  }
  try {
    const sharpFn = await sharpLoader();
    if (!sharpFn) {
      return { bytes: rawBytes, downscaled: false, ext: effectiveExt, formatNormalized: magicMismatch };
    }
    if (typeof sharpFn.cache === 'function') {
      sharpFn.cache(false);
    }
    const inputBuf = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    const meta = await sharpFn(inputBuf, { limitInputPixels: false }).metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    const needsRotate = (meta.orientation ?? 1) > 1;
    const needsResize = w > maxEdgePx || h > maxEdgePx;
    const isAlreadyJpeg =
      detectedFormat === 'jpeg' ||
      (detectedFormat === null && (effectiveExt === '.jpg' || effectiveExt === '.jpeg'));

    if (isAlreadyJpeg && w > 0 && h > 0 && !needsResize && !needsRotate) {
      return {
        bytes: rawBytes,
        downscaled: false,
        ext: effectiveExt,
        formatNormalized: magicMismatch,
      };
    }

    const outBuf = await sharpFn(inputBuf, { limitInputPixels: false })
      .rotate()
      .resize({
        width: maxEdgePx,
        height: maxEdgePx,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .flatten({ background: EPUB_PAPER_FLATTEN_BG })
      .toColorspace('srgb')
      .jpeg({
        quality: PRINT_DPI_JPEG_QUALITY,
        progressive: false,
        chromaSubsampling: '4:2:0',
        mozjpeg: false,
      })
      .toBuffer();
    const outExt = '.jpg';
    const formatNormalized = magicMismatch || (normExt !== '.jpg' && normExt !== '.jpeg');
    return {
      bytes: new Uint8Array(outBuf),
      downscaled: needsResize || needsRotate,
      ext: outExt,
      formatNormalized,
    };
  } catch {
    return { bytes: rawBytes, downscaled: false, ext: effectiveExt, formatNormalized: magicMismatch };
  }
}

export interface StagedPrintAndEpubMediaResult {
  readonly print: StagedPrintMediaResult;
  readonly epub: StagedEpubMediaResult;
}

/**
 * Decodes and normalizes an archival raster image ONCE into uncompressed sRGB pixels at
 * `max(printMaxEdgePx, epubMaxEdgePx)` and encodes both the print baseline JPEG and the
 * Kindle-safe EPUB baseline JPEG in parallel from that single decoded buffer.
 */
async function stageOptimizedPrintAndEpubMediaBytes(params: {
  readonly rawBytes: Uint8Array;
  readonly ext: string;
  readonly printMaxEdgePx?: number | undefined;
  readonly epubOptions?: StageOptimizedEpubMediaOptions | undefined;
  readonly sharpLoader?: (() => Promise<SharpModuleFn | null>) | undefined;
  readonly onSharpLoaded?: ((sharpFn: SharpModuleFn) => void) | undefined;
}): Promise<StagedPrintAndEpubMediaResult> {
  const { rawBytes, ext } = params;
  const printMaxEdgePx = Math.max(200, Math.round(params.printMaxEdgePx ?? PRINT_DPI_MAX_EDGE_PX));
  const epubMaxEdgePx = Math.max(
    200,
    Math.round(params.epubOptions?.maxEdgePx ?? EPUB_DEFAULT_IMAGE_MAX_EDGE_PX)
  );
  const epubQuality = Math.max(
    30,
    Math.min(95, Math.round(params.epubOptions?.quality ?? EPUB_DEFAULT_IMAGE_QUALITY))
  );
  const epubMaxImageBytes = Math.max(
    64 * 1024,
    Math.round(params.epubOptions?.maxImageBytes ?? EPUB_IMAGE_MAX_BYTES)
  );
  const sharpLoader = params.sharpLoader ?? loadDefaultSharp;

  const normExt = ext.toLowerCase();
  const detectedFormat = detectRasterFormatFromMagicBytes(rawBytes);
  const declaredFormat = rasterFormatForExtension(normExt);
  const magicMismatch = detectedFormat !== null && detectedFormat !== declaredFormat;
  const effectiveExt = magicMismatch ? canonicalExtensionForRasterFormat(detectedFormat) : normExt;
  const fallbackMime = detectedFormat ? mimeTypeForRasterFormat(detectedFormat) : mimeForExtension(normExt);

  const printPassThrough: StagedPrintMediaResult = {
    bytes: rawBytes,
    downscaled: false,
    ext: effectiveExt,
    formatNormalized: magicMismatch,
  };

  if (
    !PRINT_RASTER_OPTIMIZABLE_EXTS.has(effectiveExt) &&
    !EPUB_RASTER_OPTIMIZABLE_EXTS.has(normExt) &&
    detectedFormat === null
  ) {
    return {
      print: printPassThrough,
      epub: {
        bytes: rawBytes,
        mediaType: fallbackMime,
        sha256: sha256HexOfBytes(rawBytes),
        converted: false,
        skipped: false,
      },
    };
  }

  const isWebpOrAvif =
    detectedFormat === 'webp' || (detectedFormat === null && (normExt === '.webp' || normExt === '.avif'));
  const epubFallback: StagedEpubMediaResult = isWebpOrAvif
    ? { bytes: new Uint8Array(0), mediaType: '', sha256: '', converted: false, skipped: true }
    : {
        bytes: rawBytes,
        mediaType: fallbackMime,
        sha256: sha256HexOfBytes(rawBytes),
        converted: false,
        skipped: false,
      };

  const sharpFn = await sharpLoader();
  if (!sharpFn) {
    return { print: printPassThrough, epub: epubFallback };
  }
  if (typeof sharpFn.cache === 'function') {
    sharpFn.cache(false);
  }
  params.onSharpLoaded?.(sharpFn);

  const inputBuf = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);

  try {
    const headerDims = parseImageBytesDimensions(rawBytes);
    const knownOversizedForPrint =
      headerDims !== null && (headerDims.width > printMaxEdgePx || headerDims.height > printMaxEdgePx);
    const isAlreadyJpeg =
      detectedFormat === 'jpeg' ||
      (detectedFormat === null && (effectiveExt === '.jpg' || effectiveExt === '.jpeg'));

    let needsPrintResize = knownOversizedForPrint;
    let needsRotate = false;
    if (!knownOversizedForPrint) {
      const meta = await sharpFn(inputBuf, { limitInputPixels: false }).metadata();
      const w = meta.width ?? 0;
      const h = meta.height ?? 0;
      needsRotate = (meta.orientation ?? 1) > 1;
      needsPrintResize = w > printMaxEdgePx || h > printMaxEdgePx;

      // If print can pass through untouched, only decode/encode once for EPUB.
      if (isAlreadyJpeg && w > 0 && h > 0 && !needsPrintResize && !needsRotate) {
        const epubRes = await stageOptimizedEpubMediaBytes(rawBytes, ext, {
          ...params.epubOptions,
          sharpLoader: async () => sharpFn,
        });
        return { print: printPassThrough, epub: epubRes };
      }
    }

    const sharedEdgePx = Math.max(printMaxEdgePx, epubMaxEdgePx);
    const decoded = await sharpFn(inputBuf, { limitInputPixels: false })
      .rotate()
      .resize({
        width: sharedEdgePx,
        height: sharedEdgePx,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .flatten({ background: EPUB_PAPER_FLATTEN_BG })
      .toColorspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });

    const rawSpec = {
      raw: {
        width: decoded.info.width,
        height: decoded.info.height,
        channels: decoded.info.channels,
      },
    } as const;

    const encodePrintFromRaw = async (): Promise<StagedPrintMediaResult> => {
      let pipeline = sharpFn(decoded.data, rawSpec);
      if (decoded.info.width > printMaxEdgePx || decoded.info.height > printMaxEdgePx) {
        pipeline = pipeline.resize({
          width: printMaxEdgePx,
          height: printMaxEdgePx,
          fit: 'inside',
          withoutEnlargement: true,
        });
      }
      const outBuf = await pipeline
        .jpeg({
          quality: PRINT_DPI_JPEG_QUALITY,
          progressive: false,
          chromaSubsampling: '4:2:0',
          mozjpeg: false,
        })
        .toBuffer();
      const formatNormalized = magicMismatch || (normExt !== '.jpg' && normExt !== '.jpeg');
      return {
        bytes: new Uint8Array(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength),
        downscaled: needsPrintResize || needsRotate,
        ext: '.jpg',
        formatNormalized,
      };
    };

    const encodeEpubFromRaw = async (): Promise<StagedEpubMediaResult> => {
      const encodeOnce = async (edgePx: number, q: number): Promise<Uint8Array> => {
        let pipeline = sharpFn(decoded.data, rawSpec);
        if (decoded.info.width > edgePx || decoded.info.height > edgePx) {
          pipeline = pipeline.resize({
            width: edgePx,
            height: edgePx,
            fit: 'inside',
            withoutEnlargement: true,
          });
        }
        const outBuf = await pipeline
          .jpeg({
            quality: q,
            progressive: false,
            chromaSubsampling: '4:2:0',
            mozjpeg: false,
          })
          .toBuffer();
        return new Uint8Array(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength);
      };

      let outBytes = await encodeOnce(epubMaxEdgePx, epubQuality);
      if (outBytes.byteLength > epubMaxImageBytes) {
        const lowerQuality = Math.max(55, Math.min(epubQuality - 10, 65));
        outBytes = await encodeOnce(epubMaxEdgePx, lowerQuality);
      }
      if (outBytes.byteLength > epubMaxImageBytes) {
        const compactEdge = Math.min(epubMaxEdgePx, 800);
        outBytes = await encodeOnce(compactEdge, 62);
      }
      return {
        bytes: outBytes,
        mediaType: 'image/jpeg',
        sha256: sha256HexOfBytes(outBytes),
        converted: true,
        skipped: false,
      };
    };

    const [print, epub] = await Promise.all([encodePrintFromRaw(), encodeEpubFromRaw()]);
    return { print, epub };
  } catch {
    return { print: printPassThrough, epub: epubFallback };
  }
}

export const BOOK_ARTIFACT_MULTIPART_THRESHOLD_BYTES = 25 * 1024 * 1024;
export const BOOK_ARTIFACT_MULTIPART_CHUNK_BYTES = 20 * 1024 * 1024;
export const BOOK_ARTIFACT_LEGACY_INLINE_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MEDIA_FETCH_CONCURRENCY = 8;
export const DEFAULT_ARTIFACT_UPLOAD_CONCURRENCY = 4;
export const BOOK_UPLOAD_DEFAULT_MAX_ATTEMPTS = 4;
export const BOOK_UPLOAD_DEFAULT_RETRY_BASE_DELAY_MS = 500;
export const BOOK_UPLOAD_RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);

const DOWNLOADABLE_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.svg']);
const RASTER_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif']);

export interface RunBookPublishOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly typstCompile?: TypstCompileFn | undefined;
  readonly typstIntrospect?: TypstIntrospectFn | undefined;
  readonly typstConcurrency?: number | undefined;
  readonly inspectPdfPrepress?: typeof inspectPdfPrepress | undefined;
  readonly multipartThresholdBytes?: number | undefined;
  readonly multipartChunkBytes?: number | undefined;
  readonly mediaFetchConcurrency?: number | undefined;
  readonly uploadConcurrency?: number | undefined;
  readonly sharpLoader?: (() => Promise<SharpModuleFn | null>) | undefined;
  readonly uploadMaxAttempts?: number | undefined;
  readonly uploadRetryBaseDelayMs?: number | undefined;
  readonly sleepFn?: ((ms: number) => Promise<void>) | undefined;
}

interface BuildCheckResponse {
  readonly needsRebuild: boolean;
  readonly reason: string;
  readonly currentContentHash: string;
  readonly publishedContentHash: string | null;
  readonly engineVersion: string;
  readonly edition?: 'public' | 'private' | undefined;
}

interface CompiledArtifactDescriptor {
  readonly artifactId: string;
  readonly format: 'portrait-pdf' | 'landscape-pdf' | 'epub' | 'epub-bundle';
  readonly kind: 'interior' | 'cover' | 'epub' | 'epub-bundle';
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly volumeTitle: string;
  readonly filename: string;
  readonly contentType: 'application/pdf' | 'application/epub+zip' | 'application/zip';
  readonly pageCount?: number | undefined;
  readonly epubVolumeCount?: number | undefined;
  readonly kindleCompatible?: boolean | undefined;
  readonly filePath: string;
  readonly byteLength: number;
  readonly sha256Hex: string;
}

export interface ImagePixelDimensions {
  readonly widthPx: number;
  readonly heightPx: number;
}

interface StagedEpubMediaEntry {
  readonly filePath: string;
  readonly mediaType: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface LocalMediaStageSummary {
  readonly total: number;
  readonly staged: number;
  readonly downscaled: number;
  readonly skipped: number;
}

interface RemoteMediaStageSummary {
  readonly total: number;
  readonly staged: number;
  readonly downscaled: number;
  readonly skippedOrFailed: number;
  readonly ciMedia404Refs: ReadonlySet<string>;
}

export const IMAGE_DIMENSION_HEADER_BYTES = 65_536;

function parseStagedImageDimensions(bytes: Uint8Array): ImagePixelDimensions | null {
  const dims = parseImageBytesDimensions(bytes);
  return dims ? { widthPx: dims.width, heightPx: dims.height } : null;
}

/**
 * Reads only the leading 64 KiB header slice of a local image file to parse pixel dimensions,
 * avoiding loading multi-megabyte archival scans into RAM. Falls back to a full read only if
 * a JPEG has an oversized EXIF/ICC segment placing its SOF marker past the initial slice.
 */
export async function readImageFileDimensionsHeader(
  filePath: string,
  headerSliceBytes: number = IMAGE_DIMENSION_HEADER_BYTES
): Promise<ImagePixelDimensions | null> {
  const sliceLen = Math.max(32, Math.floor(headerSliceBytes));
  const handle = await fs.promises.open(filePath, 'r');
  let totalRead = 0;
  const buf = Buffer.allocUnsafe(sliceLen);
  try {
    while (totalRead < sliceLen) {
      const { bytesRead } = await handle.read(buf, totalRead, sliceLen - totalRead, totalRead);
      if (bytesRead <= 0) {
        break;
      }
      totalRead += bytesRead;
    }
  } finally {
    await handle.close();
  }
  if (totalRead === 0) {
    return null;
  }
  const head = new Uint8Array(buf.buffer, buf.byteOffset, totalRead);
  const dims = parseImageBytesDimensions(head);
  if (dims) {
    return { widthPx: dims.width, heightPx: dims.height };
  }
  const isJpeg = totalRead >= 2 && head[0] === 0xff && head[1] === 0xd8;
  if (totalRead === sliceLen && (isJpeg || sliceLen < 64)) {
    const fullBytes = new Uint8Array(await readFile(filePath));
    const fullDims = parseImageBytesDimensions(fullBytes);
    if (fullDims) {
      return { widthPx: fullDims.width, heightPx: fullDims.height };
    }
  }
  return null;
}

function sha256HexOfBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function stripQueryAndHash(fileRef: string): string {
  const qIdx = fileRef.indexOf('?');
  const hIdx = fileRef.indexOf('#');
  let end = fileRef.length;
  if (qIdx >= 0 && qIdx < end) end = qIdx;
  if (hIdx >= 0 && hIdx < end) end = hIdx;
  return fileRef.slice(0, end);
}

function isSafeDownloadableImageRef(fileRef: string | undefined | null): fileRef is string {
  const trimmed = fileRef?.trim();
  if (!trimmed?.startsWith('/')) return false;
  const clean = stripQueryAndHash(trimmed);
  if (clean.includes('..') || clean.includes('\\')) return false;
  return DOWNLOADABLE_IMAGE_EXTS.has(path.extname(clean).toLowerCase());
}

function isRasterImageRef(fileRef: string): boolean {
  return RASTER_IMAGE_EXTS.has(path.extname(stripQueryAndHash(fileRef)).toLowerCase());
}

function collectDownloadableImageRefs(bundle: ArchiveBundle): readonly string[] {
  const seen = new Set<string>();
  for (const item of bundle.media ?? []) {
    if (isSafeDownloadableImageRef(item.file)) {
      seen.add(item.file.trim());
    }
  }
  for (const person of bundle.people) {
    const portraitRef = (person as { readonly portrait_url?: string | null | undefined }).portrait_url;
    if (isSafeDownloadableImageRef(portraitRef)) {
      seen.add(portraitRef.trim());
    }
  }
  return [...seen];
}

function collectBundleLivingMediaRefs(bundle: ArchiveBundle): ReadonlySet<string> {
  const livingIds = new Set<string>();
  const refs = new Set<string>();
  for (const person of bundle.people) {
    if (!person.is_living) continue;
    livingIds.add(person.id);
    const portraitRef = (person as { readonly portrait_url?: string | null | undefined }).portrait_url;
    if (isSafeDownloadableImageRef(portraitRef)) {
      refs.add(portraitRef.trim());
    }
  }
  if (livingIds.size === 0) {
    return refs;
  }
  for (const item of bundle.media ?? []) {
    if (!isSafeDownloadableImageRef(item.file)) continue;
    const itemPersonIds = [
      ...(item.person_id ? [item.person_id] : []),
      ...((item as { readonly person_ids?: readonly string[] | undefined }).person_ids ?? []),
    ];
    if (itemPersonIds.some((id) => livingIds.has(id))) {
      refs.add(item.file.trim());
    }
  }
  return refs;
}

export type VolumeImagePrintRole = 'gazetteer-thumb' | 'portrait' | 'exhibit' | 'plate-or-strip';

const VOLUME_IMAGE_ROLE_PRIORITY: Readonly<Record<VolumeImagePrintRole, number>> = {
  'gazetteer-thumb': 1,
  portrait: 2,
  exhibit: 3,
  'plate-or-strip': 4,
};

const VOLUME_IMAGE_ROLE_MAX_EDGE_PX: Readonly<Record<VolumeImagePrintRole, number>> = {
  'gazetteer-thumb': PRINT_GAZETTEER_THUMB_MAX_EDGE_PX,
  portrait: PRINT_PORTRAIT_CAMEO_MAX_EDGE_PX,
  exhibit: PRINT_INLINE_EXHIBIT_MAX_EDGE_PX,
  'plate-or-strip': PRINT_DPI_MAX_EDGE_PX,
};

const VOLUME_IMAGE_ROLE_MIN_EDGE_PX: Readonly<Record<VolumeImagePrintRole, number>> = {
  'gazetteer-thumb': PRINT_THUMB_MIN_EDGE_PX,
  portrait: PRINT_ADAPTIVE_MIN_EDGE_PX,
  exhibit: PRINT_ADAPTIVE_MIN_EDGE_PX,
  'plate-or-strip': PRINT_ADAPTIVE_MIN_EDGE_PX,
};

export interface VolumeImageBudgetPlan {
  readonly targetMaxEdgeByFile: ReadonlyMap<string, number>;
  readonly roleByFile: ReadonlyMap<string, VolumeImagePrintRole>;
  readonly initialPixels: number;
  readonly plannedPixels: number;
  readonly budgetScale: number;
}

function collectVolumeImageRoles(
  vol: BookIrVolume,
  gazetteer: readonly BookIrGazetteerEntry[],
  isFirstVolume: boolean,
  isFinalVolume: boolean,
  rootFrontispiece?: BookIrFrontispiece
): ReadonlyMap<string, VolumeImagePrintRole> {
  const roleByFile = new Map<string, VolumeImagePrintRole>();
  const record = (fileRef: string | undefined | null, role: VolumeImagePrintRole): void => {
    if (!isSafeDownloadableImageRef(fileRef)) return;
    const trimmed = fileRef.trim();
    const prev = roleByFile.get(trimmed);
    if (!prev || VOLUME_IMAGE_ROLE_PRIORITY[role] > VOLUME_IMAGE_ROLE_PRIORITY[prev]) {
      roleByFile.set(trimmed, role);
    }
  };
  if (isFirstVolume) {
    record(rootFrontispiece?.file, 'plate-or-strip');
  }
  record(vol.frontispiece?.file, 'plate-or-strip');
  for (const plate of vol.photoPlates) record(plate.file, 'plate-or-strip');
  for (const card of vol.galleryPlates ?? []) record(card.file, 'plate-or-strip');
  for (const ch of vol.chapters) {
    for (const person of ch.people) {
      record(person.portraitFile, 'portrait');
      for (const ex of person.inlineExhibits ?? []) {
        record(ex.file, ex.cropInsets ? 'plate-or-strip' : 'exhibit');
      }
      for (const card of person.personExhibitionPlates ?? []) {
        record(card.file, 'plate-or-strip');
      }
    }
  }
  if (isFinalVolume) {
    for (const place of gazetteer) {
      record(place.thumbnailFile, 'gazetteer-thumb');
    }
  }
  return roleByFile;
}

function computeFittedPixels(
  dims: { readonly widthPx: number; readonly heightPx: number },
  maxEdgePx: number
): number {
  const longest = Math.max(dims.widthPx, dims.heightPx);
  if (longest <= 0) return 0;
  const scale = longest > maxEdgePx ? maxEdgePx / longest : 1;
  return Math.max(1, Math.round(dims.widthPx * scale)) * Math.max(1, Math.round(dims.heightPx * scale));
}

/**
 * Computes per-file longest-edge caps for a single Typst volume so every image matches its
 * print slot (gazetteer thumbnails <= 520px, portraits <= 760px, uncropped exhibits <= 1200px,
 * plates/cropped strips <= 1400px) and total decoded pixels across the volume stay within
 * `maxDecodedPixels` (default 360 MP, keeping Typst's in-memory decoded pixel cache <= ~1.1 GiB).
 */
export function planVolumeImagePixelBudget(params: {
  readonly vol: BookIrVolume;
  readonly gazetteer: readonly BookIrGazetteerEntry[];
  readonly isFirstVolume: boolean;
  readonly isFinalVolume: boolean;
  readonly rootFrontispiece?: BookIrFrontispiece | undefined;
  readonly imageDimensionsByFile: Readonly<
    Record<string, { readonly widthPx: number; readonly heightPx: number }>
  >;
  readonly maxDecodedPixels?: number | undefined;
}): VolumeImageBudgetPlan {
  const roleByFile = collectVolumeImageRoles(
    params.vol,
    params.gazetteer,
    params.isFirstVolume,
    params.isFinalVolume,
    params.rootFrontispiece
  );
  const maxDecodedPixels = Math.max(
    50_000_000,
    Math.round(params.maxDecodedPixels ?? TYPST_VOLUME_MAX_DECODED_PIXELS)
  );
  const defaultDims = { widthPx: PRINT_DPI_MAX_EDGE_PX, heightPx: Math.round(PRINT_DPI_MAX_EDGE_PX * 0.75) };

  let initialPixels = 0;
  let roleCappedPixels = 0;
  const entries: Array<{
    readonly fileRef: string;
    readonly role: VolumeImagePrintRole;
    readonly dims: { readonly widthPx: number; readonly heightPx: number };
    readonly roleCapEdge: number;
  }> = [];

  for (const [fileRef, role] of roleByFile.entries()) {
    if (!isRasterImageRef(fileRef)) continue;
    const dims = params.imageDimensionsByFile[fileRef] ?? defaultDims;
    initialPixels += Math.max(0, dims.widthPx * dims.heightPx);
    const roleCapEdge = VOLUME_IMAGE_ROLE_MAX_EDGE_PX[role];
    roleCappedPixels += computeFittedPixels(dims, roleCapEdge);
    entries.push({ fileRef, role, dims, roleCapEdge });
  }

  const budgetScale =
    roleCappedPixels > maxDecodedPixels ? Math.sqrt(maxDecodedPixels / roleCappedPixels) : 1;
  const targetMaxEdgeByFile = new Map<string, number>();
  let plannedPixels = 0;

  for (const entry of entries) {
    const longest = Math.max(entry.dims.widthPx, entry.dims.heightPx);
    const desiredEdge =
      budgetScale < 1
        ? Math.max(VOLUME_IMAGE_ROLE_MIN_EDGE_PX[entry.role], Math.round(entry.roleCapEdge * budgetScale))
        : entry.roleCapEdge;
    plannedPixels += computeFittedPixels(entry.dims, desiredEdge);
    if (longest > desiredEdge) {
      targetMaxEdgeByFile.set(entry.fileRef, desiredEdge);
    }
  }

  return {
    targetMaxEdgeByFile,
    roleByFile,
    initialPixels,
    plannedPixels,
    budgetScale,
  };
}

function collectVolumeReferencedImages(
  vol: BookIrVolume,
  gazetteer: readonly BookIrGazetteerEntry[],
  isFirstVolume: boolean,
  rootFrontispiece?: BookIrFrontispiece
): ReadonlySet<string> {
  const isFinalVolume = vol.volumeNumber === vol.totalVolumes;
  return new Set(
    collectVolumeImageRoles(vol, gazetteer, isFirstVolume, isFinalVolume, rootFrontispiece).keys()
  );
}

function collectBookIrReferencedImages(ir: BookIntermediateRepresentation): ReadonlySet<string> {
  const refs = new Set<string>();
  ir.volumes.forEach((vol, idx) => {
    for (const ref of collectVolumeReferencedImages(vol, ir.gazetteer, idx === 0, ir.frontispiece)) {
      refs.add(ref);
    }
  });
  return refs;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const idx = nextIndex;
        nextIndex += 1;
        const item = items[idx];
        if (item !== undefined) {
          await worker(item);
        }
      }
    })
  );
}

function createAsyncSemaphore(limit: number): {
  run<T>(fn: () => Promise<T>): Promise<T>;
} {
  const maxActive = Math.max(1, Math.floor(limit));
  let active = 0;
  const waiters: Array<() => void> = [];

  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (active >= maxActive) {
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
        });
      }
      active += 1;
      try {
        return await fn();
      } finally {
        active -= 1;
        const next = waiters.shift();
        if (next) {
          next();
        }
      }
    },
  };
}

async function runBoundedDynamicPool(
  initialTasks: readonly ((
    enqueue: (task: () => Promise<void>) => void,
    signal: AbortSignal
  ) => Promise<void>)[],
  limit: number
): Promise<void> {
  if (initialTasks.length === 0) return;
  const maxActive = Math.max(1, Math.floor(limit));
  const controller = new AbortController();
  const { signal } = controller;
  const queue: Array<() => Promise<void>> = [];
  let active = 0;
  let hasError = false;
  let firstError: unknown;
  let settled = false;

  await new Promise<void>((resolve, reject) => {
    const finishIfDone = (): void => {
      if (settled || active > 0) return;
      if (hasError) {
        settled = true;
        reject(firstError);
        return;
      }
      if (queue.length === 0) {
        settled = true;
        resolve();
      }
    };

    const pump = (): void => {
      while (!hasError && active < maxActive && queue.length > 0) {
        const nextTask = queue.shift();
        if (!nextTask) break;
        active += 1;
        void nextTask().then(
          () => {
            active -= 1;
            pump();
            finishIfDone();
          },
          (err: unknown) => {
            if (!hasError) {
              hasError = true;
              firstError = err;
              queue.length = 0;
              controller.abort(err);
            }
            active -= 1;
            finishIfDone();
          }
        );
      }
      finishIfDone();
    };

    const enqueue = (task: () => Promise<void>): void => {
      if (hasError || signal.aborted) return;
      queue.unshift(task);
      pump();
    };

    for (const task of initialTasks) {
      queue.push(() => task(enqueue, signal));
    }
    pump();
  });
}

async function fetchWithSingleRetry(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch
): Promise<{ readonly response?: Response; readonly error?: unknown }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchImpl(url, init);
      if (response.status >= 500 && attempt === 0) {
        await response.body?.cancel().catch(() => undefined);
        continue;
      }
      return { response };
    } catch (error) {
      if (attempt === 0) {
        continue;
      }
      return { error };
    }
  }
  return { error: new Error(`Failed to fetch ${url}`) };
}

export function printStagedRelativePath(
  safeRel: string,
  stagedExt: string,
  formatNormalized: boolean
): string {
  const normalizedStagedExt = stagedExt.toLowerCase();
  const safeRelExt = path.extname(safeRel).toLowerCase();
  const extensionMismatch = normalizedStagedExt.length > 0 && safeRelExt !== normalizedStagedExt;
  return formatNormalized || extensionMismatch ? `${safeRel}${normalizedStagedExt}` : safeRel;
}

function epubStagedRelativePath(safeRel: string, mediaType: string): string {
  const targetExt =
    mediaType === 'image/jpeg'
      ? '.jpg'
      : mediaType === 'image/png'
        ? '.png'
        : mediaType === 'image/gif'
          ? '.gif'
          : null;
  if (targetExt) {
    const ext = path.extname(safeRel);
    return ext ? `${safeRel.slice(0, -ext.length)}${targetExt}` : `${safeRel}${targetExt}`;
  }
  return safeRel;
}

async function writeStagedEpubMediaResult(params: {
  readonly safeRel: string;
  readonly epubMediaDir: string;
  readonly optimized: StagedEpubMediaResult;
}): Promise<StagedEpubMediaEntry | null> {
  if (params.optimized.skipped || params.optimized.bytes.byteLength === 0) {
    return null;
  }
  const stagedRel = epubStagedRelativePath(params.safeRel, params.optimized.mediaType);
  const dest = path.join(params.epubMediaDir, stagedRel);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, params.optimized.bytes);
  return {
    filePath: dest,
    mediaType: params.optimized.mediaType,
    bytes: params.optimized.bytes.byteLength,
    sha256: params.optimized.sha256,
  };
}

async function stageSingleEpubMediaFile(params: {
  readonly safeRel: string;
  readonly ext: string;
  readonly rawBytes: Uint8Array;
  readonly epubMediaDir: string;
  readonly epubImageOptions: StageOptimizedEpubMediaOptions;
}): Promise<StagedEpubMediaEntry | null> {
  if (params.ext === '.svg' && detectRasterFormatFromMagicBytes(params.rawBytes) === null) {
    const dest = path.join(params.epubMediaDir, params.safeRel);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, params.rawBytes);
    return {
      filePath: dest,
      mediaType: 'image/svg+xml',
      bytes: params.rawBytes.byteLength,
      sha256: sha256HexOfBytes(params.rawBytes),
    };
  }
  const optimized = await stageOptimizedEpubMediaBytes(params.rawBytes, params.ext, params.epubImageOptions);
  return writeStagedEpubMediaResult({
    safeRel: params.safeRel,
    epubMediaDir: params.epubMediaDir,
    optimized,
  });
}

export async function stageLocalArchiveMedia(params: {
  readonly bundle: ArchiveBundle;
  readonly searchDirs: readonly string[];
  readonly outDir: string;
  readonly printMediaIndex: Map<string, string>;
  readonly concurrency: number;
  readonly sharpLoader?: (() => Promise<SharpModuleFn | null>) | undefined;
  readonly epubMediaDir?: string | undefined;
  readonly epubMediaIndex?: Map<string, StagedEpubMediaEntry> | undefined;
  readonly epubImageOptions?: StageOptimizedEpubMediaOptions | undefined;
  readonly stagedImageDimensions?: Map<string, ImagePixelDimensions | null> | undefined;
}): Promise<LocalMediaStageSummary> {
  interface LocalMediaStageTask {
    readonly orderIndex: number;
    readonly fileRef: string;
    readonly cleanRef: string;
    readonly safeRel: string;
    readonly srcAbs: string;
  }
  interface LocalMediaStageResult {
    readonly fileRef: string;
    readonly cleanRef: string;
    readonly destAbs: string;
    readonly dimensions: ImagePixelDimensions | null;
    readonly epubEntry: StagedEpubMediaEntry | null;
    readonly downscaled: boolean;
  }

  const localRefs = collectDownloadableImageRefs(params.bundle);
  const seenRels = new Set<string>();
  const tasks: LocalMediaStageTask[] = [];
  let skipped = 0;

  for (const fileRef of localRefs) {
    const cleanRef = stripQueryAndHash(fileRef.trim());
    const safeRel = cleanRef.replace(/^\/+/, '');
    if (!safeRel || safeRel.includes('..') || seenRels.has(safeRel)) {
      continue;
    }
    seenRels.add(safeRel);
    const srcAbs = resolveLocalArchiveMediaSourcePath(cleanRef, params.searchDirs);
    if (!srcAbs) {
      skipped += 1;
      continue;
    }
    tasks.push({
      orderIndex: tasks.length,
      fileRef,
      cleanRef,
      safeRel,
      srcAbs,
    });
  }

  const workerResults: Array<LocalMediaStageResult | undefined> = new Array(tasks.length);
  const localConcurrency = Math.min(DEFAULT_LOCAL_MEDIA_STAGE_CONCURRENCY, Math.max(1, params.concurrency));
  const printSharpLoader = params.sharpLoader ?? loadDefaultSharp;
  const epubSharpLoader = params.epubImageOptions?.sharpLoader ?? printSharpLoader;
  const canShareSharpDecode =
    Boolean(params.epubMediaDir && params.epubMediaIndex) && printSharpLoader === epubSharpLoader;

  const sharpConcurrencyRestore: { fn: SharpModuleFn | null; prev: number } = { fn: null, prev: 0 };
  const tuneSharpConcurrencyForBatch = (fn: SharpModuleFn): void => {
    if (localConcurrency > 1 && sharpConcurrencyRestore.fn === null && typeof fn.concurrency === 'function') {
      const prev = fn.concurrency();
      if (prev > 1) {
        fn.concurrency(1);
        sharpConcurrencyRestore.fn = fn;
        sharpConcurrencyRestore.prev = prev;
      }
    }
  };

  try {
    await runWithConcurrency(tasks, localConcurrency, async (task) => {
      const ext = path.extname(task.srcAbs).toLowerCase();
      const rawBytes = new Uint8Array(await readFile(task.srcAbs));
      let staged: StagedPrintMediaResult;
      let epubEntry: StagedEpubMediaEntry | null = null;

      if (canShareSharpDecode && params.epubMediaDir) {
        if (ext === '.svg' && detectRasterFormatFromMagicBytes(rawBytes) === null) {
          staged = { bytes: rawBytes, downscaled: false, ext, formatNormalized: false };
          const dest = path.join(params.epubMediaDir, task.safeRel);
          await mkdir(path.dirname(dest), { recursive: true });
          await writeFile(dest, rawBytes);
          epubEntry = {
            filePath: dest,
            mediaType: 'image/svg+xml',
            bytes: rawBytes.byteLength,
            sha256: sha256HexOfBytes(rawBytes),
          };
        } else {
          const combined = await stageOptimizedPrintAndEpubMediaBytes({
            rawBytes,
            ext,
            epubOptions: params.epubImageOptions,
            sharpLoader: printSharpLoader,
            onSharpLoaded: tuneSharpConcurrencyForBatch,
          });
          staged = combined.print;
          epubEntry = await writeStagedEpubMediaResult({
            safeRel: task.safeRel,
            epubMediaDir: params.epubMediaDir,
            optimized: combined.epub,
          });
        }
      } else {
        staged = await stageOptimizedPrintMediaBytes(rawBytes, ext, async () => {
          const fn = await printSharpLoader();
          if (fn) tuneSharpConcurrencyForBatch(fn);
          return fn;
        });
        if (params.epubMediaDir && params.epubMediaIndex) {
          epubEntry = await stageSingleEpubMediaFile({
            safeRel: task.safeRel,
            ext,
            rawBytes,
            epubMediaDir: params.epubMediaDir,
            epubImageOptions: params.epubImageOptions ?? {},
          });
        }
      }

      const stagedRel = printStagedRelativePath(task.safeRel, staged.ext, staged.formatNormalized);
      const destAbs = path.join(params.outDir, stagedRel);
      const samePath = path.resolve(task.srcAbs) === path.resolve(destAbs);
      if (!samePath) {
        await mkdir(path.dirname(destAbs), { recursive: true });
        await writeFile(destAbs, staged.bytes);
      }
      const dimensions = parseStagedImageDimensions(samePath ? rawBytes : staged.bytes);
      workerResults[task.orderIndex] = {
        fileRef: task.fileRef,
        cleanRef: task.cleanRef,
        destAbs,
        dimensions,
        epubEntry,
        downscaled: staged.downscaled,
      };
    });
  } finally {
    if (sharpConcurrencyRestore.fn !== null) {
      sharpConcurrencyRestore.fn.concurrency(sharpConcurrencyRestore.prev);
    }
  }

  let stagedCount = 0;
  let downscaledCount = 0;
  for (const result of workerResults) {
    if (!result) continue;
    params.printMediaIndex.set(result.fileRef, result.destAbs);
    params.printMediaIndex.set(result.cleanRef, result.destAbs);
    if (result.epubEntry && params.epubMediaIndex) {
      params.epubMediaIndex.set(result.fileRef, result.epubEntry);
    }
    if (params.stagedImageDimensions) {
      params.stagedImageDimensions.set(result.cleanRef, result.dimensions);
    }
    stagedCount += 1;
    if (result.downscaled) {
      downscaledCount += 1;
    }
  }

  return {
    total: tasks.length + skipped,
    staged: stagedCount,
    downscaled: downscaledCount,
    skipped,
  };
}

async function stageRemoteArchiveMedia(params: {
  readonly siteUrl: string;
  readonly token: string;
  readonly bundle: ArchiveBundle;
  readonly mediaRootDir: string;
  readonly printMediaIndex: Map<string, string>;
  readonly fetchImpl: typeof fetch;
  readonly concurrency: number;
  readonly epubMediaDir?: string | undefined;
  readonly epubMediaIndex?: Map<string, StagedEpubMediaEntry> | undefined;
  readonly epubImageOptions?: StageOptimizedEpubMediaOptions | undefined;
  readonly stagedImageDimensions?: Map<string, ImagePixelDimensions | null> | undefined;
}): Promise<RemoteMediaStageSummary> {
  interface RemoteMediaStageResult {
    readonly fileRef: string;
    readonly cleanRef: string;
    readonly dest: string;
    readonly dimensions: ImagePixelDimensions | null;
    readonly epubEntry: StagedEpubMediaEntry | null;
    readonly downscaled: boolean;
  }

  const uniqueRefs = collectDownloadableImageRefs(params.bundle);
  const indexedRefs = uniqueRefs.map((fileRef, orderIndex) => ({ fileRef, orderIndex }));
  const workerResults: Array<RemoteMediaStageResult | undefined> = new Array(uniqueRefs.length);
  let staged = 0;
  let downscaled = 0;
  let skippedOrFailed = 0;
  const ciMedia404Refs = new Set<string>();
  let authAbortError: CliValidationError | null = null;

  await runWithConcurrency(indexedRefs, params.concurrency, async ({ fileRef, orderIndex }) => {
    if (authAbortError !== null) return;
    const cleanRef = stripQueryAndHash(fileRef);
    const safeRel = cleanRef.replace(/^\/+/, '');
    const ext = path.extname(safeRel).toLowerCase();
    const encodedKey = safeRel
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const ciMediaUrl = `${params.siteUrl}${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/${encodedKey}`;
    const headers = { authorization: `Bearer ${params.token}` };

    const primary = await fetchWithSingleRetry(ciMediaUrl, { method: 'GET', headers }, params.fetchImpl);
    let activeRes = primary.response;

    if (activeRes && (activeRes.status === 401 || activeRes.status === 403)) {
      await activeRes.body?.cancel().catch(() => undefined);
      authAbortError ??= new CliValidationError(
        `Book media download rejected with HTTP ${activeRes.status} for '${fileRef}' via ${BOOK_PUBLISHING_CI_MEDIA_ROUTE}. Verify KINLOOM_BOOK_CI_TOKEN and server configuration.`
      );
      return;
    }

    if (activeRes && activeRes.status === 404) {
      const handledByCiRoute = activeRes.headers.get('x-kinloom-ci-media') === '1';
      await activeRes.body?.cancel().catch(() => undefined);
      if (handledByCiRoute) {
        ciMedia404Refs.add(fileRef);
        skippedOrFailed += 1;
        return;
      }
      // Fallback for older public servers that do not expose BOOK_PUBLISHING_CI_MEDIA_ROUTE.
      const fallback = await fetchWithSingleRetry(
        `${params.siteUrl}${fileRef}`,
        { method: 'GET', headers },
        params.fetchImpl
      );
      activeRes = fallback.response;
      if (activeRes && (activeRes.status === 401 || activeRes.status === 403)) {
        await activeRes.body?.cancel().catch(() => undefined);
        authAbortError ??= new CliValidationError(
          `Book media download rejected with HTTP ${activeRes.status} for '${fileRef}'. Private archives require server support for ${BOOK_PUBLISHING_CI_MEDIA_ROUTE}.`
        );
        return;
      }
    }

    if (!activeRes?.ok) {
      await activeRes?.body?.cancel().catch(() => undefined);
      skippedOrFailed += 1;
      return;
    }

    const rawBytes = new Uint8Array(await activeRes.arrayBuffer());
    if (rawBytes.byteLength === 0) {
      skippedOrFailed += 1;
      return;
    }
    let optimized: StagedPrintMediaResult;
    let epubEntry: StagedEpubMediaEntry | null = null;
    if (params.epubMediaDir && params.epubMediaIndex) {
      if (ext === '.svg' && detectRasterFormatFromMagicBytes(rawBytes) === null) {
        optimized = { bytes: rawBytes, downscaled: false, ext, formatNormalized: false };
        const dest = path.join(params.epubMediaDir, safeRel);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, rawBytes);
        epubEntry = {
          filePath: dest,
          mediaType: 'image/svg+xml',
          bytes: rawBytes.byteLength,
          sha256: sha256HexOfBytes(rawBytes),
        };
      } else {
        const combined = await stageOptimizedPrintAndEpubMediaBytes({
          rawBytes,
          ext,
          epubOptions: params.epubImageOptions,
          sharpLoader: params.epubImageOptions?.sharpLoader,
        });
        optimized = combined.print;
        epubEntry = await writeStagedEpubMediaResult({
          safeRel,
          epubMediaDir: params.epubMediaDir,
          optimized: combined.epub,
        });
      }
    } else {
      optimized = await stageOptimizedPrintMediaBytes(rawBytes, ext, params.epubImageOptions?.sharpLoader);
    }
    const dimensions = parseStagedImageDimensions(optimized.bytes);
    const stagedRel = printStagedRelativePath(safeRel, optimized.ext, optimized.formatNormalized);
    const dest = path.join(params.mediaRootDir, stagedRel);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, optimized.bytes);
    workerResults[orderIndex] = {
      fileRef,
      cleanRef,
      dest,
      dimensions,
      epubEntry,
      downscaled: optimized.downscaled,
    };
  });

  if (authAbortError !== null) {
    throw authAbortError;
  }

  for (const result of workerResults) {
    if (!result) continue;
    params.printMediaIndex.set(result.fileRef, result.dest);
    params.printMediaIndex.set(result.cleanRef, result.dest);
    if (result.epubEntry && params.epubMediaIndex) {
      params.epubMediaIndex.set(result.fileRef, result.epubEntry);
    }
    if (params.stagedImageDimensions) {
      params.stagedImageDimensions.set(result.cleanRef, result.dimensions);
    }
    staged += 1;
    if (result.downscaled) {
      downscaled += 1;
    }
  }

  return {
    total: uniqueRefs.length,
    staged,
    downscaled,
    skippedOrFailed,
    ciMedia404Refs,
  };
}

interface UploadRetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly sleepFn: (ms: number) => Promise<void>;
  readonly onRetry: (message: string) => void;
}

function defaultUploadSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function fetchUploadWithRetry(params: {
  readonly url: string;
  readonly init: RequestInit;
  readonly fetchImpl: typeof fetch;
  readonly retry: UploadRetryPolicy;
  readonly label: string;
}): Promise<Response> {
  const maxAttempts = Math.max(1, Math.floor(params.retry.maxAttempts));
  const baseDelayMs = Math.max(0, Math.floor(params.retry.baseDelayMs));

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await params.fetchImpl(params.url, params.init);
      if (BOOK_UPLOAD_RETRYABLE_STATUSES.has(response.status) && attempt < maxAttempts) {
        const detail = (await response.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 160);
        const delayMs = baseDelayMs * 2 ** (attempt - 1);
        params.retry.onRetry(
          `[book-publish] Transient HTTP ${response.status} during ${params.label} (attempt ${attempt}/${maxAttempts}); retrying in ${delayMs}ms${detail ? ` (${detail})` : ''}`
        );
        await params.retry.sleepFn(delayMs);
        continue;
      }
      return response;
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      if (attempt < maxAttempts) {
        const delayMs = baseDelayMs * 2 ** (attempt - 1);
        params.retry.onRetry(
          `[book-publish] Transient network error during ${params.label} (attempt ${attempt}/${maxAttempts}): ${detail}; retrying in ${delayMs}ms`
        );
        await params.retry.sleepFn(delayMs);
        continue;
      }
      throw new CliValidationError(
        `Artifact upload failed with network error during ${params.label}: ${detail}`
      );
    }
  }
  throw new CliValidationError(
    `Artifact upload failed after ${maxAttempts} attempt(s) during ${params.label}.`
  );
}

async function readFullChunk(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(buf, totalRead, length - totalRead, offset + totalRead);
    if (bytesRead <= 0) {
      break;
    }
    totalRead += bytesRead;
  }
  return totalRead === length ? buf : buf.subarray(0, totalRead);
}

interface MultipartPartDescriptor {
  readonly partNumber: number;
  readonly offset: number;
  readonly length: number;
}

async function uploadArtifactMultipart(params: {
  readonly siteUrl: string;
  readonly token: string;
  readonly contentHash: string;
  readonly artifact: CompiledArtifactDescriptor;
  readonly chunkBytes: number;
  readonly fetchImpl: typeof fetch;
  readonly retry: UploadRetryPolicy;
  readonly uploadConcurrency: number;
  readonly uploadSemaphore: ReturnType<typeof createAsyncSemaphore>;
  readonly shouldStop?: (() => boolean) | undefined;
}): Promise<void> {
  const {
    siteUrl,
    token,
    contentHash,
    artifact,
    chunkBytes,
    fetchImpl,
    retry,
    uploadConcurrency,
    uploadSemaphore,
    shouldStop,
  } = params;
  const startRes = await fetchUploadWithRetry({
    url: `${siteUrl}${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE}`,
    init: {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        contentHash,
        filename: artifact.filename,
        contentType: artifact.contentType,
        sha256: `sha256:${artifact.sha256Hex}`,
      }),
    },
    fetchImpl,
    retry,
    label: `multipart start for '${artifact.filename}'`,
  });
  if (!startRes.ok) {
    throw new CliValidationError(
      `Artifact upload failed with HTTP ${startRes.status} starting multipart upload for '${artifact.filename}': ${await startRes.text()}`
    );
  }
  const startJson = (await startRes.json()) as { readonly uploadId?: unknown };
  const uploadId = typeof startJson.uploadId === 'string' ? startJson.uploadId.trim() : '';
  if (!uploadId) {
    throw new CliValidationError(
      `Multipart start for '${artifact.filename}' did not return a valid uploadId.`
    );
  }

  const safeChunkBytes = Math.max(1, Math.floor(chunkBytes));
  const partDescriptors: MultipartPartDescriptor[] = [];
  for (
    let offset = 0, partNumber = 1;
    offset < artifact.byteLength;
    offset += safeChunkBytes, partNumber += 1
  ) {
    partDescriptors.push({
      partNumber,
      offset,
      length: Math.min(safeChunkBytes, artifact.byteLength - offset),
    });
  }

  const abortMultipart = async (): Promise<void> => {
    await fetchImpl(`${siteUrl}${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        contentHash,
        filename: artifact.filename,
        uploadId,
      }),
    }).catch(() => undefined);
  };

  const uploadedParts: Array<{ readonly partNumber: number; readonly etag: string } | undefined> = new Array(
    partDescriptors.length
  );
  let abortedExternally = false;
  const handle = await openFile(artifact.filePath, 'r');
  try {
    let nextIndex = 0;
    let hasError = false;
    let firstError: unknown = null;
    let firstErrorPartNumber = Number.POSITIVE_INFINITY;
    try {
      if (partDescriptors.length > 0) {
        const workerCount = Math.max(1, Math.min(uploadConcurrency, partDescriptors.length));
        const workers = Array.from({ length: workerCount }, async () => {
          while (!hasError && !(shouldStop?.() ?? false)) {
            const idx = nextIndex;
            if (idx >= partDescriptors.length) {
              break;
            }
            nextIndex += 1;
            const desc = partDescriptors[idx];
            if (!desc) {
              continue;
            }
            try {
              const partResult = await uploadSemaphore.run(async () => {
                if (hasError || (shouldStop?.() ?? false)) {
                  return null;
                }
                const chunk = await readFullChunk(handle, desc.offset, desc.length);
                if (chunk.byteLength <= 0) {
                  throw new CliValidationError(
                    `Unexpected EOF reading multipart part ${desc.partNumber} of '${artifact.filename}'.`
                  );
                }
                if (hasError || (shouldStop?.() ?? false)) {
                  return null;
                }
                const partUrl = `${siteUrl}${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE}?contentHash=${encodeURIComponent(contentHash)}&filename=${encodeURIComponent(artifact.filename)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${desc.partNumber}`;
                const partRes = await fetchUploadWithRetry({
                  url: partUrl,
                  init: {
                    method: 'PUT',
                    headers: {
                      authorization: `Bearer ${token}`,
                      'content-type': 'application/octet-stream',
                      'content-length': String(chunk.byteLength),
                    },
                    body: chunk,
                  },
                  fetchImpl,
                  retry,
                  label: `multipart part ${desc.partNumber} of '${artifact.filename}'`,
                });
                if (!partRes.ok) {
                  throw new CliValidationError(
                    `Artifact upload failed with HTTP ${partRes.status} on multipart part ${desc.partNumber} of '${artifact.filename}': ${await partRes.text()}`
                  );
                }
                const partJson = (await partRes.json()) as { readonly etag?: unknown };
                const etag = typeof partJson.etag === 'string' ? partJson.etag : '';
                if (!etag) {
                  throw new CliValidationError(
                    `Multipart part ${desc.partNumber} of '${artifact.filename}' did not return an etag.`
                  );
                }
                return { partNumber: desc.partNumber, etag };
              });
              if (partResult) {
                uploadedParts[desc.partNumber - 1] = partResult;
              }
            } catch (err) {
              hasError = true;
              if (desc.partNumber < firstErrorPartNumber) {
                firstErrorPartNumber = desc.partNumber;
                firstError = err;
              }
              break;
            }
          }
        });
        await Promise.all(workers);
      }
    } finally {
      await handle.close();
    }

    if (hasError) {
      throw firstError;
    }
    if (shouldStop?.()) {
      abortedExternally = true;
      await abortMultipart();
      return;
    }

    const completedParts: Array<{ readonly partNumber: number; readonly etag: string }> = [];
    for (const part of uploadedParts) {
      if (!part) {
        throw new CliValidationError(
          `Multipart upload for '${artifact.filename}' completed with a missing part entry.`
        );
      }
      completedParts.push(part);
    }

    const completeRes = await fetchUploadWithRetry({
      url: `${siteUrl}${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE}`,
      init: {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash,
          filename: artifact.filename,
          uploadId,
          parts: completedParts,
        }),
      },
      fetchImpl,
      retry,
      label: `multipart complete for '${artifact.filename}'`,
    });
    if (!completeRes.ok) {
      throw new CliValidationError(
        `Artifact upload failed with HTTP ${completeRes.status} completing multipart upload for '${artifact.filename}': ${await completeRes.text()}`
      );
    }
  } catch (err) {
    if (!abortedExternally) {
      await abortMultipart();
    }
    throw err;
  }
}

function readDictString(dict: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const val = dict[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function readBundleMetaStrings(raw: unknown): { readonly title: string; readonly familyName: string } {
  if (typeof raw === 'object' && raw !== null && 'meta' in raw) {
    const meta = (raw as { readonly meta?: unknown }).meta;
    if (typeof meta === 'object' && meta !== null) {
      const rec = meta as Record<string, unknown>;
      const title = readDictString(rec, 'site_title') ?? 'Family History Archive';
      const familyName = readDictString(rec, 'family_name') ?? 'Family';
      return { title, familyName };
    }
  }
  return { title: 'Family History Archive', familyName: 'Family' };
}

function defaultSiteConfigFromBundle(bundle: ArchiveBundle): KinloomSiteConfig {
  const { title, familyName } = readBundleMetaStrings(bundle);
  return parseKinloomConfig({
    site: {
      title,
      familyName,
      description: 'Archival family history book',
      gedcomSourceName: 'KINLOOM_ARCHIVE',
    },
    branches: [],
  });
}

export const BOOK_PUBLISH_HELP = `Usage: kinloom book publish [options]

Poll Kinloom Server for archive or Typst engine changes, compile Portrait PDF,
Landscape PDF, and Kindle-ready multi-volume EPUB 3.0 from the unified Book IR,
and upload artifacts to R2.

Options:
  --site-url <url>             Target Kinloom server URL (or KINLOOM_SITE_URL)
  --token <secret>             Book CI Publish bearer token (or KINLOOM_BOOK_CI_TOKEN)
  --repo <dir>                 Compile from a local archive repository instead of fetching from server
  --data <dir>                 Override local data/ directory when using --repo
  --media-dir <dir>            Override local media root directory when using --repo
  --out <dir>                  Output directory for compiled files (default: dist-book-publish)
  --typst-bin <path>           Typst binary path (default: typst or KINLOOM_TYPST_BIN)
  --formats <list>             Comma-separated formats: portrait-pdf,landscape-pdf,epub
  --edition <mode>             Book edition: public or private (defaults to server mode with --site-url, or public with --repo)
  --epub-max-mb <number>       Maximum size per EPUB volume in MiB (default: 45)
  --epub-image-max-px <number> Maximum longest edge in pixels for EPUB raster images (default: 1000)
  --epub-image-quality <num>   Baseline JPEG quality for EPUB raster images, 30-95 (default: 75)
  --force                      Rebuild and upload even if content hash is unchanged
  --json                       Emit structured JSON summary
  -h, --help                   Show this help message`;

function parseBundleAndSiteConfigResponse(raw: unknown): {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly edition?: 'public' | 'private' | undefined;
} {
  if (typeof raw === 'object' && raw !== null && 'bundle' in raw) {
    const envelope = raw as {
      readonly bundle: ArchiveBundle;
      readonly siteConfig?: unknown;
      readonly edition?: unknown;
    };
    const siteConfig =
      envelope.siteConfig !== undefined
        ? parseKinloomConfig(envelope.siteConfig)
        : defaultSiteConfigFromBundle(envelope.bundle);
    const edition =
      envelope.edition === 'private' || envelope.edition === 'public' ? envelope.edition : undefined;
    return { bundle: envelope.bundle, siteConfig, edition };
  }
  const bundle = raw as ArchiveBundle;
  return { bundle, siteConfig: defaultSiteConfigFromBundle(bundle) };
}

export async function runBookPublishSubcommand(
  args: readonly string[],
  ctx: KinloomCliPluginContext,
  options: RunBookPublishOptions = {}
): Promise<CliExitCode> {
  if (args.includes('-h') || args.includes('--help')) {
    ctx.io.stdout(BOOK_PUBLISH_HELP);
    return EXIT_OK;
  }

  const { values } = safeParseArgs({
    args,
    allowPositionals: false,
    options: {
      'site-url': { type: 'string' },
      token: { type: 'string' },
      repo: { type: 'string' },
      data: { type: 'string' },
      'media-dir': { type: 'string' },
      out: { type: 'string' },
      'typst-bin': { type: 'string', default: 'typst' },
      formats: { type: 'string', default: 'portrait-pdf,landscape-pdf,epub' },
      'epub-max-mb': { type: 'string' },
      'epub-image-max-px': { type: 'string' },
      'epub-image-quality': { type: 'string' },
      force: { type: 'boolean', default: false },
      edition: { type: 'string', default: 'public' },
      json: { type: 'boolean', default: false },
    },
  });

  const parseBoundedNumberFlag = (
    raw: string | undefined,
    flagName: string,
    defaultValue: number,
    min: number,
    max: number,
    requireInteger: boolean
  ): number => {
    if (raw === undefined || raw.trim().length === 0) return defaultValue;
    const parsed = Number(raw.trim());
    if (
      !Number.isFinite(parsed) ||
      parsed < min ||
      parsed > max ||
      (requireInteger && !Number.isInteger(parsed))
    ) {
      throw new CliValidationError(
        `Invalid ${flagName} '${raw}'. Expected a ${requireInteger ? 'whole ' : ''}number between ${min} and ${max}.`
      );
    }
    return parsed;
  };

  const epubMaxMb = parseBoundedNumberFlag(
    values['epub-max-mb'],
    '--epub-max-mb',
    EPUB_DEFAULT_MAX_MB,
    0.05,
    200,
    false
  );
  const epubMaxBytes = Math.round(epubMaxMb * 1024 * 1024);
  const epubImageMaxPx = parseBoundedNumberFlag(
    values['epub-image-max-px'],
    '--epub-image-max-px',
    EPUB_DEFAULT_IMAGE_MAX_EDGE_PX,
    200,
    4000,
    true
  );
  const epubImageQuality = parseBoundedNumberFlag(
    values['epub-image-quality'],
    '--epub-image-quality',
    EPUB_DEFAULT_IMAGE_QUALITY,
    30,
    95,
    true
  );
  const epubImageOptions: StageOptimizedEpubMediaOptions = {
    maxEdgePx: epubImageMaxPx,
    quality: epubImageQuality,
    sharpLoader: options.sharpLoader,
  };

  const env = options.env ?? process.env;
  const siteUrl = (values['site-url']?.trim() || readDictString(env, 'KINLOOM_SITE_URL') || '').replace(
    /\/+$/,
    ''
  );
  const token = values.token?.trim() || readDictString(env, 'KINLOOM_BOOK_CI_TOKEN') || '';
  const typstBin = values['typst-bin']?.trim() || readDictString(env, 'KINLOOM_TYPST_BIN') || 'typst';
  const typstConcurrency =
    options.typstConcurrency !== undefined
      ? Math.max(1, Math.floor(options.typstConcurrency))
      : resolveTypstConcurrency(env);
  const typstRunOptions: RunTypstOptions = {
    env,
    concurrency: typstConcurrency,
  };
  const useTwoPassRealTypst = options.typstCompile === undefined;
  const runTwoPassFlow = useTwoPassRealTypst || options.typstIntrospect !== undefined;
  const typstCompile: TypstCompileFn =
    options.typstCompile ?? ((params) => compileWithTypst(params, typstRunOptions));
  const typstIntrospect: TypstIntrospectFn =
    options.typstIntrospect ?? ((params) => introspectWithTypst(params, typstRunOptions));
  const inspectPrepress = options.inspectPdfPrepress ?? inspectPdfPrepress;
  const fetchImpl = ctx.fetchImpl ?? fetch;
  const force = Boolean(values.force);
  const hasExplicitEdition = args.some((a) => a === '--edition' || a.startsWith('--edition='));
  let edition: 'public' | 'private' = values.edition === 'private' ? 'private' : 'public';
  const requestedFormats = new Set(
    (values.formats ?? 'portrait-pdf,landscape-pdf,epub')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  let expectedContentHash: string | null = null;
  let serverDeclaredEdition: 'public' | 'private' | undefined;
  if (siteUrl) {
    if (!token) {
      throw new CliValidationError(
        'Publishing to a live Kinloom server requires --token <bearer> or KINLOOM_BOOK_CI_TOKEN.'
      );
    }
    const checkRes = await fetchImpl(`${siteUrl}${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (!checkRes.ok) {
      throw new CliValidationError(
        `Build check failed with HTTP ${checkRes.status}: ${await checkRes.text()}`
      );
    }
    const check = (await checkRes.json()) as BuildCheckResponse;
    expectedContentHash = check.currentContentHash;
    if (check.edition === 'private' || check.edition === 'public') {
      serverDeclaredEdition = check.edition;
      if (!hasExplicitEdition) {
        edition = check.edition;
      } else if (edition === 'private' && check.edition === 'public') {
        throw new CliValidationError(
          'Refusing to compile a private-edition book for a public Kinloom archive site.'
        );
      }
    }
    if (!check.needsRebuild && !force) {
      if (values.json) {
        ctx.io.stdout(
          JSON.stringify({ skipped: true, reason: check.reason, contentHash: check.currentContentHash })
        );
      } else {
        ctx.io.stdout(
          `Books are already up to date (${check.currentContentHash.slice(0, 16)}). Skipping rebuild.`
        );
      }
      return EXIT_OK;
    }
  }

  const outDir = path.resolve(ctx.cwd, values.out?.trim() || 'dist-book-publish');
  await mkdir(outDir, { recursive: true });
  const mediaRootDir = outDir;
  const printMediaIndex = new Map<string, string>();
  const epubMediaDir = path.join(outDir, 'epub-media');
  const epubMediaIndex = new Map<string, StagedEpubMediaEntry>();
  const stagedImageDimensions = new Map<string, ImagePixelDimensions | null>();
  const stageEpubMedia = requestedFormats.has('epub');

  let bundle: ArchiveBundle;
  let siteConfig: KinloomSiteConfig;
  let localRepoDir: string | null = null;
  let remoteMediaSummary: RemoteMediaStageSummary | null = null;

  if (values.repo?.trim() || !siteUrl) {
    const repoDir = path.resolve(ctx.cwd, values.repo?.trim() || '.');
    localRepoDir = repoDir;
    const dataDirOverride = values.data?.trim() ? path.resolve(ctx.cwd, values.data.trim()) : undefined;
    const loaded = await loadLocalArchiveRepo(repoDir, {
      dataDirOverride,
      requireConfig: true,
      requirePeopleFile: true,
    });
    if (!loaded.siteConfig) {
      throw new CliValidationError(`Missing kinloom.config.yaml in ${repoDir}.`);
    }
    siteConfig = loaded.siteConfig;
    const nowIso = options.nowIso ? options.nowIso() : new Date().toISOString();
    const compiled = compileArchive({
      people: loaded.people,
      events: loaded.events,
      places: loaded.places,
      sources: loaded.sources,
      kinship: loaded.kinship,
      media: loaded.media,
      narratives: loaded.narratives,
      siteConfig,
      mode: edition,
      generatedAt: nowIso,
      referenceYear: Number.parseInt(nowIso.slice(0, 4), 10) || 2026,
      maxRevisionId: 1,
    });
    bundle = compiled.bundle;
  } else {
    const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
    let bundleRes = await fetchImpl(`${siteUrl}${BOOK_PUBLISHING_BUNDLE_ROUTE}`, {
      method: 'GET',
      headers,
    });
    if (bundleRes.status === 404 || bundleRes.status === 405) {
      bundleRes = await fetchImpl(`${siteUrl}/api/bundle`, {
        method: 'GET',
        headers,
      });
    }
    if (!bundleRes.ok) {
      throw new CliValidationError(`Failed to fetch archive bundle (HTTP ${bundleRes.status}).`);
    }
    const parsedPayload = parseBundleAndSiteConfigResponse(await bundleRes.json());
    bundle = parsedPayload.bundle;
    siteConfig = parsedPayload.siteConfig;
    if (parsedPayload.edition) {
      if (!hasExplicitEdition && !serverDeclaredEdition) {
        edition = parsedPayload.edition;
      } else if (hasExplicitEdition && edition === 'private' && parsedPayload.edition === 'public') {
        throw new CliValidationError(
          'Refusing to compile a private-edition book for a public Kinloom archive site.'
        );
      }
    }

    remoteMediaSummary = await stageRemoteArchiveMedia({
      siteUrl,
      token,
      bundle,
      mediaRootDir,
      printMediaIndex,
      fetchImpl,
      concurrency: options.mediaFetchConcurrency ?? DEFAULT_MEDIA_FETCH_CONCURRENCY,
      stagedImageDimensions,
      ...(stageEpubMedia ? { epubMediaDir, epubMediaIndex, epubImageOptions } : {}),
    });
    if (!values.json) {
      ctx.io.stdout(
        `[book-publish] Staged ${remoteMediaSummary.staged}/${remoteMediaSummary.total} remote image(s) (${remoteMediaSummary.downscaled} downscaled, ${remoteMediaSummary.skippedOrFailed} skipped/failed)`
      );
    }
  }

  if (localRepoDir) {
    const explicitMediaDir = values['media-dir']?.trim()
      ? path.resolve(ctx.cwd, values['media-dir'].trim())
      : undefined;
    const searchDirs = resolveLocalArchiveMediaSearchDirs(localRepoDir, explicitMediaDir);
    await stageLocalArchiveMedia({
      bundle,
      searchDirs,
      outDir,
      printMediaIndex,
      concurrency: options.mediaFetchConcurrency ?? DEFAULT_MEDIA_FETCH_CONCURRENCY,
      sharpLoader: options.sharpLoader,
      stagedImageDimensions,
      ...(stageEpubMedia ? { epubMediaDir, epubMediaIndex, epubImageOptions } : {}),
    });
  }
  const typstRootDir = outDir;

  const resolveLocalFileAbs = (mediaFile: string): string | null => {
    const trimmed = mediaFile?.trim();
    if (!trimmed?.startsWith('/')) return null;
    const cleanKey = stripQueryAndHash(trimmed);
    const stagedAbs = printMediaIndex.get(trimmed) ?? printMediaIndex.get(cleanKey);
    if (stagedAbs && existsSync(stagedAbs)) {
      return stagedAbs;
    }
    const rel = cleanKey.replace(/^\/+/, '');
    if (rel.includes('..')) return null;
    const abs = path.join(typstRootDir, rel);
    if (!existsSync(abs)) return null;
    return abs;
  };

  const resolveMediaPath = (mediaFile: string): string | null => {
    const abs = resolveLocalFileAbs(mediaFile);
    if (!abs) return null;
    const ext = path.extname(abs).toLowerCase();
    if (!DOWNLOADABLE_IMAGE_EXTS.has(ext)) return null;
    return `/${path.relative(typstRootDir, abs).replaceAll(path.sep, '/')}`;
  };

  const resolveEpubMediaAsset = (mediaFile: string): EpubResolvedMediaAsset | null => {
    const cleanKey = stripQueryAndHash(mediaFile.trim());
    const stagedEntry = epubMediaIndex.get(mediaFile.trim()) ?? epubMediaIndex.get(cleanKey);
    if (stagedEntry && existsSync(stagedEntry.filePath)) {
      return {
        bytes: new Uint8Array(fs.readFileSync(stagedEntry.filePath)),
        mediaType: stagedEntry.mediaType,
        sha256: stagedEntry.sha256,
      };
    }
    const abs = resolveLocalFileAbs(mediaFile);
    if (!abs) return null;
    const ext = path.extname(abs).toLowerCase();
    if (!DOWNLOADABLE_IMAGE_EXTS.has(ext) || ext === '.webp' || ext === '.avif') return null;
    const bytes = new Uint8Array(fs.readFileSync(abs));
    const detectedFormat = detectRasterFormatFromMagicBytes(bytes);
    if (detectedFormat === 'webp') return null;
    return {
      bytes,
      mediaType: detectedFormat ? mimeTypeForRasterFormat(detectedFormat) : mimeForExtension(ext),
      sha256: sha256HexOfBytes(bytes),
    };
  };

  const nowIso = options.nowIso ? options.nowIso() : new Date().toISOString();
  const compiledArtifacts: CompiledArtifactDescriptor[] = [];

  const imageDimensionsByFile: Record<string, ImagePixelDimensions> = {};
  for (const fileRef of collectDownloadableImageRefs(bundle)) {
    const abs = resolveLocalFileAbs(fileRef);
    if (!abs) continue;
    const cleanRef = stripQueryAndHash(fileRef.trim());
    if (stagedImageDimensions.has(cleanRef)) {
      const cachedDims = stagedImageDimensions.get(cleanRef);
      if (cachedDims) {
        imageDimensionsByFile[fileRef] = cachedDims;
      }
      continue;
    }
    const dims = await readImageFileDimensionsHeader(abs);
    if (dims) {
      imageDimensionsByFile[fileRef] = dims;
    }
  }

  const ir = await compileBookIr({
    bundle,
    siteConfig,
    options: {
      edition,
      includeLiving: edition === 'private',
      allowLivingPortraits: false,
      generatedAtIso: nowIso,
      imageDimensionsByFile,
      ...(siteUrl ? { archiveUrl: siteUrl } : {}),
    },
  });

  // Fail-closed pre-compile image staging gate (stop the line before compiling or uploading a pictureless book).
  const irReferencedImages = collectBookIrReferencedImages(ir);
  if (irReferencedImages.size > 0) {
    const bundleLivingRefs = collectBundleLivingMediaRefs(bundle);
    const ciMedia404Refs = remoteMediaSummary?.ciMedia404Refs ?? new Set<string>();
    let stagedIrImages = 0;
    let missingNonLivingIrImages = 0;
    for (const ref of irReferencedImages) {
      if (resolveMediaPath(ref) !== null) {
        stagedIrImages += 1;
      } else if (!(ciMedia404Refs.has(ref) && bundleLivingRefs.has(ref))) {
        missingNonLivingIrImages += 1;
      }
    }
    if (stagedIrImages === 0) {
      throw new CliValidationError(
        `Refusing to publish pictureless book: 0 of ${irReferencedImages.size} expected archival images were staged.`
      );
    }
    if (irReferencedImages.size >= 5 && missingNonLivingIrImages / irReferencedImages.size > 0.25) {
      throw new CliValidationError(
        `Refusing to publish book with excessive missing archival images: ${missingNonLivingIrImages} of ${irReferencedImages.size} expected images failed to stage.`
      );
    }
  }

  const pdfTargets: Array<{
    readonly format: 'portrait-pdf' | 'landscape-pdf';
    readonly trimPreset: 'quarto-8.5x11' | 'us-letter-landscape';
    readonly slug: string;
  }> = [];
  if (requestedFormats.has('portrait-pdf')) {
    pdfTargets.push({ format: 'portrait-pdf', trimPreset: 'quarto-8.5x11', slug: 'portrait' });
  }
  if (requestedFormats.has('landscape-pdf')) {
    pdfTargets.push({ format: 'landscape-pdf', trimPreset: 'us-letter-landscape', slug: 'landscape' });
  }

  const volumeMediaRootDir = path.join(outDir, '.typst-vol-media');
  const volumeMediaOverridesPromiseByVolNumber = new Map<number, Promise<ReadonlyMap<string, string>>>();
  const volumeMediaConcurrency = Math.min(
    DEFAULT_LOCAL_MEDIA_STAGE_CONCURRENCY,
    Math.max(1, options.mediaFetchConcurrency ?? DEFAULT_MEDIA_FETCH_CONCURRENCY)
  );
  // Share one bounded staging semaphore across all concurrent volume tasks so Sharp decodes
  // never multiply by typstConcurrency.
  const volumeMediaStageSemaphore = createAsyncSemaphore(volumeMediaConcurrency);

  const getVolumeMediaResolver = async (
    vol: BookIrVolume,
    signal?: AbortSignal
  ): Promise<(mediaFile: string) => string | null> => {
    signal?.throwIfAborted();
    let overridesPromise = volumeMediaOverridesPromiseByVolNumber.get(vol.volumeNumber);
    if (!overridesPromise) {
      overridesPromise = (async () => {
        const plan = planVolumeImagePixelBudget({
          vol,
          gazetteer: ir.gazetteer,
          isFirstVolume: vol.volumeNumber === 1,
          isFinalVolume: vol.volumeNumber === vol.totalVolumes,
          rootFrontispiece: ir.frontispiece,
          imageDimensionsByFile,
        });
        const builtOverrides = new Map<string, string>();
        if (plan.targetMaxEdgeByFile.size > 0) {
          const volDir = path.join(volumeMediaRootDir, `v${vol.volumeNumber}`);
          const entries = [...plan.targetMaxEdgeByFile.entries()];
          await runWithConcurrency(entries, volumeMediaConcurrency, async ([fileRef, targetEdge]) => {
            await volumeMediaStageSemaphore.run(async () => {
              signal?.throwIfAborted();
              const srcAbs = resolveLocalFileAbs(fileRef);
              if (!srcAbs) return;
              const rawBytes = new Uint8Array(await readFile(srcAbs));
              const resized = await stageOptimizedPrintMediaBytes(rawBytes, path.extname(srcAbs), {
                maxEdgePx: targetEdge,
                sharpLoader: options.sharpLoader,
              });
              if (!resized.downscaled && !resized.formatNormalized) {
                return;
              }
              const cleanRef = stripQueryAndHash(fileRef);
              const safeRel = cleanRef.replace(/^\/+/, '');
              const extensionMismatch =
                resized.ext.length > 0 && path.extname(safeRel).toLowerCase() !== resized.ext.toLowerCase();
              const destRel = printStagedRelativePath(
                safeRel,
                resized.ext,
                resized.formatNormalized || extensionMismatch
              );
              const destAbs = path.join(volDir, destRel);
              await mkdir(path.dirname(destAbs), { recursive: true });
              await writeFile(destAbs, resized.bytes, { mode: 0o600 });
              const typstRel = `/${path.relative(typstRootDir, destAbs).replaceAll(path.sep, '/')}`;
              builtOverrides.set(fileRef, typstRel);
              builtOverrides.set(cleanRef, typstRel);
            });
          });
        }
        return builtOverrides as ReadonlyMap<string, string>;
      })();
      volumeMediaOverridesPromiseByVolNumber.set(vol.volumeNumber, overridesPromise);
    }
    const overrides = await overridesPromise;
    if (overrides.size === 0) {
      return resolveMediaPath;
    }
    return (mediaFile: string): string | null => {
      const trimmed = mediaFile?.trim();
      if (!trimmed) return null;
      const hit = overrides.get(trimmed) ?? overrides.get(stripQueryAndHash(trimmed));
      return hit ?? resolveMediaPath(mediaFile);
    };
  };

  interface VolumeArtifactSlot {
    interior?: CompiledArtifactDescriptor | undefined;
    cover?: CompiledArtifactDescriptor | undefined;
  }

  const volumeTasks: Array<{
    readonly index: number;
    readonly target: (typeof pdfTargets)[number];
    readonly vol: BookIrVolume;
  }> = [];
  for (const target of pdfTargets) {
    for (const vol of ir.volumes) {
      volumeTasks.push({ index: volumeTasks.length, target, vol });
    }
  }
  const volumeResults: VolumeArtifactSlot[] = volumeTasks.map(() => ({}));

  try {
    const cliBinding = 'hardcover-casewrap-glossy' as const;
    const cliPaperStock = '80lb-coated-white-color' as const;

    const initialPoolTasks = volumeTasks.map(
      ({ index, target, vol }) =>
        async (enqueue: (task: () => Promise<void>) => void, signal: AbortSignal): Promise<void> => {
          signal.throwIfAborted();
          const base = `book-${target.slug}-v${vol.volumeNumber}`;
          const typPath = path.join(outDir, `${base}.typ`);
          const pdfPath = path.join(outDir, `${base}.pdf`);
          const resolveVolumeMediaPath = await getVolumeMediaResolver(vol, signal);
          signal.throwIfAborted();

          const pass1Source = emitTypstVolumeFromIr(ir, vol, {
            trimPreset: target.trimPreset,
            binding: cliBinding,
            paperStock: cliPaperStock,
            resolveMediaPath: resolveVolumeMediaPath,
            imageDimensionsByFile,
          });
          await writeFile(typPath, pass1Source, { encoding: 'utf8', mode: 0o600 });

          let pdfBytes: Buffer | undefined;
          let inspectedPages = 0;
          // Retain only numeric counters from inspectPrepress so rawText (~2x PDF size) is GC-eligible.
          let finalPdfPrepressSummary:
            | { readonly pageCount: number; readonly embeddedImageCount: number }
            | undefined;

          if (!useTwoPassRealTypst) {
            await typstCompile({
              typstBin,
              inputPath: typPath,
              outputPath: pdfPath,
              rootDir: typstRootDir,
              signal,
            });
            pdfBytes = await readFile(pdfPath);
            const { pageCount, embeddedImageCount } = inspectPrepress(new Uint8Array(pdfBytes));
            finalPdfPrepressSummary = { pageCount, embeddedImageCount };
            inspectedPages = pageCount;
          }

          if (
            runTwoPassFlow &&
            (useTwoPassRealTypst || inspectedPages > 0 || options.typstIntrospect !== undefined)
          ) {
            let introspected = await typstIntrospect({ typstBin, typPath, rootDir: typstRootDir, signal });
            if (typeof introspected.totalPages === 'number' && introspected.totalPages > 0) {
              inspectedPages = introspected.totalPages;
            }
            let spilledCols = extractSpilledOpenerColumns(introspected.layoutReport);
            let openerBudgetScaleByPersonId: Record<string, number> | undefined;
            let openerRailBudgetScaleByPersonId: Record<string, number> | undefined;

            for (
              let healAttempt = 0;
              healAttempt < 2 &&
              (spilledCols.mainSpilledIds.length > 0 || spilledCols.railSpilledIds.length > 0);
              healAttempt += 1
            ) {
              signal.throwIfAborted();
              if (spilledCols.mainSpilledIds.length > 0) {
                openerBudgetScaleByPersonId = computeTightenedOpenerBudgetScales(
                  spilledCols.mainSpilledIds,
                  openerBudgetScaleByPersonId
                );
              }
              if (spilledCols.railSpilledIds.length > 0) {
                openerRailBudgetScaleByPersonId = computeTightenedOpenerBudgetScales(
                  spilledCols.railSpilledIds,
                  openerRailBudgetScaleByPersonId
                );
              }
              const healedPass1Source = emitTypstVolumeFromIr(ir, vol, {
                trimPreset: target.trimPreset,
                binding: cliBinding,
                paperStock: cliPaperStock,
                resolveMediaPath: resolveVolumeMediaPath,
                imageDimensionsByFile,
                openerBudgetScaleByPersonId,
                openerRailBudgetScaleByPersonId,
              });
              await writeFile(typPath, healedPass1Source, { encoding: 'utf8', mode: 0o600 });
              if (!useTwoPassRealTypst) {
                await typstCompile({
                  typstBin,
                  inputPath: typPath,
                  outputPath: pdfPath,
                  rootDir: typstRootDir,
                  signal,
                });
                pdfBytes = await readFile(pdfPath);
                const { pageCount, embeddedImageCount } = inspectPrepress(new Uint8Array(pdfBytes));
                finalPdfPrepressSummary = { pageCount, embeddedImageCount };
                inspectedPages = pageCount;
              }
              introspected = await typstIntrospect({ typstBin, typPath, rootDir: typstRootDir, signal });
              if (typeof introspected.totalPages === 'number' && introspected.totalPages > 0) {
                inspectedPages = introspected.totalPages;
              }
              spilledCols = extractSpilledOpenerColumns(introspected.layoutReport);
            }

            const tailAdj = computeContinuationTailAdjustments(
              introspected.layoutReport,
              target.trimPreset,
              inspectedPages > 0 ? inspectedPages : vol.estimatedPages
            );
            const contColBreakIndexByPersonId =
              Object.keys(tailAdj.contColBreakIndexByPersonId).length > 0
                ? tailAdj.contColBreakIndexByPersonId
                : undefined;
            const promotedFullWidthExhibitFigNumsByPersonId =
              Object.keys(tailAdj.promotedFullWidthExhibitFigNumsByPersonId).length > 0
                ? tailAdj.promotedFullWidthExhibitFigNumsByPersonId
                : undefined;
            const contBalancedTailStartIndexByPersonId =
              Object.keys(tailAdj.contBalancedTailStartIndexByPersonId).length > 0
                ? tailAdj.contBalancedTailStartIndexByPersonId
                : undefined;
            const contSplitLastParagraphByPersonId =
              Object.keys(tailAdj.contSplitLastParagraphByPersonId).length > 0
                ? tailAdj.contSplitLastParagraphByPersonId
                : undefined;
            if (
              contColBreakIndexByPersonId ||
              promotedFullWidthExhibitFigNumsByPersonId ||
              contBalancedTailStartIndexByPersonId ||
              contSplitLastParagraphByPersonId
            ) {
              signal.throwIfAborted();
              const balancedPass1Source = emitTypstVolumeFromIr(ir, vol, {
                trimPreset: target.trimPreset,
                binding: cliBinding,
                paperStock: cliPaperStock,
                resolveMediaPath: resolveVolumeMediaPath,
                imageDimensionsByFile,
                openerBudgetScaleByPersonId,
                openerRailBudgetScaleByPersonId,
                contColBreakIndexByPersonId,
                promotedFullWidthExhibitFigNumsByPersonId,
                contBalancedTailStartIndexByPersonId,
                contSplitLastParagraphByPersonId,
              });
              await writeFile(typPath, balancedPass1Source, { encoding: 'utf8', mode: 0o600 });
              if (!useTwoPassRealTypst) {
                await typstCompile({
                  typstBin,
                  inputPath: typPath,
                  outputPath: pdfPath,
                  rootDir: typstRootDir,
                  signal,
                });
                pdfBytes = await readFile(pdfPath);
                const { pageCount, embeddedImageCount } = inspectPrepress(new Uint8Array(pdfBytes));
                finalPdfPrepressSummary = { pageCount, embeddedImageCount };
                inspectedPages = pageCount;
              }
              introspected = await typstIntrospect({ typstBin, typPath, rootDir: typstRootDir, signal });
              if (typeof introspected.totalPages === 'number' && introspected.totalPages > 0) {
                inspectedPages = introspected.totalPages;
              }
            }

            signal.throwIfAborted();
            const normalized = normalizeBookPageCount(
              inspectedPages > 0 ? inspectedPages : vol.estimatedPages
            );
            const pass2Source = emitTypstVolumeFromIr(ir, vol, {
              trimPreset: target.trimPreset,
              binding: cliBinding,
              paperStock: cliPaperStock,
              actualPageCount: normalized.finalPages,
              resolveMediaPath: resolveVolumeMediaPath,
              imageDimensionsByFile,
              resolvedChartFolios: introspected.chartFolios,
              resolvedPersonPages: introspected.personPages,
              padLedgerPages: normalized.ledgerPages,
              padEvenVerso: normalized.versoPad,
              openerBudgetScaleByPersonId,
              openerRailBudgetScaleByPersonId,
              contColBreakIndexByPersonId,
              promotedFullWidthExhibitFigNumsByPersonId,
              contBalancedTailStartIndexByPersonId,
              contSplitLastParagraphByPersonId,
            });
            await writeFile(typPath, pass2Source, { encoding: 'utf8', mode: 0o600 });
            await typstCompile({
              typstBin,
              inputPath: typPath,
              outputPath: pdfPath,
              rootDir: typstRootDir,
              signal,
            });
            const rawPass2Bytes = new Uint8Array(await readFile(pdfPath));
            if (useTwoPassRealTypst) {
              const spec = BOOK_TRIM_PRESETS[target.trimPreset];
              const bleedPt = inchesToPoints(INTERIOR_BLEED_IN);
              const fullW = inchesToPoints(spec.trimWidthIn + 2 * INTERIOR_BLEED_IN);
              const fullH = inchesToPoints(spec.trimHeightIn + 2 * INTERIOR_BLEED_IN);
              const stampedBytes = stampPdfPrepressBoxes(
                rawPass2Bytes,
                { x0: 0, y0: 0, x1: fullW, y1: fullH },
                { x0: bleedPt, y0: bleedPt, x1: fullW - bleedPt, y1: fullH - bleedPt }
              );
              await writeFile(pdfPath, stampedBytes, { mode: 0o600 });
              pdfBytes = Buffer.from(stampedBytes.buffer, stampedBytes.byteOffset, stampedBytes.byteLength);
              const { pageCount, embeddedImageCount } = inspectPrepress(stampedBytes);
              finalPdfPrepressSummary = { pageCount, embeddedImageCount };
              inspectedPages = pageCount;
            } else {
              pdfBytes = Buffer.from(
                rawPass2Bytes.buffer,
                rawPass2Bytes.byteOffset,
                rawPass2Bytes.byteLength
              );
              const { pageCount, embeddedImageCount } = inspectPrepress(rawPass2Bytes);
              finalPdfPrepressSummary = { pageCount, embeddedImageCount };
              inspectedPages = pageCount;
            }
          }
          if (!pdfBytes) {
            pdfBytes = await readFile(pdfPath);
          }

          const finalPageCount = inspectedPages > 0 ? inspectedPages : vol.estimatedPages;
          const finalPdfBytes = new Uint8Array(pdfBytes.buffer, pdfBytes.byteOffset, pdfBytes.byteLength);

          if (useTwoPassRealTypst) {
            const volRefs = collectVolumeReferencedImages(
              vol,
              ir.gazetteer,
              vol.volumeNumber === 1,
              ir.frontispiece
            );
            const expectedRasterImages = [...volRefs].filter(
              (ref) => isRasterImageRef(ref) && resolveMediaPath(ref) !== null
            ).length;
            if (expectedRasterImages > 0) {
              const embeddedImageCount =
                finalPdfPrepressSummary !== undefined
                  ? finalPdfPrepressSummary.embeddedImageCount
                  : inspectPrepress(finalPdfBytes).embeddedImageCount;
              if (embeddedImageCount === 0) {
                throw new CliValidationError(
                  `Refusing to publish pictureless interior PDF '${base}.pdf': volume ${vol.volumeNumber} staged ${expectedRasterImages} raster image(s), but the compiled PDF contains 0 embedded images.`
                );
              }
            }
          }

          const slot = volumeResults[index];
          if (slot) {
            slot.interior = {
              artifactId: `${target.slug}-v${vol.volumeNumber}-interior`,
              format: target.format,
              kind: 'interior',
              volumeNumber: vol.volumeNumber,
              totalVolumes: vol.totalVolumes,
              volumeTitle: vol.volumeTitle,
              filename: `${base}.pdf`,
              contentType: 'application/pdf',
              pageCount: finalPageCount,
              filePath: pdfPath,
              byteLength: finalPdfBytes.byteLength,
              sha256Hex: sha256HexOfBytes(finalPdfBytes),
            };
          }

          enqueue(async () => {
            signal.throwIfAborted();
            const coverBase = `${base}-cover`;
            const coverTypPath = path.join(outDir, `${coverBase}.typ`);
            const coverPdfPath = path.join(outDir, `${coverBase}.pdf`);
            const coverSource = emitTypstCoverFromIr(ir, vol, {
              trimPreset: target.trimPreset,
              binding: cliBinding,
              paperStock: cliPaperStock,
              actualPageCount: finalPageCount,
            });
            await writeFile(coverTypPath, coverSource, { encoding: 'utf8', mode: 0o600 });
            await typstCompile({
              typstBin,
              inputPath: coverTypPath,
              outputPath: coverPdfPath,
              rootDir: typstRootDir,
              signal,
            });
            let coverBytes: Buffer = await readFile(coverPdfPath);
            if (useTwoPassRealTypst) {
              const cDims = computeCoverDimensionsOffline({
                trimPreset: target.trimPreset,
                binding: cliBinding,
                paperStock: cliPaperStock,
                interiorPageCount: Math.max(24, Math.min(800, finalPageCount)),
              });
              const wrapPt = inchesToPoints(cDims.wrapAllowanceIn);
              const stampedCover = stampPdfPrepressBoxes(
                new Uint8Array(coverBytes),
                { x0: 0, y0: 0, x1: cDims.totalWidthPt, y1: cDims.totalHeightPt },
                {
                  x0: wrapPt,
                  y0: wrapPt,
                  x1: cDims.totalWidthPt - wrapPt,
                  y1: cDims.totalHeightPt - wrapPt,
                }
              );
              await writeFile(coverPdfPath, stampedCover, { mode: 0o600 });
              coverBytes = Buffer.from(stampedCover.buffer, stampedCover.byteOffset, stampedCover.byteLength);
            }
            const finalCoverBytes = new Uint8Array(
              coverBytes.buffer,
              coverBytes.byteOffset,
              coverBytes.byteLength
            );
            const coverSlot = volumeResults[index];
            if (coverSlot) {
              coverSlot.cover = {
                artifactId: `${target.slug}-v${vol.volumeNumber}-cover`,
                format: target.format,
                kind: 'cover',
                volumeNumber: vol.volumeNumber,
                totalVolumes: vol.totalVolumes,
                volumeTitle: vol.volumeTitle,
                filename: `${coverBase}.pdf`,
                contentType: 'application/pdf',
                pageCount: 1,
                filePath: coverPdfPath,
                byteLength: finalCoverBytes.byteLength,
                sha256Hex: sha256HexOfBytes(finalCoverBytes),
              };
            }
          });
        }
    );

    await runBoundedDynamicPool(initialPoolTasks, typstConcurrency);

    for (const result of volumeResults) {
      if (result.interior) {
        compiledArtifacts.push(result.interior);
      }
      if (result.cover) {
        compiledArtifacts.push(result.cover);
      }
    }
  } finally {
    await rm(volumeMediaRootDir, { recursive: true, force: true }).catch(() => undefined);
  }

  let epubTotalVolumes: number | undefined;
  if (requestedFormats.has('epub')) {
    const epubMediaBytesByFile = new Map<string, EpubMediaMeasurement>();
    for (const [fileRef, entry] of epubMediaIndex.entries()) {
      epubMediaBytesByFile.set(fileRef, { bytes: entry.bytes, sha256: entry.sha256 });
      const cleanRef = stripQueryAndHash(fileRef);
      if (cleanRef !== fileRef) {
        epubMediaBytesByFile.set(cleanRef, { bytes: entry.bytes, sha256: entry.sha256 });
      }
    }

    const svgPlateRasterizer = createSharpEpubSvgPlateRasterizer(options.sharpLoader);
    const epubSet = await emitMultiVolumeEpubSetAsync(ir, {
      mediaBytesByFile: epubMediaBytesByFile,
      resolveMediaAsset: resolveEpubMediaAsset,
      maxBytes: epubMaxBytes,
      deflateRaw: (buf) => new Uint8Array(zlib.deflateRawSync(buf)),
      rasterizeSvgPlate: svgPlateRasterizer,
      onWebpMedia: 'throw',
      includeBundleZip: false,
      coverImageForVolume: async (volumeNumber, totalVolumes, volumeIr, planEntry) => {
        const coverSvg = buildShelfCoverSvg(
          volumeIr,
          undefined,
          totalVolumes > 1
            ? {
                volumeNumber,
                totalVolumes,
                yearSpanLabel: planEntry.yearSpan,
              }
            : undefined
        );
        return rasterizeEpubShelfCoverJpeg(coverSvg, options.sharpLoader);
      },
    });

    const totalEpubVolumes = epubSet.volumes.length;
    epubTotalVolumes = totalEpubVolumes;
    const enforceKindleHardCap = epubMaxMb <= 47;
    const validationMaxBytes = enforceKindleHardCap
      ? Math.min(epubMaxBytes, EPUB_KINDLE_HARD_CAP_BYTES)
      : epubMaxBytes;

    const validatedVolumes: Array<{
      readonly volumeNumber: number;
      readonly totalVolumes: number;
      readonly bytes: Uint8Array;
      readonly filename: string;
      readonly volumeTitle: string;
      readonly yearSpan: string;
      readonly kindleCompatible: boolean;
    }> = [];

    for (let idx = 0; idx < epubSet.volumes.length; idx += 1) {
      const compiledEpub = epubSet.volumes[idx];
      const planEntry = epubSet.plan.volumes[idx];
      if (!compiledEpub || !planEntry) continue;
      const volumeNumber = idx + 1;
      const paddedVol = String(volumeNumber).padStart(2, '0');
      const filename = totalEpubVolumes >= 2 ? `book-vol-${paddedVol}.epub` : 'book.epub';
      const validation = await validateEpubPackageAsync(compiledEpub.bytes, {
        maxBytes: validationMaxBytes,
        inflateRaw: (buf) => new Uint8Array(zlib.inflateRawSync(buf)),
      });
      if (!validation.valid) {
        throw new CliValidationError(
          `EPUB Poka-yoke validation failed for '${filename}': ${validation.errors.join('; ')}`
        );
      }
      const kindleCompatible =
        validation.byteLength <= EPUB_KINDLE_HARD_CAP_BYTES &&
        validation.webpEntries.length === 0 &&
        validation.brokenLinks.length === 0 &&
        validation.hasTocNcx;

      const epubPath = path.join(outDir, filename);
      await writeFile(epubPath, compiledEpub.bytes);
      compiledArtifacts.push({
        artifactId: totalEpubVolumes >= 2 ? `epub-vol-${paddedVol}` : 'epub-complete',
        format: 'epub',
        kind: 'epub',
        volumeNumber,
        totalVolumes: totalEpubVolumes,
        volumeTitle: totalEpubVolumes >= 2 ? planEntry.volumeTitle : ir.title,
        filename,
        contentType: 'application/epub+zip',
        kindleCompatible,
        filePath: epubPath,
        byteLength: compiledEpub.bytes.byteLength,
        sha256Hex: sha256HexOfBytes(compiledEpub.bytes),
      });
      validatedVolumes.push({
        volumeNumber,
        totalVolumes: totalEpubVolumes,
        bytes: compiledEpub.bytes,
        filename,
        volumeTitle: planEntry.volumeTitle,
        yearSpan: planEntry.yearSpan,
        kindleCompatible,
      });
    }

    if (totalEpubVolumes >= 2) {
      const bundleZip = buildEpubBundleZip(
        validatedVolumes.map((v) => ({
          volumeNumber: v.volumeNumber,
          totalVolumes: v.totalVolumes,
          bytes: v.bytes,
          filename: v.filename,
          volumeTitle: v.volumeTitle,
          yearSpan: v.yearSpan,
        })),
        {
          title: ir.title,
          familyName: ir.familyName,
          editionLabel: ir.editionLabel,
        }
      );
      const bundleZipPath = path.join(outDir, bundleZip.filename);
      await writeFile(bundleZipPath, bundleZip.bytes);
      compiledArtifacts.push({
        artifactId: 'epub-bundle',
        format: 'epub-bundle',
        kind: 'epub-bundle',
        volumeNumber: 1,
        totalVolumes: 1,
        volumeTitle: `${ir.title} (All ${totalEpubVolumes} EPUB Volumes)`,
        filename: bundleZip.filename,
        contentType: 'application/zip',
        epubVolumeCount: totalEpubVolumes,
        kindleCompatible: validatedVolumes.every((v) => v.kindleCompatible),
        filePath: bundleZipPath,
        byteLength: bundleZip.bytes.byteLength,
        sha256Hex: sha256HexOfBytes(bundleZip.bytes),
      });
    }
  }

  const contentHash = expectedContentHash ?? ir.contentHash;
  if (siteUrl) {
    const multipartThreshold = options.multipartThresholdBytes ?? BOOK_ARTIFACT_MULTIPART_THRESHOLD_BYTES;
    const multipartChunk = options.multipartChunkBytes ?? BOOK_ARTIFACT_MULTIPART_CHUNK_BYTES;
    const uploadRetry: UploadRetryPolicy = {
      maxAttempts: options.uploadMaxAttempts ?? BOOK_UPLOAD_DEFAULT_MAX_ATTEMPTS,
      baseDelayMs: options.uploadRetryBaseDelayMs ?? BOOK_UPLOAD_DEFAULT_RETRY_BASE_DELAY_MS,
      sleepFn: options.sleepFn ?? defaultUploadSleep,
      onRetry: (message) => ctx.io.stderr(message),
    };
    const totalArtifactBytes = compiledArtifacts.reduce((sum, a) => sum + a.byteLength, 0);
    const uploadConcurrency = Math.max(
      1,
      Math.floor(options.uploadConcurrency ?? DEFAULT_ARTIFACT_UPLOAD_CONCURRENCY)
    );
    const uploadSemaphore = createAsyncSemaphore(uploadConcurrency);
    let useLegacyInlineFallback = false;
    let stopDispatch = false;
    let hasUploadError = false;
    let firstUploadError: unknown = null;
    let nextArtifactIndex = 0;

    if (compiledArtifacts.length > 0) {
      const artifactWorkerCount = Math.max(1, Math.min(uploadConcurrency, compiledArtifacts.length));
      const artifactWorkers = Array.from({ length: artifactWorkerCount }, async () => {
        while (!stopDispatch) {
          const idx = nextArtifactIndex;
          if (idx >= compiledArtifacts.length) {
            break;
          }
          nextArtifactIndex += 1;
          const artifact = compiledArtifacts[idx];
          if (!artifact) {
            continue;
          }
          try {
            if (artifact.byteLength > multipartThreshold) {
              await uploadArtifactMultipart({
                siteUrl,
                token,
                contentHash,
                artifact,
                chunkBytes: multipartChunk,
                fetchImpl,
                retry: uploadRetry,
                uploadConcurrency,
                uploadSemaphore,
                shouldStop: () => stopDispatch,
              });
              continue;
            }

            await uploadSemaphore.run(async () => {
              if (stopDispatch) {
                return;
              }
              const fileBytes = await readFile(artifact.filePath);
              if (stopDispatch) {
                return;
              }
              const uploadUrl = `${siteUrl}${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?contentHash=${encodeURIComponent(contentHash)}&filename=${encodeURIComponent(artifact.filename)}`;
              const uploadRes = await fetchUploadWithRetry({
                url: uploadUrl,
                init: {
                  method: 'PUT',
                  headers: {
                    authorization: `Bearer ${token}`,
                    'content-type': artifact.contentType,
                    'content-length': String(fileBytes.byteLength),
                    'x-kinloom-sha256': artifact.sha256Hex,
                  },
                  body: fileBytes,
                },
                fetchImpl,
                retry: uploadRetry,
                label: `upload of '${artifact.filename}'`,
              });

              if (uploadRes.status === 404 || uploadRes.status === 405) {
                await uploadRes.body?.cancel().catch(() => undefined);
                if (totalArtifactBytes < BOOK_ARTIFACT_LEGACY_INLINE_MAX_BYTES) {
                  useLegacyInlineFallback = true;
                  stopDispatch = true;
                  return;
                }
                throw new CliValidationError(
                  `Server does not support streaming book uploads (${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE} returned HTTP ${uploadRes.status}) and total artifact size (${totalArtifactBytes} bytes) exceeds safe legacy inline limit (${BOOK_ARTIFACT_LEGACY_INLINE_MAX_BYTES} bytes).`
                );
              }
              if (!uploadRes.ok) {
                throw new CliValidationError(
                  `Artifact upload failed with HTTP ${uploadRes.status}: ${await uploadRes.text()}`
                );
              }
            });
          } catch (err) {
            if (!hasUploadError) {
              hasUploadError = true;
              firstUploadError = err;
              stopDispatch = true;
            }
            break;
          }
        }
      });
      await Promise.all(artifactWorkers);
      if (hasUploadError) {
        throw firstUploadError;
      }
    }

    const manifestArtifacts = useLegacyInlineFallback
      ? await Promise.all(
          compiledArtifacts.map(async (artifact) => ({
            artifactId: artifact.artifactId,
            format: artifact.format,
            kind: artifact.kind,
            volumeNumber: artifact.volumeNumber,
            totalVolumes: artifact.totalVolumes,
            volumeTitle: artifact.volumeTitle,
            filename: artifact.filename,
            contentType: artifact.contentType,
            ...(artifact.pageCount !== undefined ? { pageCount: artifact.pageCount } : {}),
            ...(artifact.epubVolumeCount !== undefined ? { epubVolumeCount: artifact.epubVolumeCount } : {}),
            ...(artifact.kindleCompatible !== undefined
              ? { kindleCompatible: artifact.kindleCompatible }
              : {}),
            contentBase64: (await readFile(artifact.filePath)).toString('base64'),
          }))
        )
      : compiledArtifacts.map((artifact) => ({
          artifactId: artifact.artifactId,
          format: artifact.format,
          kind: artifact.kind,
          volumeNumber: artifact.volumeNumber,
          totalVolumes: artifact.totalVolumes,
          volumeTitle: artifact.volumeTitle,
          filename: artifact.filename,
          contentType: artifact.contentType,
          ...(artifact.pageCount !== undefined ? { pageCount: artifact.pageCount } : {}),
          ...(artifact.epubVolumeCount !== undefined ? { epubVolumeCount: artifact.epubVolumeCount } : {}),
          ...(artifact.kindleCompatible !== undefined ? { kindleCompatible: artifact.kindleCompatible } : {}),
          preuploaded: true as const,
          byteLength: artifact.byteLength,
          sha256: `sha256:${artifact.sha256Hex}`,
        }));

    const publishRes = await fetchImpl(`${siteUrl}${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        contentHash,
        edition: ir.edition,
        engineVersion: ir.engineVersion,
        irSchemaVersion: ir.schemaVersion,
        totalPeople: ir.stats.includedPeople,
        totalVolumes: ir.volumes.length,
        ...(epubTotalVolumes !== undefined ? { epubTotalVolumes } : {}),
        publishedBy: readDictString(env, 'GITHUB_ACTIONS') === 'true' ? 'github-actions' : 'kinloom-cli',
        artifacts: manifestArtifacts,
      }),
    });
    if (!publishRes.ok) {
      throw new CliValidationError(
        `Artifact upload failed with HTTP ${publishRes.status}: ${await publishRes.text()}`
      );
    }
  }

  const summary = {
    skipped: false,
    uploaded: Boolean(siteUrl),
    edition: ir.edition,
    contentHash,
    totalPeople: ir.stats.includedPeople,
    totalVolumes: ir.volumes.length,
    ...(epubTotalVolumes !== undefined ? { epubTotalVolumes } : {}),
    artifactCount: compiledArtifacts.length,
    ...(remoteMediaSummary
      ? {
          mediaStaging: {
            total: remoteMediaSummary.total,
            staged: remoteMediaSummary.staged,
            downscaled: remoteMediaSummary.downscaled,
            skippedOrFailed: remoteMediaSummary.skippedOrFailed,
          },
        }
      : {}),
    outDir,
  };
  if (values.json) {
    ctx.io.stdout(JSON.stringify(summary, null, 2));
  } else {
    ctx.io.stdout(
      `Published ${summary.artifactCount} book artifact(s) across ${summary.totalVolumes} volume(s) (${summary.totalPeople} ancestors, hash=${contentHash.slice(0, 16)}).`
    );
  }
  return EXIT_OK;
}
