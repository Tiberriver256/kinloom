import { asSha256Hex, MediaRangeNotSatisfiableError, parseKinloomConfig } from '@kinloom/core';
import { createWorkersObservabilityPlugin, signSessionToken } from '@kinloom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCloudflareWorker, getOrCreateD1PluginSettingsStore } from '../index.js';
import { createMiniflareWorker } from '../testing/createMiniflareWorker.js';
import type { D1Database, R2Bucket } from '../types.js';
import { ensureD1SchemaBootstrapped } from './d1/autoBootstrap.js';
import { D1PluginSettingsStore } from './d1PluginSettingsStore.js';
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
    mf = createMiniflareWorker({
      r2Buckets: ['MEDIA_BUCKET'],
      d1Databases: { MEDIA_RANGE_DB: 'test-media-range-db' },
    });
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
    expect(head).toMatchObject({
      exists: true,
      sizeBytes: part1.byteLength + part2.byteLength,
      contentType: 'application/pdf',
      sha256: sha,
    });
    expect(typeof head.etag).toBe('string');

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

  it('executes single-RPC ranged R2 get() (0 head calls), disambiguates (10039) & boundary Unspecified error (0) to 416, and never masks genuine R2 500s', async () => {
    const key = 'media/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.bin';
    const payload = new Uint8Array(2048);
    for (let i = 0; i < payload.byteLength; i += 1) {
      payload[i] = i % 251;
    }
    const sha = asSha256Hex('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');
    const rawStore = new R2MediaStore(bucket);
    await rawStore.put({
      key,
      body: payload,
      contentType: 'application/octet-stream',
      sha256: sha,
    });
    const emptyKey = 'media/empty-object.bin';
    await rawStore.put({
      key: emptyKey,
      body: new Uint8Array(0),
      contentType: 'application/octet-stream',
    });

    let headCalls = 0;
    let getCalls = 0;
    const countedBucket: R2Bucket = {
      head: (k) => {
        headCalls += 1;
        return bucket.head(k);
      },
      get: (k, opts) => {
        getCalls += 1;
        return bucket.get(k, opts);
      },
      put: (k, v, opts) => bucket.put(k, v, opts),
      delete: (k) => bucket.delete(k),
    };
    const store = new R2MediaStore(countedBucket);

    // 1. Explicit range -> 0 head calls, 1 get call
    const explicit = await store.get(key, { range: { offset: 0, length: 1024 } });
    expect(headCalls).toBe(0);
    expect(getCalls).toBe(1);
    expect(explicit?.range).toEqual({ start: 0, end: 1023, total: 2048 });
    expect(explicit?.sizeBytes).toBe(1024);
    expect(await streamToBytes(explicit!.body)).toEqual(payload.subarray(0, 1024));

    // 2. Suffix range -> still 0 head calls, 1 get call
    const suffix = await store.get(key, { range: { suffix: 16 } });
    expect(headCalls).toBe(0);
    expect(getCalls).toBe(2);
    expect(suffix?.range).toEqual({ start: 2032, end: 2047, total: 2048 });
    expect(await streamToBytes(suffix!.body)).toEqual(payload.subarray(2032));

    // 3. Open-ended range -> still 0 head calls
    const openEnded = await store.get(key, { range: { offset: 2040 } });
    expect(headCalls).toBe(0);
    expect(openEnded?.range).toEqual({ start: 2040, end: 2047, total: 2048 });
    expect(await streamToBytes(openEnded!.body)).toEqual(payload.subarray(2040));

    // 4. Out-of-bounds offset (> size -> Miniflare 10039) -> MediaRangeNotSatisfiableError(2048)
    await expect(store.get(key, { range: { offset: 5000, length: 10 } })).rejects.toSatisfy(
      (err: unknown) => err instanceof MediaRangeNotSatisfiableError && err.totalBytes === 2048
    );

    // 5. Boundary offset === size with explicit length (Miniflare Unspecified error (0)) -> MediaRangeNotSatisfiableError(2048)
    await expect(store.get(key, { range: { offset: 2048, length: 10 } })).rejects.toSatisfy(
      (err: unknown) => err instanceof MediaRangeNotSatisfiableError && err.totalBytes === 2048
    );

    // 6. 0-byte object range -> MediaRangeNotSatisfiableError(0)
    await expect(store.get(emptyKey, { range: { offset: 0, length: 1 } })).rejects.toSatisfy(
      (err: unknown) => err instanceof MediaRangeNotSatisfiableError && err.totalBytes === 0
    );

    // 7. Missing key with range -> null
    expect(await store.get('media/missing-range.bin', { range: { offset: 0, length: 10 } })).toBeNull();

    // 8. Genuine R2 500 outage on a satisfiable range MUST NOT be masked as 416
    const outageBucket: R2Bucket = {
      head: (k) => bucket.head(k),
      get: async () => {
        throw new Error('R2 backend 500 Internal Error');
      },
      put: (k, v, opts) => bucket.put(k, v, opts),
      delete: (k) => bucket.delete(k),
    };
    const outageStore = new R2MediaStore(outageBucket);
    await expect(outageStore.get(key, { range: { offset: 0, length: 16 } })).rejects.toThrow(
      'R2 backend 500 Internal Error'
    );

    // 9. When BOTH get() and fallback head() fail, original get() error is preserved; when head() returns null after get() throws, returns null
    const doubleOutageStore = new R2MediaStore({
      head: async () => {
        throw new Error('head failed too');
      },
      get: async () => {
        throw new Error('original get failure');
      },
      put: async () => null,
      delete: async () => {},
    });
    await expect(doubleOutageStore.get(key, { range: { offset: 0, length: 16 } })).rejects.toThrow(
      'original get failure'
    );

    const missingAfterThrowStore = new R2MediaStore({
      head: async () => null,
      get: async () => {
        throw new Error('miniflare error on absent key');
      },
      put: async () => null,
      delete: async () => {},
    });
    expect(await missingAfterThrowStore.get(key, { range: { offset: 0, length: 16 } })).toBeNull();

    // 10. Defensive guard when a bucket returns a 0-byte object body for a ranged request
    const zeroSizeBodyStore = new R2MediaStore({
      head: async () => null,
      get: async (k) => ({
        key: k,
        size: 0,
        etag: 'e0',
        uploaded: new Date(),
        body: new ReadableStream({
          start(c) {
            c.close();
          },
        }),
        bodyUsed: false,
        arrayBuffer: async () => new ArrayBuffer(0),
        text: async () => '',
      }),
      put: async () => null,
      delete: async () => {},
    });
    await expect(zeroSizeBodyStore.get(key, { range: { offset: 0, length: 1 } })).rejects.toSatisfy(
      (err: unknown) => err instanceof MediaRangeNotSatisfiableError && err.totalBytes === 0
    );

    // 11. getOrCreateD1PluginSettingsStore handles non-object DB gracefully
    expect(getOrCreateD1PluginSettingsStore(undefined as unknown as D1Database)).toBeInstanceOf(
      D1PluginSettingsStore
    );
  });

  it('memoizes D1PluginSettingsStore per D1Database binding for 10s isolate cache and serves single-RPC mediaRange + HEAD + 304 + split Server-Timing in Miniflare Worker', async () => {
    const db = (await mf.getD1Database('MEDIA_RANGE_DB')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(db);

    // Verify module-scoped WeakMap returns identical store instance for the same D1Database binding
    expect(getOrCreateD1PluginSettingsStore(db)).toBe(getOrCreateD1PluginSettingsStore(db));

    const sessionSecret = 'miniflare-eval3-session-secret-0123456789abcdef';
    const siteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Worker Perf Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_PERF',
      },
      privacy: { livingCutoffYears: 110, stripLivingPortraits: true, referenceYear: 2026 },
    });

    await db
      .prepare(
        `INSERT INTO users (email, display_name, role, added_by, added_at)
         VALUES ('viewer@example.com', 'Clara Alder', 'viewer', 'bootstrap', '2026-01-01T00:00:00.000Z')`
      )
      .run();

    const payload = new Uint8Array(2048);
    payload.fill(0x5a);
    const sha = asSha256Hex('f'.repeat(64));
    const storeKey = `media/${sha}.bin`;
    await new R2MediaStore(bucket).put({
      key: storeKey,
      body: payload,
      contentType: 'application/octet-stream',
      sha256: sha,
    });

    let bucketHeadCalls = 0;
    let bucketGetCalls = 0;
    const countedBucket: R2Bucket = {
      head: (k) => {
        bucketHeadCalls += 1;
        return bucket.head(k);
      },
      get: (k, opts) => {
        bucketGetCalls += 1;
        return bucket.get(k, opts);
      },
      put: (k, v, opts) => bucket.put(k, v, opts),
      delete: (k) => bucket.delete(k),
    };

    const fixedClock = {
      now: () => new Date('2026-06-15T12:00:00.000Z'),
      nowIso: () => '2026-06-15T12:00:00.000Z',
      currentYear: () => 2026,
    };

    const getSettingsSpy = vi.spyOn(D1PluginSettingsStore.prototype, 'getSettings');
    try {
      const worker = createCloudflareWorker({
        siteConfig,
        clock: fixedClock,
        skipRuntimeConfigPersistence: true,
        plugins: [
          createWorkersObservabilityPlugin({
            enabled: true,
            emitServerTiming: true,
            clock: fixedClock,
            sink: () => {},
          }),
        ],
      });

      const token = await signSessionToken({
        secret: sessionSecret,
        clock: fixedClock,
        ttlSeconds: 3600,
        payload: {
          kind: 'user',
          email: 'viewer@example.com',
          display_name: 'Clara Alder',
          role: 'viewer',
        },
      });
      const cookie = `__Host-kinloom_session=${token}`;
      const env = {
        DB: db,
        MEDIA_BUCKET: countedBucket,
        SESSION_SECRET: sessionSecret,
      };

      // Warm Request 1: ranged GET /media/<sha>.bin -> 0 bucket.head calls, 1 bucket.get call, split d1+r2 Server-Timing
      const rangeRes = await worker.fetch(
        new Request(`https://archive.example.com/${storeKey}`, {
          method: 'GET',
          headers: { cookie, range: 'bytes=0-1023' },
        }),
        env
      );
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get('content-range')).toBe('bytes 0-1023/2048');
      expect(rangeRes.headers.get('content-length')).toBe('1024');
      expect(rangeRes.headers.get('etag')).toBe(`"${sha}"`);
      const timing1 = rangeRes.headers.get('server-timing') ?? '';
      expect(timing1).toContain('d1;dur=');
      expect(timing1).toContain('r2;dur=');
      expect(timing1).toContain('total;dur=');
      expect((await rangeRes.arrayBuffer()).byteLength).toBe(1024);
      expect(bucketHeadCalls).toBe(0);
      expect(bucketGetCalls).toBe(1);

      // Warm Request 2: HEAD /media/<sha>.bin -> 200 with null body, AND plugin settings cache hits (<= 1 total getSettings call)
      const headRes = await worker.fetch(
        new Request(`https://archive.example.com/${storeKey}`, {
          method: 'HEAD',
          headers: { cookie },
        }),
        env
      );
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get('content-length')).toBe('2048');
      expect(headRes.headers.get('content-type')).toBe('application/octet-stream');
      expect(headRes.headers.get('accept-ranges')).toBe('bytes');
      expect(headRes.headers.get('etag')).toBe(`"${sha}"`);
      expect((await headRes.arrayBuffer()).byteLength).toBe(0);
      expect(getSettingsSpy.mock.calls.length).toBeLessThanOrEqual(1);

      // Warm Request 3: GET with matching canonical SHA-256 If-None-Match -> 304 Not Modified (still <= 1 getSettings call!)
      const notModRes = await worker.fetch(
        new Request(`https://archive.example.com/${storeKey}`, {
          method: 'GET',
          headers: { cookie, 'if-none-match': `"${sha}"` },
        }),
        env
      );
      expect(notModRes.status).toBe(304);
      expect(notModRes.headers.get('etag')).toBe(`"${sha}"`);
      expect(getSettingsSpy.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      getSettingsSpy.mockRestore();
    }
  });
});
