import {
  asSha256Hex,
  type MediaByteRange,
  type MediaMultipartUploadedPart,
  type MediaMultipartUploadHandle,
  MediaRangeNotSatisfiableError,
  type MediaStore,
  resolveMediaByteRange,
  type Sha256Hex,
  type StoredMediaObject,
} from '@kinloom/core';
import type { R2Bucket, R2MultipartOptions, R2Object, R2ObjectBody, R2Range } from '../types.js';

const KEY_SHA256_PATTERN = /(?:^|\/)([0-9a-f]{64})\.[a-z0-9]+$/i;

function resolveSha256(key: string, obj: Pick<R2Object, 'customMetadata'>): Sha256Hex | undefined {
  const metaSha = obj.customMetadata?.['sha256'];
  if (metaSha && /^[0-9a-f]{64}$/i.test(metaSha)) {
    return asSha256Hex(metaSha);
  }
  const match = KEY_SHA256_PATTERN.exec(key);
  if (match?.[1]) {
    return asSha256Hex(match[1]);
  }
  return undefined;
}

function toR2Range(range: MediaByteRange): R2Range {
  if ('suffix' in range) {
    return { suffix: range.suffix };
  }
  return range.length !== undefined
    ? { offset: range.offset, length: range.length }
    : { offset: range.offset };
}

/**
 * Cloudflare R2 implementation of content-addressed MediaStore with single-RPC HTTP 206 byte ranges
 * and streaming multipart uploads.
 */
export class R2MediaStore implements MediaStore {
  readonly adapterKind = 'r2';
  private readonly bucket: R2Bucket;

  constructor(bucket: R2Bucket) {
    this.bucket = bucket;
  }

  async head(key: string): Promise<{
    exists: boolean;
    sizeBytes?: number;
    contentType?: string;
    sha256?: Sha256Hex;
    etag?: string;
  }> {
    const obj = await this.bucket.head(key);
    if (!obj) {
      return { exists: false };
    }
    const sha256 = resolveSha256(key, obj);
    return {
      exists: true,
      sizeBytes: obj.size,
      ...(obj.httpMetadata?.contentType !== undefined ? { contentType: obj.httpMetadata.contentType } : {}),
      ...(sha256 !== undefined ? { sha256 } : {}),
      ...(obj.etag ? { etag: obj.etag } : {}),
    };
  }

  async put(params: {
    key: string;
    body: ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>;
    contentType: string;
    sha256?: Sha256Hex | undefined;
  }): Promise<void> {
    await this.bucket.put(params.key, params.body, {
      httpMetadata: {
        contentType: params.contentType,
      },
      ...(params.sha256 !== undefined ? { customMetadata: { sha256: params.sha256 } } : {}),
    });
  }

  async get(key: string, options?: { range?: MediaByteRange }): Promise<StoredMediaObject | null> {
    if (options?.range) {
      const requestedRange = options.range;
      const r2Range = toR2Range(requestedRange);

      let obj: R2ObjectBody | null;
      try {
        obj = await this.bucket.get(key, { range: r2Range });
      } catch (error) {
        // R2/Miniflare throws (10039) or Unspecified error (0) on unsatisfiable/0-byte ranges;
        // disambiguate via head() only on failure so genuine R2 5xx outages are never masked as 416.
        let headObj: R2Object | null;
        try {
          headObj = await this.bucket.head(key);
        } catch {
          throw error;
        }
        if (!headObj) {
          return null;
        }
        if (resolveMediaByteRange(requestedRange, headObj.size) === null) {
          throw new MediaRangeNotSatisfiableError(headObj.size);
        }
        throw error;
      }

      if (!obj) {
        return null;
      }

      const total = obj.size;
      const resolved = resolveMediaByteRange(requestedRange, total);
      if (!resolved) {
        if (typeof obj.body?.cancel === 'function') {
          void obj.body.cancel().catch(() => {});
        }
        throw new MediaRangeNotSatisfiableError(total);
      }

      const sha256 = resolveSha256(key, obj);
      return {
        key,
        contentType: obj.httpMetadata?.contentType ?? 'application/octet-stream',
        sizeBytes: resolved.length,
        ...(sha256 ? { sha256 } : {}),
        etag: obj.etag,
        body: obj.body,
        range: {
          start: resolved.start,
          end: resolved.end,
          total,
        },
      };
    }

    const obj = await this.bucket.get(key);
    if (!obj) {
      return null;
    }

    const sha256 = resolveSha256(key, obj);
    return {
      key,
      contentType: obj.httpMetadata?.contentType ?? 'application/octet-stream',
      sizeBytes: obj.size,
      ...(sha256 ? { sha256 } : {}),
      etag: obj.etag,
      body: obj.body,
    };
  }

  async delete(key: string): Promise<void> {
    await this.bucket.delete(key);
  }

  async createMultipartUpload(
    key: string,
    options?: {
      readonly contentType?: string | undefined;
      readonly sha256?: Sha256Hex | undefined;
    }
  ): Promise<MediaMultipartUploadHandle> {
    if (typeof this.bucket.createMultipartUpload !== 'function') {
      throw new Error('R2 bucket binding does not support multipart uploads.');
    }
    const r2Opts: R2MultipartOptions = {};
    if (options?.contentType !== undefined) {
      r2Opts.httpMetadata = { contentType: options.contentType };
    }
    if (options?.sha256 !== undefined) {
      r2Opts.customMetadata = { sha256: options.sha256 };
    }
    const upload = await this.bucket.createMultipartUpload(key, r2Opts);
    return { uploadId: upload.uploadId, key: upload.key };
  }

  async uploadMultipartPart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: Uint8Array | ReadableStream<Uint8Array>
  ): Promise<MediaMultipartUploadedPart> {
    if (typeof this.bucket.resumeMultipartUpload !== 'function') {
      throw new Error('R2 bucket binding does not support multipart uploads.');
    }
    const upload = this.bucket.resumeMultipartUpload(key, uploadId);
    const uploaded = await upload.uploadPart(partNumber, body);
    return { partNumber: uploaded.partNumber, etag: uploaded.etag };
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: readonly MediaMultipartUploadedPart[]
  ): Promise<void> {
    if (typeof this.bucket.resumeMultipartUpload !== 'function') {
      throw new Error('R2 bucket binding does not support multipart uploads.');
    }
    const upload = this.bucket.resumeMultipartUpload(key, uploadId);
    await upload.complete(parts.map((part) => ({ partNumber: part.partNumber, etag: part.etag })));
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    if (typeof this.bucket.resumeMultipartUpload !== 'function') {
      throw new Error('R2 bucket binding does not support multipart uploads.');
    }
    const upload = this.bucket.resumeMultipartUpload(key, uploadId);
    await upload.abort();
  }
}
