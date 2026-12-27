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
  type InitialAuthState,
  useAssembleArchiveDataContextValue,
} from './archiveDataContextCore.js';
import { type ArchiveCapabilities, normalizeCapabilities } from './archiveDataHelpers.js';
import type { AuthDerivedState, AuthSessionController } from './authActorRuntime.js';
import {
  clearPersistedArchiveCacheIfSupported,
  deriveArchivePrincipalKey,
  useArchiveResources,
} from './useArchiveResources.js';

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
  readonly initialAuthState: InitialAuthState | undefined;
  readonly sessionProp: ArchiveDataProviderInnerProps['sessionProp'];
  readonly normalizedSessionProp: ArchiveSessionState | null;
  readonly capabilitiesProp: Partial<ArchiveCapabilities> | undefined;
  readonly dataSource: ArchiveDataSource;
}): ResolvedEffectiveAuth {
  const {
    authState,
    earlyHydrated,
    initialAuthState,
    sessionProp,
    normalizedSessionProp,
    capabilitiesProp,
    dataSource,
  } = params;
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
  if (sessionProp === undefined && initialAuthState !== undefined) {
    const preHydrated = buildEarlyHydratedAuth(
      initialAuthState.session,
      capabilitiesProp,
      initialAuthState.capabilities,
      initialAuthState.authProviders,
      dataSource
    );
    return {
      session: preHydrated.session,
      capabilities: preHydrated.capabilities,
      authProviders: preHydrated.authProviders,
      sessionHydrating: false,
      blockedByPrivateGate: Boolean(
        dataSource.getSession &&
          preHydrated.session.principal_kind === 'anonymous' &&
          preHydrated.capabilities.canReadArchive === false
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
  initialAuthState,
  initialPronunciations,
  sessionProp,
  normalizedSessionProp,
  capabilitiesProp,
  children,
}) => {
  const [authState, setAuthState] = useState<AuthDerivedState | null>(null);
  const [earlyHydrated, setEarlyHydrated] = useState<EarlyHydratedAuth | null>(null);
  const controllerRef = useRef<AuthSessionController | null>(null);
  const pendingSignOutRef = useRef(false);
  const latestPrefetchRef = useRef<{
    readonly dataSource: ArchiveDataSource;
    readonly promise: ReturnType<NonNullable<ArchiveDataSource['getSession']>>;
  } | null>(null);
  const latestRef = useRef({
    resolvedDataSource,
    initialAuthState,
    sessionProp,
    normalizedSessionProp,
    capabilitiesProp,
    clearCachedArchiveState: () => {},
  });
  latestRef.current.resolvedDataSource = resolvedDataSource;
  latestRef.current.initialAuthState = initialAuthState;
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
    const mountDataSource = latestOnMount.resolvedDataSource;
    const prefetchedSessionPromise =
      !cachedAuthRuntime &&
      latestOnMount.sessionProp === undefined &&
      latestOnMount.initialAuthState === undefined &&
      mountDataSource.getSession
        ? mountDataSource.getSession()
        : null;
    if (prefetchedSessionPromise) {
      latestPrefetchRef.current = {
        dataSource: mountDataSource,
        promise: prefetchedSessionPromise,
      };
    }

    const mount = (runtime: AuthActorRuntimeModule): void => {
      if (cancelled) {
        return;
      }
      const latest = latestRef.current;
      const hasExplicitSession = latest.sessionProp !== undefined;
      const initialSession = hasExplicitSession
        ? latest.normalizedSessionProp
        : latest.initialAuthState?.session;
      const matchingPrefetch =
        !hasExplicitSession && latestPrefetchRef.current?.dataSource === latest.resolvedDataSource
          ? latestPrefetchRef.current.promise
          : undefined;
      prevDataSourceRef.current = latest.resolvedDataSource;
      prevSessionPropRef.current = latest.sessionProp;
      prevCapabilitiesPropRef.current = latest.capabilitiesProp;
      activeController = runtime.createAuthSessionController({
        input: {
          dataSource: latest.resolvedDataSource,
          initialSession,
          initialCapabilities: hasExplicitSession ? undefined : latest.initialAuthState?.capabilities,
          initialAuthProviders: hasExplicitSession ? undefined : latest.initialAuthState?.authProviders,
          hasExplicitSession,
          capabilitiesOverride: latest.capabilitiesProp,
        },
        ...(matchingPrefetch ? { prefetchedSessionPromise: matchingPrefetch } : {}),
        initialPrincipalKind: initialSession?.principal_kind ?? null,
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
        if (!cancelled && latestPrefetchRef.current?.promise === prefetchedSessionPromise) {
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
    if (prevDataSourceRef.current === resolvedDataSource) {
      return undefined;
    }
    if (controllerRef.current) {
      prevDataSourceRef.current = resolvedDataSource;
      controllerRef.current.syncDataSource(resolvedDataSource, sessionProp !== undefined);
      return undefined;
    }
    if (sessionProp !== undefined || !resolvedDataSource.getSession) {
      return undefined;
    }
    prevDataSourceRef.current = resolvedDataSource;
    let cancelled = false;
    const nextPromise = resolvedDataSource.getSession();
    latestPrefetchRef.current = {
      dataSource: resolvedDataSource,
      promise: nextPromise,
    };
    void resolvePrefetchedAuth(nextPromise, () => latestRef.current).then((resolved) => {
      if (!cancelled && latestPrefetchRef.current?.promise === nextPromise) {
        setEarlyHydrated(resolved);
      }
    });
    return () => {
      cancelled = true;
    };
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
        initialAuthState,
        sessionProp,
        normalizedSessionProp,
        capabilitiesProp,
        dataSource: resolvedDataSource,
      }),
    [
      authState,
      earlyHydrated,
      initialAuthState,
      sessionProp,
      normalizedSessionProp,
      capabilitiesProp,
      resolvedDataSource,
    ]
  );

  const principalKey = useMemo(() => deriveArchivePrincipalKey(effective), [effective]);

  const resources = useArchiveResources({
    resolvedDataSource,
    initialBundle,
    initialReadings,
    initialPronunciations,
    sessionHydrating: effective.sessionHydrating,
    blockedByPrivateGate: effective.blockedByPrivateGate,
    capabilities: effective.capabilities,
    principalKey,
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
    clearPersistedArchiveCacheIfSupported(resolvedDataSource);
    void import('../browser/shareIntakeStore.js')
      .then((module) => module.clearShareIntakeStore())
      .catch(() => {})
      .finally(() => {
        if (controllerRef.current) {
          controllerRef.current.signOut();
          return;
        }
        pendingSignOutRef.current = true;
        void loadAuthActorRuntime();
      });
  }, [resolvedDataSource]);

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
