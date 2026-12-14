import type {
  ChecklistVisibility,
  OnboardingCapabilitiesLike,
  OnboardingRole,
  OnboardingSessionLike,
  UserOnboardingState,
} from '@kinloom/core';
import { createContext, useContext } from 'react';
import type { OnboardingChecklistViewModel } from '../lib/onboardingModel.js';
import type { OnboardingClientSignal } from '../lib/onboardingStorage.js';
import type { ResolvedTutorialCatalog } from '../lib/tutorialModel.js';
import type { KinloomOnboardingContext } from '../plugins/types.js';
import type { CloseTutorialOptions, OpenTutorialOptions, TutorialLauncher } from './useOnboardingDialogs.js';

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

export const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

export const SHELL_DEFAULT_ONBOARDING_STATE: UserOnboardingState = {
  schema_version: 1,
  checklist_visibility: 'dismissed',
  completed_step_ids: [],
  skipped_step_ids: [],
  completed_chapter_ids: [],
  tutorial_modal_dismissed_at: null,
  checklist_dismissed_at: null,
  last_seen_version: null,
  updated_at: null,
};

export function resolveShellOnboardingRole(
  session: OnboardingSessionLike | null | undefined,
  capabilities?: OnboardingCapabilitiesLike | null
): OnboardingRole {
  if ((session?.principal_kind === 'user' && session.role === 'admin') || capabilities?.canManageSite) {
    return 'admin';
  }
  if ((session?.principal_kind === 'user' && session.role === 'editor') || capabilities?.canEdit) {
    return 'editor';
  }
  return 'viewer';
}

export function createEmptyChecklist(role: OnboardingRole): OnboardingChecklistViewModel {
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

export function createEmptyTutorialCatalog(role: OnboardingRole): ResolvedTutorialCatalog {
  return {
    role,
    coreChapters: [],
    pluginChapters: [],
    chapters: [],
    completedCount: 0,
    totalCount: 0,
    firstIncompleteChapterId: null,
  };
}

export const OnboardingContext = createContext<OnboardingContextValue | null>(null);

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
