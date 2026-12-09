import type {
  ArchiveBundle,
  ArchiveDataSource,
  ArchiveCapabilities as CoreArchiveCapabilities,
  Pronunciation,
  ReadingsBundle,
} from '@kinloom/core';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface UseArchiveResourcesParams {
  readonly resolvedDataSource: ArchiveDataSource;
  readonly initialBundle: ArchiveBundle | null;
  readonly initialReadings: ReadingsBundle | null;
  readonly initialPronunciations?: Readonly<Record<string, Pronunciation>> | undefined;
  readonly sessionHydrating: boolean;
  readonly blockedByPrivateGate: boolean;
  readonly capabilities: CoreArchiveCapabilities;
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
  const readingsGenerationRef = useRef(0);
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
      readingsGenerationRef.current += 1;
    };
  }, []);

  const setPronunciations = useCallback((next: Record<string, Pronunciation>) => {
    setLivePronunciations(next);
  }, []);

  const clearCachedArchiveState = useCallback(() => {
    readingsGenerationRef.current += 1;
    hasBundleRef.current = false;
    etagRef.current = null;
    setEtag(null);
    setBundle(null);
    setReadings(null);
    setReadingsLoading(false);
    setReadingsError(null);
    readingsFetchedRef.current = false;
    hasHydratedPronunciationsRef.current = false;
    setLivePronunciations({});
  }, []);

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
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    // Keep mounted views/drawers intact during background stale-while-revalidate reloads.
    if (!hasBundleRef.current) {
      setLoading(true);
    }
    setError(null);
    resolvedDataSource
      .loadArchive(etagRef.current ? { ifNoneMatch: etagRef.current } : {})
      .then((result) => {
        if (cancelled) {
          return;
        }
        hasBundleRef.current = true;
        etagRef.current = result.etag;
        setEtag(result.etag);
        setBundle(result.bundle);
        setLoading(false);
      })
      .catch((error_: unknown) => {
        if (cancelled) {
          return;
        }
        setError(String(error_));
        setLoading(false);
      });
    return (): void => {
      cancelled = true;
    };
  }, [resolvedDataSource, initialBundle, reloadTick, sessionHydrating, blockedByPrivateGate]);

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
