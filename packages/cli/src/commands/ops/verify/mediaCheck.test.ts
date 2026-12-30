import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fastLocaleCompare, type MediaItem, type MediaLifespanFinding } from '@kinloom/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../../../cli/runCli.js';
import { EXIT_OK } from '../../../errors.js';
import { hashFileSha256Async } from '../shared/mediaFiles.js';
import { runVerifyCommand } from '../verify.js';
import {
  checkMediaLifespan,
  formatMediaLifespanWarning,
  verifyMediaFilesOnDisk,
  verifyMediaFilesOnDiskAsync,
} from './mediaCheck.js';
import { collectVerifyDiagnostics, formatVerifyTextReport } from './report.js';
import type { VerifyCommandResult } from './types.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

function makeMediaItem(id: string, file: string): MediaItem {
  return {
    id,
    kind: 'family_photo',
    file,
    caption: `Synthetic fixture ${id}`,
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('verifyMediaFilesOnDisk size-bucket pre-filtering', () => {
  it('skips hashing files whose byte size is unique', async () => {
    const repoDir = await makeTempDir('kinloom-media-check-unique-');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(mediaDir, { recursive: true });
    await writeFile(path.join(mediaDir, 'alpha.jpg'), Buffer.alloc(128, 0x11));
    await writeFile(path.join(mediaDir, 'beta.jpg'), Buffer.alloc(256, 0x22));
    await writeFile(path.join(mediaDir, 'gamma.jpg'), Buffer.alloc(512, 0x33));

    const readSpy = vi.spyOn(fs, 'readFileSync');

    const result = verifyMediaFilesOnDisk(repoDir, [
      makeMediaItem('med_alpha', '/media/alpha.jpg'),
      makeMediaItem('med_beta', '/media/beta.jpg'),
      makeMediaItem('med_gamma', '/media/gamma.jpg'),
    ]);

    expect(result).toEqual({
      ok: true,
      mediaLayout: 'media',
      checkedCount: 3,
      missingFiles: [],
      duplicateFiles: [],
      duplicateHashes: [],
      formatMismatches: [],
    });
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('hashes same-size distinct files with different content and reports empty duplicateHashes', async () => {
    const repoDir = await makeTempDir('kinloom-media-check-same-size-diff-');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(mediaDir, { recursive: true });
    await writeFile(path.join(mediaDir, 'first.jpg'), Buffer.alloc(256, 0xaa));
    await writeFile(path.join(mediaDir, 'second.jpg'), Buffer.alloc(256, 0xbb));
    await writeFile(path.join(mediaDir, 'unique.jpg'), Buffer.alloc(300, 0xcc));

    const readSpy = vi.spyOn(fs, 'readFileSync');

    const result = verifyMediaFilesOnDisk(repoDir, [
      makeMediaItem('med_first', '/media/first.jpg'),
      makeMediaItem('med_second', '/media/second.jpg'),
      makeMediaItem('med_unique', '/media/unique.jpg'),
    ]);

    expect(result.ok).toBe(true);
    expect(result.checkedCount).toBe(3);
    expect(result.missingFiles).toEqual([]);
    expect(result.duplicateFiles).toEqual([]);
    expect(result.duplicateHashes).toEqual([]);
    expect(readSpy).toHaveBeenCalledTimes(2);
    const readPaths = readSpy.mock.calls.map((call) => String(call[0]));
    expect(readPaths).toContain(path.resolve(mediaDir, 'first.jpg'));
    expect(readPaths).toContain(path.resolve(mediaDir, 'second.jpg'));
    expect(readPaths).not.toContain(path.resolve(mediaDir, 'unique.jpg'));
  });

  it('reports sorted duplicateHashes for true binary duplicates across distinct paths and skips unique-size siblings', async () => {
    const repoDir = await makeTempDir('kinloom-media-check-dups-');
    const mediaDir = path.join(repoDir, 'archive-media', 'media');
    await mkdir(mediaDir, { recursive: true });

    const pairABytes = Buffer.from('alder-family-portrait-bytes-pair-a');
    const pairBBytes = Buffer.from('mercer-census-scan-bytes-pair-b-longer');
    const uniqueBytes = Buffer.from('sidney-jones-unique-size');

    await writeFile(path.join(mediaDir, 'z-copy.jpg'), pairABytes);
    await writeFile(path.join(mediaDir, 'a-orig.jpg'), pairABytes);
    await writeFile(path.join(mediaDir, 'm-copy.jpg'), pairBBytes);
    await writeFile(path.join(mediaDir, 'b-orig.jpg'), pairBBytes);
    await writeFile(path.join(mediaDir, 'unique.jpg'), uniqueBytes);

    const readSpy = vi.spyOn(fs, 'readFileSync');

    const result = verifyMediaFilesOnDisk(repoDir, [
      makeMediaItem('med_z', '/media/z-copy.jpg'),
      makeMediaItem('med_a', '/media/a-orig.jpg'),
      makeMediaItem('med_m', '/media/m-copy.jpg'),
      makeMediaItem('med_b', '/media/b-orig.jpg'),
      makeMediaItem('med_u', '/media/unique.jpg'),
    ]);

    const expected = [
      {
        sha256: sha256Hex(pairABytes),
        byteSize: pairABytes.byteLength,
        files: ['/media/a-orig.jpg', '/media/z-copy.jpg'],
        mediaIds: ['med_a', 'med_z'],
      },
      {
        sha256: sha256Hex(pairBBytes),
        byteSize: pairBBytes.byteLength,
        files: ['/media/b-orig.jpg', '/media/m-copy.jpg'],
        mediaIds: ['med_b', 'med_m'],
      },
    ].toSorted((a, b) => fastLocaleCompare(a.sha256, b.sha256));

    expect(result.ok).toBe(true);
    expect(result.mediaLayout).toBe('archive-media');
    expect(result.checkedCount).toBe(5);
    expect(result.duplicateFiles).toEqual([]);
    expect(result.duplicateHashes).toEqual(expected);
    expect(readSpy).toHaveBeenCalledTimes(4);
  });

  it('reports duplicateFiles and skips hashing when two entries share one fileUrl of unique byte size', async () => {
    const repoDir = await makeTempDir('kinloom-media-check-shared-url-');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(mediaDir, { recursive: true });
    await writeFile(path.join(mediaDir, 'shared.jpg'), Buffer.alloc(192, 0x55));

    const readSpy = vi.spyOn(fs, 'readFileSync');

    const result = verifyMediaFilesOnDisk(repoDir, [
      makeMediaItem('med_2', '/media/shared.jpg'),
      makeMediaItem('med_1', '/media/shared.jpg'),
    ]);

    expect(result.ok).toBe(false);
    expect(result.checkedCount).toBe(2);
    expect(result.missingFiles).toEqual([]);
    expect(result.duplicateFiles).toEqual([
      {
        file: 'media/shared.jpg',
        mediaIds: ['med_1', 'med_2'],
      },
    ]);
    expect(result.duplicateHashes).toEqual([]);
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('includes all three mediaIds and both sorted files when two entries share a fileUrl and a third distinct fileUrl has identical content', async () => {
    const repoDir = await makeTempDir('kinloom-media-check-shared-plus-dup-');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(mediaDir, { recursive: true });
    const content = Buffer.from('identical-archival-document-scan-bytes');
    await writeFile(path.join(mediaDir, 'scan-b.jpg'), content);
    await writeFile(path.join(mediaDir, 'scan-a.jpg'), content);

    const readSpy = vi.spyOn(fs, 'readFileSync');

    const result = verifyMediaFilesOnDisk(repoDir, [
      makeMediaItem('med_c', '/media/scan-b.jpg'),
      makeMediaItem('med_a', '/media/scan-b.jpg'),
      makeMediaItem('med_b', '/media/scan-a.jpg'),
    ]);

    expect(result.ok).toBe(false);
    expect(result.checkedCount).toBe(3);
    expect(result.missingFiles).toEqual([]);
    expect(result.duplicateFiles).toEqual([
      {
        file: 'media/scan-b.jpg',
        mediaIds: ['med_a', 'med_c'],
      },
    ]);
    expect(result.duplicateHashes).toEqual([
      {
        sha256: sha256Hex(content),
        byteSize: content.byteLength,
        files: ['/media/scan-a.jpg', '/media/scan-b.jpg'],
        mediaIds: ['med_a', 'med_b', 'med_c'],
      },
    ]);
    expect(readSpy).toHaveBeenCalledTimes(2);
  });

  it('rejects 0-byte files, broken symlinks, and unreadable files in pass 1 without hashing them, while detecting valid symlink duplicates', async () => {
    const repoDir = await makeTempDir('kinloom-media-check-edge-cases-');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(mediaDir, { recursive: true });

    const originalBytes = Buffer.from('zhang-wei-synthetic-archival-photo');
    const originalPath = path.join(mediaDir, 'original.jpg');
    const linkPath = path.join(mediaDir, 'alias-link.jpg');
    const brokenLinkPath = path.join(mediaDir, 'broken-link.jpg');
    const emptyAPath = path.join(mediaDir, 'empty-a.jpg');
    const emptyBPath = path.join(mediaDir, 'empty-b.jpg');
    const unreadablePath = path.join(mediaDir, 'unreadable.jpg');

    await writeFile(originalPath, originalBytes);
    await symlink(originalPath, linkPath);
    await symlink(path.join(mediaDir, 'does-not-exist.jpg'), brokenLinkPath);
    await writeFile(emptyAPath, Buffer.alloc(0));
    await writeFile(emptyBPath, Buffer.alloc(0));
    await writeFile(unreadablePath, Buffer.from('unreadable-unique-size-payload'));

    const runningAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    if (runningAsRoot) {
      const realAccessSync = fs.accessSync.bind(fs);
      vi.spyOn(fs, 'accessSync').mockImplementation((target, mode) => {
        if (path.resolve(String(target)) === path.resolve(unreadablePath)) {
          const err = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
          throw err;
        }
        return realAccessSync(target, mode);
      });
    } else {
      await chmod(unreadablePath, 0o000);
    }

    const readSpy = vi.spyOn(fs, 'readFileSync');

    try {
      const result = verifyMediaFilesOnDisk(repoDir, [
        makeMediaItem('med_empty_a', '/media/empty-a.jpg'),
        makeMediaItem('med_empty_b', '/media/empty-b.jpg'),
        makeMediaItem('med_broken', '/media/broken-link.jpg'),
        makeMediaItem('med_unreadable', '/media/unreadable.jpg'),
        makeMediaItem('med_link', '/media/alias-link.jpg'),
        makeMediaItem('med_orig', '/media/original.jpg'),
      ]);

      expect(result.ok).toBe(false);
      expect(result.checkedCount).toBe(6);
      expect(result.missingFiles.map((entry) => ({ id: entry.id, reason: entry.reason }))).toEqual([
        { id: 'med_empty_a', reason: 'file is empty (0 bytes)' },
        { id: 'med_empty_b', reason: 'file is empty (0 bytes)' },
        { id: 'med_broken', reason: 'file not found on disk' },
        { id: 'med_unreadable', reason: 'file is not readable' },
      ]);
      expect(result.duplicateHashes).toEqual([
        {
          sha256: sha256Hex(originalBytes),
          byteSize: originalBytes.byteLength,
          files: ['/media/alias-link.jpg', '/media/original.jpg'],
          mediaIds: ['med_link', 'med_orig'],
        },
      ]);
      expect(readSpy).toHaveBeenCalledTimes(2);
    } finally {
      if (!runningAsRoot) {
        await chmod(unreadablePath, 0o644);
      }
    }
  });
});

describe('verifyMediaFilesOnDisk raster magic-byte extension check', () => {
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const webpHeader = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  const gif89aHeader = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00', 'ascii');
  const gif87aHeader = Buffer.from('GIF87a\x01\x00\x01\x00\x80\x00', 'ascii');

  it('passes cleanly when raster extensions match magic bytes and skips non-raster assets without calling readFileSync', async () => {
    const repoDir = await makeTempDir('kinloom-media-magic-ok-');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(mediaDir, { recursive: true });
    await writeFile(path.join(mediaDir, 'scan.png'), Buffer.concat([pngHeader, Buffer.alloc(10, 1)]));
    await writeFile(path.join(mediaDir, 'portrait.jpg'), Buffer.concat([jpegHeader, Buffer.alloc(20, 2)]));
    await writeFile(path.join(mediaDir, 'letter.jpeg'), Buffer.concat([jpegHeader, Buffer.alloc(30, 3)]));
    await writeFile(path.join(mediaDir, 'map.webp'), Buffer.concat([webpHeader, Buffer.alloc(40, 4)]));
    await writeFile(path.join(mediaDir, 'seal-a.gif'), Buffer.concat([gif89aHeader, Buffer.alloc(50, 5)]));
    await writeFile(path.join(mediaDir, 'seal-b.gif'), Buffer.concat([gif87aHeader, Buffer.alloc(60, 6)]));
    await writeFile(
      path.join(mediaDir, 'crest.svg'),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
    );

    const readSpy = vi.spyOn(fs, 'readFileSync');

    const result = verifyMediaFilesOnDisk(repoDir, [
      makeMediaItem('med_png', '/media/scan.png'),
      makeMediaItem('med_jpg', '/media/portrait.jpg'),
      makeMediaItem('med_jpeg', '/media/letter.jpeg'),
      makeMediaItem('med_webp', '/media/map.webp'),
      makeMediaItem('med_gif_a', '/media/seal-a.gif'),
      makeMediaItem('med_gif_b', '/media/seal-b.gif'),
      makeMediaItem('med_svg', '/media/crest.svg'),
    ]);

    expect(result.ok).toBe(true);
    expect(result.formatMismatches).toEqual([]);
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('flags extension vs magic-byte mismatches across PNG, JPEG, WebP, and GIF and reports actionable verify errors', async () => {
    const repoDir = await makeTempDir('kinloom-media-magic-mismatch-');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(mediaDir, { recursive: true });

    const jpegInPngPath = path.join(mediaDir, 'alder-1925-notice.png');
    const pngInJpgPath = path.join(mediaDir, 'alder-1880-census.jpg');
    const webpInPngPath = path.join(mediaDir, 'zhang-1900-map.png');
    const gifInWebpPath = path.join(mediaDir, 'garcia-1910-seal.webp');

    await writeFile(jpegInPngPath, Buffer.concat([jpegHeader, Buffer.alloc(16, 0xaa)]));
    await writeFile(pngInJpgPath, Buffer.concat([pngHeader, Buffer.alloc(24, 0xbb)]));
    await writeFile(webpInPngPath, Buffer.concat([webpHeader, Buffer.alloc(32, 0xcc)]));
    await writeFile(gifInWebpPath, Buffer.concat([gif89aHeader, Buffer.alloc(40, 0xdd)]));

    const result = verifyMediaFilesOnDisk(repoDir, [
      makeMediaItem('med_z_gif', '/media/garcia-1910-seal.webp'),
      makeMediaItem('med_a_jpeg_png', '/media/alder-1925-notice.png'),
      makeMediaItem('med_b_png_jpg', '/media/alder-1880-census.jpg'),
      makeMediaItem('med_c_webp_png', '/media/zhang-1900-map.png'),
    ]);

    expect(result.ok).toBe(false);
    expect(result.missingFiles).toEqual([]);
    expect(result.duplicateFiles).toEqual([]);
    expect(result.formatMismatches).toEqual([
      {
        id: 'med_a_jpeg_png',
        file: '/media/alder-1925-notice.png',
        expectedPath: jpegInPngPath,
        declaredFormat: 'png',
        detectedFormat: 'jpeg',
        expectedExtension: '.jpg',
      },
      {
        id: 'med_b_png_jpg',
        file: '/media/alder-1880-census.jpg',
        expectedPath: pngInJpgPath,
        declaredFormat: 'jpeg',
        detectedFormat: 'png',
        expectedExtension: '.png',
      },
      {
        id: 'med_c_webp_png',
        file: '/media/zhang-1900-map.png',
        expectedPath: webpInPngPath,
        declaredFormat: 'png',
        detectedFormat: 'webp',
        expectedExtension: '.webp',
      },
      {
        id: 'med_z_gif',
        file: '/media/garcia-1910-seal.webp',
        expectedPath: gifInWebpPath,
        declaredFormat: 'webp',
        detectedFormat: 'gif',
        expectedExtension: '.gif',
      },
    ]);

    const emptyCounts = {
      people: 1,
      living_redacted: 0,
      events: 0,
      residence_spans: 0,
      places: 0,
      sources: 0,
      media: 4,
      narratives: 0,
    };
    const diagInput = {
      duplicateIds: { ok: true, duplicates: [] },
      unknownKeys: { ok: true, filesChecked: 0, entriesChecked: 0, hits: [] },
      citations: { ok: true, narrativesChecked: 0, errors: [] },
      places: { ok: true, placesChecked: 0, invalidPlaces: [] },
      ssn: { ok: true, filesScanned: 0, hits: [] },
      compile: {
        ok: true,
        privateCounts: emptyCounts,
        publicCounts: emptyCounts,
        privateReviewFlags: [],
        publicReviewFlags: [],
        privateLivingLeaks: [],
        publicLivingLeaks: [],
        duplicateResidenceSpans: [],
      },
      media: result,
      livingNames: { ok: true, hits: [] },
      hygiene: {
        warnings: [],
        counts: {
          duplicate_vital_event: 0,
          child_marriage: 0,
          parent_child_chronology: 0,
          excess_parents: 0,
          placeholder_event: 0,
        },
      },
      pronunciation: {
        pluginId: 'builtin',
        id: 'pronunciation',
        name: 'Pronunciation',
        ok: true,
        strictOk: true,
        durationMs: 0,
        errors: [],
        warnings: [],
        strictFailures: [],
      },
      externalMedia: { ok: true, checkedCount: 0, hits: [] },
      trackedMedia: { ok: true, isGitRepo: false, trackedCount: 0, files: [] },
      brandkitManifest: {
        ok: true,
        manifestPath: 'public/site.webmanifest',
        manifestExists: false,
        configuredTitle: 'Alder Archive',
        expectedAccent: '#7A4612',
        manifestName: null,
        manifestShortName: null,
        faviconLightAccent: null,
        swAccent: null,
        warnings: [],
      },
      extensionThemeTokens: { ok: true, filesScanned: 0, hits: [] },
      portraitMedia: {
        ok: true,
        strictOk: true,
        privacyFilter: 'raw' as const,
        stripLivingPortraits: true,
        peopleChecked: 0,
        mediaChecked: 0,
        sourcesChecked: 0,
        counts: {
          non_person_portrait_url: 0,
          portrait_url_person_mismatch: 0,
          headstone_portrait_has_real_photo: 0,
          non_person_family_photo: 0,
          multi_person_solo_portrait: 0,
          living_portrait_assigned: 0,
          obituary_descendant_gap: 0,
        },
        findings: [],
        advisories: [],
        errors: [],
        warnings: [],
      },
      pluginDiscoveryWarnings: [],
      pluginChecks: [],
      strictHygiene: false,
      strictPronunciation: false,
      strictExternalMedia: false,
      strictTrackedMedia: false,
      strictBrandkit: false,
      strictExtensionCss: false,
      strictPortraitMedia: false,
    };
    const { errors } = collectVerifyDiagnostics(diagInput);
    expect(errors).toContain(
      "media: 'med_a_jpeg_png' (/media/alder-1925-notice.png) contains JPEG bytes; rename to '.jpg' or re-encode to match extension so Typst PDF compilation does not fail"
    );

    const rendered = formatVerifyTextReport({
      ok: false,
      repo: repoDir,
      duration_ms: 5,
      strictHygiene: false,
      strictPronunciation: false,
      strictExternalMedia: false,
      strictTrackedMedia: false,
      strictBrandkit: false,
      strictExtensionCss: false,
      strictPortraitMedia: false,
      checks: {
        duplicateIds: diagInput.duplicateIds,
        unknownKeys: diagInput.unknownKeys,
        citations: diagInput.citations,
        places: diagInput.places,
        ssn: diagInput.ssn,
        compile: diagInput.compile,
        media: result,
        livingNames: diagInput.livingNames,
        pronunciation: diagInput.pronunciation,
        externalMedia: diagInput.externalMedia,
        trackedMedia: diagInput.trackedMedia,
        brandkitManifest: diagInput.brandkitManifest,
        extensionThemeTokens: diagInput.extensionThemeTokens,
        portraitMedia: diagInput.portraitMedia,
      },
      pluginChecks: [],
      hygiene: diagInput.hygiene,
      warnings: [],
      errors,
    } satisfies Omit<VerifyCommandResult, 'rendered'>);
    expect(rendered).toContain('5. Media disk: FAIL');
    expect(rendered).toContain('formatMismatches=4');
    expect(rendered).toContain('contains JPEG bytes; rename to');
  });
});

describe('verifyMediaFilesOnDiskAsync parity and hashFileSha256Async deduplication', () => {
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

  it('deduplicates concurrent reads of the same path in hashFileSha256Async', async () => {
    const repoDir = await makeTempDir('kinloom-hash-async-cache-');
    const filePath = path.join(repoDir, 'sample.bin');
    const payload = Buffer.from('alder-family-archive-concurrent-hash');
    await writeFile(filePath, payload);

    const readSpy = vi.spyOn(fs.promises, 'readFile');
    const cache = new Map<string, Promise<string>>();

    const [h1, h2, h3] = await Promise.all([
      hashFileSha256Async(filePath, cache),
      hashFileSha256Async(filePath, cache),
      hashFileSha256Async(path.join(repoDir, '.', 'sample.bin'), cache),
    ]);

    const expected = sha256Hex(payload);
    expect(h1).toBe(expected);
    expect(h2).toBe(expected);
    expect(h3).toBe(expected);
    expect(readSpy).toHaveBeenCalledTimes(1);

    const missingPath = path.join(repoDir, 'does-not-exist.bin');
    await expect(hashFileSha256Async(missingPath, cache)).rejects.toThrow();
    expect(cache.has(path.resolve(missingPath))).toBe(false);
  });

  it('returns empty clean result for empty media list and handles non-regular files and forbidden public/media paths', async () => {
    const repoDir = await makeTempDir('kinloom-media-async-misc-');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(path.join(mediaDir, 'subdir'), { recursive: true });
    await mkdir(path.join(mediaDir, 'folder-as-jpg.jpg'), { recursive: true });
    await mkdir(path.join(repoDir, 'public', 'media'), { recursive: true });

    expect(await verifyMediaFilesOnDiskAsync(repoDir, [])).toEqual(verifyMediaFilesOnDisk(repoDir, []));

    const items: MediaItem[] = [
      makeMediaItem('med_http', 'http://archive.example.com/a.jpg'),
      makeMediaItem('med_http_upper', 'HTTP://archive.example.com/b.jpg'),
      makeMediaItem('med_empty_seg', '/media//double.jpg'),
      makeMediaItem('med_dot_seg', '/media/./dot.jpg'),
      makeMediaItem('med_dir', '/media/subdir'),
      makeMediaItem('med_dir_jpg', '/media/folder-as-jpg.jpg'),
      makeMediaItem('med_missing', '/media/missing.jpg'),
      makeMediaItem('med_missing_txt', '/media/missing.txt'),
    ];
    expect(await verifyMediaFilesOnDiskAsync(repoDir, items)).toEqual(verifyMediaFilesOnDisk(repoDir, items));

    // Verify ENOTDIR paths under a regular file in both sync and async checks.
    const regularFile = path.join(mediaDir, 'regular.txt');
    await writeFile(regularFile, Buffer.from('not-a-directory'));
    const enotdirItems: MediaItem[] = [
      makeMediaItem('med_enotdir_jpg', '/media/regular.txt/child.jpg'),
      makeMediaItem('med_enotdir_txt', '/media/regular.txt/child.txt'),
    ];
    expect(await verifyMediaFilesOnDiskAsync(repoDir, enotdirItems)).toEqual(
      verifyMediaFilesOnDisk(repoDir, enotdirItems)
    );

    // Verify async fast-path handles EISDIR, fallback-missing on open error, read failure, and stat rethrow.
    const goodPath = path.join(mediaDir, 'read-fail.jpg');
    await writeFile(goodPath, Buffer.concat([jpegHeader, Buffer.alloc(16, 0xaa)]));
    const realOpen = fs.promises.open.bind(fs.promises);
    vi.spyOn(fs.promises, 'open')
      .mockRejectedValueOnce(Object.assign(new Error('EISDIR'), { code: 'EISDIR' }))
      .mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
      .mockImplementationOnce(async (target, flags) => {
        const handle = await realOpen(target, flags);
        vi.spyOn(handle, 'read').mockRejectedValueOnce(new Error('EIO: disk read failure'));
        return handle;
      });
    const openErrResult = await verifyMediaFilesOnDiskAsync(repoDir, [
      makeMediaItem('med_eisdir', '/media/folder-as-jpg.jpg'),
      makeMediaItem('med_open_eacces_missing', '/media/vanished.jpg'),
      makeMediaItem('med_read_fail', '/media/read-fail.jpg'),
    ]);
    expect(openErrResult.ok).toBe(false);
    expect(openErrResult.missingFiles.map((entry) => ({ id: entry.id, reason: entry.reason }))).toEqual([
      { id: 'med_eisdir', reason: 'path is not a regular file' },
      { id: 'med_open_eacces_missing', reason: 'file not found on disk' },
      { id: 'med_read_fail', reason: 'file is not readable' },
    ]);

    vi.spyOn(fs.promises, 'stat').mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }));
    await expect(
      verifyMediaFilesOnDiskAsync(repoDir, [makeMediaItem('med_stat_err', '/media/regular.txt')])
    ).rejects.toThrow('EIO');
  });

  it('matches verifyMediaFilesOnDisk across missing, unreadable, empty, duplicate hashes, and format mismatches', async () => {
    const repoDir = await makeTempDir('kinloom-media-async-parity-');
    const mediaDir = path.join(repoDir, 'archive-media', 'media');
    await mkdir(mediaDir, { recursive: true });

    const dupBytes = Buffer.concat([jpegHeader, Buffer.from('identical-portrait-payload')]);
    const uniqueBytes = Buffer.concat([pngHeader, Buffer.from('unique-document-scan')]);
    const mismatchBytes = Buffer.concat([jpegHeader, Buffer.from('jpeg-saved-with-png-ext')]);
    const unreadablePath = path.join(mediaDir, 'unreadable.txt');
    const unreadablePngPath = path.join(mediaDir, 'unreadable.png');

    await writeFile(path.join(mediaDir, 'z-dup.jpg'), dupBytes);
    await writeFile(path.join(mediaDir, 'a-dup.jpg'), dupBytes);
    await writeFile(path.join(mediaDir, 'unique.png'), uniqueBytes);
    await writeFile(path.join(mediaDir, 'mismatch.png'), mismatchBytes);
    await writeFile(path.join(mediaDir, 'empty.jpg'), Buffer.alloc(0));
    await writeFile(unreadablePath, Buffer.from('secret-bytes'));
    await writeFile(unreadablePngPath, pngHeader);

    const runningAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const unreadableResolved = new Set([path.resolve(unreadablePath), path.resolve(unreadablePngPath)]);
    if (runningAsRoot) {
      const realAccessSync = fs.accessSync.bind(fs);
      vi.spyOn(fs, 'accessSync').mockImplementation((target, mode) => {
        if (unreadableResolved.has(path.resolve(String(target)))) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        return realAccessSync(target, mode);
      });
      const realAccessAsync = fs.promises.access.bind(fs.promises);
      vi.spyOn(fs.promises, 'access').mockImplementation(async (target, mode) => {
        if (unreadableResolved.has(path.resolve(String(target)))) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        return realAccessAsync(target, mode);
      });
    } else {
      await chmod(unreadablePath, 0o000);
      await chmod(unreadablePngPath, 0o000);
    }

    const items: MediaItem[] = [
      makeMediaItem('med_ext', 'https://archive.example.com/photo.jpg'),
      makeMediaItem('med_bad_prefix', 'media/no-slash.jpg'),
      makeMediaItem('med_traversal', '/media/../escape.jpg'),
      makeMediaItem('med_missing', '/media/does-not-exist.jpg'),
      makeMediaItem('med_empty', '/media/empty.jpg'),
      makeMediaItem('med_unreadable', '/media/unreadable.txt'),
      makeMediaItem('med_unreadable_png', '/media/unreadable.png'),
      makeMediaItem('med_z', '/media/z-dup.jpg'),
      makeMediaItem('med_a', '/media/a-dup.jpg'),
      makeMediaItem('med_unique', '/media/unique.png'),
      makeMediaItem('med_mismatch', '/media/mismatch.png'),
    ];

    try {
      const syncResult = verifyMediaFilesOnDisk(repoDir, items);
      const readAsyncSpy = vi.spyOn(fs.promises, 'readFile');
      const asyncResult = await verifyMediaFilesOnDiskAsync(repoDir, items);

      expect(asyncResult).toEqual(syncResult);
      // Only the two size-colliding duplicate files should be hashed via fs.promises.readFile.
      expect(readAsyncSpy).toHaveBeenCalledTimes(2);
    } finally {
      if (!runningAsRoot) {
        await chmod(unreadablePath, 0o644);
      }
      if (!runningAsRoot) {
        await chmod(unreadablePngPath, 0o644);
      }
    }
  });
});

describe('media-vs-lifespan integrity check in kinloom verify', () => {
  const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

  it('formats media-vs-lifespan warnings across exact, ranged, open-ended, and unknown date/lifespan bounds', () => {
    const baseFinding: MediaLifespanFinding = {
      mediaId: 'med_1910_portrait',
      mediaFile: '/media/portrait-1910.jpg',
      mediaKind: 'portrait',
      mediaDateEdtf: '1910',
      mediaYearRange: [1910, 1910],
      personId: 'per_sidney',
      personName: 'Sidney Jones',
      issue: 'born_after_media',
      personBirthYear: 1915,
      personDeathYear: 1992,
      yearDelta: 5,
      message: 'Sidney Jones was born in 1915, 5 years after media date 1910.',
    };

    expect(formatMediaLifespanWarning(baseFinding)).toBe(
      "[media-lifespan] med_1910_portrait: person 'per_sidney' (Sidney Jones, lifespan 1915-1992) tagged in media dated 1910 (year 1910). Sidney Jones was born in 1915, 5 years after media date 1910."
    );

    expect(
      formatMediaLifespanWarning({
        ...baseFinding,
        mediaDateEdtf: '1910/1912',
        mediaYearRange: [1910, 1912],
        personDeathYear: null,
      })
    ).toContain('(Sidney Jones, lifespan 1915-?) tagged in media dated 1910/1912 (year 1910-1912).');

    expect(
      formatMediaLifespanWarning({
        ...baseFinding,
        issue: 'died_before_media',
        mediaDateEdtf: '1950/..',
        mediaYearRange: [1950, null],
        personBirthYear: null,
        personDeathYear: 1902,
      })
    ).toContain('(Sidney Jones, lifespan ?-1902) tagged in media dated 1950/.. (year >=1950).');

    expect(
      formatMediaLifespanWarning({
        ...baseFinding,
        mediaDateEdtf: '../1900',
        mediaYearRange: [null, 1900],
      })
    ).toContain('tagged in media dated ../1900 (year <=1900).');

    expect(
      formatMediaLifespanWarning({
        ...baseFinding,
        mediaDateEdtf: 'undated',
        mediaYearRange: [null, null],
      })
    ).toContain('tagged in media dated undated (year undated).');
  });

  it('surfaces impossible non-memorial media-vs-lifespan warnings in kinloom verify text and --json without failing the run', async () => {
    const repoDir = await makeTempDir('kinloom-verify-media-lifespan-');
    const dataDir = path.join(repoDir, 'data');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(dataDir, { recursive: true });
    await mkdir(mediaDir, { recursive: true });

    await writeFile(path.join(mediaDir, 'early.jpg'), Buffer.concat([jpegHeader, Buffer.alloc(16, 0x11)]));
    await writeFile(path.join(mediaDir, 'late.jpg'), Buffer.concat([jpegHeader, Buffer.alloc(24, 0x22)]));
    await writeFile(path.join(mediaDir, 'valid.jpg'), Buffer.concat([jpegHeader, Buffer.alloc(32, 0x33)]));
    await writeFile(
      path.join(mediaDir, 'headstone.jpg'),
      Buffer.concat([jpegHeader, Buffer.alloc(40, 0x44)])
    );

    await writeFile(
      path.join(repoDir, 'kinloom.config.yaml'),
      [
        'schemaVersion: 1',
        'site:',
        '  title: Synthetic Archive',
        '  familyName: Jones',
        '  gedcomSourceName: SYNTHETIC_VERIFY',
        'privacy:',
        '  referenceYear: 2026',
        '  livingCutoffYears: 100',
        '',
      ].join('\n'),
      'utf8'
    );

    await writeFile(
      path.join(dataDir, 'people.yaml'),
      [
        '- id: per_sidney',
        '  full_name: Sidney Jones',
        '  given_name: Sidney',
        '  surname: Jones',
        '  slug: sidney-jones',
        '  birth_edtf: "1915"',
        '  death_edtf: "1992"',
        '  is_living: false',
        '- id: per_clara',
        '  full_name: Clara Vance',
        '  given_name: Clara',
        '  surname: Vance',
        '  slug: clara-vance',
        '  birth_edtf: "1840"',
        '  death_edtf: "1902"',
        '  is_living: false',
        '',
      ].join('\n'),
      'utf8'
    );

    await writeFile(path.join(dataDir, 'places.yaml'), '[]\n', 'utf8');
    await writeFile(path.join(dataDir, 'sources.yaml'), '[]\n', 'utf8');
    await writeFile(path.join(dataDir, 'kinship.yaml'), '[]\n', 'utf8');
    await writeFile(path.join(dataDir, 'events.yaml'), '[]\n', 'utf8');
    await writeFile(path.join(dataDir, 'narratives.yaml'), '[]\n', 'utf8');

    await writeFile(
      path.join(dataDir, 'media.yaml'),
      [
        '- id: med_early_photo',
        '  kind: family_photo',
        '  file: /media/early.jpg',
        '  caption: Sidney Jones at family reunion',
        '  date_edtf: "1910"',
        '  person_id: per_sidney',
        '- id: med_late_photo',
        '  kind: family_photo',
        '  file: /media/late.jpg',
        '  caption: Clara Vance at autumn picnic',
        '  date_edtf: "1920"',
        '  person_id: per_clara',
        '- id: med_valid_photo',
        '  kind: family_photo',
        '  file: /media/valid.jpg',
        '  caption: Sidney Jones in 1940',
        '  date_edtf: "1940"',
        '  person_id: per_sidney',
        '- id: med_clara_headstone',
        '  kind: headstone',
        '  file: /media/headstone.jpg',
        '  caption: Gravestone of Clara Vance photographed in 1995',
        '  date_edtf: "1995"',
        '  person_id: per_clara',
        '',
      ].join('\n'),
      'utf8'
    );

    const verifyRes = await runVerifyCommand({ repoDir });
    expect(verifyRes.ok).toBe(true);
    expect(verifyRes.checks.media.ok).toBe(true);
    expect(verifyRes.checks.media.lifespanFindings).toHaveLength(2);
    expect(
      verifyRes.checks.media.lifespanFindings?.map((f) => ({
        mediaId: f.mediaId,
        personId: f.personId,
        issue: f.issue,
        mediaDateEdtf: f.mediaDateEdtf,
        personBirthYear: f.personBirthYear,
        personDeathYear: f.personDeathYear,
      }))
    ).toEqual([
      {
        mediaId: 'med_early_photo',
        personId: 'per_sidney',
        issue: 'born_after_media',
        mediaDateEdtf: '1910',
        personBirthYear: 1915,
        personDeathYear: 1992,
      },
      {
        mediaId: 'med_late_photo',
        personId: 'per_clara',
        issue: 'died_before_media',
        mediaDateEdtf: '1920',
        personBirthYear: 1840,
        personDeathYear: 1902,
      },
    ]);

    expect(verifyRes.rendered).toContain('Verify [PASS]');
    expect(verifyRes.rendered).toContain('5. Media disk: WARN');
    expect(verifyRes.rendered).toContain('lifespanWarnings=2');
    expect(verifyRes.rendered).toContain(
      "[media-lifespan] med_early_photo: person 'per_sidney' (Sidney Jones, lifespan 1915-1992) tagged in media dated 1910 (year 1910)."
    );
    expect(verifyRes.rendered).toContain(
      "[media-lifespan] med_late_photo: person 'per_clara' (Clara Vance, lifespan 1840-1902) tagged in media dated 1920 (year 1920)."
    );
    expect(verifyRes.rendered).not.toContain('med_valid_photo');
    expect(verifyRes.rendered).not.toContain('med_clara_headstone');

    const jsonStdout: string[] = [];
    const jsonStderr: string[] = [];
    const exitCode = await runCli(['verify', '--repo', repoDir, '--json'], {
      cwd: repoDir,
      io: {
        stdout: (line) => jsonStdout.push(line),
        stderr: (line) => jsonStderr.push(line),
      },
    });
    expect(exitCode).toBe(EXIT_OK);
    const parsed = JSON.parse(jsonStdout.join('\n')) as VerifyCommandResult;
    expect(parsed.ok).toBe(true);
    expect(parsed.checks.media.lifespanFindings).toHaveLength(2);
    expect(parsed.warnings.some((w) => w.includes('[media-lifespan] med_early_photo'))).toBe(true);
    expect(parsed.warnings.some((w) => w.includes('[media-lifespan] med_late_photo'))).toBe(true);

    // Direct checkMediaLifespan wrapper returns empty array on empty media bundle.
    expect(
      checkMediaLifespan({
        meta: {
          build_mode: 'private',
          generated_at: '2026-01-01T00:00:00Z',
          counts: {
            people: 0,
            living_redacted: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
          },
        },
        people: [],
        events: [],
        residence_spans: [],
        places: [],
        place_ancestors: {},
        kinship: [],
        sources: [],
        media: [],
        narratives: [],
      })
    ).toEqual([]);
  });
});
