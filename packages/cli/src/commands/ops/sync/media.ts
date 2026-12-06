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

export interface PronunciationMediaSources {
  readonly siteConfig?: Pick<KinloomSiteConfig, 'pronunciations'>;
  readonly people?: readonly SanitizedLocalEntry[];
  readonly places?: readonly SanitizedLocalEntry[];
}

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
const PRONUNCIATION_MEDIA_PREFIX = '/media/pronunciation-';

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

function resolvePronunciationLocalPath(
  repoDir: string,
  mediaLayout: 'archive-media' | 'media',
  r2Key: string
): string | null {
  // Check <repo>/media/ before <repo>/archive-media/media/ because `pronounce synth` defaults to ./media/.
  const directPath = path.join(repoDir, r2Key);
  if (fs.existsSync(directPath)) {
    return directPath;
  }
  if (mediaLayout === 'archive-media') {
    const archivePath = path.join(repoDir, 'archive-media', r2Key);
    if (fs.existsSync(archivePath)) {
      return archivePath;
    }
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
    const preferredPath = cleanRel.startsWith('media/pronunciation-')
      ? (resolvePronunciationLocalPath(repoDir, mediaLayout, cleanRel) ?? path.join(mediaRoot, cleanRel))
      : path.join(mediaRoot, cleanRel);
    localPath = preferredPath;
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

export async function findMissingRemoteMedia(
  ctx: SyncExecutionContext,
  writeToken: string,
  mediaEntries: readonly SanitizedLocalEntry[],
  pronunciationSources?: PronunciationMediaSources
): Promise<FindMissingRemoteMediaResult> {
  const mediaRoot =
    ctx.mediaLayout === 'archive-media' ? path.join(ctx.repoDir, 'archive-media') : ctx.repoDir;

  const candidates: Array<MediaUploadTarget & { url: string }> = [];
  const seenKeys = new Set<string>();
  for (const entry of mediaEntries) {
    const fileUrl = typeof entry.data['file'] === 'string' ? entry.data['file'].trim() : '';
    if (!fileUrl.startsWith('/media/')) {
      continue;
    }
    const r2Key = fileUrl.replace(/^\/+/, '');
    if (seenKeys.has(r2Key)) {
      continue;
    }
    seenKeys.add(r2Key);
    const localPath = path.join(mediaRoot, r2Key);
    if (!fs.existsSync(localPath)) {
      continue;
    }
    const mime =
      typeof entry.data['mime_type'] === 'string' && entry.data['mime_type'].trim()
        ? entry.data['mime_type'].trim()
        : guessMimeType(localPath);
    candidates.push({
      localPath,
      r2Key,
      contentType: mime,
      url: `${ctx.bindings.baseUrl}/${r2Key}`,
    });
  }

  if (pronunciationSources) {
    const rawAudioUrls: string[] = [];
    for (const entry of Object.values(pronunciationSources.siteConfig?.pronunciations ?? {})) {
      collectPronunciationEntryAudioUrls(entry, rawAudioUrls);
    }
    for (const personEntry of pronunciationSources.people ?? []) {
      if (personEntry.isLiving) {
        continue;
      }
      if (isPlainRecord(personEntry.data) && personEntry.data['full_name'] === 'Living') {
        continue;
      }
      collectPronunciationEntryAudioUrls(extractEntityPronunciation(personEntry.data), rawAudioUrls);
    }
    for (const placeEntry of pronunciationSources.places ?? []) {
      collectPronunciationEntryAudioUrls(extractEntityPronunciation(placeEntry.data), rawAudioUrls);
    }

    for (const audioUrl of rawAudioUrls) {
      if (!audioUrl.startsWith(PRONUNCIATION_MEDIA_PREFIX)) {
        continue;
      }
      const r2Key = audioUrl.replace(/^\/+/, '');
      if (r2Key.includes('..') || seenKeys.has(r2Key)) {
        continue;
      }
      const localPath = resolvePronunciationLocalPath(ctx.repoDir, ctx.mediaLayout, r2Key);
      if (!localPath) {
        continue;
      }
      seenKeys.add(r2Key);
      candidates.push({
        localPath,
        r2Key,
        contentType: guessMimeType(localPath),
        url: `${ctx.bindings.baseUrl}/${r2Key}`,
      });
    }
  }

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
        const localHex = await hashFileHex(cand.localPath, remoteDigest.algorithm);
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
