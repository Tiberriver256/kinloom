import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useOptionalArchiveUi } from '../../context/ArchiveUiContext.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { useFocusTransition } from '../../hooks/keyboardNav.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx } from '../../lib/cx.js';
import type { TutorialMediaDisplayMode } from '../../lib/tutorialModel.js';
import { StatusAnnouncer, useStatusAnnouncement } from '../StatusAnnouncer.js';
import styles from './TutorialModal.module.css';
import {
  findNextIncompleteChapterId,
  focusOnboardingChecklistLater,
  formatTutorialStepAnnouncement,
  handleTutorialRailKeyDown,
  resolveTutorialModalDerivedState,
  TutorialChapterRail,
  TutorialModalFooter,
  TutorialModalHeader,
  TutorialStepStage,
  useTutorialDialogListeners,
  useTutorialModalSessionState,
} from './TutorialModalParts.js';

export interface TutorialModalProps {
  readonly reducedMotionOverride?: boolean;
}

export const TutorialModal: React.FC<TutorialModalProps> = ({ reducedMotionOverride }) => {
  const onboarding = useOptionalOnboarding();
  const archiveUi = useOptionalArchiveUi();
  const { siteConfig, baseUrl, session } = useArchiveData();
  const navigate = useNavigate();

  const open = Boolean(onboarding?.tutorialModalOpen);
  const catalog = onboarding?.tutorialCatalog;
  const completedSet = useMemo(
    () => new Set<string>(onboarding?.state.completed_chapter_ids ?? []),
    [onboarding?.state.completed_chapter_ids]
  );

  const sessionState = useTutorialModalSessionState({
    open,
    activeTutorialChapterId: onboarding?.activeTutorialChapterId,
    catalog,
    ensureTutorialCatalogLoaded: onboarding?.ensureTutorialCatalogLoaded,
  });

  const [stageModeOverride, setStageModeOverride] = useState<{
    readonly key: string;
    readonly kind: TutorialMediaDisplayMode['kind'];
  } | null>(null);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const chapterHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const prevStepBtnRef = useRef<HTMLButtonElement | null>(null);
  const railButtonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const titleId = useId();
  const descId = useId();
  const { requestFocus } = useFocusTransition();
  const { message: statusMessage, announce, clear: clearStatus } = useStatusAnnouncement();

  // Reset stage scroll position when switching steps or chapters.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset stage scroll position on navigation
  useEffect(() => {
    if (stageRef.current) {
      stageRef.current.scrollTop = 0;
    }
  }, [open, sessionState.selectedChapterId, sessionState.stepIndex]);

  const mediaBaseUrl = siteConfig.tutorials?.mediaBaseUrl;
  const derived = resolveTutorialModalDerivedState({
    catalog,
    selectedChapterId: sessionState.selectedChapterId,
    stepIndex: sessionState.stepIndex,
    completedSet,
    reducedMotionOverride,
    mediaBaseUrl,
    baseUrl,
    stageModeOverride,
  });

  const handleStageModeKindChange = useCallback(
    (kind: TutorialMediaDisplayMode['kind']): void => {
      setStageModeOverride({ key: derived.activeStepKey, kind });
    },
    [derived.activeStepKey]
  );

  const showFirstLoginControls = Boolean(
    session?.principal_kind === 'user' &&
      (onboarding?.tutorialAutoOpened || onboarding?.shouldAutoOpenTutorialModal)
  );

  const handleClose = useCallback((): void => {
    clearStatus();
    if (!onboarding) {
      return;
    }
    onboarding.closeTutorial({
      suppressAutoOpen: showFirstLoginControls ? sessionState.suppressAutoOpenChecked : false,
    });
  }, [clearStatus, onboarding, showFirstLoginControls, sessionState.suppressAutoOpenChecked]);

  const handleCloseRef = useRef(handleClose);
  useEffect(() => {
    handleCloseRef.current = handleClose;
  }, [handleClose]);

  const { activeChapter, activeStep } = derived;
  const isDialogRendered = Boolean(open && onboarding && catalog && activeChapter && activeStep);

  const onArrowStepChangedRef = useRef<((nextStepIndex: number) => void) | null>(null);
  useEffect(() => {
    onArrowStepChangedRef.current = (nextStepIndex: number): void => {
      if (nextStepIndex === 0 && document.activeElement === prevStepBtnRef.current) {
        requestFocus([stepHeadingRef, chapterHeadingRef, stageRef]);
      }
      const nextMessage = formatTutorialStepAnnouncement(activeChapter, nextStepIndex);
      if (nextMessage) {
        announce(nextMessage);
      }
    };
  }, [activeChapter, announce, requestFocus]);

  const dialogRef = useDialogFocusTrap<HTMLDialogElement>({
    open: isDialogRendered,
    onClose: handleClose,
    initialFocusRef: shellRef,
  });

  useTutorialDialogListeners({
    open: isDialogRendered,
    dialogRef,
    shellRef,
    clampedStepIndex: derived.clampedStepIndex,
    activeChapterStepsLength: activeChapter?.steps.length ?? 0,
    setStepIndex: sessionState.setStepIndex,
    handleCloseRef,
    onStepChangedRef: onArrowStepChangedRef,
  });

  if (!isDialogRendered || !onboarding || !catalog || !activeChapter || !activeStep) {
    return null;
  }

  const announceChapterStep = (chapter: typeof activeChapter | undefined, idx: number): void => {
    const nextMessage = formatTutorialStepAnnouncement(chapter, idx);
    if (nextMessage) {
      announce(nextMessage);
    }
  };

  const selectChapter = (chapterId: string, focusHeading = true): void => {
    const nextChapter = catalog.chapters.find((chapter) => chapter.id === chapterId);
    if (focusHeading) {
      requestFocus([stepHeadingRef, chapterHeadingRef, stageRef]);
    }
    sessionState.setSelectedChapterId(chapterId);
    sessionState.setStepIndex(0);
    sessionState.setMobileRailOpen(false);
    announceChapterStep(nextChapter, 0);
  };

  const nextIncompleteChapterId = findNextIncompleteChapterId(
    catalog.chapters,
    activeChapter.id,
    completedSet
  );

  const handleTryItNow = (): void => {
    clearStatus();
    const closeOpts = {
      suppressAutoOpen: showFirstLoginControls ? sessionState.suppressAutoOpenChecked : false,
    };
    if (activeStep.targetAction === 'open-search') {
      if (!archiveUi) return;
      onboarding.closeTutorial(closeOpts);
      archiveUi.openSearch();
      return;
    }
    if (!activeStep.targetRoute) return;
    onboarding.closeTutorial(closeOpts);
    navigate(activeStep.targetRoute);
  };

  const handleCompleteChapter = (): void => {
    if (!derived.isChapterComplete) {
      onboarding.completeChapter(activeChapter.id);
    }
    if (nextIncompleteChapterId) {
      const nextChapter = catalog.chapters.find((chapter) => chapter.id === nextIncompleteChapterId);
      requestFocus([stepHeadingRef, chapterHeadingRef, stageRef]);
      sessionState.setSelectedChapterId(nextIncompleteChapterId);
      sessionState.setStepIndex(0);
      announceChapterStep(nextChapter, 0);
      return;
    }
    handleClose();
  };

  const handleSkipToChecklist = (): void => {
    clearStatus();
    onboarding.dismissTutorialModal();
    onboarding.reopenChecklist();
    onboarding.closeTutorial({ suppressAutoOpen: true });
    navigate(onboarding.role === 'admin' ? '/admin' : '/');
    focusOnboardingChecklistLater();
  };

  const handlePrevStep = (): void => {
    const nextIndex = Math.max(0, derived.clampedStepIndex - 1);
    if (nextIndex === 0) {
      requestFocus([stepHeadingRef, chapterHeadingRef, stageRef]);
    }
    sessionState.setStepIndex(nextIndex);
    announceChapterStep(activeChapter, nextIndex);
  };

  const handleNextStep = (): void => {
    const nextIndex = Math.min(activeChapter.steps.length - 1, derived.clampedStepIndex + 1);
    sessionState.setStepIndex(nextIndex);
    announceChapterStep(activeChapter, nextIndex);
  };

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className={cx(styles, 'tutorial-backdrop')}
      data-testid="tutorial-modal"
    >
      <div ref={shellRef} tabIndex={-1} className={cx(styles, 'tutorial-shell')}>
        <StatusAnnouncer message={statusMessage} />
        <TutorialModalHeader
          titleId={titleId}
          descId={descId}
          completedCount={catalog.completedCount}
          totalCount={catalog.totalCount}
          activeChapterIndex={derived.activeChapterIndex}
          activeChapterTitle={activeChapter.title}
          mobileRailOpen={sessionState.mobileRailOpen}
          onClose={handleClose}
          onToggleMobileRail={() => {
            sessionState.setMobileRailOpen((prev) => !prev);
          }}
        />
        <div className={cx(styles, 'tutorial-body')}>
          <TutorialChapterRail
            catalog={catalog}
            activeChapterId={activeChapter.id}
            completedSet={completedSet}
            mobileRailOpen={sessionState.mobileRailOpen}
            onRegisterButton={(flatIndex, el) => {
              railButtonsRef.current[flatIndex] = el;
            }}
            onSelectChapter={(chapterId) => {
              selectChapter(chapterId, true);
            }}
            onRailKeyDown={(event, flatIndex) => {
              handleTutorialRailKeyDown({
                event,
                flatIndex,
                chapters: catalog.chapters,
                railButtons: railButtonsRef.current,
                onSelectChapter: (chapterId) => {
                  selectChapter(chapterId, false);
                },
              });
            }}
          />
          <TutorialStepStage
            stageRef={stageRef}
            chapterHeadingRef={chapterHeadingRef}
            stepHeadingRef={stepHeadingRef}
            activeChapter={activeChapter}
            activeStep={activeStep}
            clampedStepIndex={derived.clampedStepIndex}
            isChapterComplete={derived.isChapterComplete}
            baseUrl={baseUrl}
            mediaBaseUrl={mediaBaseUrl}
            reducedMotionOverride={reducedMotionOverride}
            effectiveMediaKind={derived.effectiveMediaKind}
            showTranscriptOpenByDefault={derived.showTranscriptOpenByDefault}
            onStageModeKindChange={handleStageModeKindChange}
          />
        </div>
        <TutorialModalFooter
          clampedStepIndex={derived.clampedStepIndex}
          isLastStep={derived.isLastStep}
          isChapterComplete={derived.isChapterComplete}
          hasNextIncompleteChapter={nextIncompleteChapterId !== null}
          targetRoute={activeStep.targetRoute}
          targetAction={archiveUi ? activeStep.targetAction : undefined}
          targetRouteLabel={activeStep.targetRouteLabel}
          showFirstLoginControls={showFirstLoginControls}
          suppressAutoOpenChecked={sessionState.suppressAutoOpenChecked}
          prevStepBtnRef={prevStepBtnRef}
          onPrevStep={handlePrevStep}
          onNextStep={handleNextStep}
          onTryItNow={handleTryItNow}
          onCompleteChapter={handleCompleteChapter}
          onSuppressAutoOpenChange={sessionState.setSuppressAutoOpenChecked}
          onSkipToChecklist={handleSkipToChecklist}
        />
      </div>
    </dialog>
  );
};
