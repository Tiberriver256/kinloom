import type { UserOnboardingState } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OnboardingClientSignal } from '../lib/onboardingModel.js';
import { type ResolvedTutorialCatalog, resolveInitialTutorialChapterId } from '../lib/tutorialModel.js';

export type TutorialLauncher = (chapterId?: string) => void;

export interface OpenTutorialOptions {
  readonly chapterId?: string | undefined;
  readonly autoOpened?: boolean | undefined;
}

export interface CloseTutorialOptions {
  readonly suppressAutoOpen?: boolean;
}

export interface UseOnboardingDialogsParams {
  readonly tutorialCatalog: ResolvedTutorialCatalog;
  readonly recordSignal: (signal: OnboardingClientSignal) => void;
  readonly dismissTutorialModal: () => void;
  readonly stateRef: React.RefObject<UserOnboardingState>;
  readonly firstLoginPendingRef: React.RefObject<boolean>;
}

export interface UseOnboardingDialogsResult {
  readonly shortcutsDialogOpen: boolean;
  readonly guideDialogChapter: string | null;
  readonly tutorialModalOpen: boolean;
  readonly activeTutorialChapterId: string | null;
  readonly tutorialAutoOpened: boolean;
  readonly hasTutorialLauncher: boolean;
  readonly openShortcutsDialog: () => void;
  readonly closeShortcutsDialog: () => void;
  readonly openTutorial: (options?: OpenTutorialOptions) => void;
  readonly closeTutorial: (options?: CloseTutorialOptions) => void;
  readonly openGuide: (chapterId?: string) => void;
  readonly closeGuideDialog: () => void;
  readonly registerTutorialLauncher: (launcher: TutorialLauncher) => () => void;
}

export function useOnboardingDialogs({
  tutorialCatalog,
  recordSignal,
  dismissTutorialModal,
  stateRef,
  firstLoginPendingRef,
}: UseOnboardingDialogsParams): UseOnboardingDialogsResult {
  const [shortcutsDialogOpen, setShortcutsDialogOpen] = useState<boolean>(false);
  const [guideDialogChapter, setGuideDialogChapter] = useState<string | null>(null);
  const [tutorialModalOpen, setTutorialModalOpen] = useState<boolean>(false);
  const [activeTutorialChapterId, setActiveTutorialChapterId] = useState<string | null>(null);
  const [tutorialAutoOpened, setTutorialAutoOpened] = useState<boolean>(false);
  const [hasTutorialLauncher, setHasTutorialLauncher] = useState<boolean>(false);

  const tutorialLauncherRef = useRef<TutorialLauncher | null>(null);
  const tutorialAutoOpenedRef = useRef<boolean>(tutorialAutoOpened);

  useEffect(() => {
    tutorialAutoOpenedRef.current = tutorialAutoOpened;
  }, [tutorialAutoOpened]);

  const openShortcutsDialog = useCallback((): void => {
    setTutorialModalOpen(false);
    setGuideDialogChapter(null);
    setShortcutsDialogOpen(true);
  }, []);

  const closeShortcutsDialog = useCallback((): void => {
    setShortcutsDialogOpen(false);
  }, []);

  const registerTutorialLauncher = useCallback((launcher: TutorialLauncher): (() => void) => {
    tutorialLauncherRef.current = launcher;
    setHasTutorialLauncher(true);
    return () => {
      if (tutorialLauncherRef.current === launcher) {
        tutorialLauncherRef.current = null;
        setHasTutorialLauncher(false);
      }
    };
  }, []);

  const openTutorial = useCallback(
    (options?: OpenTutorialOptions): void => {
      const autoOpened = Boolean(options?.autoOpened);
      if (!autoOpened) {
        recordSignal('tutorial_open');
      }
      setShortcutsDialogOpen(false);
      setGuideDialogChapter(null);
      const resolvedId = resolveInitialTutorialChapterId(tutorialCatalog, options?.chapterId);
      setActiveTutorialChapterId(resolvedId);
      tutorialAutoOpenedRef.current = autoOpened;
      setTutorialAutoOpened(autoOpened);
      setTutorialModalOpen(true);
    },
    [recordSignal, tutorialCatalog]
  );

  const closeTutorial = useCallback(
    (options?: CloseTutorialOptions): void => {
      setTutorialModalOpen(false);
      const shouldSuppress =
        Boolean(options?.suppressAutoOpen) ||
        tutorialAutoOpenedRef.current ||
        (firstLoginPendingRef.current && stateRef.current.tutorial_modal_dismissed_at === null);
      tutorialAutoOpenedRef.current = false;
      setTutorialAutoOpened(false);
      if (
        shouldSuppress &&
        (firstLoginPendingRef.current || stateRef.current.tutorial_modal_dismissed_at === null)
      ) {
        dismissTutorialModal();
      }
    },
    [dismissTutorialModal, firstLoginPendingRef, stateRef]
  );

  const openGuide = useCallback(
    (chapterId?: string): void => {
      recordSignal('tutorial_open');
      if (tutorialLauncherRef.current) {
        tutorialLauncherRef.current(chapterId);
        return;
      }
      openTutorial({ chapterId, autoOpened: false });
    },
    [recordSignal, openTutorial]
  );

  const closeGuideDialog = useCallback((): void => {
    setGuideDialogChapter(null);
  }, []);

  return useMemo<UseOnboardingDialogsResult>(
    () => ({
      shortcutsDialogOpen,
      guideDialogChapter,
      tutorialModalOpen,
      activeTutorialChapterId,
      tutorialAutoOpened,
      hasTutorialLauncher,
      openShortcutsDialog,
      closeShortcutsDialog,
      openTutorial,
      closeTutorial,
      openGuide,
      closeGuideDialog,
      registerTutorialLauncher,
    }),
    [
      shortcutsDialogOpen,
      guideDialogChapter,
      tutorialModalOpen,
      activeTutorialChapterId,
      tutorialAutoOpened,
      hasTutorialLauncher,
      openShortcutsDialog,
      closeShortcutsDialog,
      openTutorial,
      closeTutorial,
      openGuide,
      closeGuideDialog,
      registerTutorialLauncher,
    ]
  );
}
