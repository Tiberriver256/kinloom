import type { OgImageCache, OgImageCacheGetOptions, OgImageCachePutOptions } from '@kinloom/server';
import { PUBLIC_OG_CACHE_CONTROL } from '@kinloom/server';
import type { R2Bucket } from '../types.js';

interface EdgeCacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface CloudflareOgImageCacheOptions {
  readonly bucket?: R2Bucket | undefined;
  readonly edgeCache?: EdgeCacheLike | null | undefined;
  readonly r2Prefix?: string | undefined;
  readonly cacheOrigin?: string | undefined;
}

const DEFAULT_R2_OG_PREFIX = 'compiled/og';
const DEFAULT_CACHE_ORIGIN = 'https://og-cache.kinloom.internal';

function resolveDefaultEdgeCache(): EdgeCacheLike | null {
  const cachesObj: unknown = Reflect.get(globalThis, 'caches');
  if (typeof cachesObj !== 'object' || cachesObj === null) {
    return null;
  }
  const defaultCache: unknown = Reflect.get(cachesObj, 'default');
  if (typeof defaultCache !== 'object' || defaultCache === null) {
    return null;
  }
  const matchFn: unknown = Reflect.get(defaultCache, 'match');
  const putFn: unknown = Reflect.get(defaultCache, 'put');
  if (typeof matchFn === 'function' && typeof putFn === 'function') {
    return defaultCache as EdgeCacheLike;
  }
  return null;
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function stripLeadingSlashes(value: string): string {
  let start = 0;
  while (start < value.length && value.charCodeAt(start) === 47) {
    start += 1;
  }
  return start === 0 ? value : value.slice(start);
}

function buildEdgeCacheRequest(cacheOrigin: string, cacheKey: string): Request {
  const normalizedKey = stripLeadingSlashes(cacheKey);
  return new Request(`${cacheOrigin}/${normalizedKey}`, { method: 'GET' });
}

function buildEdgeCacheResponse(pngBytes: Uint8Array): Response {
  const body = new Uint8Array(pngBytes).buffer;
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'image/png',
      'cache-control': PUBLIC_OG_CACHE_CONTROL,
    },
  });
}

/**
 * Two-tier public OG PNG cache backed by Cloudflare Cache API (`caches.default`)
 * and optional Cloudflare R2 object storage under `compiled/og/`.
 * Only invoked by `@kinloom/server` for public archive cards; private-mode cards
 * always bypass shared caches.
 */
export function createCloudflareOgImageCache(options?: CloudflareOgImageCacheOptions): OgImageCache {
  const bucket = options?.bucket;
  const r2Prefix = stripTrailingSlashes(options?.r2Prefix ?? DEFAULT_R2_OG_PREFIX);
  const cacheOrigin = stripTrailingSlashes(options?.cacheOrigin ?? DEFAULT_CACHE_ORIGIN);
  const explicitEdgeCache = options?.edgeCache;

  function getEdgeCache(): EdgeCacheLike | null {
    if (explicitEdgeCache !== undefined) {
      return explicitEdgeCache;
    }
    return resolveDefaultEdgeCache();
  }

  return {
    async get(cacheKey: string, getOptions?: OgImageCacheGetOptions): Promise<Uint8Array | null> {
      const edgeCache = getEdgeCache();
      const cacheReq = buildEdgeCacheRequest(cacheOrigin, cacheKey);

      if (edgeCache) {
        try {
          const cachedRes = await edgeCache.match(cacheReq);
          if (cachedRes?.ok) {
            const buf = await cachedRes.arrayBuffer();
            if (buf.byteLength > 0) {
              return new Uint8Array(buf);
            }
          }
        } catch {
          // Edge cache errors fall through to R2 or fresh rasterization.
        }
      }

      if (bucket) {
        try {
          const r2Key = `${r2Prefix}/${stripLeadingSlashes(cacheKey)}`;
          const obj = await bucket.get(r2Key);
          if (obj) {
            const buf = await obj.arrayBuffer();
            if (buf.byteLength > 0) {
              const bytes = new Uint8Array(buf);
              if (edgeCache) {
                const backfill = edgeCache
                  .put(cacheReq, buildEdgeCacheResponse(bytes))
                  .catch(() => undefined);
                if (getOptions?.waitUntil) {
                  getOptions.waitUntil(backfill);
                } else {
                  await backfill;
                }
              }
              return bytes;
            }
          }
        } catch {
          // R2 read errors fall through to fresh rasterization.
        }
      }

      return null;
    },

    async put(cacheKey: string, pngBytes: Uint8Array, putOptions?: OgImageCachePutOptions): Promise<void> {
      const edgeCache = getEdgeCache();
      const cacheReq = buildEdgeCacheRequest(cacheOrigin, cacheKey);
      const writes: Promise<unknown>[] = [];

      if (edgeCache) {
        writes.push(edgeCache.put(cacheReq, buildEdgeCacheResponse(pngBytes)).catch(() => undefined));
      }

      if (bucket) {
        const r2Key = `${r2Prefix}/${stripLeadingSlashes(cacheKey)}`;
        const body = new Uint8Array(pngBytes).buffer;
        writes.push(
          bucket
            .put(r2Key, body, {
              httpMetadata: {
                contentType: 'image/png',
                cacheControl: PUBLIC_OG_CACHE_CONTROL,
              },
            })
            .catch(() => undefined)
        );
      }

      if (writes.length === 0) {
        return;
      }

      const work = Promise.all(writes);
      if (putOptions?.waitUntil) {
        putOptions.waitUntil(work);
        return;
      }
      await work;
    },
  };
}
