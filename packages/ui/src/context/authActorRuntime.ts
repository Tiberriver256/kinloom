import type {
  ArchiveAuthProviders,
  ArchiveDataSource,
  ArchiveSessionState,
  ArchiveCapabilities as CoreArchiveCapabilities,
} from '@kinloom/core';
import { type ActorRefFrom, createActor, fromPromise, type SnapshotFrom } from 'xstate';
import { hydrateOutcomeFromSession } from '../machines/authSession/actors.js';
import {
  type AuthSessionInput,
  authSessionMachine,
  deriveSessionFromAuthSnapshot,
} from '../machines/authSessionMachine.js';
import type { ArchiveCapabilities, ArchiveSession } from './archiveDataHelpers.js';

export type AuthSessionActorRef = ActorRefFrom<typeof authSessionMachine>;
export type AuthSessionSnapshot = SnapshotFrom<typeof authSessionMachine>;
export type PrefetchedSessionPromise = ReturnType<NonNullable<ArchiveDataSource['getSession']>>;

export interface AuthDerivedState {
  readonly actor: AuthSessionActorRef;
  readonly session: ArchiveSessionState | null;
  readonly capabilities: CoreArchiveCapabilities;
  readonly authProviders: ArchiveAuthProviders;
  readonly sessionHydrating: boolean;
  readonly blockedByPrivateGate: boolean;
  readonly signingOut: boolean;
}

export interface AuthSessionController {
  readonly actor: AuthSessionActorRef;
  readonly syncDataSource: (dataSource: ArchiveDataSource, hasExplicitSession: boolean) => void;
  readonly syncSessionProp: (
    hasExplicitSession: boolean,
    normalizedSession: ArchiveSessionState | null,
    dataSource: ArchiveDataSource
  ) => void;
  readonly syncCapabilitiesOverride: (capabilities: Partial<ArchiveCapabilities> | undefined) => void;
  readonly refreshSession: (dataSource: ArchiveDataSource) => Promise<void>;
  readonly signOut: () => void;
  readonly stop: () => void;
}

function computeDerived(
  actor: AuthSessionActorRef,
  snapshot: AuthSessionSnapshot,
  dataSource: ArchiveDataSource,
  hasExplicitSession: boolean
): AuthDerivedState {
  const derived = deriveSessionFromAuthSnapshot(snapshot);
  const session: ArchiveSessionState | null = snapshot.matches('hydrating') ? null : derived.session;
  const hasSessionLoader = Boolean(dataSource.getSession);
  const sessionHydrating = hasSessionLoader && !hasExplicitSession && snapshot.matches('hydrating');
  const blockedByPrivateGate =
    hasSessionLoader &&
    session?.principal_kind === 'anonymous' &&
    derived.capabilities.canReadArchive === false;
  return {
    actor,
    session,
    capabilities: derived.capabilities,
    authProviders: derived.authProviders,
    sessionHydrating,
    blockedByPrivateGate,
    signingOut: snapshot.matches('signingOut'),
  };
}

export function createAuthSessionController(params: {
  readonly input: AuthSessionInput;
  readonly prefetchedSessionPromise?: PrefetchedSessionPromise | undefined;
  readonly initialPrincipalKind: ArchiveSessionState['principal_kind'] | null;
  readonly getLatestProps: () => {
    readonly resolvedDataSource: ArchiveDataSource;
    readonly sessionProp: ArchiveSession | null | undefined;
    readonly clearCachedArchiveState: () => void;
  };
  readonly onStateChange: (next: AuthDerivedState) => void;
}): AuthSessionController {
  const { input, getLatestProps, onStateChange } = params;
  let prevPrincipalKind = params.initialPrincipalKind;
  let pendingPrefetch = params.prefetchedSessionPromise ?? null;
  const machine = pendingPrefetch
    ? authSessionMachine.provide({
        actors: {
          hydrateSession: fromPromise(async ({ input: actorInput }) => {
            const prefetched = pendingPrefetch;
            pendingPrefetch = null;
            const res = prefetched
              ? await prefetched
              : actorInput.dataSource?.getSession
                ? await actorInput.dataSource.getSession()
                : null;
            return res
              ? hydrateOutcomeFromSession(res.session, {
                  capabilities: res.capabilities,
                  authProviders: res.authProviders,
                })
              : { kind: 'anonymous' };
          }),
        },
      })
    : authSessionMachine;
  const actor = createActor(machine, { input });

  const emit = (snap: AuthSessionSnapshot): void => {
    const latest = getLatestProps();
    const nextState = computeDerived(
      actor,
      snap,
      latest.resolvedDataSource,
      latest.sessionProp !== undefined
    );
    onStateChange(nextState);
    const nextKind = nextState.session?.principal_kind ?? null;
    const priorKind = prevPrincipalKind;
    if (nextKind !== null) {
      prevPrincipalKind = nextKind;
    }
    if ((priorKind === 'user' || priorKind === 'invite_viewer') && nextKind === 'anonymous') {
      latest.clearCachedArchiveState();
    }
  };

  const subscription = actor.subscribe(emit);
  actor.start();
  emit(actor.getSnapshot());

  return {
    actor,
    syncDataSource(dataSource, hasExplicitSession) {
      actor.send({ type: 'SYNC_DATA_SOURCE', dataSource });
      if (!hasExplicitSession && dataSource.getSession) {
        actor.send({ type: 'REFRESH_SESSION' });
      }
    },
    syncSessionProp(hasExplicitSession, normalizedSession, dataSource) {
      if (hasExplicitSession) {
        actor.send({ type: 'SYNC_EXPLICIT_SESSION', session: normalizedSession });
      } else if (dataSource.getSession) {
        actor.send({ type: 'REFRESH_SESSION' });
      }
    },
    syncCapabilitiesOverride(capabilities) {
      actor.send({ type: 'SYNC_CAPABILITIES_OVERRIDE', capabilities });
    },
    async refreshSession(dataSource) {
      if (!dataSource.getSession) {
        return;
      }
      await new Promise<void>((resolve) => {
        let sawHydrating = false;
        const finish = (snap: AuthSessionSnapshot): void => {
          sub.unsubscribe();
          if (deriveSessionFromAuthSnapshot(snap).session.principal_kind === 'anonymous') {
            getLatestProps().clearCachedArchiveState();
          }
          resolve();
        };
        const sub = actor.subscribe((snap) => {
          if (snap.matches('hydrating')) {
            sawHydrating = true;
            return;
          }
          if (sawHydrating) {
            finish(snap);
          }
        });
        actor.send({ type: 'REFRESH_SESSION' });
        const current = actor.getSnapshot();
        if (!current.matches('hydrating')) {
          finish(current);
        }
      });
    },
    signOut() {
      actor.send({ type: 'SIGN_OUT' });
    },
    stop() {
      subscription.unsubscribe();
      actor.stop();
    },
  };
}
