import type { ArchiveAuthProviders, ArchiveSessionState } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArchiveDataContext,
  type ArchiveDataProviderInnerProps,
  AuthActorRefContext,
  useAssembleArchiveDataContextValue,
} from './archiveDataContextCore.js';
import { normalizeCapabilities } from './archiveDataHelpers.js';
import type { AuthDerivedState, AuthSessionController } from './authActorRuntime.js';
import { useArchiveResources } from './useArchiveResources.js';

type AuthActorRuntimeModule = typeof import('./authActorRuntime.js');

let cachedAuthRuntime: AuthActorRuntimeModule | null = null;
let authRuntimePromise: Promise<AuthActorRuntimeModule> | null = null;

function loadAuthActorRuntime(): Promise<AuthActorRuntimeModule> {
  if (cachedAuthRuntime) {
    return Promise.resolve(cachedAuthRuntime);
  }
  if (!authRuntimePromise) {
    authRuntimePromise = import('./authActorRuntime.js').then((mod) => {
      cachedAuthRuntime = mod;
      return mod;
    });
  }
  return authRuntimePromise;
}

const ANONYMOUS_SESSION: ArchiveSessionState = {
  authenticated: false,
  principal_kind: 'anonymous',
};

export const AuthCapableArchiveDataProvider: React.FC<ArchiveDataProviderInnerProps> = ({
  siteConfig,
  resolvedBaseUrl,
  resolvedDataSource,
  initialBundle,
  initialReadings,
  sessionProp,
  normalizedSessionProp,
  capabilitiesProp,
  children,
}) => {
  const [authState, setAuthState] = useState<AuthDerivedState | null>(null);
  const controllerRef = useRef<AuthSessionController | null>(null);
  const pendingSignOutRef = useRef(false);
  const latestRef = useRef({
    resolvedDataSource,
    sessionProp,
    normalizedSessionProp,
    capabilitiesProp,
    clearCachedArchiveState: () => {},
  });
  latestRef.current.resolvedDataSource = resolvedDataSource;
  latestRef.current.sessionProp = sessionProp;
  latestRef.current.normalizedSessionProp = normalizedSessionProp;
  latestRef.current.capabilitiesProp = capabilitiesProp;

  const prevDataSourceRef = useRef(resolvedDataSource);
  const prevSessionPropRef = useRef(sessionProp);
  const prevCapabilitiesPropRef = useRef(capabilitiesProp);

  useEffect(() => {
    let cancelled = false;
    let activeController: AuthSessionController | null = null;

    const mount = (runtime: AuthActorRuntimeModule): void => {
      if (cancelled) {
        return;
      }
      const latest = latestRef.current;
      activeController = runtime.createAuthSessionController({
        input: {
          dataSource: latest.resolvedDataSource,
          initialSession: latest.normalizedSessionProp,
          hasExplicitSession: latest.sessionProp !== undefined,
          capabilitiesOverride: latest.capabilitiesProp,
        },
        initialPrincipalKind: latest.normalizedSessionProp?.principal_kind ?? null,
        getLatestProps: () => latestRef.current,
        onStateChange: (next) => {
          if (!cancelled) {
            setAuthState(next);
          }
        },
      });
      controllerRef.current = activeController;
      if (pendingSignOutRef.current) {
        pendingSignOutRef.current = false;
        activeController.signOut();
      }
    };

    if (cachedAuthRuntime) {
      mount(cachedAuthRuntime);
    } else {
      void loadAuthActorRuntime().then(mount);
    }

    return () => {
      cancelled = true;
      activeController?.stop();
      if (controllerRef.current === activeController) {
        controllerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (controllerRef.current && prevDataSourceRef.current !== resolvedDataSource) {
      prevDataSourceRef.current = resolvedDataSource;
      controllerRef.current.syncDataSource(resolvedDataSource, sessionProp !== undefined);
    }
  }, [resolvedDataSource, sessionProp, authState?.actor]);

  useEffect(() => {
    if (controllerRef.current && prevSessionPropRef.current !== sessionProp) {
      prevSessionPropRef.current = sessionProp;
      controllerRef.current.syncSessionProp(
        sessionProp !== undefined,
        normalizedSessionProp,
        resolvedDataSource
      );
    }
  }, [sessionProp, normalizedSessionProp, resolvedDataSource, authState?.actor]);

  useEffect(() => {
    if (controllerRef.current && prevCapabilitiesPropRef.current !== capabilitiesProp) {
      prevCapabilitiesPropRef.current = capabilitiesProp;
      controllerRef.current.syncCapabilitiesOverride(capabilitiesProp);
    }
  }, [capabilitiesProp, authState?.actor]);

  const fallbackSession: ArchiveSessionState | null =
    sessionProp !== undefined
      ? (normalizedSessionProp ?? ANONYMOUS_SESSION)
      : resolvedDataSource.getSession
        ? null
        : ANONYMOUS_SESSION;
  const session = authState ? authState.session : fallbackSession;
  const capabilities = useMemo(
    () => (authState ? authState.capabilities : normalizeCapabilities(capabilitiesProp, fallbackSession)),
    [authState, capabilitiesProp, fallbackSession]
  );
  const authProviders = useMemo<ArchiveAuthProviders>(
    () =>
      authState
        ? authState.authProviders
        : { google: false, magicLink: Boolean(resolvedDataSource.requestMagicLink) },
    [authState, resolvedDataSource.requestMagicLink]
  );

  const resources = useArchiveResources({
    resolvedDataSource,
    initialBundle,
    initialReadings,
    sessionHydrating: authState
      ? authState.sessionHydrating
      : Boolean(resolvedDataSource.getSession && sessionProp === undefined),
    blockedByPrivateGate: authState ? authState.blockedByPrivateGate : false,
    capabilities,
  });

  latestRef.current.clearCachedArchiveState = resources.clearCachedArchiveState;

  const refreshSession = useCallback(async (): Promise<void> => {
    if (!resolvedDataSource.getSession) {
      return;
    }
    await loadAuthActorRuntime();
    await controllerRef.current?.refreshSession(resolvedDataSource);
  }, [resolvedDataSource]);

  const signOut = useCallback((): void => {
    if (controllerRef.current) {
      controllerRef.current.signOut();
      return;
    }
    pendingSignOutRef.current = true;
    void loadAuthActorRuntime();
  }, []);

  const value = useAssembleArchiveDataContextValue({
    siteConfig,
    resolvedBaseUrl,
    resolvedDataSource,
    resources,
    session,
    capabilities,
    authProviders,
    refreshSession,
    signOut,
    signingOut: authState?.signingOut ?? false,
  });

  return (
    <AuthActorRefContext.Provider value={authState?.actor ?? null}>
      <ArchiveDataContext.Provider value={value}>{children}</ArchiveDataContext.Provider>
    </AuthActorRefContext.Provider>
  );
};
