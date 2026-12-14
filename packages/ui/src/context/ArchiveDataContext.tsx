import type {
  ArchiveAuthProviders,
  ArchiveBundle,
  ArchiveDataSource,
  ArchiveSessionState,
  KinloomSiteConfig,
  Pronunciation,
  ReadingsBundle,
} from '@kinloom/core';
import type React from 'react';
import { Suspense, useContext, useMemo } from 'react';
import { createStaticArchiveDataSource, StaticDemoDataSource } from '../adapters/staticDemoDataSource.js';
import { lazyImport } from '../components/lazyImport.js';
import {
  ArchiveDataContext,
  type ArchiveDataContextValue,
  type ArchiveDataProviderInnerProps,
  type InitialAuthState,
  useAssembleArchiveDataContextValue,
} from './archiveDataContextCore.js';
import {
  type ArchiveCapabilities,
  type ArchiveDataLoader,
  type ArchiveSession,
  createStaticArchiveLoader,
  normalizeBaseUrl,
  normalizeCapabilities,
  normalizeSessionProp,
  wrapLegacyLoader,
} from './archiveDataHelpers.js';
import { useArchiveResources } from './useArchiveResources.js';

export type {
  ArchiveCapabilities,
  ArchiveDataContextValue,
  ArchiveDataLoader,
  ArchiveSession,
  InitialAuthState,
};
export { createStaticArchiveLoader };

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

const STATIC_ANONYMOUS_SESSION: ArchiveSessionState = {
  authenticated: false,
  principal_kind: 'anonymous',
};

const STATIC_AUTH_PROVIDERS: ArchiveAuthProviders = {
  google: false,
  magicLink: false,
};

const NOOP_REFRESH_SESSION = async (): Promise<void> => {};
const NOOP_SIGN_OUT = (): void => {};

function isAuthCapableDataSource(dataSource: ArchiveDataSource): boolean {
  if (dataSource instanceof StaticDemoDataSource) {
    return false;
  }
  return Boolean(dataSource.getSession || dataSource.requestMagicLink || dataSource.logout);
}

function deriveStaticSession(normalizedSessionProp: ArchiveSessionState | null): ArchiveSessionState {
  if (!normalizedSessionProp) {
    return STATIC_ANONYMOUS_SESSION;
  }
  if (normalizedSessionProp.authenticated && normalizedSessionProp.principal_kind === 'user') {
    const role =
      normalizedSessionProp.role === 'admin'
        ? 'admin'
        : normalizedSessionProp.role === 'viewer'
          ? 'viewer'
          : 'editor';
    return {
      authenticated: true,
      principal_kind: 'user',
      ...(normalizedSessionProp.email ? { email: normalizedSessionProp.email } : {}),
      ...(normalizedSessionProp.displayName ? { displayName: normalizedSessionProp.displayName } : {}),
      role,
    };
  }
  if (normalizedSessionProp.principal_kind === 'invite_viewer') {
    return {
      authenticated: false,
      principal_kind: 'invite_viewer',
      role: 'viewer',
      ...(normalizedSessionProp.inviteLabel ? { inviteLabel: normalizedSessionProp.inviteLabel } : {}),
    };
  }
  return STATIC_ANONYMOUS_SESSION;
}

const StaticArchiveDataProviderInner: React.FC<ArchiveDataProviderInnerProps> = ({
  siteConfig,
  resolvedBaseUrl,
  resolvedDataSource,
  initialBundle,
  initialReadings,
  initialPronunciations,
  normalizedSessionProp,
  capabilitiesProp,
  children,
}) => {
  const session = useMemo(() => deriveStaticSession(normalizedSessionProp), [normalizedSessionProp]);
  const capabilities = useMemo(
    () => normalizeCapabilities(capabilitiesProp, session),
    [capabilitiesProp, session]
  );

  const resources = useArchiveResources({
    resolvedDataSource,
    initialBundle,
    initialReadings,
    initialPronunciations,
    sessionHydrating: false,
    blockedByPrivateGate: false,
    capabilities,
  });

  const value = useAssembleArchiveDataContextValue({
    siteConfig,
    resolvedBaseUrl,
    resolvedDataSource,
    resources,
    session,
    capabilities,
    authProviders: STATIC_AUTH_PROVIDERS,
    refreshSession: NOOP_REFRESH_SESSION,
    signOut: NOOP_SIGN_OUT,
    signingOut: false,
  });

  return <ArchiveDataContext.Provider value={value}>{children}</ArchiveDataContext.Provider>;
};

const LazyAuthCapableArchiveDataProvider = lazyImport(async () => {
  const module = await import('./AuthCapableArchiveDataProvider.js');
  return { default: module.AuthCapableArchiveDataProvider };
});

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

  const innerProps: ArchiveDataProviderInnerProps = {
    siteConfig,
    resolvedBaseUrl,
    resolvedDataSource,
    initialBundle,
    initialReadings,
    initialAuthState,
    initialPronunciations,
    sessionProp,
    normalizedSessionProp,
    capabilitiesProp,
    children,
  };

  if (!isAuthCapableDataSource(resolvedDataSource)) {
    return <StaticArchiveDataProviderInner {...innerProps} />;
  }

  return (
    <Suspense fallback={null}>
      <LazyAuthCapableArchiveDataProvider {...innerProps} />
    </Suspense>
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
