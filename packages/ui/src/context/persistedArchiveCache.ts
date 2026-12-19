import type { ArchiveBundle, ArchiveDataSource } from '@kinloom/core';

export interface CachedArchiveEntry {
  readonly bundle: ArchiveBundle;
  readonly etag: string | null;
}

interface PersistedArchiveCachePort {
  canUsePersistedArchiveCache?(): boolean;
  clearInMemoryArchiveCache?(): void;
  readCachedArchive?(principalKey: string): Promise<CachedArchiveEntry | null>;
  writeCachedArchive?(principalKey: string, entry: CachedArchiveEntry): Promise<void>;
  clearPersistedArchiveCache?(): Promise<void>;
}

type CachePortSource = ArchiveDataSource & PersistedArchiveCachePort;

function asCachePort(ds: ArchiveDataSource): CachePortSource {
  return ds as CachePortSource;
}

function canReadPersistedArchiveCache(ds: CachePortSource): boolean {
  if (typeof ds.readCachedArchive !== 'function') {
    return false;
  }
  return typeof ds.canUsePersistedArchiveCache === 'function' ? ds.canUsePersistedArchiveCache() : true;
}

export function isAuthRevocationError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error.status === 401 || error.status === 403)
  );
}

export function clearInMemoryArchiveCacheIfSupported(dataSource: ArchiveDataSource): void {
  const port = asCachePort(dataSource);
  if (typeof port.clearInMemoryArchiveCache === 'function') {
    port.clearInMemoryArchiveCache();
  }
}

export function clearPersistedArchiveCacheFromPort(dataSource: ArchiveDataSource): void {
  const port = asCachePort(dataSource);
  if (typeof port.clearPersistedArchiveCache === 'function') {
    void port.clearPersistedArchiveCache();
  } else if (typeof port.clearInMemoryArchiveCache === 'function') {
    port.clearInMemoryArchiveCache();
  }
}

export interface RunPersistedArchiveLoadParams {
  readonly dataSource: ArchiveDataSource;
  readonly principalKey: string;
  readonly currentEtag: () => string | null;
  readonly isStale: () => boolean;
  readonly onApply: (bundle: ArchiveBundle, etag: string | null, updateBundle: boolean) => void;
  readonly onRevoked: (error: unknown) => void;
  readonly onError: (error: unknown, hydratedFromCache: boolean) => void;
}

export function runPersistedArchiveLoad({
  dataSource,
  principalKey,
  currentEtag,
  isStale,
  onApply,
  onRevoked,
  onError,
}: RunPersistedArchiveLoadParams): void {
  const port = asCachePort(dataSource);

  const revalidate = (ifNoneMatch: string | null, hydratedFromCache: boolean): void => {
    dataSource
      .loadArchive(ifNoneMatch ? { ifNoneMatch } : {})
      .then((result) => {
        if (isStale()) {
          return;
        }
        onApply(result.bundle, result.etag, !result.notModified || !hydratedFromCache);
        if (!result.notModified && typeof port.writeCachedArchive === 'function') {
          void port.writeCachedArchive(principalKey, result);
        }
      })
      .catch((error_: unknown) => {
        if (isStale()) {
          return;
        }
        if (isAuthRevocationError(error_)) {
          onRevoked(error_);
          clearPersistedArchiveCacheFromPort(dataSource);
          return;
        }
        onError(error_, hydratedFromCache);
      });
  };

  if (canReadPersistedArchiveCache(port) && port.readCachedArchive) {
    void port
      .readCachedArchive(principalKey)
      .then((cached) => {
        if (isStale()) {
          return;
        }
        if (cached) {
          onApply(cached.bundle, cached.etag, true);
          revalidate(cached.etag, true);
          return;
        }
        revalidate(currentEtag(), false);
      })
      .catch(() => {
        if (isStale()) {
          return;
        }
        revalidate(currentEtag(), false);
      });
    return;
  }

  revalidate(currentEtag(), false);
}
