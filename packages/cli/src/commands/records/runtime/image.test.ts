import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { createSyntheticPng } from '../testing/imageTestHelpers.js';
import { convertTiffToJpeg, downscaleForOcr, encodeCompactJpeg } from './image.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-image-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('records runtime sharp image helpers', () => {
  it('encodes compact JPEG within KB budget', async () => {
    const dir = makeTempDir();
    const png = await createSyntheticPng(800, 600, { r: 230, g: 220, b: 200 });

    const jpgPath = path.join(dir, 'compact.jpg');
    const saved = await encodeCompactJpeg(png, jpgPath, { maxWidth: 400, maxKb: 40 });
    expect(saved.width).toBeLessThanOrEqual(400);
    expect(saved.bytes).toBeLessThanOrEqual(40 * 1024);
    expect(fs.existsSync(jpgPath)).toBe(true);
  });

  it('supports TIFF-to-JPEG conversion and OCR downscaling', async () => {
    const dir = makeTempDir();
    const widePath = path.join(dir, 'wide.png');
    const wideBuf = await createSyntheticPng(4000, 1000, { r: 240, g: 240, b: 240 });
    fs.writeFileSync(widePath, wideBuf);

    const down = await downscaleForOcr(widePath, 2000);
    expect(down.downscaled).toBe(true);
    expect(down.width).toBe(2000);
    expect(down.height).toBe(500);
    expect(down.scale).toBeCloseTo(0.5, 4);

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
});
