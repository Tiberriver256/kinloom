import fs from 'node:fs';
import path from 'node:path';
import {
  type ArchiveBundle,
  fastLocaleCompare,
  type MediaItem,
  type MediaLifespanFinding,
  validateMediaLifespan,
} from '@kinloom/core';
import {
  canonicalExtensionForRasterFormat,
  detectRasterFormatFromMagicBytes,
  type KnownRasterFormat,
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

function formatPersonLifespan(birthYear: number | null, deathYear: number | null): string {
  const birth = birthYear !== null ? String(birthYear) : '?';
  const death = deathYear !== null ? String(deathYear) : '?';
  return `${birth}-${death}`;
}

function formatPhotoYear(mediaDateEdtf: string, yearRange: readonly [number | null, number | null]): string {
  const [minYear, maxYear] = yearRange;
  if (minYear !== null && maxYear !== null) {
    return minYear === maxYear ? String(minYear) : `${minYear}-${maxYear}`;
  }
  if (minYear !== null) {
    return `>=${minYear}`;
  }
  if (maxYear !== null) {
    return `<=${maxYear}`;
  }
  return mediaDateEdtf;
}

export function checkMediaLifespan(bundle: ArchiveBundle): MediaLifespanFinding[] {
  return validateMediaLifespan(bundle);
}

export function formatMediaLifespanWarning(finding: MediaLifespanFinding): string {
  const photoYear = formatPhotoYear(finding.mediaDateEdtf, finding.mediaYearRange);
  const lifespan = formatPersonLifespan(finding.personBirthYear, finding.personDeathYear);
  return `[media-lifespan] ${finding.mediaId}: person '${finding.personId}' (${finding.personName}, lifespan ${lifespan}) tagged in media dated ${finding.mediaDateEdtf} (year ${photoYear}). ${finding.message}`;
}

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

async function readFileHeaderBytesAsync(filePath: string, maxBytes = 12): Promise<Uint8Array> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
  } finally {
    await handle.close();
  }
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
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  const runWorker = async (): Promise<void> => {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item === undefined) {
        return;
      }
      results[current] = await worker(item);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

interface MediaLayoutContext {
  readonly mediaLayout: 'archive-media' | 'media';
  readonly mediaRoot: string;
  readonly publicMediaDir: string;
  readonly publicMediaPrefix: string;
  readonly rootPrefix: string;
}

function resolveMediaLayoutContext(repoDir: string): MediaLayoutContext {
  const archiveMediaRoot = path.join(repoDir, 'archive-media');
  const archiveMediaStat = fs.statSync(archiveMediaRoot, { throwIfNoEntry: false });
  const hasArchiveMedia = Boolean(archiveMediaStat?.isDirectory());
  const mediaLayout: 'archive-media' | 'media' = hasArchiveMedia ? 'archive-media' : 'media';
  const mediaRoot = hasArchiveMedia ? archiveMediaRoot : repoDir;
  const publicMediaDir = path.resolve(repoDir, 'public', 'media');
  return {
    mediaLayout,
    mediaRoot,
    publicMediaDir,
    publicMediaPrefix: `${publicMediaDir}${path.sep}`,
    rootPrefix: `${path.resolve(mediaRoot)}${path.sep}`,
  };
}

type LocalMediaPathClassification =
  | { readonly kind: 'skip' }
  | { readonly kind: 'missing'; readonly missing: VerifyMissingMediaFile }
  | { readonly kind: 'disk'; readonly id: string; readonly fileUrl: string; readonly expectedPath: string };

function classifyLocalMediaPath(item: MediaItem, ctx: MediaLayoutContext): LocalMediaPathClassification {
  const fileUrl = item.file.trim();
  if (fileUrl.startsWith('http://') || fileUrl.startsWith('https://') || /^https?:\/\//i.test(fileUrl)) {
    return { kind: 'skip' };
  }
  if (!fileUrl.startsWith('/media/')) {
    return {
      kind: 'missing',
      missing: {
        id: item.id,
        file: fileUrl,
        expectedPath: fileUrl,
        reason: "media file path must start with '/media/'",
      },
    };
  }
  const parts = fileUrl.slice(1).split('/');
  if (parts.some((seg) => !seg || seg === '.' || seg === '..')) {
    return {
      kind: 'missing',
      missing: {
        id: item.id,
        file: fileUrl,
        expectedPath: fileUrl,
        reason: 'unsafe path traversal segment',
      },
    };
  }
  const expectedPath = path.resolve(ctx.mediaRoot, ...parts);
  if (expectedPath === ctx.publicMediaDir || expectedPath.startsWith(ctx.publicMediaPrefix)) {
    return {
      kind: 'missing',
      missing: {
        id: item.id,
        file: fileUrl,
        expectedPath,
        reason: 'resolves inside forbidden public/media/',
      },
    };
  }
  if (!expectedPath.startsWith(ctx.rootPrefix)) {
    return {
      kind: 'missing',
      missing: {
        id: item.id,
        file: fileUrl,
        expectedPath,
        reason: 'escapes media root',
      },
    };
  }
  return { kind: 'disk', id: item.id, fileUrl, expectedPath };
}

type MediaStatValidation =
  | { readonly ok: true; readonly byteSize: number }
  | { readonly ok: false; readonly missing: VerifyMissingMediaFile };

function validateMediaStat(
  stat: fs.Stats | null | undefined,
  id: string,
  fileUrl: string,
  expectedPath: string
): MediaStatValidation {
  if (!stat) {
    return { ok: false, missing: { id, file: fileUrl, expectedPath, reason: 'file not found on disk' } };
  }
  if (!stat.isFile()) {
    return { ok: false, missing: { id, file: fileUrl, expectedPath, reason: 'path is not a regular file' } };
  }
  if (stat.size === 0) {
    return { ok: false, missing: { id, file: fileUrl, expectedPath, reason: 'file is empty (0 bytes)' } };
  }
  return { ok: true, byteSize: stat.size };
}

function detectFormatMismatch(
  headerBytes: Uint8Array,
  declaredFormat: KnownRasterFormat,
  id: string,
  fileUrl: string,
  expectedPath: string
): VerifyMediaFormatMismatch | undefined {
  const detectedFormat = detectRasterFormatFromMagicBytes(headerBytes);
  if (detectedFormat !== null && detectedFormat !== declaredFormat) {
    return {
      id,
      file: fileUrl,
      expectedPath,
      declaredFormat,
      detectedFormat,
      expectedExtension: canonicalExtensionForRasterFormat(detectedFormat),
    };
  }
  return undefined;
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

function addSizeBucketEntry(
  bySize: Map<number, MediaSizeBucket>,
  byteSize: number,
  entry: MediaSizeBucketEntry
): void {
  let bucket = bySize.get(byteSize);
  if (!bucket) {
    bucket = { distinctFiles: new Set(), entries: [] };
    bySize.set(byteSize, bucket);
  }
  bucket.distinctFiles.add(entry.fileUrl);
  bucket.entries.push(entry);
}

function collectDuplicateHashes(
  byBucket: ReadonlyMap<number, ReadonlyMap<string, { files: Set<string>; mediaIds: Set<string> }>>
): VerifyDuplicateMediaHash[] {
  const duplicateHashes: VerifyDuplicateMediaHash[] = [];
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
  duplicateHashes.sort((a, b) => fastLocaleCompare(a.sha256, b.sha256));
  return duplicateHashes;
}

function recordHashedEntry(
  byBucket: Map<number, Map<string, { files: Set<string>; mediaIds: Set<string> }>>,
  byteSize: number,
  sha256: string,
  entry: MediaSizeBucketEntry
): void {
  let bySha256 = byBucket.get(byteSize);
  if (!bySha256) {
    bySha256 = new Map();
    byBucket.set(byteSize, bySha256);
  }
  let hashGroup = bySha256.get(sha256);
  if (!hashGroup) {
    hashGroup = { files: new Set(), mediaIds: new Set() };
    bySha256.set(sha256, hashGroup);
  }
  hashGroup.files.add(entry.fileUrl);
  hashGroup.mediaIds.add(entry.id);
}

function finalizeVerifyMediaResult(params: {
  readonly mediaLayout: 'archive-media' | 'media';
  readonly mediaItems: readonly MediaItem[];
  readonly checkedCount: number;
  readonly missingFiles: VerifyMissingMediaFile[];
  readonly duplicateHashes: VerifyDuplicateMediaHash[];
  readonly formatMismatches: VerifyMediaFormatMismatch[];
}): VerifyMediaResult {
  const { mediaLayout, mediaItems, checkedCount, missingFiles, duplicateHashes, formatMismatches } = params;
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

export function verifyMediaFilesOnDisk(repoDir: string, mediaItems: readonly MediaItem[]): VerifyMediaResult {
  const ctx = resolveMediaLayoutContext(repoDir);
  const missingFiles: VerifyMissingMediaFile[] = [];
  const formatMismatches: VerifyMediaFormatMismatch[] = [];
  const bySize = new Map<number, MediaSizeBucket>();
  let checkedCount = 0;

  for (let i = 0; i < mediaItems.length; i += 1) {
    const item = mediaItems[i];
    if (item === undefined) continue;
    const classified = classifyLocalMediaPath(item, ctx);
    if (classified.kind === 'skip') {
      continue;
    }
    checkedCount += 1;
    if (classified.kind === 'missing') {
      missingFiles.push(classified.missing);
      continue;
    }

    const { id, fileUrl, expectedPath } = classified;
    const stat = fs.statSync(expectedPath, { throwIfNoEntry: false });
    const statCheck = validateMediaStat(stat, id, fileUrl, expectedPath);
    if (!statCheck.ok) {
      missingFiles.push(statCheck.missing);
      continue;
    }

    try {
      fs.accessSync(expectedPath, fs.constants.R_OK);
    } catch {
      missingFiles.push({ id, file: fileUrl, expectedPath, reason: 'file is not readable' });
      continue;
    }

    const declaredFormat = rasterFormatForExtension(path.extname(expectedPath));
    if (declaredFormat !== null) {
      const mismatch = detectFormatMismatch(
        readFileHeaderBytesSync(expectedPath),
        declaredFormat,
        id,
        fileUrl,
        expectedPath
      );
      if (mismatch !== undefined) {
        formatMismatches.push(mismatch);
      }
    }

    addSizeBucketEntry(bySize, statCheck.byteSize, { id, fileUrl, expectedPath });
  }

  const byBucket = new Map<number, Map<string, { files: Set<string>; mediaIds: Set<string> }>>();
  for (const [byteSize, bucket] of bySize) {
    if (bucket.distinctFiles.size <= 1) {
      continue;
    }
    const sha256Cache = new Map<string, string>();
    for (const entry of bucket.entries) {
      const sha256 = hashFileSha256(entry.expectedPath, sha256Cache);
      recordHashedEntry(byBucket, byteSize, sha256, entry);
    }
  }

  return finalizeVerifyMediaResult({
    mediaLayout: ctx.mediaLayout,
    mediaItems,
    checkedCount,
    missingFiles,
    duplicateHashes: collectDuplicateHashes(byBucket),
    formatMismatches,
  });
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
  const ctx = resolveMediaLayoutContext(repoDir);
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
    const classified = classifyLocalMediaPath(item, ctx);
    if (classified.kind === 'skip') {
      outcomes[i] = { checked: false };
      continue;
    }
    if (classified.kind === 'missing') {
      outcomes[i] = { checked: true, missing: classified.missing };
      continue;
    }
    diskWorkItems.push({
      index: i,
      id: classified.id,
      fileUrl: classified.fileUrl,
      expectedPath: classified.expectedPath,
    });
  }

  if (diskWorkItems.length > 0) {
    await runWithConcurrency(diskWorkItems, MEDIA_CHECK_CONCURRENCY, async (work): Promise<void> => {
      const { index, id, fileUrl, expectedPath } = work;
      const declaredFormat = rasterFormatForExtension(path.extname(expectedPath));

      // Single-open fast path for raster images when not running as root:
      // open -> fstat -> read header avoids a separate path-lookup stat() syscall per file.
      if (declaredFormat !== null && !RUNNING_AS_ROOT) {
        let handle: fs.promises.FileHandle;
        try {
          handle = await fs.promises.open(expectedPath, 'r');
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | null)?.code;
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            outcomes[index] = {
              checked: true,
              missing: { id, file: fileUrl, expectedPath, reason: 'file not found on disk' },
            };
            return;
          }
          if (code === 'EISDIR') {
            outcomes[index] = {
              checked: true,
              missing: { id, file: fileUrl, expectedPath, reason: 'path is not a regular file' },
            };
            return;
          }
          const fallbackStat = await statIfExists(expectedPath);
          const statCheck = validateMediaStat(fallbackStat, id, fileUrl, expectedPath);
          outcomes[index] = {
            checked: true,
            missing: statCheck.ok
              ? { id, file: fileUrl, expectedPath, reason: 'file is not readable' }
              : statCheck.missing,
          };
          return;
        }

        let stat: fs.Stats;
        let headerBytes: Uint8Array;
        try {
          stat = await handle.stat();
          const statCheck = validateMediaStat(stat, id, fileUrl, expectedPath);
          if (!statCheck.ok) {
            outcomes[index] = { checked: true, missing: statCheck.missing };
            return;
          }
          const buf = Buffer.allocUnsafe(12);
          const { bytesRead } = await handle.read(buf, 0, 12, 0);
          headerBytes = new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
        } catch {
          outcomes[index] = {
            checked: true,
            missing: { id, file: fileUrl, expectedPath, reason: 'file is not readable' },
          };
          return;
        } finally {
          await handle.close();
        }

        const formatMismatch = detectFormatMismatch(headerBytes, declaredFormat, id, fileUrl, expectedPath);
        outcomes[index] = {
          checked: true,
          ...(formatMismatch !== undefined ? { formatMismatch } : {}),
          sizeEntry: {
            byteSize: stat.size,
            entry: { id, fileUrl, expectedPath },
          },
        };
        return;
      }

      const stat = await statIfExists(expectedPath);
      const statCheck = validateMediaStat(stat, id, fileUrl, expectedPath);
      if (!statCheck.ok) {
        outcomes[index] = { checked: true, missing: statCheck.missing };
        return;
      }

      let formatMismatch: VerifyMediaFormatMismatch | undefined;
      if (declaredFormat === null || RUNNING_AS_ROOT) {
        try {
          await fs.promises.access(expectedPath, fs.constants.R_OK);
        } catch {
          outcomes[index] = {
            checked: true,
            missing: { id, file: fileUrl, expectedPath, reason: 'file is not readable' },
          };
          return;
        }
      }

      if (declaredFormat !== null) {
        let headerBytes: Uint8Array;
        try {
          headerBytes = await readFileHeaderBytesAsync(expectedPath);
        } catch {
          outcomes[index] = {
            checked: true,
            missing: { id, file: fileUrl, expectedPath, reason: 'file is not readable' },
          };
          return;
        }
        formatMismatch = detectFormatMismatch(headerBytes, declaredFormat, id, fileUrl, expectedPath);
      }

      outcomes[index] = {
        checked: true,
        ...(formatMismatch !== undefined ? { formatMismatch } : {}),
        sizeEntry: {
          byteSize: statCheck.byteSize,
          entry: { id, fileUrl, expectedPath },
        },
      };
    });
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
      addSizeBucketEntry(bySize, outcome.sizeEntry.byteSize, outcome.sizeEntry.entry);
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

  const byBucket = new Map<number, Map<string, { files: Set<string>; mediaIds: Set<string> }>>();
  if (hashTasks.length > 0) {
    const sha256Cache = new Map<string, Promise<string>>();
    const hashed = await runWithConcurrency(hashTasks, MEDIA_CHECK_CONCURRENCY, async (task) => ({
      byteSize: task.byteSize,
      entry: task.entry,
      sha256: await hashFileSha256Async(task.entry.expectedPath, sha256Cache),
    }));
    for (const item of hashed) {
      recordHashedEntry(byBucket, item.byteSize, item.sha256, item.entry);
    }
  }

  return finalizeVerifyMediaResult({
    mediaLayout: ctx.mediaLayout,
    mediaItems,
    checkedCount,
    missingFiles,
    duplicateHashes: collectDuplicateHashes(byBucket),
    formatMismatches,
  });
}
