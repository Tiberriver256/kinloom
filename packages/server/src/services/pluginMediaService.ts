import type { MediaStore, Sha256Hex } from '@kinloom/core';
import { matchesIfNoneMatch, sha256Hex } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import { MEDIA_CONTENT_SECURITY_POLICY } from '../http/securityHeaders.js';
import type { StrippableImageMime } from './imageMetadataStripper.js';
import {
  type MediaUploadRejectionInfo,
  toOwnedArrayBuffer,
  validateAndSanitizeImageUpload,
} from './mediaUploadValidation.js';

export const DEFAULT_PLUGIN_MEDIA_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_PLUGIN_IMAGE_MIMES: readonly StrippableImageMime[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
];

const EXTENSION_BY_IMAGE_MIME: Readonly<Record<StrippableImageMime, 'jpg' | 'png' | 'webp'>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const SAFE_KEY_SEGMENT_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]{1,120}$/;

function assertValidSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!SAFE_KEY_SEGMENT_RE.test(trimmed)) {
    throw new KinloomHttpError(
      400,
      'VALIDATION_ERROR',
      `Invalid ${label} '${value}'. Must contain only letters, digits, hyphens, or underscores.`
    );
  }
  return trimmed;
}

export interface PluginMediaServiceOptions {
  readonly mediaStore: MediaStore;
  readonly namespace: string;
  readonly allowedMimes?: readonly StrippableImageMime[] | undefined;
  readonly maxBytes?: number | undefined;
  readonly onUploadRejected?: ((info: MediaUploadRejectionInfo) => void) | undefined;
}

export interface StorePluginImageParams {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly resourceId: string;
  readonly assetId: string;
  readonly maxBytesOverride?: number | undefined;
  readonly onUploadRejected?: ((info: MediaUploadRejectionInfo) => void) | undefined;
}

export interface StoredPluginImageResult {
  readonly key: string;
  readonly assetId: string;
  readonly mimeType: StrippableImageMime;
  readonly ext: 'jpg' | 'png' | 'webp';
  readonly sizeBytes: number;
  readonly sha256: Sha256Hex;
  readonly width: number | null;
  readonly height: number | null;
  readonly orientation: number;
  readonly strippedMetadataBytes: number;
}

export interface ServePluginImageParams {
  readonly key: string;
  readonly expectedMimeType: StrippableImageMime;
  readonly sha256: string;
  readonly downloadFilename: string;
  readonly ifNoneMatch?: string | null;
}

/**
 * Reusable domain-agnostic media upload, pure-TS EXIF stripping, safe serving, and cleanup
 * service for Kinloom server plugins.
 */
export class PluginMediaService {
  private readonly mediaStore: MediaStore;
  private readonly namespace: string;
  private readonly allowedMimes: ReadonlySet<StrippableImageMime>;
  private readonly defaultMaxBytes: number;
  private readonly defaultOnUploadRejected?: ((info: MediaUploadRejectionInfo) => void) | undefined;

  constructor(options: PluginMediaServiceOptions) {
    this.mediaStore = options.mediaStore;
    this.namespace = assertValidSegment(options.namespace, 'media namespace');
    this.allowedMimes = new Set(options.allowedMimes ?? DEFAULT_PLUGIN_IMAGE_MIMES);
    this.defaultMaxBytes = options.maxBytes ?? DEFAULT_PLUGIN_MEDIA_MAX_BYTES;
    this.defaultOnUploadRejected = options.onUploadRejected;
  }

  buildObjectKey(resourceId: string, assetId: string, ext: 'jpg' | 'png' | 'webp'): string {
    const safeResource = assertValidSegment(resourceId, 'resource ID');
    const safeAsset = assertValidSegment(assetId, 'asset ID');
    return `plugins/${this.namespace}/${safeResource}/${safeAsset}.${ext}`;
  }

  isScopedKey(key: string): boolean {
    const prefix = `plugins/${this.namespace}/`;
    if (!key.startsWith(prefix) || key.includes('..') || key.includes('\\') || key.includes('\0')) {
      return false;
    }
    const rest = key.slice(prefix.length);
    const parts = rest.split('/');
    const [resourceSeg, fileSeg] = parts;
    if (parts.length !== 2 || resourceSeg === undefined || fileSeg === undefined) {
      return false;
    }
    if (!SAFE_KEY_SEGMENT_RE.test(resourceSeg)) {
      return false;
    }
    return /^[a-zA-Z0-9_-]{1,64}\.(?:jpg|png|webp)$/.test(fileSeg);
  }

  async storeImage(params: StorePluginImageParams): Promise<StoredPluginImageResult> {
    const notifyRejected = params.onUploadRejected ?? this.defaultOnUploadRejected;
    const maxBytes = params.maxBytesOverride ?? this.defaultMaxBytes;

    const { normalizedMime, stripped } = validateAndSanitizeImageUpload({
      bytes: params.bytes,
      contentType: params.contentType,
      maxBytes,
      allowedMimes: this.allowedMimes,
      preserveOrientation: false,
      onUploadRejected: notifyRejected,
    });

    // Hash stripped bytes so stored bytes and digest match
    const sha256 = await sha256Hex(stripped.bytes);
    const ext = EXTENSION_BY_IMAGE_MIME[normalizedMime];
    const key = this.buildObjectKey(params.resourceId, params.assetId, ext);
    const bufferCopy = toOwnedArrayBuffer(stripped.bytes, params.bytes);

    await this.mediaStore.put({
      key,
      body: bufferCopy,
      contentType: normalizedMime,
      sha256,
    });

    return {
      key,
      assetId: params.assetId,
      mimeType: normalizedMime,
      ext,
      sizeBytes: stripped.bytes.byteLength,
      sha256,
      width: stripped.width,
      height: stripped.height,
      orientation: stripped.orientation,
      strippedMetadataBytes: stripped.strippedMetadataBytes,
    };
  }

  async serveImageResponse(params: ServePluginImageParams): Promise<Response> {
    if (!this.isScopedKey(params.key)) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Image object was not found.');
    }

    const safeFilename = SAFE_FILENAME_RE.test(params.downloadFilename)
      ? params.downloadFilename
      : `image.${EXTENSION_BY_IMAGE_MIME[params.expectedMimeType]}`;
    const etag = `"${params.sha256}"`;

    const baseHeaders = new Headers({
      'content-security-policy': MEDIA_CONTENT_SECURITY_POLICY,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=31536000, immutable',
      etag,
    });

    if (matchesIfNoneMatch(params.ifNoneMatch ?? null, etag)) {
      return new Response(null, { status: 304, headers: baseHeaders });
    }

    const stored = await this.mediaStore.get(params.key);
    if (!stored) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Image object was not found.');
    }

    baseHeaders.set('content-type', params.expectedMimeType);
    baseHeaders.set('content-length', String(stored.sizeBytes));
    baseHeaders.set('content-disposition', `inline; filename="${safeFilename}"`);

    return new Response(stored.body, {
      status: 200,
      headers: baseHeaders,
    });
  }

  async deleteObject(key: string): Promise<void> {
    if (!this.isScopedKey(key) || typeof this.mediaStore.delete !== 'function') {
      return;
    }
    try {
      await this.mediaStore.delete(key);
    } catch {
      // Best-effort storage cleanup so soft-delete succeeds even if blob was already removed.
    }
  }
}

export function extensionForImageMime(mime: StrippableImageMime): 'jpg' | 'png' | 'webp' {
  return EXTENSION_BY_IMAGE_MIME[mime];
}
