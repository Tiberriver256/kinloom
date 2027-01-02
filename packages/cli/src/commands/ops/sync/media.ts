import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { KinloomSiteConfig, Pronunciation } from '@kinloom/core';
import { CliValidationError } from '../../../errors.js';
import {
  isPlainRecord,
  type MediaUploadTarget,
  runWithConcurrency,
  type SanitizedLocalEntry,
  type SyncExecutionContext,
} from './types.js';

export interface ReferencedMediaSources {
  readonly siteConfig?: Pick<KinloomSiteConfig, 'pronunciations'>;
  readonly people?: readonly SanitizedLocalEntry[];
  readonly places?: readonly SanitizedLocalEntry[];
  readonly events?: readonly SanitizedLocalEntry[];
  readonly narratives?: readonly SanitizedLocalEntry[];
  readonly livingIds?: ReadonlySet<string>;
}

export type PronunciationMediaSources = ReferencedMediaSources;

const RENDERED_ASSET_EXTENSION_KEYS: ReadonlySet<string> = new Set([
  'audio_url',
  'token_audio_urls',
  'portrait_url',
  'thumb_url',
  'photo_url',
  'poster_url',
  'file',
  'thumb_file',
]);

const DIRECT_MEDIA_EXTENSION_BRANCHES: ReadonlySet<string> = new Set(['narrative_audio', 'audio']);

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const MEDIA_PROBE_CONCURRENCY = 12;

function isExistingFile(filePath: string): boolean {
  return Boolean(fs.statSync(filePath, { throwIfNoEntry: false })?.isFile());
}

function isSafeMediaKey(r2Key: string): boolean {
  if (!r2Key.startsWith('media/')) {
    return false;
  }
  const segments = r2Key.split('/');
  return segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function collectExtensionMediaUrls(
  value: unknown,
  out: Array<{ readonly url: string; readonly preferDirectRepoMedia: boolean }>,
  preferDirectRepoMedia = false
): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectExtensionMediaUrls(item, out, preferDirectRepoMedia);
    }
    return;
  }
  if (!isPlainRecord(value)) {
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    const nextPreferDirect = preferDirectRepoMedia || DIRECT_MEDIA_EXTENSION_BRANCHES.has(key);
    if (RENDERED_ASSET_EXTENSION_KEYS.has(key)) {
      if (key === 'token_audio_urls' && Array.isArray(entry)) {
        for (const item of entry) {
          if (typeof item === 'string' && item.trim()) {
            out.push({ url: item.trim(), preferDirectRepoMedia: true });
          }
        }
      } else if (typeof entry === 'string' && entry.trim()) {
        out.push({ url: entry.trim(), preferDirectRepoMedia: nextPreferDirect || key === 'audio_url' });
      }
    } else if (Array.isArray(entry) || isPlainRecord(entry)) {
      collectExtensionMediaUrls(entry, out, nextPreferDirect);
    }
  }
}

function narrativeTouchesLiving(data: Record<string, unknown>, livingIds: ReadonlySet<string>): boolean {
  if (livingIds.size === 0) {
    return false;
  }
  const subjectId = typeof data['subject_person_id'] === 'string' ? data['subject_person_id'].trim() : '';
  if (subjectId && livingIds.has(subjectId)) {
    return true;
  }
  const personIds = data['person_ids'];
  if (Array.isArray(personIds)) {
    for (const pid of personIds) {
      if (typeof pid === 'string' && livingIds.has(pid.trim())) {
        return true;
      }
    }
  }
  return false;
}

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function collectPronunciationEntryAudioUrls(entry: Pronunciation | null | undefined, out: string[]): void {
  if (!entry) {
    return;
  }
  if (typeof entry.audio_url === 'string' && entry.audio_url.trim()) {
    out.push(entry.audio_url.trim());
  }
  if (Array.isArray(entry.variants)) {
    for (const variant of entry.variants) {
      if (typeof variant.audio_url === 'string' && variant.audio_url.trim()) {
        out.push(variant.audio_url.trim());
      }
    }
  }
}

function extractEntityPronunciation(data: unknown): Pronunciation | null {
  if (!isPlainRecord(data) || !isPlainRecord(data['pronunciation'])) {
    return null;
  }
  return data['pronunciation'] as Pronunciation;
}

function resolveLocalMediaPath(
  repoDir: string,
  mediaLayout: 'archive-media' | 'media',
  r2Key: string,
  preferDirectRepoMedia: boolean
): string | null {
  const directPath = path.join(repoDir, r2Key);
  const archivePath = mediaLayout === 'archive-media' ? path.join(repoDir, 'archive-media', r2Key) : null;
  if (preferDirectRepoMedia) {
    // Check <repo>/media/ before <repo>/archive-media/media/ because `pronounce synth` and `narrative-audio` default to ./media/.
    if (isExistingFile(directPath)) {
      return directPath;
    }
    if (archivePath && isExistingFile(archivePath)) {
      return archivePath;
    }
    return null;
  }
  if (archivePath && isExistingFile(archivePath)) {
    return archivePath;
  }
  if (isExistingFile(directPath)) {
    return directPath;
  }
  return null;
}

export function detectSyncMediaLayout(repoDir: string): 'archive-media' | 'media' {
  const archiveMediaDir = path.join(repoDir, 'archive-media');
  if (fs.existsSync(archiveMediaDir) && fs.statSync(archiveMediaDir).isDirectory()) {
    return 'archive-media';
  }
  return 'media';
}

export function resolveMediaUploadTarget(
  repoDir: string,
  mediaLayout: 'archive-media' | 'media',
  rawInput: string
): MediaUploadTarget {
  const mediaRoot = mediaLayout === 'archive-media' ? path.join(repoDir, 'archive-media') : repoDir;

  let localPath: string;
  let r2Key: string;

  if (rawInput.startsWith('/media/') || rawInput.startsWith('media/')) {
    const cleanRel = rawInput.replace(/^\/+/, '');
    const preferDirect = cleanRel.startsWith('media/pronunciation-') || cleanRel.startsWith('media/audio-');
    localPath =
      resolveLocalMediaPath(repoDir, mediaLayout, cleanRel, preferDirect) ?? path.join(mediaRoot, cleanRel);
    r2Key = cleanRel;
  } else {
    localPath = path.isAbsolute(rawInput) ? path.resolve(rawInput) : path.resolve(repoDir, rawInput);
    const relFromArchiveMedia = path.relative(path.join(repoDir, 'archive-media'), localPath);
    const relFromRepo = path.relative(repoDir, localPath);

    if (mediaLayout === 'archive-media' && !relFromArchiveMedia.startsWith('..')) {
      r2Key = relFromArchiveMedia.split(path.sep).join('/');
    } else if (!relFromRepo.startsWith('..') && relFromRepo.startsWith(`media${path.sep}`)) {
      r2Key = relFromRepo.split(path.sep).join('/');
    } else {
      const base = path.basename(localPath);
      r2Key = mediaLayout === 'archive-media' ? `media/scans/${base}` : `media/${base}`;
    }
  }

  if (!fs.existsSync(localPath)) {
    throw new CliValidationError(`Media file not found on disk: ${localPath} (from '${rawInput}').`);
  }

  return {
    localPath,
    r2Key,
    contentType: guessMimeType(localPath),
  };
}

export type RemoteMediaDriftReason = 'size_mismatch' | 'md5_mismatch' | 'sha256_mismatch';

export interface MediaDriftInfo {
  readonly r2Key: string;
  readonly reason: RemoteMediaDriftReason;
  readonly localSize: number;
  readonly remoteSize: number | null;
  readonly remoteEtag: string | null;
}

export interface FindMissingRemoteMediaResult {
  readonly checkedCount: number;
  readonly missing: MediaUploadTarget[];
  readonly drifted: MediaUploadTarget[];
  readonly driftedDetails: MediaDriftInfo[];
}

type StrongEtagDigest = {
  readonly algorithm: 'md5' | 'sha256';
  readonly hex: string;
};

const CONTENT_RANGE_TOTAL_RE = /^bytes\s+\d+-\d+\/(\d+)$/i;
const DIGITS_ONLY_RE = /^\d+$/;
const MD5_HEX_RE = /^[0-9a-f]{32}$/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export function parseRemoteMediaTotalBytes(resp: Response): number | null {
  const contentRange = resp.headers.get('content-range')?.trim();
  if (contentRange) {
    const match = CONTENT_RANGE_TOTAL_RE.exec(contentRange);
    if (match?.[1]) {
      const total = Number(match[1]);
      return Number.isSafeInteger(total) && total >= 0 ? total : null;
    }
  }
  if (resp.status === 200) {
    const contentEncoding = resp.headers.get('content-encoding')?.trim().toLowerCase();
    if (contentEncoding && contentEncoding !== 'identity') {
      return null;
    }
    const contentLength = resp.headers.get('content-length')?.trim();
    if (contentLength && DIGITS_ONLY_RE.test(contentLength)) {
      const total = Number(contentLength);
      return Number.isSafeInteger(total) && total >= 0 ? total : null;
    }
  }
  return null;
}

export function parseStrongEtagDigest(rawEtag: string | null): StrongEtagDigest | null {
  const trimmed = rawEtag?.trim() ?? '';
  if (!trimmed || /^w\//i.test(trimmed)) {
    return null;
  }
  const unquoted =
    trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2 ? trimmed.slice(1, -1) : trimmed;
  if (MD5_HEX_RE.test(unquoted)) {
    return { algorithm: 'md5', hex: unquoted.toLowerCase() };
  }
  if (SHA256_HEX_RE.test(unquoted)) {
    return { algorithm: 'sha256', hex: unquoted.toLowerCase() };
  }
  return null;
}

async function hashFileHex(filePath: string, algorithm: 'md5' | 'sha256'): Promise<string> {
  const hash = createHash(algorithm);
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk as Uint8Array);
  }
  return hash.digest('hex');
}

/**
 * Probes local `/media/*` files referenced by pre-filtered archive entities against live R2 objects
 * to detect missing uploads and local-vs-remote byte-size or strong-ETag drift.
 *
 * Living-person privacy state: expects pre-filtered `mediaEntries`, `people`, and `events` from
 * `buildSanitizedLocalEntries()` and enforces an additional living-person skip on `people` and
 * `narratives` (`subject_person_id` / `person_ids` in `livingIds`) before probing or queueing uploads.
 */
export async function findMissingRemoteMedia(
  ctx: SyncExecutionContext,
  writeToken: string,
  mediaEntries: readonly SanitizedLocalEntry[],
  referencedSources?: ReferencedMediaSources
): Promise<FindMissingRemoteMediaResult> {
  const candidates: Array<MediaUploadTarget & { url: string }> = [];
  const seenKeys = new Set<string>();

  const addCandidate = (
    rawUrl: unknown,
    options?: { readonly mimeType?: string | undefined; readonly preferDirectRepoMedia?: boolean }
  ): void => {
    if (typeof rawUrl !== 'string') {
      return;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed.startsWith('/media/')) {
      return;
    }
    const r2Key = trimmed.replace(/^\/+/, '');
    if (!isSafeMediaKey(r2Key) || seenKeys.has(r2Key)) {
      return;
    }
    const localPath = resolveLocalMediaPath(
      ctx.repoDir,
      ctx.mediaLayout,
      r2Key,
      Boolean(options?.preferDirectRepoMedia)
    );
    if (!localPath) {
      return;
    }
    seenKeys.add(r2Key);
    candidates.push({
      localPath,
      r2Key,
      contentType: options?.mimeType || guessMimeType(localPath),
      url: `${ctx.bindings.baseUrl}/${r2Key}`,
    });
  };

  const addExtensionsCandidates = (data: Record<string, unknown>): void => {
    const ext = data['extensions'];
    if (!isPlainRecord(ext)) {
      return;
    }
    const urls: Array<{ readonly url: string; readonly preferDirectRepoMedia: boolean }> = [];
    collectExtensionMediaUrls(ext, urls);
    for (const item of urls) {
      addCandidate(item.url, { preferDirectRepoMedia: item.preferDirectRepoMedia });
    }
  };

  for (const entry of mediaEntries) {
    const explicitMime =
      typeof entry.data['mime_type'] === 'string' && entry.data['mime_type'].trim()
        ? entry.data['mime_type'].trim()
        : undefined;
    addCandidate(entry.data['file'], { mimeType: explicitMime });
    addCandidate(entry.data['thumb_file']);
    addCandidate(entry.data['poster_url']);
    addCandidate(entry.data['transcript_url']);
    addExtensionsCandidates(entry.data);
  }

  if (referencedSources) {
    const effectiveLivingIds = new Set<string>(referencedSources.livingIds ?? []);
    const rawPronunciationUrls: string[] = [];

    for (const entry of Object.values(referencedSources.siteConfig?.pronunciations ?? {})) {
      collectPronunciationEntryAudioUrls(entry, rawPronunciationUrls);
    }

    for (const personEntry of referencedSources.people ?? []) {
      const isLiving =
        personEntry.isLiving ||
        effectiveLivingIds.has(personEntry.entity_id) ||
        (isPlainRecord(personEntry.data) && personEntry.data['full_name'] === 'Living');
      if (isLiving) {
        effectiveLivingIds.add(personEntry.entity_id);
        continue;
      }
      addCandidate(personEntry.data['portrait_url']);
      addCandidate(personEntry.data['thumb_url']);
      collectPronunciationEntryAudioUrls(extractEntityPronunciation(personEntry.data), rawPronunciationUrls);
      addExtensionsCandidates(personEntry.data);
    }

    for (const placeEntry of referencedSources.places ?? []) {
      addCandidate(placeEntry.data['photo_url']);
      collectPronunciationEntryAudioUrls(extractEntityPronunciation(placeEntry.data), rawPronunciationUrls);
      addExtensionsCandidates(placeEntry.data);
    }

    for (const eventEntry of referencedSources.events ?? []) {
      addCandidate(eventEntry.data['photo_url']);
      addExtensionsCandidates(eventEntry.data);
    }

    for (const narrativeEntry of referencedSources.narratives ?? []) {
      if (narrativeTouchesLiving(narrativeEntry.data, effectiveLivingIds)) {
        continue;
      }
      addExtensionsCandidates(narrativeEntry.data);
    }

    for (const audioUrl of rawPronunciationUrls) {
      addCandidate(audioUrl, { preferDirectRepoMedia: true });
    }
  }

  interface CachedMediaHashEntry {
    size: number;
    mtimeMs: number;
    md5?: string;
    sha256?: string;
  }

  const hashCachePath = path.join(ctx.repoDir, '.kinloom', 'media-hash-cache.json');
  const hashCache = new Map<string, CachedMediaHashEntry>();
  if (candidates.length > 0) {
    try {
      const rawCache = await fs.promises.readFile(hashCachePath, 'utf8');
      const parsed: unknown = JSON.parse(rawCache);
      if (isPlainRecord(parsed) && parsed['version'] === 1 && isPlainRecord(parsed['entries'])) {
        for (const [key, val] of Object.entries(parsed['entries'])) {
          if (isPlainRecord(val) && typeof val['size'] === 'number' && typeof val['mtimeMs'] === 'number') {
            const entry: CachedMediaHashEntry = {
              size: val['size'],
              mtimeMs: val['mtimeMs'],
              ...(typeof val['md5'] === 'string' ? { md5: val['md5'] } : {}),
              ...(typeof val['sha256'] === 'string' ? { sha256: val['sha256'] } : {}),
            };
            hashCache.set(key, entry);
          }
        }
      }
    } catch {
      // Missing or malformed cache is ignored; hashes are computed freshly below.
    }
  }
  let hashCacheDirty = false;

  type ProbeOutcome =
    | { readonly status: 'in_sync' }
    | { readonly status: 'missing'; readonly target: MediaUploadTarget }
    | { readonly status: 'drifted'; readonly target: MediaUploadTarget; readonly detail: MediaDriftInfo };

  const probeResults = await runWithConcurrency(
    candidates,
    MEDIA_PROBE_CONCURRENCY,
    async (cand): Promise<ProbeOutcome> => {
      const resp = await ctx.fetchImpl(cand.url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${writeToken}`,
          Range: 'bytes=0-0',
          'Cache-Control': 'no-cache',
        },
      });
      await resp.body?.cancel().catch(() => undefined);

      const target: MediaUploadTarget = {
        localPath: cand.localPath,
        r2Key: cand.r2Key,
        contentType: cand.contentType,
      };
      if (resp.status !== 200 && resp.status !== 206) {
        return { status: 'missing', target };
      }

      const remoteSize = parseRemoteMediaTotalBytes(resp);
      const remoteEtag = resp.headers.get('etag');
      const remoteDigest = parseStrongEtagDigest(remoteEtag);
      if (remoteSize === null && remoteDigest === null) {
        return { status: 'in_sync' };
      }

      const localStat = await fs.promises.stat(cand.localPath);
      const localSize = localStat.size;
      if (remoteSize !== null && remoteSize !== localSize) {
        return {
          status: 'drifted',
          target,
          detail: {
            r2Key: cand.r2Key,
            reason: 'size_mismatch',
            localSize,
            remoteSize,
            remoteEtag,
          },
        };
      }

      if (remoteDigest !== null) {
        const cacheKey = path.relative(ctx.repoDir, cand.localPath).replaceAll('\\', '/');
        const mtimeTrunc = Math.trunc(localStat.mtimeMs);
        const existing = hashCache.get(cacheKey);
        const cachedHex =
          existing && existing.size === localSize && existing.mtimeMs === mtimeTrunc
            ? existing[remoteDigest.algorithm]
            : undefined;
        let localHex: string;
        if (cachedHex !== undefined) {
          localHex = cachedHex;
        } else {
          localHex = await hashFileHex(cand.localPath, remoteDigest.algorithm);
          const nextEntry: CachedMediaHashEntry =
            existing && existing.size === localSize && existing.mtimeMs === mtimeTrunc
              ? { ...existing, [remoteDigest.algorithm]: localHex }
              : { size: localSize, mtimeMs: mtimeTrunc, [remoteDigest.algorithm]: localHex };
          hashCache.set(cacheKey, nextEntry);
          hashCacheDirty = true;
        }
        if (localHex !== remoteDigest.hex) {
          return {
            status: 'drifted',
            target,
            detail: {
              r2Key: cand.r2Key,
              reason: remoteDigest.algorithm === 'md5' ? 'md5_mismatch' : 'sha256_mismatch',
              localSize,
              remoteSize,
              remoteEtag,
            },
          };
        }
      }

      return { status: 'in_sync' };
    }
  );

  if (hashCacheDirty) {
    try {
      await fs.promises.mkdir(path.dirname(hashCachePath), { recursive: true });
      const entriesObj: Record<string, CachedMediaHashEntry> = {};
      for (const [k, v] of hashCache) {
        entriesObj[k] = v;
      }
      await fs.promises.writeFile(hashCachePath, JSON.stringify({ version: 1, entries: entriesObj }), 'utf8');
    } catch {
      // Non-fatal: skip cache persistence if repoDir is read-only.
    }
  }

  const missing: MediaUploadTarget[] = [];
  const drifted: MediaUploadTarget[] = [];
  const driftedDetails: MediaDriftInfo[] = [];
  for (const outcome of probeResults) {
    if (outcome.status === 'missing') {
      missing.push(outcome.target);
    } else if (outcome.status === 'drifted') {
      drifted.push(outcome.target);
      driftedDetails.push(outcome.detail);
    }
  }

  return {
    checkedCount: candidates.length,
    missing,
    drifted,
    driftedDetails,
  };
}

export async function uploadMediaTargets(
  ctx: SyncExecutionContext,
  targets: readonly MediaUploadTarget[],
  concurrency: number
): Promise<string[]> {
  if (targets.length === 0) {
    return [];
  }
  return runWithConcurrency(targets, concurrency, async (target) => {
    await ctx.execWrangler(
      ctx.wranglerBin,
      [
        'r2',
        'object',
        'put',
        `${ctx.bindings.r2Bucket}/${target.r2Key}`,
        '--file',
        target.localPath,
        '--content-type',
        target.contentType,
        '--remote',
        '--config',
        ctx.bindings.configPath,
      ],
      {
        cwd: ctx.repoDir,
        maxBufferBytes: 8 * 1024 * 1024,
        timeoutMs: 60_000,
      }
    );
    return target.r2Key;
  });
}
