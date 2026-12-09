import {
  type ChecklistVisibility,
  type OnboardingRole,
  type OnboardingSessionResponse,
  resolveOnboardingRole,
  type UserOnboardingState,
} from '@kinloom/core';
import type React from 'react';
import { createContext, useContext, useEffect, useMemo } from 'react';
import { buildCoreTutorialChapters } from '../lib/coreTutorialChapters.js';
import {
  buildCoreOnboardingSteps,
  type OnboardingChecklistViewModel,
  type OnboardingClientSignal,
  resolveOnboardingChecklistViewModel,
} from '../lib/onboardingModel.js';
import { type ResolvedTutorialCatalog, resolveTutorialCatalog } from '../lib/tutorialModel.js';
import {
  resolveDynamicPluginOnboardingSteps,
  resolveDynamicPluginTutorialChapters,
  useKinloomPlugins,
} from '../plugins/PluginContext.js';
import type { KinloomOnboardingContext, KinloomTutorialContext } from '../plugins/types.js';
import { useArchiveData } from './ArchiveDataContext.js';
import { useArchiveUi } from './ArchiveUiContext.js';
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

const OnboardingContext = createContext<OnboardingContextValue | null>(null);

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
  const { sourceReader } = useArchiveUi();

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
    reopenChecklist,
    dismissTutorialModal,
    resetProgress,
  } = useOnboardingPersistence({
    isAuthenticatedUser,
    sessionEmail: session?.email,
    dataSource,
    role,
    initialOnboarding,
  });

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
    const coreSteps = buildCoreOnboardingSteps(onboardingContext);
    const staticIds = new Set(staticPluginSteps.map((s) => s.id));
    const dynamicPluginSteps = resolveDynamicPluginOnboardingSteps(plugins, staticIds, onboardingContext);
    return resolveOnboardingChecklistViewModel({
      ctx: onboardingContext,
      state,
      coreSteps,
      pluginSteps: [...staticPluginSteps, ...dynamicPluginSteps],
    });
  }, [onboardingContext, state, staticPluginSteps, plugins]);

  const tutorialCatalog = useMemo<ResolvedTutorialCatalog>(() => {
    const coreChapters = buildCoreTutorialChapters(bundle);
    const staticIds = new Set(staticPluginChapters.map((c) => c.id));
    const dynamicPluginChapters = resolveDynamicPluginTutorialChapters(plugins, staticIds, tutorialContext);
    return resolveTutorialCatalog({
      role,
      coreChapters,
      pluginChapters: [...staticPluginChapters, ...dynamicPluginChapters],
      completedChapterIds: state.completed_chapter_ids,
    });
  }, [bundle, role, staticPluginChapters, plugins, tutorialContext, state.completed_chapter_ids]);

  const dialogs = useOnboardingDialogs({
    tutorialCatalog,
    recordSignal,
    dismissTutorialModal,
    stateRef,
    firstLoginPendingRef,
  });

  const shouldAutoOpenTutorialModal = firstLoginPending && state.tutorial_modal_dismissed_at === null;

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

  return <OnboardingContext.Provider value={value}>{children}</OnboardingContext.Provider>;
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
