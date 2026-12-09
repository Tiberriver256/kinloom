import type {
  ArchiveAuthProviders,
  ArchiveDataSource,
  ArchiveSessionState,
  ArchiveCapabilities as CoreArchiveCapabilities,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArchiveDataContext,
  type ArchiveDataProviderInnerProps,
  AuthActorRefContext,
  useAssembleArchiveDataContextValue,
} from './archiveDataContextCore.js';
import { type ArchiveCapabilities, normalizeCapabilities } from './archiveDataHelpers.js';
import type { AuthDerivedState, AuthSessionController } from './authActorRuntime.js';
import { useArchiveResources } from './useArchiveResources.js';

type AuthActorRuntimeModule = typeof import('./authActorRuntime.js');

interface EarlyHydratedAuth {
  readonly session: ArchiveSessionState;
  readonly capabilities: CoreArchiveCapabilities;
  readonly authProviders: ArchiveAuthProviders;
}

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

function buildEarlyHydratedAuth(
  session: ArchiveSessionState,
  capabilitiesProp: Partial<ArchiveCapabilities> | undefined,
  serverCapabilities: CoreArchiveCapabilities | undefined,
  serverAuthProviders: ArchiveAuthProviders | undefined,
  dataSource: ArchiveDataSource
): EarlyHydratedAuth {
  return {
    session,
    capabilities: capabilitiesProp
      ? normalizeCapabilities(capabilitiesProp, session)
      : (serverCapabilities ?? normalizeCapabilities(undefined, session)),
    authProviders: serverAuthProviders ?? {
      google: false,
      magicLink: Boolean(dataSource.requestMagicLink),
    },
  };
}

interface ResolvedEffectiveAuth {
  readonly session: ArchiveSessionState | null;
  readonly capabilities: CoreArchiveCapabilities;
  readonly authProviders: ArchiveAuthProviders;
  readonly sessionHydrating: boolean;
  readonly blockedByPrivateGate: boolean;
}

function resolveEffectiveAuthState(params: {
  readonly authState: AuthDerivedState | null;
  readonly earlyHydrated: EarlyHydratedAuth | null;
  readonly sessionProp: ArchiveDataProviderInnerProps['sessionProp'];
  readonly normalizedSessionProp: ArchiveSessionState | null;
  readonly capabilitiesProp: Partial<ArchiveCapabilities> | undefined;
  readonly dataSource: ArchiveDataSource;
}): ResolvedEffectiveAuth {
  const { authState, earlyHydrated, sessionProp, normalizedSessionProp, capabilitiesProp, dataSource } =
    params;
  const activeEarly = sessionProp === undefined ? earlyHydrated : null;
  if (authState && (!authState.sessionHydrating || !activeEarly)) {
    return authState;
  }
  if (activeEarly) {
    return {
      session: activeEarly.session,
      capabilities: activeEarly.capabilities,
      authProviders: activeEarly.authProviders,
      sessionHydrating: false,
      blockedByPrivateGate: Boolean(
        dataSource.getSession &&
          activeEarly.session.principal_kind === 'anonymous' &&
          activeEarly.capabilities.canReadArchive === false
      ),
    };
  }
  const fallbackSession: ArchiveSessionState | null =
    sessionProp !== undefined
      ? (normalizedSessionProp ?? ANONYMOUS_SESSION)
      : dataSource.getSession
        ? null
        : ANONYMOUS_SESSION;
  return {
    session: fallbackSession,
    capabilities: normalizeCapabilities(capabilitiesProp, fallbackSession),
    authProviders: { google: false, magicLink: Boolean(dataSource.requestMagicLink) },
    sessionHydrating: Boolean(dataSource.getSession && sessionProp === undefined),
    blockedByPrivateGate: false,
  };
}

async function resolvePrefetchedAuth(
  prefetchedPromise: ReturnType<NonNullable<ArchiveDataSource['getSession']>>,
  getLatest: () => {
    readonly capabilitiesProp: Partial<ArchiveCapabilities> | undefined;
    readonly resolvedDataSource: ArchiveDataSource;
  }
): Promise<EarlyHydratedAuth> {
  try {
    const res = await prefetchedPromise;
    const latest = getLatest();
    return buildEarlyHydratedAuth(
      res.session,
      latest.capabilitiesProp,
      res.capabilities,
      res.authProviders,
      latest.resolvedDataSource
    );
  } catch {
    const latest = getLatest();
    return buildEarlyHydratedAuth(
      ANONYMOUS_SESSION,
      latest.capabilitiesProp,
      undefined,
      undefined,
      latest.resolvedDataSource
    );
  }
}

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
  const [earlyHydrated, setEarlyHydrated] = useState<EarlyHydratedAuth | null>(null);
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
    const latestOnMount = latestRef.current;
    const prefetchedSessionPromise =
      !cachedAuthRuntime &&
      latestOnMount.sessionProp === undefined &&
      latestOnMount.resolvedDataSource.getSession
        ? latestOnMount.resolvedDataSource.getSession()
        : null;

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
        ...(prefetchedSessionPromise ? { prefetchedSessionPromise } : {}),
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

    if (prefetchedSessionPromise) {
      void resolvePrefetchedAuth(prefetchedSessionPromise, () => latestRef.current).then((resolved) => {
        if (!cancelled) {
          setEarlyHydrated(resolved);
        }
      });
    }

    if (cachedAuthRuntime) {
      mount(cachedAuthRuntime);
    } else {
      void (async () => {
        try {
          const runtime = await loadAuthActorRuntime();
          mount(runtime);
        } catch {
          // Ignore lazy-load failures during unmount/test teardown; earlyHydrated or fallback remains active.
        }
      })();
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

  const effective = useMemo(
    () =>
      resolveEffectiveAuthState({
        authState,
        earlyHydrated,
        sessionProp,
        normalizedSessionProp,
        capabilitiesProp,
        dataSource: resolvedDataSource,
      }),
    [authState, earlyHydrated, sessionProp, normalizedSessionProp, capabilitiesProp, resolvedDataSource]
  );

  const resources = useArchiveResources({
    resolvedDataSource,
    initialBundle,
    initialReadings,
    sessionHydrating: effective.sessionHydrating,
    blockedByPrivateGate: effective.blockedByPrivateGate,
    capabilities: effective.capabilities,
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
    session: effective.session,
    capabilities: effective.capabilities,
    authProviders: effective.authProviders,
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
