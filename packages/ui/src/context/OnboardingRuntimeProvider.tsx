import { type OnboardingSessionResponse, resolveOnboardingRole } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { OnboardingChecklistViewModel } from '../lib/onboardingModel.js';
import {
  createLightweightTutorialCatalog,
  type ResolvedTutorialCatalog,
  resolveTutorialCatalog,
} from '../lib/tutorialModel.js';
import { useKinloomPlugins } from '../plugins/PluginContext.js';
import type { KinloomOnboardingContext, KinloomTutorialContext } from '../plugins/types.js';
import { useArchiveData } from './ArchiveDataContext.js';
import { useOptionalArchiveUi } from './ArchiveUiContext.js';
import {
  createEmptyChecklist,
  OnboardingContext,
  type OnboardingContextValue,
  type TutorialLauncher,
} from './onboardingContextCore.js';
import { useOnboardingDialogs } from './useOnboardingDialogs.js';
import { useOnboardingPersistence } from './useOnboardingPersistence.js';

type OnboardingModelModule = typeof import('../lib/onboardingModel.js');
type CoreTutorialChaptersModule = typeof import('../lib/coreTutorialChapters.js');
type ValidatePluginsModule = typeof import('../plugins/validatePlugins.js');

let cachedOnboardingModel: OnboardingModelModule | null = null;
let onboardingModelPromise: Promise<OnboardingModelModule> | null = null;
let cachedCoreTutorialChapters: CoreTutorialChaptersModule | null = null;
let coreTutorialChaptersPromise: Promise<CoreTutorialChaptersModule> | null = null;
let cachedValidatePlugins: ValidatePluginsModule | null = null;
let validatePluginsPromise: Promise<ValidatePluginsModule> | null = null;

function loadOnboardingModel(): Promise<OnboardingModelModule> {
  if (cachedOnboardingModel) {
    return Promise.resolve(cachedOnboardingModel);
  }
  if (!onboardingModelPromise) {
    onboardingModelPromise = import('../lib/onboardingModel.js').then((mod) => {
      cachedOnboardingModel = mod;
      return mod;
    });
  }
  return onboardingModelPromise;
}

function loadCoreTutorialChapters(): Promise<CoreTutorialChaptersModule> {
  if (cachedCoreTutorialChapters) {
    return Promise.resolve(cachedCoreTutorialChapters);
  }
  if (!coreTutorialChaptersPromise) {
    coreTutorialChaptersPromise = import('../lib/coreTutorialChapters.js').then((mod) => {
      cachedCoreTutorialChapters = mod;
      return mod;
    });
  }
  return coreTutorialChaptersPromise;
}

function loadValidatePlugins(): Promise<ValidatePluginsModule> {
  if (cachedValidatePlugins) {
    return Promise.resolve(cachedValidatePlugins);
  }
  if (!validatePluginsPromise) {
    validatePluginsPromise = import('../plugins/validatePlugins.js').then((mod) => {
      cachedValidatePlugins = mod;
      return mod;
    });
  }
  return validatePluginsPromise;
}

export type PendingOnboardingAction =
  | { readonly kind: 'action'; readonly run: (ctx: OnboardingContextValue) => void }
  | {
      readonly kind: 'registerLauncher';
      readonly launcher: TutorialLauncher;
      readonly state: { cancelled: boolean; unregister: (() => void) | null };
    };

export function useOnboardingRuntime(
  initialOnboarding?: OnboardingSessionResponse | undefined
): OnboardingContextValue {
  const { bundle, siteConfig, baseUrl, session, capabilities, dataSource } = useArchiveData();
  const {
    plugins,
    onboardingSteps: staticPluginSteps,
    tutorialChapters: staticPluginChapters,
  } = useKinloomPlugins();
  const sourceReader = useOptionalArchiveUi()?.sourceReader ?? null;

  const role = useMemo(() => resolveOnboardingRole(session, capabilities), [session, capabilities]);
  const isAuthenticatedUser = session?.principal_kind === 'user';

  const {
    state,
    firstLoginPending,
    hydrated,
    lastAnnouncement,
    stateRef,
    firstLoginPendingRef,
    completeStep,
    skipStep,
    completeChapter,
    recordSignal,
    setChecklistVisibility,
    dismissChecklist,
    reopenChecklist: persistReopenChecklist,
    dismissTutorialModal,
    resetProgress,
  } = useOnboardingPersistence({
    isAuthenticatedUser,
    sessionEmail: session?.email,
    dataSource,
    role,
    initialOnboarding,
  });

  const [onboardingModelMod, setOnboardingModelMod] = useState<OnboardingModelModule | null>(
    () => cachedOnboardingModel
  );
  const [coreChaptersMod, setCoreChaptersMod] = useState<CoreTutorialChaptersModule | null>(
    () => cachedCoreTutorialChapters
  );
  const [validatePluginsMod, setValidatePluginsMod] = useState<ValidatePluginsModule | null>(
    () => cachedValidatePlugins
  );
  const [checklistRequested, setChecklistRequested] = useState<boolean>(false);
  const [tutorialCatalogRequested, setTutorialCatalogRequested] = useState<boolean>(false);

  const ensureChecklistLoaded = useCallback((): void => {
    setChecklistRequested(true);
  }, []);

  const ensureTutorialCatalogLoaded = useCallback((): void => {
    setTutorialCatalogRequested(true);
  }, []);

  const reopenChecklist = useCallback((): void => {
    setChecklistRequested(true);
    persistReopenChecklist();
  }, [persistReopenChecklist]);

  const shouldAutoOpenTutorialModal = firstLoginPending && state.tutorial_modal_dismissed_at === null;
  const needsChecklist = checklistRequested || state.checklist_visibility !== 'dismissed';
  const needsTutorialCatalog = tutorialCatalogRequested || shouldAutoOpenTutorialModal;
  const hasPlugins = plugins.length > 0;

  useEffect(() => {
    if (!needsChecklist) {
      return;
    }
    let cancelled = false;
    if (!onboardingModelMod) {
      void loadOnboardingModel().then((mod) => {
        if (!cancelled) {
          setOnboardingModelMod(mod);
        }
      });
    }
    if (hasPlugins && !validatePluginsMod) {
      void loadValidatePlugins().then((mod) => {
        if (!cancelled) {
          setValidatePluginsMod(mod);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [needsChecklist, onboardingModelMod, hasPlugins, validatePluginsMod]);

  useEffect(() => {
    if (!needsTutorialCatalog) {
      return;
    }
    let cancelled = false;
    if (!coreChaptersMod) {
      void loadCoreTutorialChapters().then((mod) => {
        if (!cancelled) {
          setCoreChaptersMod(mod);
        }
      });
    }
    if (hasPlugins && !validatePluginsMod) {
      void loadValidatePlugins().then((mod) => {
        if (!cancelled) {
          setValidatePluginsMod(mod);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [needsTutorialCatalog, coreChaptersMod, hasPlugins, validatePluginsMod]);

  // Auto-complete source inspection signal when an editor opens SourceReaderDrawer.
  useEffect(() => {
    if (sourceReader !== null) {
      recordSignal('source_read');
    }
  }, [sourceReader, recordSignal]);

  const completedStepIdsSet = useMemo(
    () => new Set<string>(state.completed_step_ids),
    [state.completed_step_ids]
  );

  const onboardingContext = useMemo<KinloomOnboardingContext>(
    () => ({
      bundle,
      siteConfig,
      baseUrl,
      session,
      capabilities,
      role,
      completedStepIds: completedStepIdsSet,
    }),
    [bundle, siteConfig, baseUrl, session, capabilities, role, completedStepIdsSet]
  );

  const tutorialContext = useMemo<KinloomTutorialContext>(
    () => ({
      bundle,
      siteConfig,
      baseUrl,
      session,
      capabilities,
      role,
    }),
    [bundle, siteConfig, baseUrl, session, capabilities, role]
  );

  const checklist = useMemo<OnboardingChecklistViewModel>(() => {
    if (!needsChecklist || !onboardingModelMod) {
      return createEmptyChecklist(role);
    }
    const coreSteps = onboardingModelMod.buildCoreOnboardingSteps(onboardingContext);
    const staticIds = new Set(staticPluginSteps.map((s) => s.id));
    const dynamicPluginSteps =
      hasPlugins && validatePluginsMod
        ? validatePluginsMod.resolveDynamicPluginOnboardingSteps(plugins, staticIds, onboardingContext)
        : [];
    return onboardingModelMod.resolveOnboardingChecklistViewModel({
      ctx: onboardingContext,
      state,
      coreSteps,
      pluginSteps: [...staticPluginSteps, ...dynamicPluginSteps],
    });
  }, [
    needsChecklist,
    onboardingModelMod,
    role,
    onboardingContext,
    state,
    staticPluginSteps,
    hasPlugins,
    validatePluginsMod,
    plugins,
  ]);

  const tutorialCatalog = useMemo<ResolvedTutorialCatalog>(() => {
    if (!needsTutorialCatalog || !coreChaptersMod) {
      return createLightweightTutorialCatalog({
        role,
        pluginChapters: staticPluginChapters,
        completedChapterIds: state.completed_chapter_ids,
      });
    }
    const coreChapters = coreChaptersMod.buildCoreTutorialChapters(bundle);
    const staticIds = new Set(staticPluginChapters.map((c) => c.id));
    const dynamicPluginChapters =
      hasPlugins && validatePluginsMod
        ? validatePluginsMod.resolveDynamicPluginTutorialChapters(plugins, staticIds, tutorialContext)
        : [];
    return resolveTutorialCatalog({
      role,
      coreChapters,
      pluginChapters: [...staticPluginChapters, ...dynamicPluginChapters],
      completedChapterIds: state.completed_chapter_ids,
    });
  }, [
    needsTutorialCatalog,
    coreChaptersMod,
    bundle,
    role,
    staticPluginChapters,
    hasPlugins,
    validatePluginsMod,
    plugins,
    tutorialContext,
    state.completed_chapter_ids,
  ]);

  const dialogs = useOnboardingDialogs({
    tutorialCatalog,
    onRequestTutorialCatalog: ensureTutorialCatalogLoaded,
    recordSignal,
    dismissTutorialModal,
    stateRef,
    firstLoginPendingRef,
  });

  return useMemo<OnboardingContextValue>(
    () => ({
      role,
      state,
      hydrated,
      isFirstLogin: firstLoginPending,
      shouldAutoOpenTutorialModal,
      checklist,
      tutorialCatalog,
      onboardingContext,
      lastAnnouncement,
      ensureChecklistLoaded,
      ensureTutorialCatalogLoaded,
      ...dialogs,
      completeStep,
      skipStep,
      completeChapter,
      recordSignal,
      setChecklistVisibility,
      dismissChecklist,
      reopenChecklist,
      dismissTutorialModal,
      resetProgress,
    }),
    [
      role,
      state,
      hydrated,
      firstLoginPending,
      shouldAutoOpenTutorialModal,
      checklist,
      tutorialCatalog,
      onboardingContext,
      lastAnnouncement,
      ensureChecklistLoaded,
      ensureTutorialCatalogLoaded,
      dialogs,
      completeStep,
      skipStep,
      completeChapter,
      recordSignal,
      setChecklistVisibility,
      dismissChecklist,
      reopenChecklist,
      dismissTutorialModal,
      resetProgress,
    ]
  );
}

export const OnboardingProvider: React.FC<{
  children: React.ReactNode;
  initialOnboarding?: OnboardingSessionResponse | undefined;
}> = ({ children, initialOnboarding }) => {
  const value = useOnboardingRuntime(initialOnboarding);
  return <OnboardingContext.Provider value={value}>{children}</OnboardingContext.Provider>;
};

export interface OnboardingRuntimeStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => OnboardingContextValue | null;
  readonly publish: (value: OnboardingContextValue | null) => void;
}

export const OnboardingRuntimeBridge: React.FC<{
  readonly initialOnboarding?: OnboardingSessionResponse | undefined;
  readonly pendingActionsRef: React.RefObject<PendingOnboardingAction[]>;
  readonly store: OnboardingRuntimeStore;
}> = ({ initialOnboarding, pendingActionsRef, store }) => {
  const value = useOnboardingRuntime(initialOnboarding);

  useEffect(() => {
    store.publish(value);
    const pending = pendingActionsRef.current;
    if (pending.length > 0) {
      const queued = pending.splice(0, pending.length);
      for (const item of queued) {
        if (item.kind === 'registerLauncher') {
          if (!item.state.cancelled) {
            item.state.unregister = value.registerTutorialLauncher(item.launcher);
          }
        } else {
          item.run(value);
        }
      }
    }
  }, [value, store, pendingActionsRef]);

  return null;
};
