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
import { createContext, useCallback, useMemo } from 'react';
import {
  buildArchiveEntityMaps,
  deriveFeaturedDocumentId,
  deriveReadableSourceIds,
} from './archiveDataDerivations.js';
import type { ArchiveCapabilities, ArchiveSession } from './archiveDataHelpers.js';
import type { UseArchiveResourcesResult } from './useArchiveResources.js';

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
  signOut: () => void;
  signingOut: boolean;
  session: ArchiveSessionState | null;
  capabilities: CoreArchiveCapabilities;
  authProviders: ArchiveAuthProviders;
  pronunciations: Readonly<Record<string, Pronunciation>>;
  setPronunciations: (next: Record<string, Pronunciation>) => void;
}

export interface InitialAuthState {
  readonly session: ArchiveSessionState;
  readonly capabilities: CoreArchiveCapabilities;
  readonly authProviders?: ArchiveAuthProviders | undefined;
}

export interface ArchiveDataProviderInnerProps {
  siteConfig: KinloomSiteConfig;
  resolvedBaseUrl: string;
  resolvedDataSource: ArchiveDataSource;
  initialBundle: ArchiveBundle | null;
  initialReadings: ReadingsBundle | null;
  initialAuthState: InitialAuthState | undefined;
  initialPronunciations: Readonly<Record<string, Pronunciation>> | undefined;
  sessionProp: ArchiveSession | null | undefined;
  normalizedSessionProp: ArchiveSessionState | null;
  capabilitiesProp: Partial<ArchiveCapabilities> | undefined;
  children: React.ReactNode;
}

export const ArchiveDataContext = createContext<ArchiveDataContextValue | null>(null);
export const AuthActorRefContext = createContext<unknown>(null);

const EMPTY_PRONUNCIATIONS: Readonly<Record<string, Pronunciation>> = {};

function hasLexiconEntries(lexicon: Readonly<Record<string, Pronunciation>> | null | undefined): boolean {
  if (!lexicon) {
    return false;
  }
  for (const _ in lexicon) {
    return true;
  }
  return false;
}

export function useAssembleArchiveDataContextValue(params: {
  readonly siteConfig: KinloomSiteConfig;
  readonly resolvedBaseUrl: string;
  readonly resolvedDataSource: ArchiveDataSource;
  readonly resources: UseArchiveResourcesResult;
  readonly session: ArchiveSessionState | null;
  readonly capabilities: CoreArchiveCapabilities;
  readonly authProviders: ArchiveAuthProviders;
  readonly refreshSession: () => Promise<void>;
  readonly signOut: () => void;
  readonly signingOut: boolean;
}): ArchiveDataContextValue {
  const {
    siteConfig,
    resolvedBaseUrl,
    resolvedDataSource,
    resources,
    session,
    capabilities,
    authProviders,
    refreshSession,
    signOut,
    signingOut,
  } = params;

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
  } = resources;

  const pronunciations = useMemo<Readonly<Record<string, Pronunciation>>>(() => {
    const hasSite = hasLexiconEntries(siteConfig.pronunciations);
    const hasBundle = hasLexiconEntries(bundle?.pronunciations);
    const hasLive = hasLexiconEntries(livePronunciations);
    if (!hasSite && !hasBundle && !hasLive) {
      return EMPTY_PRONUNCIATIONS;
    }
    return mergePronunciationLexicons(
      mergePronunciationLexicons(siteConfig.pronunciations, bundle?.pronunciations),
      livePronunciations
    );
  }, [siteConfig.pronunciations, bundle?.pronunciations, livePronunciations]);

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

  return useMemo<ArchiveDataContextValue>(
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
      signOut,
      signingOut,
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
      signOut,
      signingOut,
      session,
      capabilities,
      authProviders,
      pronunciations,
      setPronunciations,
    ]
  );
}
