import {
  type ChecklistVisibility,
  type OnboardingRole,
  type OnboardingSessionResponse,
  resolveOnboardingRole,
  type UserOnboardingState,
} from '@kinloom/core';
import type React from 'react';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { OnboardingChecklistViewModel } from '../lib/onboardingModel.js';
import type { OnboardingClientSignal } from '../lib/onboardingStorage.js';
import {
  createLightweightTutorialCatalog,
  type ResolvedTutorialCatalog,
  resolveTutorialCatalog,
} from '../lib/tutorialModel.js';
import { useKinloomPlugins } from '../plugins/PluginContext.js';
import type { KinloomOnboardingContext, KinloomTutorialContext } from '../plugins/types.js';
import { useArchiveData } from './ArchiveDataContext.js';
import { useOptionalArchiveUiState } from './ArchiveUiContext.js';
import {
  type CloseTutorialOptions,
  type OpenTutorialOptions,
  type TutorialLauncher,
  useOnboardingDialogs,
} from './useOnboardingDialogs.js';
import { useOnboardingPersistence } from './useOnboardingPersistence.js';

export type { CloseTutorialOptions, OpenTutorialOptions, TutorialLauncher };

export interface OnboardingContextValue {
  readonly role: OnboardingRole;
  readonly state: UserOnboardingState;
  readonly hydrated: boolean;
  readonly isFirstLogin: boolean;
  readonly shouldAutoOpenTutorialModal: boolean;
  readonly checklist: OnboardingChecklistViewModel;
  readonly tutorialCatalog: ResolvedTutorialCatalog;
  readonly onboardingContext: KinloomOnboardingContext;
  readonly lastAnnouncement: string;
  readonly shortcutsDialogOpen: boolean;
  readonly guideDialogChapter: string | null;
  readonly tutorialModalOpen: boolean;
  readonly activeTutorialChapterId: string | null;
  readonly tutorialAutoOpened: boolean;
  readonly hasTutorialLauncher: boolean;
  readonly ensureChecklistLoaded: () => void;
  readonly ensureTutorialCatalogLoaded: () => void;
  readonly completeStep: (stepId: string) => void;
  readonly skipStep: (stepId: string) => void;
  readonly completeChapter: (chapterId: string) => void;
  readonly recordSignal: (signal: OnboardingClientSignal) => void;
  readonly setChecklistVisibility: (visibility: ChecklistVisibility) => void;
  readonly dismissChecklist: () => void;
  readonly reopenChecklist: () => void;
  readonly dismissTutorialModal: () => void;
  readonly resetProgress: () => void;
  readonly openShortcutsDialog: () => void;
  readonly closeShortcutsDialog: () => void;
  readonly openTutorial: (options?: OpenTutorialOptions) => void;
  readonly closeTutorial: (options?: CloseTutorialOptions) => void;
  readonly openGuide: (chapterId?: string) => void;
  readonly closeGuideDialog: () => void;
  readonly registerTutorialLauncher: (launcher: TutorialLauncher) => () => void;
}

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

function createEmptyChecklist(role: OnboardingRole): OnboardingChecklistViewModel {
  return {
    role,
    items: [],
    primaryItems: [],
    overflowPluginItems: [],
    completedCount: 0,
    resolvedCount: 0,
    totalCount: 0,
    allResolved: false,
    percentComplete: 0,
    showInviteRetentionNote: false,
  };
}

const OnboardingContext = createContext<OnboardingContextValue | null>(null);

export const ShellOnboardingDrawerContext = createContext(false);

export const OnboardingProvider: React.FC<{
  children: React.ReactNode;
  initialOnboarding?: OnboardingSessionResponse | undefined;
}> = ({ children, initialOnboarding }) => {
  const { bundle, siteConfig, baseUrl, session, capabilities, dataSource } = useArchiveData();
  const {
    plugins,
    onboardingSteps: staticPluginSteps,
    tutorialChapters: staticPluginChapters,
  } = useKinloomPlugins();
  const sourceReader = useOptionalArchiveUiState()?.sourceReader ?? null;

  const role = useMemo(() => resolveOnboardingRole(session, capabilities), [session, capabilities]);
  const isAuthenticatedUser = session?.principal_kind === 'user';

  const {
    state,
    firstLoginPending,
    hydrated,
    lastAnnouncement,
    announcementSeq,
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

  const value = useMemo<OnboardingContextValue>(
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

  return (
    <OnboardingContext.Provider value={value}>
      {children}
      <output
        className="visually-hidden"
        aria-live="polite"
        aria-atomic="true"
        data-testid="onboarding-live-region"
      >
        {lastAnnouncement ? <span key={announcementSeq}>{lastAnnouncement}</span> : null}
      </output>
    </OnboardingContext.Provider>
  );
};

export function useOptionalOnboarding(): OnboardingContextValue | null {
  return useContext(OnboardingContext);
}

export function useOnboarding(): OnboardingContextValue {
  const ctx = useContext(OnboardingContext);
  if (!ctx) {
    throw new Error('useOnboarding must be used inside OnboardingProvider');
  }
  return ctx;
}
