import type { ArchiveBundle } from '@kinloom/core';
import { tryValidateArchiveBundle } from '@kinloom/core';

export const ARCHIVE_CACHE_SCHEMA_VERSION = 1 as const;
export const ARCHIVE_CACHE_DB_NAME = 'kinloom-archive-cache-v1';
export const ARCHIVE_CACHE_STORE_NAME = 'bundles';
export const DEFAULT_IDB_READ_TIMEOUT_MS = 150;
export const DEFAULT_IDB_WRITE_TIMEOUT_MS = 1000;

export interface PersistedArchiveBundleRecord {
  readonly schemaVersion: typeof ARCHIVE_CACHE_SCHEMA_VERSION;
  readonly key: string;
  readonly etag: string | null;
  readonly bundle: ArchiveBundle;
  readonly savedAtMs: number;
}

export interface CachedArchiveBundleEntry {
  readonly bundle: ArchiveBundle;
  readonly etag: string | null;
  readonly savedAtMs: number;
}

export interface WriteArchiveBundleInput {
  readonly etag: string | null;
  readonly bundle: ArchiveBundle;
  readonly savedAtMs?: number | undefined;
}

export interface ArchiveCacheKeyScope {
  readonly origin: string;
  readonly apiBase: string;
  readonly principalKey: string;
}

export interface BundleIdbCacheOptions {
  readonly idb?: IDBFactory | null | undefined;
  readonly timeoutMs?: number | undefined;
}

export function resolveCurrentOrigin(): string {
  try {
    const origin = globalThis.location?.origin;
    return typeof origin === 'string' && origin.length > 0 && origin !== 'null' ? origin : '';
  } catch {
    return '';
  }
}

export function buildArchiveCacheKey(scope: ArchiveCacheKeyScope): string {
  const normalizedApiBase = scope.apiBase.endsWith('/') ? scope.apiBase.slice(0, -1) : scope.apiBase;
  return [
    `v${ARCHIVE_CACHE_SCHEMA_VERSION}`,
    encodeURIComponent(scope.origin),
    encodeURIComponent(normalizedApiBase),
    encodeURIComponent(scope.principalKey),
  ].join('|');
}

export function getAvailableIndexedDb(override?: IDBFactory | null): IDBFactory | null {
  if (override !== undefined) {
    return override;
  }
  try {
    const factory = globalThis.indexedDB;
    return factory && typeof factory.open === 'function' ? factory : null;
  } catch {
    return null;
  }
}

function safeCloseDb(db: IDBDatabase | null): void {
  if (!db) {
    return;
  }
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown or blocked transitions.
  }
}

function parseCachedArchiveRecord(raw: unknown, expectedKey: string): CachedArchiveBundleEntry | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  if (
    !('schemaVersion' in raw) ||
    !('key' in raw) ||
    !('etag' in raw) ||
    !('bundle' in raw) ||
    !('savedAtMs' in raw)
  ) {
    return null;
  }
  if (raw.schemaVersion !== ARCHIVE_CACHE_SCHEMA_VERSION) {
    return null;
  }
  if (raw.key !== expectedKey) {
    return null;
  }
  if (raw.etag !== null && typeof raw.etag !== 'string') {
    return null;
  }
  if (typeof raw.savedAtMs !== 'number' || !Number.isFinite(raw.savedAtMs)) {
    return null;
  }
  const validatedBundle = tryValidateArchiveBundle(raw.bundle);
  if (validatedBundle === null) {
    return null;
  }
  return {
    bundle: validatedBundle,
    etag: raw.etag,
    savedAtMs: raw.savedAtMs,
  };
}

function openBundleCacheDb(factory: IDBFactory): Promise<IDBDatabase | null> {
  return new Promise<IDBDatabase | null>((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(ARCHIVE_CACHE_DB_NAME, ARCHIVE_CACHE_SCHEMA_VERSION);
    } catch {
      resolve(null);
      return;
    }

    request.onupgradeneeded = (): void => {
      try {
        const db = request.result;
        if (!db.objectStoreNames.contains(ARCHIVE_CACHE_STORE_NAME)) {
          db.createObjectStore(ARCHIVE_CACHE_STORE_NAME, { keyPath: 'key' });
        }
      } catch {
        // Store creation failure surfaces via request.onerror.
      }
    };

    request.onsuccess = (): void => {
      const db = request.result;
      db.onversionchange = (): void => {
        safeCloseDb(db);
      };
      resolve(db);
    };

    request.onerror = (): void => {
      resolve(null);
    };

    request.onblocked = (): void => {
      resolve(null);
    };
  });
}

function runWithBundleDb<T>(
  factory: IDBFactory,
  timeoutMs: number,
  fallback: T,
  operation: (db: IDBDatabase) => Promise<T>
): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    let timedOut = false;
    const finish = (value: T): void => {
      if (!settled) {
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
        }
        resolve(value);
      }
    };

    const timer =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            finish(fallback);
          }, timeoutMs)
        : null;

    void openBundleCacheDb(factory)
      .then(async (db) => {
        if (!db) {
          finish(fallback);
          return;
        }
        if (timedOut) {
          safeCloseDb(db);
          return;
        }
        try {
          const result = await operation(db);
          finish(result);
        } catch {
          finish(fallback);
        } finally {
          safeCloseDb(db);
        }
      })
      .catch(() => {
        finish(fallback);
      });
  });
}

export async function readCachedArchiveBundle(
  key: string,
  options?: BundleIdbCacheOptions
): Promise<CachedArchiveBundleEntry | null> {
  const factory = getAvailableIndexedDb(options?.idb);
  if (!factory) {
    return null;
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_IDB_READ_TIMEOUT_MS;
  return runWithBundleDb<CachedArchiveBundleEntry | null>(factory, timeoutMs, null, (db) => {
    if (!db.objectStoreNames.contains(ARCHIVE_CACHE_STORE_NAME)) {
      return Promise.resolve(null);
    }
    return new Promise<CachedArchiveBundleEntry | null>((resolve) => {
      try {
        const tx = db.transaction(ARCHIVE_CACHE_STORE_NAME, 'readonly');
        const store = tx.objectStore(ARCHIVE_CACHE_STORE_NAME);
        const req = store.get(key);
        req.onsuccess = (): void => {
          resolve(parseCachedArchiveRecord(req.result, key));
        };
        req.onerror = (): void => {
          resolve(null);
        };
        tx.onerror = (): void => {
          resolve(null);
        };
        tx.onabort = (): void => {
          resolve(null);
        };
      } catch {
        resolve(null);
      }
    });
  });
}

export async function writeCachedArchiveBundle(
  key: string,
  entry: WriteArchiveBundleInput,
  options?: BundleIdbCacheOptions
): Promise<void> {
  const factory = getAvailableIndexedDb(options?.idb);
  if (!factory) {
    return;
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_IDB_WRITE_TIMEOUT_MS;
  const record: PersistedArchiveBundleRecord = {
    schemaVersion: ARCHIVE_CACHE_SCHEMA_VERSION,
    key,
    etag: entry.etag,
    bundle: entry.bundle,
    savedAtMs: entry.savedAtMs ?? Date.now(),
  };
  await runWithBundleDb<void>(factory, timeoutMs, undefined, (db) => {
    if (!db.objectStoreNames.contains(ARCHIVE_CACHE_STORE_NAME)) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(ARCHIVE_CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(ARCHIVE_CACHE_STORE_NAME);
        const req = store.put(record);
        req.onerror = (): void => {
          resolve();
        };
        tx.oncomplete = (): void => {
          resolve();
        };
        tx.onerror = (): void => {
          resolve();
        };
        tx.onabort = (): void => {
          resolve();
        };
      } catch {
        resolve();
      }
    });
  });
}

export async function clearCachedArchiveBundles(options?: BundleIdbCacheOptions): Promise<void> {
  const factory = getAvailableIndexedDb(options?.idb);
  if (!factory) {
    return;
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_IDB_WRITE_TIMEOUT_MS;
  await runWithBundleDb<void>(factory, timeoutMs, undefined, (db) => {
    if (!db.objectStoreNames.contains(ARCHIVE_CACHE_STORE_NAME)) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(ARCHIVE_CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(ARCHIVE_CACHE_STORE_NAME);
        const req = store.clear();
        req.onerror = (): void => {
          resolve();
        };
        tx.oncomplete = (): void => {
          resolve();
        };
        tx.onerror = (): void => {
          resolve();
        };
        tx.onabort = (): void => {
          resolve();
        };
      } catch {
        resolve();
      }
    });
  });
}
