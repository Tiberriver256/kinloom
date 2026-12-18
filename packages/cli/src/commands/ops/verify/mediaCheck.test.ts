import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fastLocaleCompare, type MediaItem } from '@kinloom/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyMediaFilesOnDisk } from './mediaCheck.js';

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
});
