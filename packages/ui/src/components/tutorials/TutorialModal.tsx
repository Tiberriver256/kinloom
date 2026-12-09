import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx } from '../../lib/cx.js';
import { resolveInitialTutorialChapterId, type TutorialMediaDisplayMode } from '../../lib/tutorialModel.js';
import styles from './TutorialModal.module.css';
import {
  findNextIncompleteChapterId,
  focusOnboardingChecklistLater,
  handleTutorialRailKeyDown,
  resolveTutorialModalDerivedState,
  TutorialChapterRail,
  TutorialModalFooter,
  TutorialModalHeader,
  TutorialStepStage,
  useTutorialDialogListeners,
} from './TutorialModalParts.js';

export interface TutorialModalProps {
  readonly reducedMotionOverride?: boolean;
}

export const TutorialModal: React.FC<TutorialModalProps> = ({ reducedMotionOverride }) => {
  const onboarding = useOptionalOnboarding();
  const { siteConfig, baseUrl } = useArchiveData();
  const navigate = useNavigate();

  const open = Boolean(onboarding?.tutorialModalOpen);
  const catalog = onboarding?.tutorialCatalog;
  const completedSet = useMemo(
    () => new Set<string>(onboarding?.state.completed_chapter_ids ?? []),
    [onboarding?.state.completed_chapter_ids]
  );

  const openSessionKey = open ? (onboarding?.activeTutorialChapterId ?? '__open__') : null;
  const [prevOpenSessionKey, setPrevOpenSessionKey] = useState<string | null>(null);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [suppressAutoOpenChecked, setSuppressAutoOpenChecked] = useState(true);
  const [stageModeOverride, setStageModeOverride] = useState<{
    readonly key: string;
    readonly kind: TutorialMediaDisplayMode['kind'];
  } | null>(null);

  const ensureTutorialCatalogLoaded = onboarding?.ensureTutorialCatalogLoaded;
  useEffect(() => {
    if (open) {
      ensureTutorialCatalogLoaded?.();
    }
  }, [open, ensureTutorialCatalogLoaded]);

  if (openSessionKey !== prevOpenSessionKey) {
    setPrevOpenSessionKey(openSessionKey);
    if (open && catalog) {
      setSelectedChapterId(resolveInitialTutorialChapterId(catalog, onboarding?.activeTutorialChapterId));
      setStepIndex(0);
      setMobileRailOpen(false);
      setSuppressAutoOpenChecked(true);
    }
  } else if (open && catalog && catalog.chapters.length > 0 && selectedChapterId === null) {
    setSelectedChapterId(resolveInitialTutorialChapterId(catalog, onboarding?.activeTutorialChapterId));
  }

  const shellRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const railButtonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const titleId = useId();
  const descId = useId();

  // Reset stage scroll position when switching steps or chapters.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset stage scroll position on navigation
  useEffect(() => {
    if (stageRef.current) {
      stageRef.current.scrollTop = 0;
    }
  }, [open, selectedChapterId, stepIndex]);

  const mediaBaseUrl = siteConfig.tutorials?.mediaBaseUrl;
  const derived = resolveTutorialModalDerivedState({
    catalog,
    selectedChapterId,
    stepIndex,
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

  const handleClose = useCallback((): void => {
    if (!onboarding) {
      return;
    }
    onboarding.closeTutorial({
      suppressAutoOpen:
        suppressAutoOpenChecked || onboarding.tutorialAutoOpened || onboarding.shouldAutoOpenTutorialModal,
    });
  }, [onboarding, suppressAutoOpenChecked]);

  const handleCloseRef = useRef(handleClose);
  useEffect(() => {
    handleCloseRef.current = handleClose;
  }, [handleClose]);

  const { activeChapter, activeStep } = derived;
  const isDialogRendered = Boolean(open && onboarding && catalog && activeChapter && activeStep);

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
    setStepIndex,
    handleCloseRef,
  });

  if (!isDialogRendered || !onboarding || !catalog || !activeChapter || !activeStep) {
    return null;
  }

  const selectChapter = (chapterId: string): void => {
    setSelectedChapterId(chapterId);
    setStepIndex(0);
    setMobileRailOpen(false);
  };

  const handleTryItNow = (): void => {
    if (!activeStep.targetRoute) {
      return;
    }
    onboarding.closeTutorial({ suppressAutoOpen: true });
    navigate(activeStep.targetRoute);
  };

  const handleCompleteChapter = (): void => {
    onboarding.completeChapter(activeChapter.id);
    const nextIncompleteId = findNextIncompleteChapterId(catalog.chapters, activeChapter.id, completedSet);
    if (nextIncompleteId) {
      setSelectedChapterId(nextIncompleteId);
      setStepIndex(0);
    }
  };

  const handleSkipToChecklist = (): void => {
    onboarding.dismissTutorialModal();
    onboarding.reopenChecklist();
    onboarding.closeTutorial({ suppressAutoOpen: true });
    navigate(onboarding.role === 'admin' ? '/admin' : '/');
    focusOnboardingChecklistLater();
  };

  const showFirstLoginControls =
    onboarding.tutorialAutoOpened ||
    onboarding.shouldAutoOpenTutorialModal ||
    onboarding.state.tutorial_modal_dismissed_at === null;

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
        <TutorialModalHeader
          titleId={titleId}
          descId={descId}
          completedCount={catalog.completedCount}
          totalCount={catalog.totalCount}
          activeChapterIndex={derived.activeChapterIndex}
          activeChapterTitle={activeChapter.title}
          mobileRailOpen={mobileRailOpen}
          onClose={handleClose}
          onToggleMobileRail={() => {
            setMobileRailOpen((prev) => !prev);
          }}
        />

        <div className={cx(styles, 'tutorial-body')}>
          <TutorialChapterRail
            catalog={catalog}
            activeChapterId={activeChapter.id}
            completedSet={completedSet}
            mobileRailOpen={mobileRailOpen}
            onRegisterButton={(flatIndex, el) => {
              railButtonsRef.current[flatIndex] = el;
            }}
            onSelectChapter={selectChapter}
            onRailKeyDown={(event, flatIndex) => {
              handleTutorialRailKeyDown({
                event,
                flatIndex,
                chapters: catalog.chapters,
                railButtons: railButtonsRef.current,
                onSelectChapter: selectChapter,
              });
            }}
          />

          <TutorialStepStage
            stageRef={stageRef}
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
          targetRoute={activeStep.targetRoute}
          targetRouteLabel={activeStep.targetRouteLabel}
          showFirstLoginControls={showFirstLoginControls}
          suppressAutoOpenChecked={suppressAutoOpenChecked}
          onPrevStep={() => {
            setStepIndex((prev) => Math.max(0, prev - 1));
          }}
          onNextStep={() => {
            setStepIndex((prev) => Math.min(activeChapter.steps.length - 1, prev + 1));
          }}
          onTryItNow={handleTryItNow}
          onCompleteChapter={handleCompleteChapter}
          onSuppressAutoOpenChange={setSuppressAutoOpenChecked}
          onSkipToChecklist={handleSkipToChecklist}
        />
      </div>
    </dialog>
  );
};
