import fs from 'node:fs';
import path from 'node:path';
import { fastLocaleCompare, type MediaItem } from '@kinloom/core';
import { findDuplicateNormalizedMediaFiles, hashFileSha256 } from '../shared/mediaFiles.js';
import type { VerifyDuplicateMediaHash, VerifyMediaResult, VerifyMissingMediaFile } from './types.js';

export { findDuplicateNormalizedMediaFiles };

interface MediaSizeBucketEntry {
  id: string;
  fileUrl: string;
  expectedPath: string;
}

interface MediaSizeBucket {
  distinctFiles: Set<string>;
  entries: MediaSizeBucketEntry[];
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

    let bucket = bySize.get(stat.size);
    if (!bucket) {
      bucket = { distinctFiles: new Set(), entries: [] };
      bySize.set(stat.size, bucket);
    }
    bucket.distinctFiles.add(fileUrl);
    bucket.entries.push({ id: item.id, fileUrl, expectedPath });
  }

  const duplicateHashes: VerifyDuplicateMediaHash[] = [];
  let sha256Cache: Map<string, string> | undefined;
  let bySha256: Map<string, { byteSize: number; files: Set<string>; mediaIds: Set<string> }> | undefined;

  for (const [byteSize, bucket] of bySize) {
    if (bucket.distinctFiles.size <= 1) {
      continue;
    }
    sha256Cache ??= new Map();
    bySha256 ??= new Map();
    for (const entry of bucket.entries) {
      const sha256 = hashFileSha256(entry.expectedPath, sha256Cache);
      let hashGroup = bySha256.get(sha256);
      if (!hashGroup) {
        hashGroup = { byteSize, files: new Set(), mediaIds: new Set() };
        bySha256.set(sha256, hashGroup);
      }
      hashGroup.files.add(entry.fileUrl);
      hashGroup.mediaIds.add(entry.id);
    }
  }

  if (bySha256) {
    for (const [sha256, group] of bySha256) {
      if (group.files.size > 1) {
        duplicateHashes.push({
          sha256,
          byteSize: group.byteSize,
          files: [...group.files].toSorted(fastLocaleCompare),
          mediaIds: [...group.mediaIds].toSorted(fastLocaleCompare),
        });
      }
    }
    duplicateHashes.sort((a, b) => fastLocaleCompare(a.sha256, b.sha256));
  }

  const duplicateFiles = findDuplicateNormalizedMediaFiles(mediaItems);
  return {
    ok: missingFiles.length === 0 && duplicateFiles.length === 0,
    mediaLayout,
    checkedCount,
    missingFiles,
    duplicateFiles,
    duplicateHashes,
  };
}
