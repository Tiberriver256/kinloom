import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { renderOgCardSvg } from '../packages/core/dist/index.js';
import { createResvgOgImageRasterizer } from '../packages/worker/dist/adapters/resvgOgRasterizer.js';
import { lintOgCard, parsePngHeader } from './og-preview-linter.mjs';
import { buildSyntheticPortraitJpeg, generateOgPreviewDeck } from './preview-og-cards.mjs';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-og-preview-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('OG card layout & defect linter', () => {
  const rasterizer = createResvgOgImageRasterizer();

  it('passes a clean 1200x630 card with portrait, short title, and zero default marketing credit', async () => {
    const jpeg = await buildSyntheticPortraitJpeg();
    const dataUri = `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}`;
    const svg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE',
      title: 'Clara Vance',
      subtitle: '1872–1948',
      metadataLine: 'ARCHIVAL RECORD',
      vignetteDataUri: dataUri,
    });
    const pngBytes = await rasterizer.rasterizeSvgToPng(svg, { width: 1200, height: 630 });

    const report = await lintOgCard({
      id: 'clean-person',
      svg,
      pngBytes,
      expectPortrait: true,
    });

    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.metrics.width).toBe(1200);
    expect(report.metrics.height).toBe(630);
    expect(report.metrics.hasEmbeddedImage).toBe(true);
    expect(report.metrics.maxLeftTextRightX).toBeLessThanOrEqual(808 - 36);
  });

  it('catches duplicate visible branding strings and unwanted default marketing text such as BUILT WITH KINLOOM', async () => {
    const svg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE',
      title: 'Clara Vance',
      subtitle: '1872–1948',
      metadataLine: 'Built with Kinloom',
      footerCredit: 'Built with Kinloom',
    });
    const pngBytes = await rasterizer.rasterizeSvgToPng(svg, { width: 1200, height: 630 });

    const report = await lintOgCard({
      id: 'dup-brand',
      svg,
      pngBytes,
    });

    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.code === 'duplicate-text')).toBe(true);
    expect(report.errors.some((e) => e.code === 'marketing-credit')).toBe(true);
    expect(report.metrics.duplicateStrings).toEqual([{ text: 'BUILT WITH KINLOOM', count: 2 }]);
  });

  it('catches text colliding with the right frame, tight gutters (<36px), and mid-word ellipsis cuts', async () => {
    const baseSvg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE',
      title: 'Clara Vance',
      subtitle: '1872–1948',
    });
    const collidingSvg = baseSvg
      .replace('font-size="74"', 'font-size="96"')
      .replace('>Clara Vance<', '>Walter Henry Mercers Long Overflow Title<');
    const collidingPng = await rasterizer.rasterizeSvgToPng(collidingSvg, { width: 1200, height: 630 });
    const collisionReport = await lintOgCard({
      id: 'clipped-name',
      svg: collidingSvg,
      pngBytes: collidingPng,
    });
    expect(collisionReport.ok).toBe(false);
    expect(collisionReport.errors.some((e) => e.code === 'text-frame-collision')).toBe(true);
    expect(collisionReport.metrics.maxLeftTextRightX).toBeGreaterThan(808);

    const midWordSvg = baseSvg.replace('>1872–1948<', '>Interactive explorer for Alder Fa…<');
    const midWordPng = await rasterizer.rasterizeSvgToPng(midWordSvg, { width: 1200, height: 630 });
    const midWordReport = await lintOgCard({
      id: 'mid-word-cut',
      svg: midWordSvg,
      pngBytes: midWordPng,
    });
    expect(midWordReport.ok).toBe(false);
    expect(midWordReport.errors.some((e) => e.code === 'mid-word-truncation')).toBe(true);
  });

  it('catches a missing portrait when portrait was expected or dropped by fallback', async () => {
    const svg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE',
      title: 'Clara Vance',
      subtitle: '1872–1948',
      metadataLine: 'ARCHIVAL RECORD',
    });
    const pngBytes = await rasterizer.rasterizeSvgToPng(svg, { width: 1200, height: 630 });

    const report = await lintOgCard({
      id: 'missing-portrait-case',
      svg,
      pngBytes,
      expectPortrait: true,
      portraitFallbackTriggered: true,
    });

    expect(report.ok).toBe(false);
    const missing = report.errors.find((e) => e.code === 'missing-portrait');
    expect(missing).toBeDefined();
    expect(missing?.message).toContain('recommendedMaxBytes');
  });

  it('catches a blank portrait frame when resvg fails to decode an embedded WebP image', async () => {
    const jpeg = await buildSyntheticPortraitJpeg();
    const webp = await sharp(Buffer.from(jpeg)).webp({ quality: 80 }).toBuffer();
    const svg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE',
      title: 'Clara Vance',
      subtitle: '1872–1948',
      metadataLine: 'ARCHIVAL RECORD',
      vignetteDataUri: `data:image/webp;base64,${webp.toString('base64')}`,
    });
    const pngBytes = await rasterizer.rasterizeSvgToPng(svg, { width: 1200, height: 630 });

    const report = await lintOgCard({
      id: 'blank-webp-portrait',
      svg,
      pngBytes,
      expectPortrait: true,
    });

    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.code === 'missing-portrait')).toBe(true);
  });

  it('catches invalid PNG magic bytes and wrong PNG dimensions', async () => {
    const svg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE',
      title: 'Clara Vance',
      subtitle: '1872–1948',
      metadataLine: 'ARCHIVAL RECORD',
    });

    const badMagic = await lintOgCard({
      id: 'bad-magic',
      svg,
      pngBytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
    });
    expect(badMagic.ok).toBe(false);
    expect(badMagic.errors.some((e) => e.code === 'invalid-png')).toBe(true);

    const wrongSizeBuf = await sharp({
      create: { width: 600, height: 315, channels: 4, background: { r: 245, g: 239, b: 226, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const wrongSize = await lintOgCard({
      id: 'wrong-size',
      svg,
      pngBytes: new Uint8Array(wrongSizeBuf),
    });
    expect(wrongSize.ok).toBe(false);
    expect(wrongSize.errors.some((e) => e.code === 'invalid-png')).toBe(true);
  });

  it('generates full synthetic deck passing 21/21 lint checks, HTML workbench, and < 60 KB baseline JPEG contact sheets', async () => {
    const outDir = createTempDir();
    const result = await generateOgPreviewDeck({ outDir, contactSheet: true });

    expect(result.cards.length).toBe(21);
    expect(result.lintReport.ok).toBe(true);
    expect(result.lintReport.errorCount).toBe(0);
    expect(result.lintReport.warningCount).toBe(0);
    expect(fs.existsSync(result.indexPath)).toBe(true);
    const html = fs.readFileSync(result.indexPath, 'utf8');
    expect(html).toContain('iMessage / SMS');
    expect(html).toContain('Slack');
    expect(html).toContain('X / Twitter');
    expect(html).toContain('Safe-zone');
    expect(html).toContain('og:image:width');

    for (const card of result.cards) {
      const header = parsePngHeader(card.pngBytes);
      expect(header.validMagic).toBe(true);
      expect(header.width).toBe(1200);
      expect(header.height).toBe(630);
    }

    expect(result.contactSheets.length).toBeGreaterThanOrEqual(5);
    for (const sheet of result.contactSheets) {
      const jpegBytes = fs.readFileSync(sheet.path);
      expect(jpegBytes.byteLength).toBeLessThan(60 * 1024);
      const meta = await sharp(jpegBytes).metadata();
      expect(meta.format).toBe('jpeg');
      expect(meta.isProgressive).toBe(false);
    }
  }, 30_000);
});
