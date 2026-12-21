import fs from 'node:fs';
import path from 'node:path';
import { fastLocaleCompare, type MediaItem } from '@kinloom/core';
import {
  canonicalExtensionForRasterFormat,
  detectRasterFormatFromMagicBytes,
  rasterFormatForExtension,
} from '../shared/imageHeader.js';
import {
  findDuplicateNormalizedMediaFiles,
  hashFileSha256,
  hashFileSha256Async,
} from '../shared/mediaFiles.js';
import type {
  VerifyDuplicateMediaHash,
  VerifyMediaFormatMismatch,
  VerifyMediaResult,
  VerifyMissingMediaFile,
} from './types.js';

export { findDuplicateNormalizedMediaFiles };

const MEDIA_CHECK_CONCURRENCY = 32;
const RUNNING_AS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;

function readFileHeaderBytesSync(filePath: string, maxBytes = 12): Uint8Array {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

function readFileHeaderBytesAsync(filePath: string, maxBytes = 12): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    fs.open(filePath, 'r', (openErr, fd) => {
      if (openErr) {
        reject(openErr);
        return;
      }
      const buf = Buffer.allocUnsafe(maxBytes);
      fs.read(fd, buf, 0, maxBytes, 0, (readErr, bytesRead) => {
        fs.close(fd, () => {
          if (readErr) {
            reject(readErr);
            return;
          }
          resolve(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));
        });
      });
    });
  });
}

async function statIfExists(filePath: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.stat(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null;
    }
    throw error;
  }
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  const runWorker = async (): Promise<void> => {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) {
        return;
      }
      const item = items[current];
      if (item === undefined) {
        continue;
      }
      results[current] = await worker(item, current);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

interface MediaSizeBucketEntry {
  readonly id: string;
  readonly fileUrl: string;
  readonly expectedPath: string;
}

interface MediaSizeBucket {
  readonly distinctFiles: Set<string>;
  readonly entries: MediaSizeBucketEntry[];
}

export function verifyMediaFilesOnDisk(repoDir: string, mediaItems: readonly MediaItem[]): VerifyMediaResult {
  const archiveMediaRoot = path.join(repoDir, 'archive-media');
  const archiveMediaStat = fs.statSync(archiveMediaRoot, { throwIfNoEntry: false });
  const hasArchiveMedia = Boolean(archiveMediaStat?.isDirectory());
  const mediaLayout: 'archive-media' | 'media' = hasArchiveMedia ? 'archive-media' : 'media';
  const mediaRoot = hasArchiveMedia ? archiveMediaRoot : repoDir;
  const publicMediaDir = path.resolve(repoDir, 'public', 'media');
  const publicMediaPrefix = `${publicMediaDir}${path.sep}`;
  const rootPrefix = `${path.resolve(mediaRoot)}${path.sep}`;

  const missingFiles: VerifyMissingMediaFile[] = [];
  const formatMismatches: VerifyMediaFormatMismatch[] = [];
  const bySize = new Map<number, MediaSizeBucket>();
  let checkedCount = 0;

  for (let i = 0; i < mediaItems.length; i += 1) {
    const item = mediaItems[i];
    if (item === undefined) continue;
    const fileUrl = item.file.trim();
    if (fileUrl.startsWith('http://') || fileUrl.startsWith('https://') || /^https?:\/\//i.test(fileUrl)) {
      continue;
    }
    checkedCount += 1;

    if (!fileUrl.startsWith('/media/')) {
      missingFiles.push({
        id: item.id,
        file: fileUrl,
        expectedPath: fileUrl,
        reason: "media file path must start with '/media/'",
      });
      continue;
    }

    const parts = fileUrl.slice(1).split('/');
    if (parts.some((seg) => !seg || seg === '.' || seg === '..')) {
      missingFiles.push({
        id: item.id,
        file: fileUrl,
        expectedPath: fileUrl,
        reason: 'unsafe path traversal segment',
      });
      continue;
    }

    const expectedPath = path.resolve(mediaRoot, ...parts);
    if (expectedPath === publicMediaDir || expectedPath.startsWith(publicMediaPrefix)) {
      missingFiles.push({
        id: item.id,
        file: fileUrl,
        expectedPath,
        reason: 'resolves inside forbidden public/media/',
      });
      continue;
    }
    if (!expectedPath.startsWith(rootPrefix)) {
      missingFiles.push({
        id: item.id,
        file: fileUrl,
        expectedPath,
        reason: 'escapes media root',
      });
      continue;
    }
    const stat = fs.statSync(expectedPath, { throwIfNoEntry: false });
    if (!stat) {
      missingFiles.push({
        id: item.id,
        file: fileUrl,
        expectedPath,
        reason: 'file not found on disk',
      });
      continue;
    }
    if (!stat.isFile()) {
      missingFiles.push({
        id: item.id,
        file: fileUrl,
        expectedPath,
        reason: 'path is not a regular file',
      });
      continue;
    }
    if (stat.size === 0) {
      missingFiles.push({
        id: item.id,
        file: fileUrl,
        expectedPath,
        reason: 'file is empty (0 bytes)',
      });
      continue;
    }
    try {
      fs.accessSync(expectedPath, fs.constants.R_OK);
    } catch {
      missingFiles.push({
        id: item.id,
        file: fileUrl,
        expectedPath,
        reason: 'file is not readable',
      });
      continue;
    }

    const declaredFormat = rasterFormatForExtension(path.extname(expectedPath));
    if (declaredFormat !== null) {
      const detectedFormat = detectRasterFormatFromMagicBytes(readFileHeaderBytesSync(expectedPath));
      if (detectedFormat !== null && detectedFormat !== declaredFormat) {
        formatMismatches.push({
          id: item.id,
          file: fileUrl,
          expectedPath,
          declaredFormat,
          detectedFormat,
          expectedExtension: canonicalExtensionForRasterFormat(detectedFormat),
        });
      }
    }

    let bucket = bySize.get(stat.size);
    if (!bucket) {
      bucket = { distinctFiles: new Set(), entries: [] };
      bySize.set(stat.size, bucket);
    }
    bucket.distinctFiles.add(fileUrl);
    bucket.entries.push({ id: item.id, fileUrl, expectedPath });
  }

  const duplicateHashes: VerifyDuplicateMediaHash[] = [];
  for (const [byteSize, bucket] of bySize) {
    if (bucket.distinctFiles.size <= 1) {
      continue;
    }
    const sha256Cache = new Map<string, string>();
    const bySha256 = new Map<string, { files: Set<string>; mediaIds: Set<string> }>();
    for (const entry of bucket.entries) {
      const sha256 = hashFileSha256(entry.expectedPath, sha256Cache);
      let hashGroup = bySha256.get(sha256);
      if (!hashGroup) {
        hashGroup = { files: new Set(), mediaIds: new Set() };
        bySha256.set(sha256, hashGroup);
      }
      hashGroup.files.add(entry.fileUrl);
      hashGroup.mediaIds.add(entry.id);
    }
    for (const [sha256, group] of bySha256) {
      if (group.files.size > 1) {
        duplicateHashes.push({
          sha256,
          byteSize,
          files: [...group.files].toSorted(fastLocaleCompare),
          mediaIds: [...group.mediaIds].toSorted(fastLocaleCompare),
        });
      }
    }
  }
  duplicateHashes.sort((a, b) => fastLocaleCompare(a.sha256, b.sha256));
  formatMismatches.sort((a, b) => fastLocaleCompare(a.id, b.id) || fastLocaleCompare(a.file, b.file));

  const duplicateFiles = findDuplicateNormalizedMediaFiles(mediaItems);
  return {
    ok: missingFiles.length === 0 && duplicateFiles.length === 0 && formatMismatches.length === 0,
    mediaLayout,
    checkedCount,
    missingFiles,
    duplicateFiles,
    duplicateHashes,
    formatMismatches,
  };
}

interface AsyncMediaItemOutcome {
  readonly checked: boolean;
  readonly missing?: VerifyMissingMediaFile;
  readonly formatMismatch?: VerifyMediaFormatMismatch;
  readonly sizeEntry?: { readonly byteSize: number; readonly entry: MediaSizeBucketEntry };
}

export async function verifyMediaFilesOnDiskAsync(
  repoDir: string,
  mediaItems: readonly MediaItem[]
): Promise<VerifyMediaResult> {
  const archiveMediaRoot = path.join(repoDir, 'archive-media');
  const archiveMediaStat = fs.statSync(archiveMediaRoot, { throwIfNoEntry: false });
  const hasArchiveMedia = Boolean(archiveMediaStat?.isDirectory());
  const mediaLayout: 'archive-media' | 'media' = hasArchiveMedia ? 'archive-media' : 'media';
  const mediaRoot = hasArchiveMedia ? archiveMediaRoot : repoDir;
  const publicMediaDir = path.resolve(repoDir, 'public', 'media');
  const publicMediaPrefix = `${publicMediaDir}${path.sep}`;
  const rootPrefix = `${path.resolve(mediaRoot)}${path.sep}`;

  const outcomes = new Array<AsyncMediaItemOutcome | undefined>(mediaItems.length);
  const diskWorkItems: Array<{
    readonly index: number;
    readonly id: string;
    readonly fileUrl: string;
    readonly expectedPath: string;
  }> = [];

  for (let i = 0; i < mediaItems.length; i += 1) {
    const item = mediaItems[i];
    if (item === undefined) continue;
    const fileUrl = item.file.trim();
    if (fileUrl.startsWith('http://') || fileUrl.startsWith('https://') || /^https?:\/\//i.test(fileUrl)) {
      outcomes[i] = { checked: false };
      continue;
    }

    if (!fileUrl.startsWith('/media/')) {
      outcomes[i] = {
        checked: true,
        missing: {
          id: item.id,
          file: fileUrl,
          expectedPath: fileUrl,
          reason: "media file path must start with '/media/'",
        },
      };
      continue;
    }

    const parts = fileUrl.slice(1).split('/');
    if (parts.some((seg) => !seg || seg === '.' || seg === '..')) {
      outcomes[i] = {
        checked: true,
        missing: {
          id: item.id,
          file: fileUrl,
          expectedPath: fileUrl,
          reason: 'unsafe path traversal segment',
        },
      };
      continue;
    }

    const expectedPath = path.resolve(mediaRoot, ...parts);
    if (expectedPath === publicMediaDir || expectedPath.startsWith(publicMediaPrefix)) {
      outcomes[i] = {
        checked: true,
        missing: {
          id: item.id,
          file: fileUrl,
          expectedPath,
          reason: 'resolves inside forbidden public/media/',
        },
      };
      continue;
    }
    if (!expectedPath.startsWith(rootPrefix)) {
      outcomes[i] = {
        checked: true,
        missing: {
          id: item.id,
          file: fileUrl,
          expectedPath,
          reason: 'escapes media root',
        },
      };
      continue;
    }

    diskWorkItems.push({ index: i, id: item.id, fileUrl, expectedPath });
  }

  if (diskWorkItems.length > 0) {
    const diskOutcomes = await runWithConcurrency(
      diskWorkItems,
      MEDIA_CHECK_CONCURRENCY,
      async (work): Promise<AsyncMediaItemOutcome> => {
        const { id, fileUrl, expectedPath } = work;
        const stat = await statIfExists(expectedPath);
        if (!stat) {
          return {
            checked: true,
            missing: {
              id,
              file: fileUrl,
              expectedPath,
              reason: 'file not found on disk',
            },
          };
        }
        if (!stat.isFile()) {
          return {
            checked: true,
            missing: {
              id,
              file: fileUrl,
              expectedPath,
              reason: 'path is not a regular file',
            },
          };
        }
        if (stat.size === 0) {
          return {
            checked: true,
            missing: {
              id,
              file: fileUrl,
              expectedPath,
              reason: 'file is empty (0 bytes)',
            },
          };
        }
        const declaredFormat = rasterFormatForExtension(path.extname(expectedPath));
        let formatMismatch: VerifyMediaFormatMismatch | undefined;
        if (declaredFormat === null || RUNNING_AS_ROOT) {
          try {
            await fs.promises.access(expectedPath, fs.constants.R_OK);
          } catch {
            return {
              checked: true,
              missing: {
                id,
                file: fileUrl,
                expectedPath,
                reason: 'file is not readable',
              },
            };
          }
        }

        if (declaredFormat !== null) {
          let headerBytes: Uint8Array;
          try {
            headerBytes = await readFileHeaderBytesAsync(expectedPath);
          } catch {
            return {
              checked: true,
              missing: {
                id,
                file: fileUrl,
                expectedPath,
                reason: 'file is not readable',
              },
            };
          }
          const detectedFormat = detectRasterFormatFromMagicBytes(headerBytes);
          if (detectedFormat !== null && detectedFormat !== declaredFormat) {
            formatMismatch = {
              id,
              file: fileUrl,
              expectedPath,
              declaredFormat,
              detectedFormat,
              expectedExtension: canonicalExtensionForRasterFormat(detectedFormat),
            };
          }
        }

        return {
          checked: true,
          ...(formatMismatch !== undefined ? { formatMismatch } : {}),
          sizeEntry: {
            byteSize: stat.size,
            entry: { id, fileUrl, expectedPath },
          },
        };
      }
    );

    for (let j = 0; j < diskWorkItems.length; j += 1) {
      const work = diskWorkItems[j];
      const diskOutcome = diskOutcomes[j];
      if (work !== undefined && diskOutcome !== undefined) {
        outcomes[work.index] = diskOutcome;
      }
    }
  }

  const missingFiles: VerifyMissingMediaFile[] = [];
  const formatMismatches: VerifyMediaFormatMismatch[] = [];
  const bySize = new Map<number, MediaSizeBucket>();
  let checkedCount = 0;

  for (let i = 0; i < outcomes.length; i += 1) {
    const outcome = outcomes[i];
    if (outcome === undefined || !outcome.checked) {
      continue;
    }
    checkedCount += 1;
    if (outcome.missing !== undefined) {
      missingFiles.push(outcome.missing);
      continue;
    }
    if (outcome.formatMismatch !== undefined) {
      formatMismatches.push(outcome.formatMismatch);
    }
    if (outcome.sizeEntry !== undefined) {
      const { byteSize, entry } = outcome.sizeEntry;
      let bucket = bySize.get(byteSize);
      if (!bucket) {
        bucket = { distinctFiles: new Set(), entries: [] };
        bySize.set(byteSize, bucket);
      }
      bucket.distinctFiles.add(entry.fileUrl);
      bucket.entries.push(entry);
    }
  }

  const hashTasks: Array<{ readonly byteSize: number; readonly entry: MediaSizeBucketEntry }> = [];
  for (const [byteSize, bucket] of bySize) {
    if (bucket.distinctFiles.size <= 1) {
      continue;
    }
    for (const entry of bucket.entries) {
      hashTasks.push({ byteSize, entry });
    }
  }

  const duplicateHashes: VerifyDuplicateMediaHash[] = [];
  if (hashTasks.length > 0) {
    const sha256Cache = new Map<string, Promise<string>>();
    const hashed = await runWithConcurrency(hashTasks, MEDIA_CHECK_CONCURRENCY, async (task) => ({
      byteSize: task.byteSize,
      entry: task.entry,
      sha256: await hashFileSha256Async(task.entry.expectedPath, sha256Cache),
    }));

    const byBucket = new Map<number, Map<string, { files: Set<string>; mediaIds: Set<string> }>>();
    for (const item of hashed) {
      if (item === undefined) continue;
      let bySha256 = byBucket.get(item.byteSize);
      if (!bySha256) {
        bySha256 = new Map();
        byBucket.set(item.byteSize, bySha256);
      }
      let hashGroup = bySha256.get(item.sha256);
      if (!hashGroup) {
        hashGroup = { files: new Set(), mediaIds: new Set() };
        bySha256.set(item.sha256, hashGroup);
      }
      hashGroup.files.add(item.entry.fileUrl);
      hashGroup.mediaIds.add(item.entry.id);
    }

    for (const [byteSize, bySha256] of byBucket) {
      for (const [sha256, group] of bySha256) {
        if (group.files.size > 1) {
          duplicateHashes.push({
            sha256,
            byteSize,
            files: [...group.files].toSorted(fastLocaleCompare),
            mediaIds: [...group.mediaIds].toSorted(fastLocaleCompare),
          });
        }
      }
    }
  }
  duplicateHashes.sort((a, b) => fastLocaleCompare(a.sha256, b.sha256));
  formatMismatches.sort((a, b) => fastLocaleCompare(a.id, b.id) || fastLocaleCompare(a.file, b.file));

  const duplicateFiles = findDuplicateNormalizedMediaFiles(mediaItems);
  return {
    ok: missingFiles.length === 0 && duplicateFiles.length === 0 && formatMismatches.length === 0,
    mediaLayout,
    checkedCount,
    missingFiles,
    duplicateFiles,
    duplicateHashes,
    formatMismatches,
  };
}
