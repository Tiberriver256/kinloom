import fs from 'node:fs';
import path from 'node:path';
import { fastLocaleCompare, type MediaItem } from '@kinloom/core';
import { findDuplicateNormalizedMediaFiles, hashFileSha256 } from '../shared/mediaFiles.js';
import type { VerifyDuplicateMediaHash, VerifyMediaResult, VerifyMissingMediaFile } from './types.js';

export { findDuplicateNormalizedMediaFiles };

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
  const sha256Cache = new Map<string, string>();
  const bySha256 = new Map<string, { byteSize: number; files: Set<string>; mediaIds: Set<string> }>();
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

    const sha256 = hashFileSha256(expectedPath, sha256Cache);
    let hashGroup = bySha256.get(sha256);
    if (!hashGroup) {
      hashGroup = { byteSize: stat.size, files: new Set(), mediaIds: new Set() };
      bySha256.set(sha256, hashGroup);
    }
    hashGroup.files.add(fileUrl);
    hashGroup.mediaIds.add(item.id);
  }

  const duplicateHashes: VerifyDuplicateMediaHash[] = [];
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
