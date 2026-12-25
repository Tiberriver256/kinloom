import {
  assertMediaAllowedForPrivacy,
  buildEntityId,
  type ChangeKind,
  collectLivingEventMediaUrls,
  collectLivingOnlyPlaceIds,
  collectLivingPlaceMediaUrls,
  type EntityReadStore,
  extractRawPlaceMediaUrls,
  isEditSummaryValid,
  type KinloomSiteConfig,
  type LivingOnlyPlaceEventRef,
  type LivingOnlyPlaceNarrativeRef,
  type LivingOnlyPlacePersonRef,
  type MediaByteRange,
  type MediaItem,
  MediaItemSchema,
  MediaRangeNotSatisfiableError,
  type MediaStore,
  maxBytesForMediaMime,
  normalizeMediaReferencePath,
  parseEntityPayload,
  type RawEvent,
  type RevisionAuthor,
  type RevisionRecord,
  resolveMediaByteRange,
  type StoredMediaObject,
  safeParseEntityPayload,
  toEntityPayload,
  validateMediaForPrivacy,
  validateMediaSelection,
} from '@kinloom/core';
import { matchesIfNoneMatch, randomBytes, sha256Hex, toHex } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import {
  STRIPPABLE_IMAGE_MIMES,
  type StrippableImageMime,
  stripImageMetadata,
} from './imageMetadataStripper.js';
import type { WikiWriteService } from './wikiWriteService.js';

function isStrippableImageMime(mime: string): mime is StrippableImageMime {
  return (STRIPPABLE_IMAGE_MIMES as readonly string[]).includes(mime);
}

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
};

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Verifies actual file magic bytes for allowed image and PDF MIME types
 * (JPEG, PNG, WebP, GIF, PDF) to prevent Content-Type spoofing.
 */
export function matchesMagicBytesForMime(mimeType: string, bytes: Uint8Array): boolean {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  switch (normalized) {
    case 'image/jpeg':
      return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return startsWithBytes(bytes, PNG_MAGIC);
    case 'image/webp':
      return (
        bytes.byteLength >= 12 &&
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
      );
    case 'image/gif':
      return (
        bytes.byteLength >= 6 &&
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61
      );
    case 'application/pdf':
      return startsWithBytes(bytes, PDF_MAGIC);
    default:
      return true;
  }
}

const SAFE_MEDIA_SEGMENT_PATTERN = /^[a-zA-Z0-9._-]+$/;
const MAX_MEDIA_PATH_SEGMENTS = 8;

export function isSafeRelativeMediaKey(key: string): boolean {
  if (!key || key.startsWith('/') || key.endsWith('/') || key.includes('\\') || key.includes('\0')) {
    return false;
  }
  const segments = key.split('/');
  if (segments.length === 0 || segments.length > MAX_MEDIA_PATH_SEGMENTS) {
    return false;
  }
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || !SAFE_MEDIA_SEGMENT_PATTERN.test(segment)) {
      return false;
    }
  }
  return true;
}

function computeLivingOnlyPlaceIdsFromRows(
  rows: ReadonlyArray<{
    readonly entity_type: string;
    readonly entity_id: string;
    readonly data: Record<string, unknown>;
    readonly deleted_at?: string | null;
  }>,
  livingPersonIds: ReadonlySet<string>
): Set<string> {
  const places: Array<{ readonly id: string; readonly parent_id: string | null }> = [];
  const people: LivingOnlyPlacePersonRef[] = [];
  const events: LivingOnlyPlaceEventRef[] = [];
  const narratives: LivingOnlyPlaceNarrativeRef[] = [];

  for (const row of rows) {
    const isDeleted = row.deleted_at !== undefined && row.deleted_at !== null;
    if (row.entity_type === 'place') {
      const parentRaw = row.data['parent_id'];
      places.push({
        id: row.entity_id,
        parent_id: typeof parentRaw === 'string' && parentRaw.length > 0 ? parentRaw : null,
      });
    } else if (row.entity_type === 'person') {
      const primaryPlaceRaw = row.data['primary_place_id'];
      if (typeof primaryPlaceRaw === 'string' && primaryPlaceRaw.length > 0) {
        people.push({
          id: row.entity_id,
          primary_place_id: primaryPlaceRaw,
          isDeleted,
        });
      }
    } else if (row.entity_type === 'event') {
      const parsedEv = safeParseEntityPayload('event', row.data);
      if (parsedEv.success) {
        events.push({
          place_id: parsedEv.data.place_id,
          alternate_places: parsedEv.data.alternate_places,
          participants: parsedEv.data.participants,
          isDeleted,
        });
      }
    } else if (row.entity_type === 'narrative') {
      const parsedNar = safeParseEntityPayload('narrative', row.data);
      if (parsedNar.success) {
        narratives.push({
          subject_person_id: parsedNar.data.subject_person_id,
          person_ids: parsedNar.data.person_ids,
          place_ids: parsedNar.data.place_ids,
          living_redacted: parsedNar.data.living_redacted,
          isDeleted,
        });
      }
    }
  }

  return collectLivingOnlyPlaceIds({
    livingPersonIds,
    places,
    people,
    events,
    narratives,
  });
}

/**
 * Checks whether a canonical `/media/...` or `/sources/...` URL is linked to any effective
 * living person (via person portraits/thumbnails, media entities, events, or living-only places).
 * Operates against raw repository state and uses `repository.isMediaUrlLinkedToLivingPerson`
 * when available, with a fail-closed snapshot scan fallback for minimal `EntityReadStore`
 * implementations.
 */
export async function isMediaBlobLinkedToLiving(
  repository: EntityReadStore,
  mediaUrl: string
): Promise<boolean> {
  if (repository.isMediaUrlLinkedToLiving) {
    return repository.isMediaUrlLinkedToLiving(mediaUrl);
  }
  const livingPersonIds = await repository.getLivingPersonIds();
  if (livingPersonIds.size === 0) {
    return false;
  }
  if (repository.isMediaUrlLinkedToLivingPerson) {
    return repository.isMediaUrlLinkedToLivingPerson(mediaUrl, livingPersonIds);
  }

  const canonicalUrl = normalizeMediaReferencePath(mediaUrl);
  if (!canonicalUrl) {
    return false;
  }

  // Fallback for minimal EntityReadStore implementations without indexed media-URL lookup.
  const snapshot = await repository.loadActiveSnapshot();
  const eventsById = new Map<string, Pick<RawEvent, 'id' | 'participants'>>();
  for (const row of snapshot.entities) {
    if (row.entity_type === 'event') {
      const parsedEv = safeParseEntityPayload('event', row.data);
      if (parsedEv.success) {
        eventsById.set(parsedEv.data.id, {
          id: parsedEv.data.id,
          participants: parsedEv.data.participants,
        });
      }
    }
  }

  let livingOnlyPlaceIds: Set<string> | null = null;
  for (const row of snapshot.entities) {
    if (row.entity_type === 'person' && livingPersonIds.has(row.entity_id)) {
      if (
        normalizeMediaReferencePath(row.data['portrait_url']) === canonicalUrl ||
        normalizeMediaReferencePath(row.data['thumb_url']) === canonicalUrl
      ) {
        return true;
      }
    } else if (row.entity_type === 'media') {
      const matchesUrl =
        normalizeMediaReferencePath(row.data['file']) === canonicalUrl ||
        normalizeMediaReferencePath(row.data['thumb_file']) === canonicalUrl ||
        normalizeMediaReferencePath(row.data['poster_url']) === canonicalUrl ||
        normalizeMediaReferencePath(row.data['transcript_url']) === canonicalUrl;
      if (!matchesUrl) {
        continue;
      }
      const parsedMedia = safeParseEntityPayload('media', row.data);
      if (
        !parsedMedia.success ||
        !validateMediaForPrivacy(parsedMedia.data, livingPersonIds, eventsById).ok
      ) {
        return true;
      }
    } else if (row.entity_type === 'event') {
      if (collectLivingEventMediaUrls(row.data, livingPersonIds).includes(canonicalUrl)) {
        return true;
      }
    } else if (row.entity_type === 'place') {
      if (!extractRawPlaceMediaUrls(row.data).includes(canonicalUrl)) {
        continue;
      }
      livingOnlyPlaceIds ??= computeLivingOnlyPlaceIdsFromRows(snapshot.entities, livingPersonIds);
      if (collectLivingPlaceMediaUrls(row.data, livingOnlyPlaceIds, row.entity_id).includes(canonicalUrl)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Batch-checks which canonical `/media/...` or `/sources/...` URLs in `mediaUrls` are linked to
 * any effective living person (via person portraits/thumbnails, media entities, or events).
 * Operates against raw repository state and uses `repository.findMediaUrlsLinkedToLiving` when
 * available, falling back to `isMediaUrlLinkedToLivingPerson` / `isMediaUrlLinkedToLiving` or
 * a single fail-closed snapshot scan for minimal `EntityReadStore` implementations.
 */
export async function findMediaBlobsLinkedToLiving(
  repository: EntityReadStore,
  mediaUrls: readonly string[]
): Promise<ReadonlySet<string>> {
  const canonicalUrls: string[] = [];
  const seen = new Set<string>();
  for (const rawUrl of mediaUrls) {
    const canonical = normalizeMediaReferencePath(rawUrl);
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      canonicalUrls.push(canonical);
    }
  }
  if (canonicalUrls.length === 0) {
    return new Set<string>();
  }

  if (repository.findMediaUrlsLinkedToLiving) {
    return repository.findMediaUrlsLinkedToLiving(canonicalUrls);
  }

  if (repository.isMediaUrlLinkedToLivingPerson) {
    const livingPersonIds = await repository.getLivingPersonIds();
    if (livingPersonIds.size === 0) {
      return new Set<string>();
    }
    const linked = new Set<string>();
    for (const url of canonicalUrls) {
      if (await repository.isMediaUrlLinkedToLivingPerson(url, livingPersonIds)) {
        linked.add(url);
      }
    }
    return linked;
  }

  if (repository.isMediaUrlLinkedToLiving) {
    const linked = new Set<string>();
    for (const url of canonicalUrls) {
      if (await repository.isMediaUrlLinkedToLiving(url)) {
        linked.add(url);
      }
    }
    return linked;
  }

  const livingPersonIds = await repository.getLivingPersonIds();
  if (livingPersonIds.size === 0) {
    return new Set<string>();
  }

  // Fallback for minimal EntityReadStore implementations without indexed media-URL lookup.
  const snapshot = await repository.loadActiveSnapshot();
  const eventsById = new Map<string, Pick<RawEvent, 'id' | 'participants'>>();
  for (const row of snapshot.entities) {
    if (row.entity_type === 'event') {
      const parsedEv = safeParseEntityPayload('event', row.data);
      if (parsedEv.success) {
        eventsById.set(parsedEv.data.id, {
          id: parsedEv.data.id,
          participants: parsedEv.data.participants,
        });
      }
    }
  }

  const candidateSet = new Set(canonicalUrls);
  const linked = new Set<string>();
  let livingOnlyPlaceIds: Set<string> | null = null;
  for (const row of snapshot.entities) {
    if (row.entity_type === 'person' && livingPersonIds.has(row.entity_id)) {
      for (const raw of [row.data['portrait_url'], row.data['thumb_url']]) {
        const normalized = normalizeMediaReferencePath(raw);
        if (normalized && candidateSet.has(normalized)) {
          linked.add(normalized);
        }
      }
    } else if (row.entity_type === 'media') {
      const matchedUrls: string[] = [];
      for (const raw of [
        row.data['file'],
        row.data['thumb_file'],
        row.data['poster_url'],
        row.data['transcript_url'],
      ]) {
        const normalized = normalizeMediaReferencePath(raw);
        if (normalized && candidateSet.has(normalized) && !linked.has(normalized)) {
          matchedUrls.push(normalized);
        }
      }
      if (matchedUrls.length === 0) {
        continue;
      }
      const parsedMedia = safeParseEntityPayload('media', row.data);
      if (
        !parsedMedia.success ||
        !validateMediaForPrivacy(parsedMedia.data, livingPersonIds, eventsById).ok
      ) {
        for (const url of matchedUrls) {
          linked.add(url);
        }
      }
    } else if (row.entity_type === 'event') {
      for (const url of collectLivingEventMediaUrls(row.data, livingPersonIds)) {
        if (candidateSet.has(url)) {
          linked.add(url);
        }
      }
    } else if (row.entity_type === 'place') {
      const rawPlaceUrls = extractRawPlaceMediaUrls(row.data);
      if (!rawPlaceUrls.some((url) => candidateSet.has(url) && !linked.has(url))) {
        continue;
      }
      livingOnlyPlaceIds ??= computeLivingOnlyPlaceIdsFromRows(snapshot.entities, livingPersonIds);
      for (const url of collectLivingPlaceMediaUrls(row.data, livingOnlyPlaceIds, row.entity_id)) {
        if (candidateSet.has(url)) {
          linked.add(url);
        }
      }
    }
  }
  return linked;
}

export interface MediaServiceDeps {
  repository: EntityReadStore;
  mediaStore: MediaStore;
  wikiWriteService: WikiWriteService;
  siteConfig: KinloomSiteConfig;
  mode?: 'private' | 'public';
}

export interface MediaSpanRecorder {
  now(): number;
  recordSpan(span: 'd1' | 'r2', durationMs: number): void;
}

export type MediaHeadResult =
  | { readonly status: 304; readonly etag: string }
  | {
      readonly status: 200 | 206;
      readonly contentType: string;
      readonly sizeBytes: number;
      readonly etag: string | null;
      readonly range?: { readonly start: number; readonly end: number; readonly total: number } | undefined;
    };

export type MediaHttpGetResult =
  | { readonly status: 304; readonly etag: string }
  | { readonly status: 200 | 206; readonly object: StoredMediaObject };

async function recordMediaSpan<T>(
  recorder: MediaSpanRecorder | undefined,
  span: 'd1' | 'r2',
  fn: () => Promise<T>
): Promise<T> {
  if (!recorder) {
    return fn();
  }
  const start = recorder.now();
  try {
    return await fn();
  } finally {
    recorder.recordSpan(span, Math.max(0, recorder.now() - start));
  }
}

export function formatCanonicalMediaEtag(rawEtag: string | undefined): string | null {
  if (!rawEtag) {
    return null;
  }
  return rawEtag.startsWith('"') ? rawEtag : `"${rawEtag}"`;
}

/**
 * Pure syntactic parser for a single HTTP `Range: bytes=...` header value.
 * Rejects malformed, non-`bytes=`, multi-range, `bytes=-0`, and inverted (`end < start`) specs
 * without requiring an object `head()` round-trip.
 */
export function parseHttpByteRangeSpec(rangeHeader: string): MediaByteRange | null {
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) {
    return null;
  }
  const spec = trimmed.slice(6).trim();
  if (spec.includes(',')) {
    return null;
  }
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) {
    return null;
  }
  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (startStr === '') {
    if (!/^\d+$/.test(endStr)) {
      return null;
    }
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return null;
    }
    return { suffix };
  }

  if (!/^\d+$/.test(startStr)) {
    return null;
  }
  const offset = Number(startStr);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    return null;
  }

  if (endStr === '') {
    return { offset };
  }

  if (!/^\d+$/.test(endStr)) {
    return null;
  }
  const end = Number(endStr);
  if (!Number.isSafeInteger(end) || end < offset) {
    return null;
  }
  const length = end - offset + 1;
  if (!Number.isSafeInteger(length) || length <= 0) {
    return null;
  }
  return { offset, length };
}

export function parseHttpByteRange(
  rangeHeader: string,
  totalBytes: number
): { start: number; end: number; range: MediaByteRange } | null {
  const spec = parseHttpByteRangeSpec(rangeHeader);
  if (!spec) {
    return null;
  }
  const resolved = resolveMediaByteRange(spec, totalBytes);
  if (!resolved) {
    return null;
  }
  return {
    start: resolved.start,
    end: resolved.end,
    range: { offset: resolved.start, length: resolved.length },
  };
}

export interface MediaUploadRejectionInfo {
  readonly reason: 'magic_bytes_mismatch' | 'unsupported_media_type' | 'file_too_large' | 'empty_file';
  readonly status: number;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly maxBytes?: number;
}

export class MediaService {
  private readonly repository: EntityReadStore;
  private readonly mediaStore: MediaStore;
  private readonly wikiWriteService: WikiWriteService;
  private readonly siteConfig: KinloomSiteConfig;
  private readonly mode: 'private' | 'public';

  constructor(deps: MediaServiceDeps) {
    this.repository = deps.repository;
    this.mediaStore = deps.mediaStore;
    this.wikiWriteService = deps.wikiWriteService;
    this.siteConfig = deps.siteConfig;
    this.mode = deps.mode ?? 'private';
  }

  async uploadMedia(params: {
    bytes: Uint8Array;
    contentType: string;
    metadata: Record<string, unknown>;
    summary: string;
    hasPrimarySource?: boolean;
    changeKind?: ChangeKind | undefined;
    includeInDigest?: boolean | undefined;
    author: RevisionAuthor;
    onUploadRejected?: ((info: MediaUploadRejectionInfo) => void) | undefined;
  }): Promise<{
    media: MediaItem;
    url: string;
    revision: RevisionRecord;
    etag: string;
    deduplicated: boolean;
  }> {
    if (!isEditSummaryValid(params.summary)) {
      throw new KinloomHttpError(400, 'VALIDATION_ERROR', 'Edit summary must be at least 3 characters.');
    }

    const normalizedMime = params.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
    const isAudioVideoKind =
      params.metadata['kind'] === 'video_story' || params.metadata['kind'] === 'audio_oral_history';

    const maxUploadOverride =
      normalizedMime === 'application/pdf' || isAudioVideoKind
        ? undefined
        : this.siteConfig.wiki?.maxUploadBytes;

    const selectionCheck = validateMediaSelection({
      mimeType: normalizedMime,
      sizeBytes: params.bytes.byteLength,
      targetHasLiving: false,
      ...(maxUploadOverride !== undefined ? { maxUploadBytes: maxUploadOverride } : {}),
      allowAudioVideo: isAudioVideoKind,
    });

    if (!selectionCheck.ok) {
      if (selectionCheck.reason === 'unsupported_mime') {
        params.onUploadRejected?.({
          reason: 'unsupported_media_type',
          status: 415,
          contentType: normalizedMime,
          sizeBytes: params.bytes.byteLength,
        });
        throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', selectionCheck.message);
      }
      if (selectionCheck.reason === 'file_too_large') {
        params.onUploadRejected?.({
          reason: 'file_too_large',
          status: 413,
          contentType: normalizedMime,
          sizeBytes: params.bytes.byteLength,
          maxBytes: maxBytesForMediaMime(normalizedMime, maxUploadOverride),
        });
        throw new KinloomHttpError(413, 'PAYLOAD_TOO_LARGE', selectionCheck.message);
      }
      if (selectionCheck.reason === 'empty_file') {
        params.onUploadRejected?.({
          reason: 'empty_file',
          status: 400,
          contentType: normalizedMime,
          sizeBytes: params.bytes.byteLength,
        });
      }
      throw new KinloomHttpError(400, 'VALIDATION_ERROR', selectionCheck.message);
    }

    const ext = EXTENSION_BY_MIME[normalizedMime];
    if (!ext) {
      params.onUploadRejected?.({
        reason: 'unsupported_media_type',
        status: 415,
        contentType: normalizedMime,
        sizeBytes: params.bytes.byteLength,
      });
      throw new KinloomHttpError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        `Unsupported media MIME type '${normalizedMime}'.`
      );
    }

    if (!matchesMagicBytesForMime(normalizedMime, params.bytes)) {
      params.onUploadRejected?.({
        reason: 'magic_bytes_mismatch',
        status: 415,
        contentType: normalizedMime,
        sizeBytes: params.bytes.byteLength,
      });
      throw new KinloomHttpError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        `Uploaded file contents do not match declared media type '${normalizedMime}'.`
      );
    }

    let bytesToStore = params.bytes;
    if (isStrippableImageMime(normalizedMime)) {
      try {
        bytesToStore = stripImageMetadata(params.bytes, normalizedMime, { preserveOrientation: true }).bytes;
      } catch (err) {
        params.onUploadRejected?.({
          reason: 'magic_bytes_mismatch',
          status: 415,
          contentType: normalizedMime,
          sizeBytes: params.bytes.byteLength,
        });
        if (err instanceof KinloomHttpError) {
          throw err;
        }
        throw new KinloomHttpError(
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          `Uploaded image container failed structural verification for '${normalizedMime}'.`
        );
      }
    }

    const sha256 = await sha256Hex(bytesToStore);
    const filename = `${sha256}.${ext}`;
    const storeKey = `media/${filename}`;
    const publicUrl = `/media/${filename}`;

    const mediaId =
      typeof params.metadata['id'] === 'string' && params.metadata['id'].trim().length > 0
        ? params.metadata['id'].trim()
        : buildEntityId('media', toHex(randomBytes(8)));

    const parsedMedia = MediaItemSchema.parse({
      ...params.metadata,
      id: mediaId,
      file: publicUrl,
      mime_type: normalizedMime,
    });

    // Pre-upload privacy check before touching blob storage
    await this.checkLivingPrivacy(parsedMedia);

    // Content-addressed deduplication
    const existingBlob = await this.mediaStore.head(storeKey);
    const deduplicated = existingBlob.exists;
    if (!deduplicated) {
      const arrayBuffer = new Uint8Array(bytesToStore).buffer;
      await this.mediaStore.put({
        key: storeKey,
        body: arrayBuffer,
        contentType: normalizedMime,
        sha256,
      });
    }

    try {
      // Machine 3 attach-time re-check: verify no target person became living while blob upload was in flight.
      await this.checkLivingPrivacy(parsedMedia);

      const created = await this.wikiWriteService.createEntity({
        entityType: 'media',
        entityId: parsedMedia.id,
        data: toEntityPayload(parsedMedia),
        summary: params.summary.trim(),
        hasPrimarySource: params.hasPrimarySource ?? true,
        changeKind: params.changeKind,
        includeInDigest: params.includeInDigest,
        author: params.author,
      });

      return {
        media: parseEntityPayload('media', created.entity),
        url: publicUrl,
        revision: created.revision,
        etag: created.etag,
        deduplicated,
      };
    } catch (error) {
      if (!deduplicated && this.mediaStore.delete) {
        try {
          await this.mediaStore.delete(storeKey);
        } catch {
          // Best-effort cleanup so a storage delete error never masks the original privacy or commit failure.
        }
      }
      throw error;
    }
  }

  private async assertMediaReadable(params: {
    readonly key: string;
    readonly prefix: 'media' | 'sources';
    readonly spanRecorder?: MediaSpanRecorder | undefined;
    readonly skipLivingPrivacyCheck?: boolean | undefined;
  }): Promise<string> {
    const trimmedKey = params.key.trim();
    if (!isSafeRelativeMediaKey(trimmedKey)) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
    }

    const storeKey = `${params.prefix}/${trimmedKey}`;
    if (
      !params.skipLivingPrivacyCheck &&
      (this.mode === 'public' || this.siteConfig.privacy.stripLivingPortraits)
    ) {
      const isLivingLinked = await recordMediaSpan(params.spanRecorder, 'd1', () =>
        isMediaBlobLinkedToLiving(this.repository, `/${params.prefix}/${trimmedKey}`)
      );
      if (isLivingLinked) {
        throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
      }
    }
    return storeKey;
  }

  private async fetchMediaObject(params: {
    readonly storeKey: string;
    readonly rangeHeader: string | null;
    readonly spanRecorder?: MediaSpanRecorder | undefined;
  }): Promise<{ status: 200 | 206; object: StoredMediaObject }> {
    if (params.rangeHeader) {
      const parsedSpec = parseHttpByteRangeSpec(params.rangeHeader);
      if (!parsedSpec) {
        const head = await recordMediaSpan(params.spanRecorder, 'r2', () =>
          this.mediaStore.head(params.storeKey)
        );
        if (!head.exists || head.sizeBytes === undefined) {
          throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
        }
        throw new KinloomHttpError(416, 'RANGE_NOT_SATISFIABLE', 'Requested byte range is not satisfiable.', {
          total: head.sizeBytes,
        });
      }

      let object: StoredMediaObject | null;
      try {
        object = await recordMediaSpan(params.spanRecorder, 'r2', () =>
          this.mediaStore.get(params.storeKey, { range: parsedSpec })
        );
      } catch (error) {
        if (error instanceof MediaRangeNotSatisfiableError) {
          throw new KinloomHttpError(
            416,
            'RANGE_NOT_SATISFIABLE',
            'Requested byte range is not satisfiable.',
            { total: error.totalBytes }
          );
        }
        throw error;
      }

      if (!object) {
        throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
      }

      if (object.range) {
        return { status: 206, object };
      }

      // Compatibility fallback for minimal custom MediaStore stubs that omit `object.range`.
      const head = await recordMediaSpan(params.spanRecorder, 'r2', () =>
        this.mediaStore.head(params.storeKey)
      );
      if (!head.exists || head.sizeBytes === undefined) {
        if (typeof object.body?.cancel === 'function') {
          void object.body.cancel().catch(() => {});
        }
        throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
      }
      const resolved = resolveMediaByteRange(parsedSpec, head.sizeBytes);
      if (!resolved) {
        if (typeof object.body?.cancel === 'function') {
          void object.body.cancel().catch(() => {});
        }
        throw new KinloomHttpError(416, 'RANGE_NOT_SATISFIABLE', 'Requested byte range is not satisfiable.', {
          total: head.sizeBytes,
        });
      }
      return {
        status: 206,
        object: {
          ...object,
          range: {
            start: resolved.start,
            end: resolved.end,
            total: head.sizeBytes,
          },
        },
      };
    }

    const object = await recordMediaSpan(params.spanRecorder, 'r2', () =>
      this.mediaStore.get(params.storeKey)
    );
    if (!object) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
    }
    return { status: 200, object };
  }

  /**
   * Serves media metadata for `HEAD /media/*` and `HEAD /sources/*` after enforcing the
   * living-person privacy fence (timed under `d1`) and optional `If-None-Match` (`304`)
   * comparison against Kinloom's canonical SHA-256 ETag.
   */
  async headMedia(params: {
    key: string;
    prefix?: 'media' | 'sources';
    rangeHeader?: string | null;
    ifNoneMatch?: string | null;
    spanRecorder?: MediaSpanRecorder | undefined;
    /**
     * Skips the per-key D1 living-person check when the caller has already verified the key via
     * a batched `findMediaBlobsLinkedToLiving` lookup for the current request/revision. Still
     * validates `isSafeRelativeMediaKey` before probing object storage.
     */
    skipLivingPrivacyCheck?: boolean | undefined;
  }): Promise<MediaHeadResult> {
    const storeKey = await this.assertMediaReadable({
      key: params.key,
      prefix: params.prefix ?? 'media',
      spanRecorder: params.spanRecorder,
      skipLivingPrivacyCheck: params.skipLivingPrivacyCheck,
    });

    const head = await recordMediaSpan(params.spanRecorder, 'r2', () => this.mediaStore.head(storeKey));
    if (!head.exists) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
    }

    const etag = formatCanonicalMediaEtag(head.sha256 ?? head.etag);
    if (etag && params.ifNoneMatch && matchesIfNoneMatch(params.ifNoneMatch, etag)) {
      return { status: 304, etag };
    }

    const contentType = head.contentType ?? 'application/octet-stream';
    if (params.rangeHeader) {
      if (head.sizeBytes === undefined) {
        throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
      }
      const parsedRange = parseHttpByteRange(params.rangeHeader, head.sizeBytes);
      if (!parsedRange) {
        throw new KinloomHttpError(416, 'RANGE_NOT_SATISFIABLE', 'Requested byte range is not satisfiable.', {
          total: head.sizeBytes,
        });
      }
      return {
        status: 206,
        contentType,
        sizeBytes: parsedRange.end - parsedRange.start + 1,
        etag,
        range: {
          start: parsedRange.start,
          end: parsedRange.end,
          total: head.sizeBytes,
        },
      };
    }

    return {
      status: 200,
      contentType,
      sizeBytes: head.sizeBytes ?? 0,
      etag,
    };
  }

  /**
   * Serves a media or source blob for HTTP `GET` with living-person privacy pre-filtering (`d1`),
   * optional `If-None-Match` (`304`) against Kinloom's canonical SHA-256 ETag, and single-RPC
   * ranged object reads (`r2`).
   */
  async getMediaForHttp(params: {
    key: string;
    rangeHeader: string | null;
    ifNoneMatch?: string | null;
    prefix?: 'media' | 'sources';
    spanRecorder?: MediaSpanRecorder | undefined;
  }): Promise<MediaHttpGetResult> {
    const storeKey = await this.assertMediaReadable({
      key: params.key,
      prefix: params.prefix ?? 'media',
      spanRecorder: params.spanRecorder,
    });

    let checkedHeadEtag = false;
    if (params.ifNoneMatch) {
      const head = await recordMediaSpan(params.spanRecorder, 'r2', () => this.mediaStore.head(storeKey));
      if (!head.exists) {
        throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
      }
      const headEtag = formatCanonicalMediaEtag(head.sha256 ?? head.etag);
      if (headEtag) {
        checkedHeadEtag = true;
        if (matchesIfNoneMatch(params.ifNoneMatch, headEtag)) {
          return { status: 304, etag: headEtag };
        }
      }
    }

    const fetched = await this.fetchMediaObject({
      storeKey,
      rangeHeader: params.rangeHeader,
      spanRecorder: params.spanRecorder,
    });

    if (params.ifNoneMatch && !checkedHeadEtag) {
      const objectEtag = formatCanonicalMediaEtag(fetched.object.sha256 ?? fetched.object.etag);
      if (objectEtag && matchesIfNoneMatch(params.ifNoneMatch, objectEtag)) {
        if (typeof fetched.object.body?.cancel === 'function') {
          void fetched.object.body.cancel().catch(() => {});
        }
        return { status: 304, etag: objectEtag };
      }
    }

    return fetched;
  }

  /**
   * Serves a media or source blob with living-person privacy pre-filtering. When `this.mode === 'public'`
   * or `siteConfig.privacy.stripLivingPortraits` is enabled, both `media` and `sources` prefixes are
   * checked against current effective living people before reading from object storage, failing closed
   * with `404 NOT_FOUND` for any living-linked blob.
   */
  async getMedia(params: {
    key: string;
    rangeHeader: string | null;
    prefix?: 'media' | 'sources';
    spanRecorder?: MediaSpanRecorder | undefined;
  }): Promise<{ status: 200 | 206; object: StoredMediaObject }> {
    const storeKey = await this.assertMediaReadable({
      key: params.key,
      prefix: params.prefix ?? 'media',
      spanRecorder: params.spanRecorder,
    });

    return this.fetchMediaObject({
      storeKey,
      rangeHeader: params.rangeHeader,
      spanRecorder: params.spanRecorder,
    });
  }

  private async checkLivingPrivacy(media: MediaItem): Promise<void> {
    if (this.mode === 'private' && this.siteConfig.privacy.stripLivingPortraits === false) {
      return;
    }
    const livingPersonIds = await this.repository.getLivingPersonIds();
    const eventsById = new Map<string, Pick<RawEvent, 'id' | 'participants'>>();
    if (media.event_id) {
      const evRow = await this.repository.getEntity('event', media.event_id);
      if (evRow && !('edge' in evRow) && evRow.deleted_at === null) {
        const parsedEv = parseEntityPayload('event', evRow.data);
        eventsById.set(parsedEv.id, parsedEv);
      }
    }
    assertMediaAllowedForPrivacy(media, livingPersonIds, eventsById);
  }
}
