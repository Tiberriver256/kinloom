import type { ChecklistVisibility, OnboardingSessionResponse } from '@kinloom/core';
import type React from 'react';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { lazyImport } from '../components/lazyImport.js';
import type { OnboardingClientSignal } from '../lib/onboardingStorage.js';
import { readTutorialQueryParam } from '../lib/tutorialQueryParam.js';
import type { KinloomOnboardingContext } from '../plugins/types.js';
import { useArchiveData } from './ArchiveDataContext.js';
import type { OnboardingRuntimeStore, PendingOnboardingAction } from './OnboardingRuntimeProvider.js';
import {
  type CloseTutorialOptions,
  createEmptyChecklist,
  createEmptyTutorialCatalog,
  EMPTY_STRING_SET,
  OnboardingContext,
  type OnboardingContextValue,
  type OpenTutorialOptions,
  resolveShellOnboardingRole,
  SHELL_DEFAULT_ONBOARDING_STATE,
  type TutorialLauncher,
} from './onboardingContextCore.js';

function createOnboardingRuntimeStore(): OnboardingRuntimeStore {
  let current: OnboardingContextValue | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => current,
    publish: (value) => {
      if (current === value) {
        return;
      }
      current = value;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

const LazyOnboardingRuntimeBridge = lazyImport(async () => {
  const module = await import('./OnboardingRuntimeProvider.js');
  return { default: module.OnboardingRuntimeBridge };
});

function hasTutorialQueryInWindow(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return readTutorialQueryParam(window.location.search) !== null;
}

function shouldHydrateImmediately(
  initialOnboarding: OnboardingSessionResponse | undefined,
  isAuthenticatedUser: boolean
): boolean {
  return initialOnboarding !== undefined || isAuthenticatedUser || hasTutorialQueryInWindow();
}

function scheduleIdleHydration(onIdle: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof win.requestIdleCallback === 'function') {
    const id = win.requestIdleCallback(onIdle, { timeout: 1500 });
    return () => {
      win.cancelIdleCallback?.(id);
    };
  }
  let cancelled = false;
  queueMicrotask(() => {
    if (!cancelled) {
      onIdle();
    }
  });
  return () => {
    cancelled = true;
  };
}

export const DeferredOnboardingProvider: React.FC<{
  readonly children: React.ReactNode;
  readonly initialOnboarding?: OnboardingSessionResponse | undefined;
}> = ({ children, initialOnboarding }) => {
  const { bundle, siteConfig, baseUrl, session, capabilities } = useArchiveData();
  const isAuthenticatedUser = session?.principal_kind === 'user';
  const role = useMemo(() => resolveShellOnboardingRole(session, capabilities), [session, capabilities]);

  const [runtimeRequested, setRuntimeRequested] = useState<boolean>(() =>
    shouldHydrateImmediately(initialOnboarding, isAuthenticatedUser)
  );
  const [runtimeStore] = useState<OnboardingRuntimeStore>(() => createOnboardingRuntimeStore());
  const runtimeValue = useSyncExternalStore(
    runtimeStore.subscribe,
    runtimeStore.getSnapshot,
    runtimeStore.getSnapshot
  );
  const pendingActionsRef = useRef<PendingOnboardingAction[]>([]);

  const requestRuntime = useCallback((): void => {
    setRuntimeRequested(true);
  }, []);

  useEffect(() => {
    if (runtimeRequested) {
      return undefined;
    }
    if (shouldHydrateImmediately(initialOnboarding, isAuthenticatedUser)) {
      setRuntimeRequested(true);
      return undefined;
    }
    return scheduleIdleHydration(() => {
      setRuntimeRequested(true);
    });
  }, [runtimeRequested, initialOnboarding, isAuthenticatedUser]);

  const dispatchAction = useCallback(
    (run: (ctx: OnboardingContextValue) => void, hydrateNow = true): void => {
      const live = runtimeStore.getSnapshot();
      if (live) {
        run(live);
        return;
      }
      pendingActionsRef.current.push({ kind: 'action', run });
      if (hydrateNow) {
        requestRuntime();
      }
    },
    [runtimeStore, requestRuntime]
  );

  const registerTutorialLauncher = useCallback(
    (launcher: TutorialLauncher): (() => void) => {
      const live = runtimeStore.getSnapshot();
      if (live) {
        return live.registerTutorialLauncher(launcher);
      }
      const state: { cancelled: boolean; unregister: (() => void) | null } = {
        cancelled: false,
        unregister: null,
      };
      pendingActionsRef.current.push({ kind: 'registerLauncher', launcher, state });
      requestRuntime();
      return () => {
        state.cancelled = true;
        state.unregister?.();
      };
    },
    [runtimeStore, requestRuntime]
  );

  const stableActions = useMemo(
    () => ({
      ensureChecklistLoaded: () => dispatchAction((ctx) => ctx.ensureChecklistLoaded()),
      ensureTutorialCatalogLoaded: () => dispatchAction((ctx) => ctx.ensureTutorialCatalogLoaded()),
      completeStep: (stepId: string) => dispatchAction((ctx) => ctx.completeStep(stepId)),
      skipStep: (stepId: string) => dispatchAction((ctx) => ctx.skipStep(stepId)),
      completeChapter: (chapterId: string) => dispatchAction((ctx) => ctx.completeChapter(chapterId)),
      recordSignal: (signal: OnboardingClientSignal) =>
        dispatchAction((ctx) => ctx.recordSignal(signal), false),
      setChecklistVisibility: (visibility: ChecklistVisibility) =>
        dispatchAction((ctx) => ctx.setChecklistVisibility(visibility)),
      dismissChecklist: () => dispatchAction((ctx) => ctx.dismissChecklist()),
      reopenChecklist: () => dispatchAction((ctx) => ctx.reopenChecklist()),
      dismissTutorialModal: () => dispatchAction((ctx) => ctx.dismissTutorialModal()),
      resetProgress: () => dispatchAction((ctx) => ctx.resetProgress()),
      openShortcutsDialog: () => dispatchAction((ctx) => ctx.openShortcutsDialog()),
      closeShortcutsDialog: () => dispatchAction((ctx) => ctx.closeShortcutsDialog()),
      openTutorial: (options?: OpenTutorialOptions) => dispatchAction((ctx) => ctx.openTutorial(options)),
      closeTutorial: (options?: CloseTutorialOptions) => dispatchAction((ctx) => ctx.closeTutorial(options)),
      openGuide: (chapterId?: string) => dispatchAction((ctx) => ctx.openGuide(chapterId)),
      closeGuideDialog: () => dispatchAction((ctx) => ctx.closeGuideDialog()),
      registerTutorialLauncher,
    }),
    [dispatchAction, registerTutorialLauncher]
  );

  const onboardingContext = useMemo<KinloomOnboardingContext>(
    () => ({
      bundle,
      siteConfig,
      baseUrl,
      session,
      capabilities,
      role,
      completedStepIds: EMPTY_STRING_SET,
    }),
    [bundle, siteConfig, baseUrl, session, capabilities, role]
  );

  const checklist = useMemo(() => createEmptyChecklist(role), [role]);
  const tutorialCatalog = useMemo(() => createEmptyTutorialCatalog(role), [role]);

  const contextValue = useMemo<OnboardingContextValue>(
    () =>
      runtimeValue
        ? { ...runtimeValue, ...stableActions }
        : {
            role,
            state: SHELL_DEFAULT_ONBOARDING_STATE,
            hydrated: false,
            isFirstLogin: false,
            shouldAutoOpenTutorialModal: false,
            checklist,
            tutorialCatalog,
            onboardingContext,
            lastAnnouncement: '',
            shortcutsDialogOpen: false,
            guideDialogChapter: null,
            tutorialModalOpen: false,
            activeTutorialChapterId: null,
            tutorialAutoOpened: false,
            hasTutorialLauncher: false,
            ...stableActions,
          },
    [runtimeValue, role, checklist, tutorialCatalog, onboardingContext, stableActions]
  );

  return (
    <OnboardingContext.Provider value={contextValue}>
      {runtimeRequested && (
        <Suspense fallback={null}>
          <LazyOnboardingRuntimeBridge
            initialOnboarding={initialOnboarding}
            pendingActionsRef={pendingActionsRef}
            store={runtimeStore}
          />
        </Suspense>
      )}
      {children}
    </OnboardingContext.Provider>
  );
};
