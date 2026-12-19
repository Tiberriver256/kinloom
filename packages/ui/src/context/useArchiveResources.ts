import type {
  ArchiveBundle,
  ArchiveDataSource,
  ArchiveSessionState,
  ArchiveCapabilities as CoreArchiveCapabilities,
  Pronunciation,
  ReadingsBundle,
} from '@kinloom/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { trackedImport } from '../lib/trackedImport.js';

export type { CachedArchiveEntry } from './persistedArchiveCache.js';

const CLEAR_PERSISTED_KEY = 'clearPersistedArchiveCache';
const CLEAR_MEMORY_KEY = 'clearInMemoryArchiveCache';
const WRITE_CACHE_KEY = 'writeCachedArchive';
const CAN_USE_CACHE_KEY = 'canUsePersistedArchiveCache';

type CachePortLike = ArchiveDataSource & {
  [CLEAR_PERSISTED_KEY]?: () => Promise<void>;
  [CLEAR_MEMORY_KEY]?: () => void;
  [WRITE_CACHE_KEY]?: (key: string, entry: { bundle: ArchiveBundle; etag: string | null }) => Promise<void>;
  [CAN_USE_CACHE_KEY]?: () => boolean;
};

function hasPersistedCachePort(ds: ArchiveDataSource): boolean {
  return WRITE_CACHE_KEY in ds || CLEAR_PERSISTED_KEY in ds || CLEAR_MEMORY_KEY in ds;
}

export function clearPersistedArchiveCacheIfSupported(dataSource: ArchiveDataSource): void {
  const port = dataSource as CachePortLike;
  if (typeof port[CLEAR_PERSISTED_KEY] === 'function') {
    void port[CLEAR_PERSISTED_KEY]();
  } else if (typeof port[CLEAR_MEMORY_KEY] === 'function') {
    port[CLEAR_MEMORY_KEY]();
  }
}

export function deriveArchivePrincipalKey(params: {
  readonly session: ArchiveSessionState | null;
  readonly capabilities: CoreArchiveCapabilities;
  readonly sessionHydrating: boolean;
  readonly blockedByPrivateGate: boolean;
}): string | null {
  const { session, capabilities, sessionHydrating, blockedByPrivateGate } = params;
  if (sessionHydrating || blockedByPrivateGate || capabilities.canReadArchive === false || !session) {
    return null;
  }
  if (session.principal_kind === 'user') {
    const email = session.email?.trim().toLowerCase();
    return email ? `user:${email}` : null;
  }
  return session.principal_kind === 'invite_viewer' ? 'invite_viewer' : 'public';
}

export interface UseArchiveResourcesParams {
  readonly resolvedDataSource: ArchiveDataSource;
  readonly initialBundle: ArchiveBundle | null;
  readonly initialReadings: ReadingsBundle | null;
  readonly initialPronunciations?: Readonly<Record<string, Pronunciation>> | undefined;
  readonly sessionHydrating: boolean;
  readonly blockedByPrivateGate: boolean;
  readonly capabilities: CoreArchiveCapabilities;
  readonly principalKey?: string | null | undefined;
}

export interface UseArchiveResourcesResult {
  readonly bundle: ArchiveBundle | null;
  readonly etag: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly readings: ReadingsBundle | null;
  readonly readingsLoading: boolean;
  readonly readingsError: string | null;
  readonly livePronunciations: Record<string, Pronunciation>;
  readonly setPronunciations: (next: Record<string, Pronunciation>) => void;
  readonly ensureReadings: () => void;
  readonly reloadArchive: () => void;
  readonly clearCachedArchiveState: () => void;
}

export function useArchiveResources({
  resolvedDataSource,
  initialBundle,
  initialReadings,
  initialPronunciations,
  sessionHydrating,
  blockedByPrivateGate,
  capabilities,
  principalKey = null,
}: UseArchiveResourcesParams): UseArchiveResourcesResult {
  const [bundle, setBundle] = useState<ArchiveBundle | null>(initialBundle);
  const [etag, setEtag] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(initialBundle === null);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [readings, setReadings] = useState<ReadingsBundle | null>(initialReadings);
  const [readingsLoading, setReadingsLoading] = useState(false);
  const [readingsError, setReadingsError] = useState<string | null>(null);
  const [livePronunciations, setLivePronunciations] = useState<Record<string, Pronunciation>>(() =>
    initialPronunciations ? { ...initialPronunciations } : {}
  );

  const readingsFetchedRef = useRef(initialReadings !== null);
  const etagRef = useRef<string | null>(null);
  const hasBundleRef = useRef(initialBundle !== null);
  const hasHydratedPronunciationsRef = useRef(initialPronunciations !== undefined);
  const bundleGenerationRef = useRef(0);
  const readingsGenerationRef = useRef(0);
  const prevPrincipalKeyRef = useRef<string | null>(principalKey);
  const mountedRef = useRef(true);

  useEffect(() => {
    if (initialPronunciations !== undefined) {
      hasHydratedPronunciationsRef.current = true;
      setLivePronunciations({ ...initialPronunciations });
    }
  }, [initialPronunciations]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      bundleGenerationRef.current += 1;
      readingsGenerationRef.current += 1;
    };
  }, []);

  const setPronunciations = useCallback((next: Record<string, Pronunciation>) => {
    setLivePronunciations(next);
  }, []);

  const clearCachedArchiveState = useCallback(() => {
    bundleGenerationRef.current += 1;
    readingsGenerationRef.current += 1;
    hasBundleRef.current = false;
    etagRef.current = null;
    prevPrincipalKeyRef.current = null;
    setEtag(null);
    setBundle(null);
    setReadings(null);
    setReadingsLoading(false);
    setReadingsError(null);
    readingsFetchedRef.current = false;
    hasHydratedPronunciationsRef.current = false;
    setLivePronunciations({});
    clearPersistedArchiveCacheIfSupported(resolvedDataSource);
  }, [resolvedDataSource]);

  const reloadArchive = useCallback(() => {
    setReloadTick((t) => t + 1);
  }, []);

  const ensureReadings = useCallback(() => {
    if (readingsFetchedRef.current) {
      return;
    }
    const generation = readingsGenerationRef.current;
    readingsFetchedRef.current = true;
    setReadingsLoading(true);
    setReadingsError(null);
    resolvedDataSource
      .loadReadings()
      .then((data) => {
        if (!mountedRef.current || readingsGenerationRef.current !== generation) {
          return;
        }
        setReadings(data);
        setReadingsLoading(false);
      })
      .catch((error_: unknown) => {
        if (!mountedRef.current || readingsGenerationRef.current !== generation) {
          return;
        }
        readingsFetchedRef.current = false;
        setReadingsError(String(error_));
        setReadingsLoading(false);
      });
  }, [resolvedDataSource]);

  useEffect(() => {
    if (initialBundle !== null && reloadTick === 0) {
      return;
    }
    if (sessionHydrating) {
      return;
    }
    if (blockedByPrivateGate) {
      prevPrincipalKeyRef.current = null;
      setLoading(false);
      setError(null);
      return;
    }

    const principalChanged =
      prevPrincipalKeyRef.current !== null &&
      principalKey !== null &&
      prevPrincipalKeyRef.current !== principalKey;
    prevPrincipalKeyRef.current = principalKey;

    const applyBundle = (nextBundle: ArchiveBundle, nextEtag: string | null, updateBundle = true): void => {
      hasBundleRef.current = true;
      etagRef.current = nextEtag;
      setEtag(nextEtag);
      if (updateBundle) {
        setBundle(nextBundle);
      }
      setLoading(false);
      setError(null);
    };
    const resetBundle = (nextError: string | null): void => {
      hasBundleRef.current = false;
      etagRef.current = null;
      setEtag(null);
      setBundle(null);
      setError(nextError);
      setLoading(false);
    };
    const failLoad = (error_: unknown): void => {
      setError(String(error_));
      setLoading(false);
    };

    if (principalChanged) {
      resetBundle(null);
    }

    let cancelled = false;
    const generation = bundleGenerationRef.current;
    const isStale = (): boolean => cancelled || bundleGenerationRef.current !== generation;

    // Keep mounted views/drawers intact during background stale-while-revalidate reloads.
    if (!hasBundleRef.current) {
      setLoading(true);
    }
    setError(null);

    const port = resolvedDataSource as CachePortLike;
    const canCache = hasPersistedCachePort(resolvedDataSource) && principalKey !== null;
    if (
      canCache &&
      !hasBundleRef.current &&
      (reloadTick === 0 || principalChanged) &&
      (typeof port[CAN_USE_CACHE_KEY] !== 'function' || port[CAN_USE_CACHE_KEY]())
    ) {
      void trackedImport(() => import('./persistedArchiveCache.js'))
        .then((mod) => {
          if (isStale()) {
            return;
          }
          if (principalChanged) {
            mod.clearInMemoryArchiveCacheIfSupported(resolvedDataSource);
          }
          mod.runPersistedArchiveLoad({
            dataSource: resolvedDataSource,
            principalKey,
            currentEtag: () => etagRef.current,
            isStale,
            onApply: applyBundle,
            onRevoked: (error_) => {
              bundleGenerationRef.current += 1;
              resetBundle(String(error_));
            },
            onError: (error_, hydratedFromCache) => {
              if (!hydratedFromCache) {
                failLoad(error_);
                return;
              }
              setLoading(false);
            },
          });
        })
        .catch((error_: unknown) => {
          if (!isStale()) {
            failLoad(error_);
          }
        });
    } else {
      resolvedDataSource
        .loadArchive(etagRef.current ? { ifNoneMatch: etagRef.current } : {})
        .then((result) => {
          if (isStale()) {
            return;
          }
          applyBundle(result.bundle, result.etag);
          if (canCache && !result.notModified && typeof port[WRITE_CACHE_KEY] === 'function') {
            void port[WRITE_CACHE_KEY](principalKey, result);
          }
        })
        .catch((error_: unknown) => {
          if (!isStale()) {
            failLoad(error_);
          }
        });
    }

    return (): void => {
      cancelled = true;
    };
  }, [resolvedDataSource, initialBundle, reloadTick, sessionHydrating, blockedByPrivateGate, principalKey]);

  // Load readings in parallel with the archive bundle once session hydration settles
  // and the visitor is not blocked by the private archive gate.
  useEffect(() => {
    if (sessionHydrating || blockedByPrivateGate || readingsFetchedRef.current) {
      return;
    }
    if (capabilities.hasReadings === false) {
      return;
    }
    ensureReadings();
  }, [sessionHydrating, blockedByPrivateGate, capabilities.hasReadings, ensureReadings]);

  // Fetch live pronunciation overrides through the ArchiveDataSource port when available
  // and not already pre-hydrated from bootstrap. Fails silently in static/offline mode.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-fetch live pronunciations when reloadTick increments
  useEffect(() => {
    if (sessionHydrating || blockedByPrivateGate || !resolvedDataSource.loadPronunciations) {
      return;
    }
    if (hasHydratedPronunciationsRef.current && reloadTick === 0) {
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    void resolvedDataSource
      .loadPronunciations({ signal: controller.signal })
      .then((next) => {
        if (!cancelled && next) {
          setLivePronunciations(next);
        }
      })
      .catch(() => {
        // Static or offline mode: keep static siteConfig + bundle pronunciations.
      });
    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [resolvedDataSource, sessionHydrating, blockedByPrivateGate, reloadTick]);

  return {
    bundle,
    etag,
    loading,
    error,
    readings,
    readingsLoading,
    readingsError,
    livePronunciations,
    setPronunciations,
    ensureReadings,
    reloadArchive,
    clearCachedArchiveState,
  };
}
