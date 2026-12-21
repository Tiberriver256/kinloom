import fs from 'node:fs';
import path from 'node:path';
import { fastLocaleCompare, type MediaItem } from '@kinloom/core';
import {
  canonicalExtensionForRasterFormat,
  detectRasterFormatFromMagicBytes,
  rasterFormatForExtension,
} from '../shared/imageHeader.js';
import { findDuplicateNormalizedMediaFiles, hashFileSha256 } from '../shared/mediaFiles.js';
import type {
  VerifyDuplicateMediaHash,
  VerifyMediaFormatMismatch,
  VerifyMediaResult,
  VerifyMissingMediaFile,
} from './types.js';

export { findDuplicateNormalizedMediaFiles };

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
