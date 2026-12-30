import fs from 'node:fs';
import sharp, { type Metadata } from 'sharp';
import { atomicWriteFileSync } from './cache.js';

export interface SavedImageInfo {
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly kb: number;
}

export const DEFAULT_COMPACT_SCALES: readonly number[] = [1.0, 0.88, 0.76, 0.64, 0.52, 0.42, 0.34, 0.25];
export const DEFAULT_COMPACT_QUALITIES: readonly number[] = [84, 76, 68, 60, 52, 44, 36];

export function orientedDimensions(meta: Metadata): { width: number; height: number } {
  const rawW = meta.width ?? 0;
  const rawH = meta.height ?? 0;
  const orient = meta.orientation ?? 1;
  if (orient >= 5 && orient <= 8) {
    return { width: rawH, height: rawW };
  }
  return { width: rawW, height: rawH };
}

export interface CompactJpegOptions {
  readonly maxWidth?: number;
  readonly maxKb?: number;
  readonly scales?: readonly number[];
  readonly qualities?: readonly number[];
}

export async function encodeCompactJpegBuffer(
  input: Buffer | string,
  options: CompactJpegOptions = {}
): Promise<{ readonly buffer: Buffer; readonly width: number; readonly height: number }> {
  const maxWidth = options.maxWidth ?? 1600;
  const maxKb = options.maxKb ?? 285;
  const targetBytes = Math.max(1024, Math.round(maxKb * 1024));
  const scales = options.scales ?? DEFAULT_COMPACT_SCALES;
  const qualities = options.qualities ?? DEFAULT_COMPACT_QUALITIES;

  const oriented = await sharp(input, { limitInputPixels: false })
    .rotate()
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .toBuffer({ resolveWithObject: true });

  const baseW = oriented.info.width;
  const baseH = oriented.info.height;
  const initialW = maxWidth > 0 && baseW > maxWidth ? maxWidth : baseW;

  let bestBuf: Buffer | null = null;
  let bestW = initialW;
  let bestH = Math.max(1, Math.round((baseH * initialW) / Math.max(1, baseW)));

  for (const scale of scales) {
    const w = Math.max(1, Math.round(initialW * scale));
    const h = Math.max(1, Math.round((baseH * w) / Math.max(1, baseW)));
    const resizedBuf =
      w === baseW && h === baseH
        ? oriented.data
        : await sharp(oriented.data, { limitInputPixels: false })
            .resize({ width: w, height: h, kernel: sharp.kernel.lanczos3, fit: 'fill' })
            .toBuffer();

    for (const quality of qualities) {
      const encoded = await sharp(resizedBuf, { limitInputPixels: false })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
      if (bestBuf === null || encoded.length < bestBuf.length) {
        bestBuf = encoded;
        bestW = w;
        bestH = h;
      }
      if (encoded.length <= targetBytes) {
        return { buffer: encoded, width: w, height: h };
      }
    }
  }

  return {
    buffer: bestBuf ?? oriented.data,
    width: bestW,
    height: bestH,
  };
}

export async function encodeCompactJpeg(
  input: Buffer | string,
  destPath: string,
  options: CompactJpegOptions = {}
): Promise<SavedImageInfo> {
  const { buffer, width, height } = await encodeCompactJpegBuffer(input, options);
  atomicWriteFileSync(destPath, buffer);
  return {
    path: destPath,
    width,
    height,
    bytes: buffer.length,
    kb: Math.round((buffer.length / 1024) * 10) / 10,
  };
}

export function escapeSvgText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export async function convertTiffToJpeg(
  srcPathOrBytes: string | Buffer,
  destPath: string,
  quality = 88
): Promise<SavedImageInfo> {
  const { data, info } = await sharp(srcPathOrBytes, { limitInputPixels: false })
    .rotate()
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });

  atomicWriteFileSync(destPath, data);
  return {
    path: destPath,
    width: info.width,
    height: info.height,
    bytes: data.length,
    kb: Math.round((data.length / 1024) * 10) / 10,
  };
}

export async function downscaleForOcr(
  srcPath: string,
  maxDim: number
): Promise<{
  readonly buffer: Buffer;
  readonly origWidth: number;
  readonly origHeight: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly downscaled: boolean;
}> {
  const raw = await fs.promises.readFile(srcPath);
  const meta = await sharp(raw, { limitInputPixels: false }).metadata();
  const { width: origWidth, height: origHeight } = orientedDimensions(meta);
  const longest = Math.max(origWidth, origHeight);

  if (maxDim <= 0 || longest <= maxDim) {
    return {
      buffer: raw,
      origWidth,
      origHeight,
      width: origWidth,
      height: origHeight,
      scale: 1,
      downscaled: false,
    };
  }

  const scale = maxDim / longest;
  const targetW = Math.max(1, Math.round(origWidth * scale));
  const targetH = Math.max(1, Math.round(origHeight * scale));
  const { data, info } = await sharp(raw, { limitInputPixels: false })
    .rotate()
    .resize({ width: targetW, height: targetH, kernel: sharp.kernel.lanczos3, fit: 'fill' })
    .png()
    .toBuffer({ resolveWithObject: true });

  return {
    buffer: data,
    origWidth,
    origHeight,
    width: info.width,
    height: info.height,
    scale: info.width / Math.max(1, origWidth),
    downscaled: true,
  };
}

export async function downscaleForCursiveOcr(
  srcPath: string,
  options: {
    readonly triggerBytes?: number;
    readonly targetKb?: number;
    readonly maxWidth?: number;
  } = {}
): Promise<{
  readonly buffer: Buffer;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly downscaled: boolean;
}> {
  const triggerBytes = options.triggerBytes ?? 350 * 1024;
  const targetKb = options.targetKb ?? 285;
  const maxWidth = options.maxWidth ?? 2400;
  const raw = fs.readFileSync(srcPath);
  const meta = await sharp(raw, { limitInputPixels: false }).metadata();
  const { width, height } = orientedDimensions(meta);

  if (raw.length <= triggerBytes && width <= maxWidth) {
    return {
      buffer: raw,
      width,
      height,
      bytes: raw.length,
      downscaled: false,
    };
  }

  const encoded = await encodeCompactJpegBuffer(raw, { maxWidth, maxKb: targetKb });
  return {
    buffer: encoded.buffer,
    width: encoded.width,
    height: encoded.height,
    bytes: encoded.buffer.length,
    downscaled: true,
  };
}
