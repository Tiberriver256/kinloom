import type {
  ArchiveAuthProviders,
  ArchiveDataSource,
  ArchiveSessionState,
  ArchiveCapabilities as CoreArchiveCapabilities,
} from '@kinloom/core';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { AuthSessionActorContext, deriveSessionFromAuthSnapshot } from '../machines/authSessionMachine.js';
import type { ArchiveCapabilities, ArchiveSession } from './archiveDataHelpers.js';

export interface UseArchiveAuthSyncParams {
  readonly resolvedDataSource: ArchiveDataSource;
  readonly sessionProp: ArchiveSession | null | undefined;
  readonly normalizedSessionProp: ArchiveSessionState | null;
  readonly capabilitiesProp: Partial<ArchiveCapabilities> | undefined;
}

export interface UseArchiveAuthSyncResult {
  readonly authActorRef: ReturnType<typeof AuthSessionActorContext.useActorRef>;
  readonly session: ArchiveSessionState | null;
  readonly capabilities: CoreArchiveCapabilities;
  readonly authProviders: ArchiveAuthProviders;
  readonly sessionHydrating: boolean;
  readonly blockedByPrivateGate: boolean;
}

export function useArchiveAuthSync({
  resolvedDataSource,
  sessionProp,
  normalizedSessionProp,
  capabilitiesProp,
}: UseArchiveAuthSyncParams): UseArchiveAuthSyncResult {
  const authActorRef = AuthSessionActorContext.useActorRef();
  const authSnapshot = AuthSessionActorContext.useSelector((state) => state);

  const prevDataSourceRef = useRef(resolvedDataSource);
  const prevSessionPropRef = useRef(sessionProp);
  const prevCapabilitiesPropRef = useRef(capabilitiesProp);

  useEffect(() => {
    if (prevDataSourceRef.current !== resolvedDataSource) {
      prevDataSourceRef.current = resolvedDataSource;
      authActorRef.send({ type: 'SYNC_DATA_SOURCE', dataSource: resolvedDataSource });
      if (sessionProp === undefined && resolvedDataSource.getSession) {
        authActorRef.send({ type: 'REFRESH_SESSION' });
      }
    }
  }, [authActorRef, resolvedDataSource, sessionProp]);

  useEffect(() => {
    if (prevSessionPropRef.current !== sessionProp) {
      prevSessionPropRef.current = sessionProp;
      if (sessionProp !== undefined) {
        authActorRef.send({ type: 'SYNC_EXPLICIT_SESSION', session: normalizedSessionProp });
      } else if (resolvedDataSource.getSession) {
        authActorRef.send({ type: 'REFRESH_SESSION' });
      }
    }
  }, [authActorRef, sessionProp, normalizedSessionProp, resolvedDataSource]);

  useEffect(() => {
    if (prevCapabilitiesPropRef.current !== capabilitiesProp) {
      prevCapabilitiesPropRef.current = capabilitiesProp;
      authActorRef.send({ type: 'SYNC_CAPABILITIES_OVERRIDE', capabilities: capabilitiesProp });
    }
  }, [authActorRef, capabilitiesProp]);

  const {
    session: derivedSession,
    capabilities,
    authProviders,
  } = useMemo(() => deriveSessionFromAuthSnapshot(authSnapshot), [authSnapshot]);

  const session: ArchiveSessionState | null = authSnapshot.matches('hydrating') ? null : derivedSession;
  const hasSessionLoader = Boolean(resolvedDataSource.getSession);
  const sessionHydrating = hasSessionLoader && sessionProp === undefined && authSnapshot.matches('hydrating');
  const blockedByPrivateGate =
    hasSessionLoader && session?.principal_kind === 'anonymous' && capabilities.canReadArchive === false;

  return {
    authActorRef,
    session,
    capabilities,
    authProviders,
    sessionHydrating,
    blockedByPrivateGate,
  };
}

export function useArchiveSessionRevocation(params: {
  readonly authActorRef: ReturnType<typeof AuthSessionActorContext.useActorRef>;
  readonly resolvedDataSource: ArchiveDataSource;
  readonly initialPrincipalKind: ArchiveSessionState['principal_kind'] | null;
  readonly clearCachedArchiveState: () => void;
}): () => Promise<void> {
  const { authActorRef, resolvedDataSource, initialPrincipalKind, clearCachedArchiveState } = params;
  const prevPrincipalKindRef = useRef<ArchiveSessionState['principal_kind'] | null>(initialPrincipalKind);

  useEffect(() => {
    const sub = authActorRef.subscribe((snap) => {
      const nextKind = snap.matches('hydrating')
        ? null
        : deriveSessionFromAuthSnapshot(snap).session.principal_kind;
      const prevKind = prevPrincipalKindRef.current;
      if (nextKind !== null) {
        prevPrincipalKindRef.current = nextKind;
      }
      if ((prevKind === 'user' || prevKind === 'invite_viewer') && nextKind === 'anonymous') {
        clearCachedArchiveState();
      }
    });
    return () => {
      sub.unsubscribe();
    };
  }, [authActorRef, clearCachedArchiveState]);

  return useCallback(async (): Promise<void> => {
    if (!resolvedDataSource.getSession) {
      return;
    }
    await new Promise<void>((resolve) => {
      let sawHydrating = false;
      const sub = authActorRef.subscribe((snap) => {
        if (snap.matches('hydrating')) {
          sawHydrating = true;
          return;
        }
        if (sawHydrating) {
          sub.unsubscribe();
          const refreshed = deriveSessionFromAuthSnapshot(snap);
          if (refreshed.session.principal_kind === 'anonymous') {
            clearCachedArchiveState();
          }
          resolve();
        }
      });
      authActorRef.send({ type: 'REFRESH_SESSION' });
      const current = authActorRef.getSnapshot();
      if (!current.matches('hydrating')) {
        sub.unsubscribe();
        const refreshed = deriveSessionFromAuthSnapshot(current);
        if (refreshed.session.principal_kind === 'anonymous') {
          clearCachedArchiveState();
        }
        resolve();
      }
    });
  }, [authActorRef, resolvedDataSource, clearCachedArchiveState]);
}
