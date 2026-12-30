import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp, { type Metadata } from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyntheticPng } from '../testing/imageTestHelpers.js';
import {
  convertTiffToJpeg,
  downscaleForCursiveOcr,
  downscaleForOcr,
  encodeCompactJpeg,
  encodeCompactJpegBuffer,
  escapeSvgText,
  orientedDimensions,
} from './image.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-image-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('records runtime sharp image helpers', () => {
  it('encodes compact JPEG within KB budget and handles fallback options', async () => {
    const dir = makeTempDir();
    const png = await createSyntheticPng(800, 600, { r: 230, g: 220, b: 200 });

    const jpgPath = path.join(dir, 'compact.jpg');
    const saved = await encodeCompactJpeg(png, jpgPath, { maxWidth: 400, maxKb: 40 });
    expect(saved.width).toBe(400);
    expect(saved.height).toBe(300);
    expect(saved.bytes).toBeLessThanOrEqual(40 * 1024);
    expect(fs.readFileSync(jpgPath).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));

    const defaultSaved = await encodeCompactJpeg(png, path.join(dir, 'default.jpg'));
    expect(defaultSaved.width).toBe(800);
    expect(defaultSaved.height).toBe(600);

    const fallback = await encodeCompactJpegBuffer(png, {
      maxWidth: 0,
      maxKb: 0.001,
      scales: [1.0],
      qualities: [90],
    });
    expect(fallback.width).toBe(800);
    expect(fallback.height).toBe(600);
    expect(fallback.buffer.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));

    const emptyAttempt = await encodeCompactJpegBuffer(png, {
      scales: [],
      qualities: [],
    });
    expect(emptyAttempt.width).toBe(800);
    expect(emptyAttempt.height).toBe(600);
    expect(emptyAttempt.buffer.length).toBeGreaterThan(0);
  });

  it('escapes SVG text entities and computes oriented dimensions', () => {
    expect(escapeSvgText(`A & B < "C" 'D' > E`)).toBe('A &amp; B &lt; &quot;C&quot; &apos;D&apos; &gt; E');
    expect(orientedDimensions({ width: 100, height: 200 } as Metadata)).toEqual({ width: 100, height: 200 });
    expect(orientedDimensions({ width: 100, height: 200, orientation: 6 } as Metadata)).toEqual({
      width: 200,
      height: 100,
    });
    expect(orientedDimensions({} as Metadata)).toEqual({ width: 0, height: 0 });
  });

  it('supports TIFF-to-JPEG conversion', async () => {
    const dir = makeTempDir();
    const panelA = await createSyntheticPng(200, 100, { r: 210, g: 220, b: 230 });
    const tiffPath = path.join(dir, 'scan.tif');
    const tiffBuf = await sharp(panelA).tiff().toBuffer();
    fs.writeFileSync(tiffPath, tiffBuf);
    const jpegFromTiff = path.join(dir, 'scan.jpg');
    const converted = await convertTiffToJpeg(tiffPath, jpegFromTiff);
    expect(converted.width).toBe(200);
    expect(converted.height).toBe(100);
    expect(fs.readFileSync(jpegFromTiff).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it('reads disk once asynchronously without readFileSync when downscaleForOcr skips resizing', async () => {
    const dir = makeTempDir();
    const smallPath = path.join(dir, 'small.png');
    const smallBuf = await createSyntheticPng(400, 200, { r: 240, g: 240, b: 240 });
    fs.writeFileSync(smallPath, smallBuf);

    const readFileSpy = vi.spyOn(fs.promises, 'readFile');
    const readFileSyncSpy = vi.spyOn(fs, 'readFileSync');

    const result = await downscaleForOcr(smallPath, 1000);
    expect(readFileSpy).toHaveBeenCalledTimes(1);
    expect(readFileSpy).toHaveBeenCalledWith(smallPath);
    expect(readFileSyncSpy).not.toHaveBeenCalled();
    expect(result.downscaled).toBe(false);
    expect(result.origWidth).toBe(400);
    expect(result.origHeight).toBe(200);
    expect(result.width).toBe(400);
    expect(result.height).toBe(200);
    expect(result.scale).toBe(1);
    expect(result.buffer).toEqual(smallBuf);

    readFileSpy.mockClear();
    const disabled = await downscaleForOcr(smallPath, 0);
    expect(readFileSpy).toHaveBeenCalledTimes(1);
    expect(readFileSyncSpy).not.toHaveBeenCalled();
    expect(disabled.downscaled).toBe(false);
    expect(disabled.scale).toBe(1);
    expect(disabled.buffer).toEqual(smallBuf);
  });

  it('reads disk once asynchronously without readFileSync when downscaleForOcr resizes', async () => {
    const dir = makeTempDir();
    const widePath = path.join(dir, 'wide.png');
    const wideBuf = await createSyntheticPng(4000, 1000, { r: 240, g: 240, b: 240 });
    fs.writeFileSync(widePath, wideBuf);

    const readFileSpy = vi.spyOn(fs.promises, 'readFile');
    const readFileSyncSpy = vi.spyOn(fs, 'readFileSync');

    const down = await downscaleForOcr(widePath, 2000);
    expect(readFileSpy).toHaveBeenCalledTimes(1);
    expect(readFileSpy).toHaveBeenCalledWith(widePath);
    expect(readFileSyncSpy).not.toHaveBeenCalled();
    expect(down.downscaled).toBe(true);
    expect(down.origWidth).toBe(4000);
    expect(down.origHeight).toBe(1000);
    expect(down.width).toBe(2000);
    expect(down.height).toBe(500);
    expect(down.scale).toBeCloseTo(0.5, 4);

    const downMeta = await sharp(down.buffer).metadata();
    expect(downMeta.format).toBe('png');
    expect(downMeta.width).toBe(2000);
    expect(downMeta.height).toBe(500);

    const rotatedPath = path.join(dir, 'rotated.jpg');
    const rotatedBuf = await sharp(await createSyntheticPng(1000, 4000, { r: 220, g: 220, b: 220 }))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    fs.writeFileSync(rotatedPath, rotatedBuf);

    readFileSpy.mockClear();
    const rotatedDown = await downscaleForOcr(rotatedPath, 2000);
    expect(readFileSpy).toHaveBeenCalledTimes(1);
    expect(readFileSyncSpy).not.toHaveBeenCalled();
    expect(rotatedDown.downscaled).toBe(true);
    expect(rotatedDown.origWidth).toBe(4000);
    expect(rotatedDown.origHeight).toBe(1000);
    expect(rotatedDown.width).toBe(2000);
    expect(rotatedDown.height).toBe(500);
    const rotatedMeta = await sharp(rotatedDown.buffer).metadata();
    expect(rotatedMeta.format).toBe('png');
    expect(rotatedMeta.width).toBe(2000);
    expect(rotatedMeta.height).toBe(500);
  });

  it('returns the raw buffer without resizing when image metadata omits dimensions', async () => {
    const dir = makeTempDir();
    const imgPath = path.join(dir, 'missing-dims.png');
    const imgBuf = await createSyntheticPng(120, 80, { r: 200, g: 200, b: 200 });
    fs.writeFileSync(imgPath, imgBuf);

    const readFileSpy = vi.spyOn(fs.promises, 'readFile');
    const readFileSyncSpy = vi.spyOn(fs, 'readFileSync');
    const emptyMeta = {} as Metadata;
    vi.spyOn(sharp.prototype, 'metadata').mockResolvedValueOnce(emptyMeta);

    const result = await downscaleForOcr(imgPath, 100);
    expect(readFileSpy).toHaveBeenCalledTimes(1);
    expect(readFileSyncSpy).not.toHaveBeenCalled();
    expect(result).toEqual({
      buffer: imgBuf,
      origWidth: 0,
      origHeight: 0,
      width: 0,
      height: 0,
      scale: 1,
      downscaled: false,
    });
  });

  it('handles cursive OCR keep and downscale branches', async () => {
    const dir = makeTempDir();
    const smallPath = path.join(dir, 'cursive.png');
    const smallBuf = await createSyntheticPng(200, 120, { r: 235, g: 235, b: 235 });
    fs.writeFileSync(smallPath, smallBuf);

    const kept = await downscaleForCursiveOcr(smallPath);
    expect(kept.downscaled).toBe(false);
    expect(kept.width).toBe(200);
    expect(kept.height).toBe(120);
    expect(kept.bytes).toBe(smallBuf.length);
    expect(kept.buffer).toEqual(smallBuf);

    const shrunk = await downscaleForCursiveOcr(smallPath, {
      triggerBytes: 1,
      maxWidth: 100,
      targetKb: 50,
    });
    expect(shrunk.downscaled).toBe(true);
    expect(shrunk.width).toBe(100);
    expect(shrunk.height).toBe(60);
    expect(shrunk.bytes).toBe(shrunk.buffer.length);
  });
});
