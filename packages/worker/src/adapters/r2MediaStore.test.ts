import { asSha256Hex } from '@kinloom/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMiniflareWorker } from '../testing/createMiniflareWorker.js';
import type { R2Bucket } from '../types.js';
import { R2MediaStore } from './r2MediaStore.js';

async function streamToBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

describe('R2MediaStore streaming PUT and multipart uploads (Miniflare R2)', () => {
  let mf: ReturnType<typeof createMiniflareWorker>;
  let bucket: R2Bucket;

  beforeAll(async () => {
    mf = createMiniflareWorker({ r2Buckets: ['MEDIA_BUCKET'] });
    bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('completes a real multi-chunk R2 multipart upload and serves byte-identical output', async () => {
    const store = new R2MediaStore(bucket);
    const key = 'books/0123456789abcdef/book-portrait-v1.pdf';
    const sha = asSha256Hex('a'.repeat(64));
    // R2 requires non-final parts to be at least 5 MiB.
    const part1Size = 5 * 1024 * 1024;
    const part1 = new Uint8Array(part1Size);
    part1.fill(0x25, 0, 16);
    part1.fill(0x41, 16);
    const part2 = new TextEncoder().encode('\n%%EOF-part-2-tail\n');

    const handle = await store.createMultipartUpload(key, {
      contentType: 'application/pdf',
      sha256: sha,
    });
    expect(handle.key).toBe(key);
    expect(handle.uploadId.length).toBeGreaterThan(0);

    const uploaded1 = await store.uploadMultipartPart(key, handle.uploadId, 1, part1);
    const uploaded2 = await store.uploadMultipartPart(key, handle.uploadId, 2, part2);
    expect(uploaded1.partNumber).toBe(1);
    expect(uploaded1.etag.length).toBeGreaterThan(0);
    expect(uploaded2.partNumber).toBe(2);

    await store.completeMultipartUpload(key, handle.uploadId, [uploaded1, uploaded2]);

    const head = await store.head(key);
    expect(head).toEqual({
      exists: true,
      sizeBytes: part1.byteLength + part2.byteLength,
      contentType: 'application/pdf',
    });

    const fetched = await store.get(key);
    expect(fetched).not.toBeNull();
    expect(fetched?.sha256).toBe(sha);
    const merged = await streamToBytes(fetched!.body);
    expect(merged.byteLength).toBe(part1.byteLength + part2.byteLength);
    expect(merged.subarray(0, 16)).toEqual(part1.subarray(0, 16));
    expect(merged.subarray(part1.byteLength)).toEqual(part2);
  });

  it('aborts an in-flight R2 multipart upload cleanly without leaving an object', async () => {
    const store = new R2MediaStore(bucket);
    const key = 'books/fedcba9876543210/aborted.epub';
    const handle = await store.createMultipartUpload(key, {
      contentType: 'application/epub+zip',
    });
    await store.uploadMultipartPart(key, handle.uploadId, 1, new Uint8Array([1, 2, 3, 4]));
    await store.abortMultipartUpload(key, handle.uploadId);

    const head = await store.head(key);
    expect(head).toEqual({ exists: false });
  });

  it('supports put with Uint8Array and omitted optional sha256', async () => {
    const store = new R2MediaStore(bucket);
    const key = 'books/1111222233334444/cover.pdf';
    const payload = new TextEncoder().encode('%PDF-1.7\n%%EOF\n');
    await store.put({
      key,
      body: payload,
      contentType: 'application/pdf',
    });

    const fetched = await store.get(key);
    expect(fetched).not.toBeNull();
    expect(fetched?.contentType).toBe('application/pdf');
    expect(fetched?.sha256).toBeUndefined();
    expect(await streamToBytes(fetched!.body)).toEqual(payload);
  });

  it('throws clear errors when an R2Bucket stub lacks multipart upload methods', async () => {
    const minimalBucket: R2Bucket = {
      async head() {
        return null;
      },
      async get() {
        return null;
      },
      async put() {
        return null;
      },
      async delete() {},
    };
    const store = new R2MediaStore(minimalBucket);
    await expect(store.createMultipartUpload('books/a/b.pdf')).rejects.toThrow(
      /does not support multipart uploads/
    );
    await expect(store.uploadMultipartPart('books/a/b.pdf', 'u1', 1, new Uint8Array([1]))).rejects.toThrow(
      /does not support multipart uploads/
    );
    await expect(
      store.completeMultipartUpload('books/a/b.pdf', 'u1', [{ partNumber: 1, etag: 'e1' }])
    ).rejects.toThrow(/does not support multipart uploads/);
    await expect(store.abortMultipartUpload('books/a/b.pdf', 'u1')).rejects.toThrow(
      /does not support multipart uploads/
    );
  });
});
