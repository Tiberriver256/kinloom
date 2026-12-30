import { KinloomHttpError } from '../errors.js';
import {
  isStrippableImageMime,
  type StrippableImageMime,
  type StrippedImageResult,
  stripImageMetadata,
} from './imageMetadataStripper.js';

export interface MediaUploadRejectionInfo {
  readonly reason: 'magic_bytes_mismatch' | 'unsupported_media_type' | 'file_too_large' | 'empty_file';
  readonly status: number;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly maxBytes?: number;
}

export type MediaUploadRejectionCallback = (info: MediaUploadRejectionInfo) => void;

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
 * Normalizes a Content-Type header value by stripping parameters, trimming whitespace,
 * and lowercasing the media type.
 */
export function normalizeUploadMimeType(contentType: string): string {
  return contentType.split(';')[0]?.trim().toLowerCase() ?? '';
}

/**
 * Verifies actual file magic bytes for allowed image and PDF MIME types
 * (JPEG, PNG, WebP, GIF, PDF) to prevent Content-Type spoofing.
 */
export function matchesMagicBytesForMime(mimeType: string, bytes: Uint8Array): boolean {
  const normalized = normalizeUploadMimeType(mimeType);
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

const REJECTION_HTTP_SPEC: Readonly<
  Record<
    MediaUploadRejectionInfo['reason'],
    {
      readonly status: 400 | 413 | 415;
      readonly code: 'VALIDATION_ERROR' | 'PAYLOAD_TOO_LARGE' | 'UNSUPPORTED_MEDIA_TYPE';
    }
  >
> = {
  empty_file: { status: 400, code: 'VALIDATION_ERROR' },
  file_too_large: { status: 413, code: 'PAYLOAD_TOO_LARGE' },
  unsupported_media_type: { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' },
  magic_bytes_mismatch: { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' },
};

export interface RejectMediaUploadParams {
  readonly reason: MediaUploadRejectionInfo['reason'];
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly message: string;
  readonly maxBytes?: number;
  readonly onUploadRejected?: MediaUploadRejectionCallback | undefined;
}

/**
 * Emits upload rejection telemetry and throws the matching KinloomHttpError
 * (400, 413, or 415).
 */
export function rejectMediaUpload(params: RejectMediaUploadParams): never {
  const spec = REJECTION_HTTP_SPEC[params.reason];
  params.onUploadRejected?.({
    reason: params.reason,
    status: spec.status,
    contentType: params.contentType,
    sizeBytes: params.sizeBytes,
    ...(params.maxBytes !== undefined ? { maxBytes: params.maxBytes } : {}),
  });
  throw new KinloomHttpError(spec.status, spec.code, params.message);
}

export type MediaUploadEarlyRejectFn = (params: {
  readonly reason: MediaUploadRejectionInfo['reason'];
  readonly message: string;
  readonly maxBytes?: number;
}) => never;

export interface MediaUploadEarlyCheckContext {
  readonly normalizedMime: string;
  readonly sizeBytes: number;
  readonly reject: MediaUploadEarlyRejectFn;
}

function assertMagicBytesMatch(params: {
  readonly normalizedMime: string;
  readonly bytes: Uint8Array;
  readonly reject: MediaUploadEarlyRejectFn;
  readonly message: string;
}): void {
  if (!matchesMagicBytesForMime(params.normalizedMime, params.bytes)) {
    params.reject({
      reason: 'magic_bytes_mismatch',
      message: params.message,
    });
  }
}

function stripValidatedImageOrReject(params: {
  readonly bytes: Uint8Array;
  readonly mimeType: StrippableImageMime;
  readonly preserveOrientation: boolean;
  readonly onUploadRejected?: MediaUploadRejectionCallback | undefined;
}): StrippedImageResult {
  try {
    return stripImageMetadata(params.bytes, params.mimeType, {
      preserveOrientation: params.preserveOrientation,
    });
  } catch (err) {
    params.onUploadRejected?.({
      reason: 'magic_bytes_mismatch',
      status: 415,
      contentType: params.mimeType,
      sizeBytes: params.bytes.byteLength,
    });
    if (err instanceof KinloomHttpError) {
      throw err;
    }
    throw new KinloomHttpError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      `Uploaded image container failed structural verification for '${params.mimeType}'.`
    );
  }
}

export interface ValidateAndSanitizeMediaUploadParams<TEarly = void> {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly preserveOrientation: boolean;
  readonly onUploadRejected?: MediaUploadRejectionCallback | undefined;
  readonly magicBytesMismatchMessage?: ((normalizedMime: string) => string) | undefined;
  readonly validateEarly: (ctx: MediaUploadEarlyCheckContext) => TEarly;
}

export interface ValidatedMediaUploadResult<TEarly = void> {
  readonly normalizedMime: string;
  readonly bytes: Uint8Array;
  readonly stripped: StrippedImageResult | null;
  readonly early: TEarly;
}

/**
 * Shared binary upload validation, magic-byte verification, and metadata-stripping
 * pipeline. Callers supply `validateEarly` to preserve their exact early check order
 * (e.g., MIME-before-empty in MediaService vs. empty-and-size-before-MIME in PluginMediaService).
 */
export function validateAndSanitizeMediaUpload<TEarly = void>(
  params: ValidateAndSanitizeMediaUploadParams<TEarly>
): ValidatedMediaUploadResult<TEarly> {
  const normalizedMime = normalizeUploadMimeType(params.contentType);
  const sizeBytes = params.bytes.byteLength;
  const reject: MediaUploadEarlyRejectFn = (rejection) =>
    rejectMediaUpload({
      reason: rejection.reason,
      contentType: normalizedMime,
      sizeBytes,
      message: rejection.message,
      ...(rejection.maxBytes !== undefined ? { maxBytes: rejection.maxBytes } : {}),
      onUploadRejected: params.onUploadRejected,
    });

  const early = params.validateEarly({ normalizedMime, sizeBytes, reject });

  assertMagicBytesMatch({
    normalizedMime,
    bytes: params.bytes,
    reject,
    message:
      params.magicBytesMismatchMessage?.(normalizedMime) ??
      `Uploaded file contents do not match declared media type '${normalizedMime}'.`,
  });

  let stripped: StrippedImageResult | null = null;
  let bytesToStore = params.bytes;
  if (isStrippableImageMime(normalizedMime)) {
    stripped = stripValidatedImageOrReject({
      bytes: params.bytes,
      mimeType: normalizedMime,
      preserveOrientation: params.preserveOrientation,
      onUploadRejected: params.onUploadRejected,
    });
    bytesToStore = stripped.bytes;
  }

  return {
    normalizedMime,
    bytes: bytesToStore,
    stripped,
    early,
  };
}

export interface ValidateAndSanitizeImageUploadParams {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly maxBytes: number;
  readonly allowedMimes: ReadonlySet<StrippableImageMime>;
  readonly preserveOrientation: boolean;
  readonly onUploadRejected?: MediaUploadRejectionCallback | undefined;
}

export interface ValidatedImageUploadResult {
  readonly normalizedMime: StrippableImageMime;
  readonly stripped: StrippedImageResult;
}

/**
 * Strict image-only upload pipeline (empty -> size -> image MIME allowlist ->
 * magic bytes -> metadata stripping) used by PluginMediaService.
 */
export function validateAndSanitizeImageUpload(
  params: ValidateAndSanitizeImageUploadParams
): ValidatedImageUploadResult {
  const normalizedMime = normalizeUploadMimeType(params.contentType);
  const sizeBytes = params.bytes.byteLength;
  const reject: MediaUploadEarlyRejectFn = (rejection) =>
    rejectMediaUpload({
      reason: rejection.reason,
      contentType: normalizedMime,
      sizeBytes,
      message: rejection.message,
      ...(rejection.maxBytes !== undefined ? { maxBytes: rejection.maxBytes } : {}),
      onUploadRejected: params.onUploadRejected,
    });

  if (sizeBytes === 0) {
    reject({
      reason: 'empty_file',
      message: 'Uploaded image file is empty.',
    });
  }

  if (sizeBytes > params.maxBytes) {
    reject({
      reason: 'file_too_large',
      message: `Uploaded image exceeds maximum allowed size of ${Math.round(params.maxBytes / (1024 * 1024))} MB.`,
      maxBytes: params.maxBytes,
    });
  }

  if (!isStrippableImageMime(normalizedMime) || !params.allowedMimes.has(normalizedMime)) {
    reject({
      reason: 'unsupported_media_type',
      message: `Unsupported image media type '${normalizedMime || 'unknown'}'. Allowed types: JPEG, PNG, WebP.`,
    });
  }

  assertMagicBytesMatch({
    normalizedMime,
    bytes: params.bytes,
    reject,
    message: `Uploaded file bytes do not match declared image type '${normalizedMime}'.`,
  });

  const stripped = stripValidatedImageOrReject({
    bytes: params.bytes,
    mimeType: normalizedMime,
    preserveOrientation: params.preserveOrientation,
    onUploadRejected: params.onUploadRejected,
  });

  return {
    normalizedMime,
    stripped,
  };
}

/**
 * Returns an owned ArrayBuffer suitable for MediaStore.put without an extra copy
 * when metadata stripping already allocated a tight fresh Uint8Array.
 */
export function toOwnedArrayBuffer(bytesToStore: Uint8Array, originalBytes: Uint8Array): ArrayBuffer {
  return bytesToStore !== originalBytes &&
    bytesToStore.byteOffset === 0 &&
    bytesToStore.byteLength === bytesToStore.buffer.byteLength &&
    bytesToStore.buffer instanceof ArrayBuffer
    ? bytesToStore.buffer
    : new Uint8Array(bytesToStore).buffer;
}
