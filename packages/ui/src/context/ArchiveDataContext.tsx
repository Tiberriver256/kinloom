import type {
  AdminDataSource,
  ArchiveAuthProviders,
  ArchiveBundle,
  ArchiveDataSource,
  ArchiveEvent,
  ArchiveSessionState,
  ArchiveStatus,
  ArchiveCapabilities as CoreArchiveCapabilities,
  KinloomSiteConfig,
  MediaChecklistItem,
  Person,
  Place,
  Pronunciation,
  ReadingsBundle,
  SourceRecord,
} from '@kinloom/core';
import { deriveArchiveStatus, mergePronunciationLexicons } from '@kinloom/core';
import type React from 'react';
import { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import { createStaticArchiveDataSource } from '../adapters/staticDemoDataSource.js';
import { AuthSessionActorContext } from '../machines/authSessionMachine.js';
import {
  buildArchiveEntityMaps,
  deriveFeaturedDocumentId,
  deriveReadableSourceIds,
} from './archiveDataDerivations.js';
import {
  type ArchiveCapabilities,
  type ArchiveDataLoader,
  type ArchiveSession,
  createStaticArchiveLoader,
  normalizeBaseUrl,
  normalizeSessionProp,
  wrapLegacyLoader,
} from './archiveDataHelpers.js';
import { useArchiveAuthSync, useArchiveSessionRevocation } from './useArchiveAuthSync.js';
import { useArchiveResources } from './useArchiveResources.js';

export type { ArchiveCapabilities, ArchiveDataLoader, ArchiveSession };
export { createStaticArchiveLoader };

export interface InitialAuthState {
  readonly session: ArchiveSessionState;
  readonly capabilities: CoreArchiveCapabilities;
  readonly authProviders?: ArchiveAuthProviders | undefined;
}

export interface ArchiveDataProviderProps {
  siteConfig: KinloomSiteConfig;
  loader?: ArchiveDataLoader | undefined;
  dataSource?: ArchiveDataSource | undefined;
  baseUrl?: string | undefined;
  initialBundle?: ArchiveBundle | null | undefined;
  initialReadings?: ReadingsBundle | null | undefined;
  initialAuthState?: InitialAuthState | undefined;
  initialPronunciations?: Readonly<Record<string, Pronunciation>> | undefined;
  session?: ArchiveSession | null | undefined;
  capabilities?: Partial<ArchiveCapabilities> | undefined;
  children: React.ReactNode;
}

export interface ArchiveDataContextValue {
  siteConfig: KinloomSiteConfig;
  baseUrl: string;
  dataSource: ArchiveDataSource;
  adminDataSource: AdminDataSource | null;
  bundle: ArchiveBundle | null;
  etag: string | null;
  loading: boolean;
  error: string | null;
  status: ArchiveStatus;
  peopleById: Map<string, Person>;
  peopleBySlug: Map<string, Person>;
  placesById: Map<string, Place>;
  placesBySlug: Map<string, Place>;
  sourcesById: Map<string, SourceRecord>;
  eventsById: Map<string, ArchiveEvent>;
  readings: ReadingsBundle | null;
  readingsLoading: boolean;
  readingsError: string | null;
  readableSourceIds: ReadonlySet<string>;
  featuredDocumentId: string | null;
  ensureReadings: () => void;
  loadMediaChecklist: () => Promise<MediaChecklistItem[]>;
  reloadArchive: () => void;
  refreshSession: () => Promise<void>;
  session: ArchiveSessionState | null;
  capabilities: CoreArchiveCapabilities;
  authProviders: ArchiveAuthProviders;
  pronunciations: Readonly<Record<string, Pronunciation>>;
  setPronunciations: (next: Record<string, Pronunciation>) => void;
}

const ArchiveDataContext = createContext<ArchiveDataContextValue | null>(null);

interface ArchiveDataProviderInnerProps {
  siteConfig: KinloomSiteConfig;
  resolvedBaseUrl: string;
  resolvedDataSource: ArchiveDataSource;
  initialBundle: ArchiveBundle | null;
  initialReadings: ReadingsBundle | null;
  initialPronunciations: Readonly<Record<string, Pronunciation>> | undefined;
  sessionProp: ArchiveSession | null | undefined;
  normalizedSessionProp: ArchiveSessionState | null;
  capabilitiesProp: Partial<ArchiveCapabilities> | undefined;
  children: React.ReactNode;
}

const ArchiveDataProviderInner: React.FC<ArchiveDataProviderInnerProps> = ({
  siteConfig,
  resolvedBaseUrl,
  resolvedDataSource,
  initialBundle,
  initialReadings,
  initialPronunciations,
  sessionProp,
  normalizedSessionProp,
  capabilitiesProp,
  children,
}) => {
  const { authActorRef, session, capabilities, authProviders, sessionHydrating, blockedByPrivateGate } =
    useArchiveAuthSync({
      resolvedDataSource,
      sessionProp,
      normalizedSessionProp,
      capabilitiesProp,
    });

  const {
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
  } = useArchiveResources({
    resolvedDataSource,
    initialBundle,
    initialReadings,
    initialPronunciations,
    sessionHydrating,
    blockedByPrivateGate,
    capabilities,
  });

  const refreshSession = useArchiveSessionRevocation({
    authActorRef,
    resolvedDataSource,
    initialPrincipalKind: session?.principal_kind ?? null,
    clearCachedArchiveState,
  });

  const pronunciations = useMemo<Readonly<Record<string, Pronunciation>>>(
    () =>
      mergePronunciationLexicons(
        mergePronunciationLexicons(siteConfig.pronunciations, bundle?.pronunciations),
        livePronunciations
      ),
    [siteConfig.pronunciations, bundle?.pronunciations, livePronunciations]
  );

  const status = deriveArchiveStatus({ loading, error, bundle });
  const maps = useMemo(() => buildArchiveEntityMaps(bundle), [bundle]);
  const readableSourceIds = useMemo(
    () => deriveReadableSourceIds(readings, siteConfig.featuredDocumentId),
    [readings, siteConfig.featuredDocumentId]
  );
  const featuredDocumentId = useMemo(
    () => deriveFeaturedDocumentId(readings, siteConfig.featuredDocumentId),
    [readings, siteConfig.featuredDocumentId]
  );

  const loadMediaChecklist = useCallback(async (): Promise<MediaChecklistItem[]> => {
    if (!resolvedDataSource.loadMediaChecklist || capabilities.hasMediaChecklist === false) {
      return [];
    }
    return resolvedDataSource.loadMediaChecklist();
  }, [resolvedDataSource, capabilities.hasMediaChecklist]);

  const adminDataSource = resolvedDataSource.admin ?? null;

  const value = useMemo<ArchiveDataContextValue>(
    () => ({
      siteConfig,
      baseUrl: resolvedBaseUrl,
      dataSource: resolvedDataSource,
      adminDataSource,
      bundle,
      etag,
      loading,
      error,
      status,
      ...maps,
      readings,
      readingsLoading,
      readingsError,
      readableSourceIds,
      featuredDocumentId,
      ensureReadings,
      loadMediaChecklist,
      reloadArchive,
      refreshSession,
      session,
      capabilities,
      authProviders,
      pronunciations,
      setPronunciations,
    }),
    [
      siteConfig,
      resolvedBaseUrl,
      resolvedDataSource,
      adminDataSource,
      bundle,
      etag,
      loading,
      error,
      status,
      maps,
      readings,
      readingsLoading,
      readingsError,
      readableSourceIds,
      featuredDocumentId,
      ensureReadings,
      loadMediaChecklist,
      reloadArchive,
      refreshSession,
      session,
      capabilities,
      authProviders,
      pronunciations,
      setPronunciations,
    ]
  );

  return <ArchiveDataContext.Provider value={value}>{children}</ArchiveDataContext.Provider>;
};

export const ArchiveDataProvider: React.FC<ArchiveDataProviderProps> = ({
  siteConfig,
  loader,
  dataSource,
  baseUrl,
  initialBundle = null,
  initialReadings = null,
  initialAuthState,
  initialPronunciations,
  session: sessionProp,
  capabilities: capabilitiesProp,
  children,
}) => {
  const resolvedBaseUrl = normalizeBaseUrl(baseUrl);
  const resolvedDataSource = useMemo<ArchiveDataSource>(() => {
    if (dataSource) {
      return dataSource;
    }
    if (loader) {
      return wrapLegacyLoader(loader);
    }
    return createStaticArchiveDataSource(resolvedBaseUrl);
  }, [dataSource, loader, resolvedBaseUrl]);

  const normalizedSessionProp = useMemo(() => normalizeSessionProp(sessionProp), [sessionProp]);

  const initialActorOptionsRef = useRef({
    input: {
      dataSource: resolvedDataSource,
      initialSession: sessionProp !== undefined ? normalizedSessionProp : initialAuthState?.session,
      initialCapabilities: sessionProp !== undefined ? undefined : initialAuthState?.capabilities,
      initialAuthProviders: sessionProp !== undefined ? undefined : initialAuthState?.authProviders,
      hasExplicitSession: sessionProp !== undefined,
      capabilitiesOverride: capabilitiesProp,
    },
  });

  return (
    <AuthSessionActorContext.Provider options={initialActorOptionsRef.current}>
      <ArchiveDataProviderInner
        siteConfig={siteConfig}
        resolvedBaseUrl={resolvedBaseUrl}
        resolvedDataSource={resolvedDataSource}
        initialBundle={initialBundle}
        initialReadings={initialReadings}
        initialPronunciations={initialPronunciations}
        sessionProp={sessionProp}
        normalizedSessionProp={normalizedSessionProp}
        capabilitiesProp={capabilitiesProp}
      >
        {children}
      </ArchiveDataProviderInner>
    </AuthSessionActorContext.Provider>
  );
};

export function useOptionalArchiveData(): ArchiveDataContextValue | null {
  return useContext(ArchiveDataContext);
}

export function useArchiveData(): ArchiveDataContextValue {
  const ctx = useContext(ArchiveDataContext);
  if (!ctx) {
    throw new Error('useArchiveData must be used inside ArchiveDataProvider');
  }
  return ctx;
}
