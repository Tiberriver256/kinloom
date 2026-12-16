import {
  asSha256Hex,
  type MediaByteRange,
  type MediaMultipartUploadedPart,
  type MediaMultipartUploadHandle,
  type MediaStore,
  type Sha256Hex,
  type StoredMediaObject,
} from '@kinloom/core';
import type { R2Bucket, R2MultipartOptions, R2ObjectBody } from '../types.js';

const KEY_SHA256_PATTERN = /(?:^|\/)([0-9a-f]{64})\.[a-z0-9]+$/i;

function resolveSha256(key: string, obj: R2ObjectBody): Sha256Hex | undefined {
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

/**
 * Cloudflare R2 implementation of content-addressed MediaStore with native HTTP 206 byte ranges
 * and streaming multipart uploads.
 */
export class R2MediaStore implements MediaStore {
  readonly adapterKind = 'r2';
  private readonly bucket: R2Bucket;

  constructor(bucket: R2Bucket) {
    this.bucket = bucket;
  }

  async head(key: string): Promise<{ exists: boolean; sizeBytes?: number; contentType?: string }> {
    const obj = await this.bucket.head(key);
    if (!obj) {
      return { exists: false };
    }
    return {
      exists: true,
      sizeBytes: obj.size,
      ...(obj.httpMetadata?.contentType !== undefined ? { contentType: obj.httpMetadata.contentType } : {}),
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
      const r2Range =
        options.range.length !== undefined
          ? { offset: options.range.offset, length: options.range.length }
          : { offset: options.range.offset };

      const obj = await this.bucket.get(key, { range: r2Range });
      if (!obj) {
        return null;
      }

      const total = obj.size;
      const start = Math.max(0, options.range.offset);
      const endExclusive =
        options.range.length !== undefined ? Math.min(total, start + options.range.length) : total;
      const rangeLength = Math.max(0, endExclusive - start);

      const sha256 = resolveSha256(key, obj);
      return {
        key,
        contentType: obj.httpMetadata?.contentType ?? 'application/octet-stream',
        sizeBytes: rangeLength,
        ...(sha256 ? { sha256 } : {}),
        etag: obj.etag,
        body: obj.body,
        range: {
          start,
          end: start + rangeLength - 1,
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
