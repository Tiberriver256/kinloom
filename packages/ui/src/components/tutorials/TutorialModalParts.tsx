import type { TutorialTargetAction } from '@kinloom/core';
import type React from 'react';
import { useEffect, useState } from 'react';
import { prefersReducedMotion } from '../../browser/motion.js';
import { getFocusableElements } from '../../hooks/useDialogFocusTrap.js';
import { createManagedTimeout } from '../../hooks/useTransientFlag.js';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import {
  formatTutorialDuration,
  type ResolvedTutorialCatalog,
  resolveInitialTutorialChapterId,
  resolveTutorialMediaMode,
  type TutorialMediaDisplayMode,
} from '../../lib/tutorialModel.js';
import type { CompiledKinloomTutorialChapter } from '../../plugins/validatePlugins.js';
import { TutorialMediaStage } from './TutorialMediaStage.js';
import styles from './TutorialModal.module.css';

export function formatTutorialStepAnnouncement(
  chapter: CompiledKinloomTutorialChapter | null | undefined,
  stepIndex: number
): string | null {
  if (!chapter) {
    return null;
  }
  const step = chapter.steps[stepIndex];
  if (!step) {
    return null;
  }
  return `${chapter.title}: ${step.title} (${stepIndex + 1} of ${chapter.steps.length})`;
}

export function useTutorialModalSessionState(params: {
  readonly open: boolean;
  readonly activeTutorialChapterId: string | null | undefined;
  readonly catalog: ResolvedTutorialCatalog | undefined;
  readonly ensureTutorialCatalogLoaded: (() => void) | undefined;
}) {
  const { open, activeTutorialChapterId, catalog, ensureTutorialCatalogLoaded } = params;
  const openSessionKey = open ? (activeTutorialChapterId ?? '__open__') : null;
  const [prevOpenSessionKey, setPrevOpenSessionKey] = useState<string | null>(null);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [suppressAutoOpenChecked, setSuppressAutoOpenChecked] = useState(true);

  useEffect(() => {
    if (open) {
      ensureTutorialCatalogLoaded?.();
    }
  }, [open, ensureTutorialCatalogLoaded]);

  if (openSessionKey !== prevOpenSessionKey) {
    setPrevOpenSessionKey(openSessionKey);
    if (open && catalog) {
      setSelectedChapterId(resolveInitialTutorialChapterId(catalog, activeTutorialChapterId));
      setStepIndex(0);
      setMobileRailOpen(false);
      setSuppressAutoOpenChecked(true);
    }
  } else if (open && catalog && catalog.chapters.length > 0 && selectedChapterId === null) {
    setSelectedChapterId(resolveInitialTutorialChapterId(catalog, activeTutorialChapterId));
  }

  return {
    selectedChapterId,
    setSelectedChapterId,
    stepIndex,
    setStepIndex,
    mobileRailOpen,
    setMobileRailOpen,
    suppressAutoOpenChecked,
    setSuppressAutoOpenChecked,
  };
}

export function isStepKeyInteractiveElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'VIDEO' || tag === 'AUDIO') {
    return true;
  }
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return type !== 'checkbox' && type !== 'radio' && type !== 'button';
  }
  return target.isContentEditable;
}

export function handleTutorialDialogKeyDown(params: {
  readonly event: KeyboardEvent;
  readonly dialog: HTMLDialogElement;
  readonly shellEl: HTMLDivElement | null;
  readonly clampedStepIndex: number;
  readonly activeChapterStepsLength: number;
  readonly setStepIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly onStepChanged?: ((nextStepIndex: number) => void) | undefined;
}): void {
  const { event, dialog, shellEl, clampedStepIndex, activeChapterStepsLength, setStepIndex, onStepChanged } =
    params;

  if (event.key === 'Tab' && event.shiftKey && document.activeElement === shellEl) {
    const focusables = getFocusableElements(dialog);
    const last = focusables.at(-1);
    if (last) {
      event.preventDefault();
      last.focus();
      return;
    }
  }

  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return;
  }
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') {
    return;
  }
  if (isStepKeyInteractiveElement(event.target)) {
    return;
  }
  if (event.key === 'ArrowRight' && clampedStepIndex < activeChapterStepsLength - 1) {
    event.preventDefault();
    const nextIndex = Math.min(activeChapterStepsLength - 1, clampedStepIndex + 1);
    setStepIndex((prev) => Math.min(activeChapterStepsLength - 1, prev + 1));
    onStepChanged?.(nextIndex);
  } else if (event.key === 'ArrowLeft' && clampedStepIndex > 0) {
    event.preventDefault();
    const nextIndex = Math.max(0, clampedStepIndex - 1);
    setStepIndex((prev) => Math.max(0, prev - 1));
    onStepChanged?.(nextIndex);
  }
}

export function useTutorialDialogListeners(params: {
  readonly open: boolean;
  readonly dialogRef: React.RefObject<HTMLDialogElement | null>;
  readonly shellRef: React.RefObject<HTMLDivElement | null>;
  readonly clampedStepIndex: number;
  readonly activeChapterStepsLength: number;
  readonly setStepIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly handleCloseRef: React.RefObject<() => void>;
  readonly onStepChangedRef?: React.RefObject<((nextStepIndex: number) => void) | null> | undefined;
}): void {
  const {
    open,
    dialogRef,
    shellRef,
    clampedStepIndex,
    activeChapterStepsLength,
    setStepIndex,
    handleCloseRef,
    onStepChangedRef,
  } = params;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) {
      return undefined;
    }
    const onDialogKeyDown = (event: KeyboardEvent): void => {
      handleTutorialDialogKeyDown({
        event,
        dialog,
        shellEl: shellRef.current,
        clampedStepIndex,
        activeChapterStepsLength,
        setStepIndex,
        onStepChanged: onStepChangedRef?.current ?? undefined,
      });
    };
    const onDialogClick = (event: MouseEvent): void => {
      if (event.target === dialog) {
        handleCloseRef.current();
      }
    };
    dialog.addEventListener('keydown', onDialogKeyDown);
    dialog.addEventListener('click', onDialogClick);
    return (): void => {
      dialog.removeEventListener('keydown', onDialogKeyDown);
      dialog.removeEventListener('click', onDialogClick);
    };
  }, [
    open,
    dialogRef,
    shellRef,
    clampedStepIndex,
    activeChapterStepsLength,
    setStepIndex,
    handleCloseRef,
    onStepChangedRef,
  ]);
}

export interface TutorialModalDerivedState {
  readonly activeChapter: CompiledKinloomTutorialChapter | null;
  readonly activeChapterIndex: number;
  readonly clampedStepIndex: number;
  readonly activeStep: CompiledKinloomTutorialChapter['steps'][number] | null;
  readonly activeStepKey: string;
  readonly isChapterComplete: boolean;
  readonly isLastStep: boolean;
  readonly effectiveMediaKind: TutorialMediaDisplayMode['kind'];
  readonly showTranscriptOpenByDefault: boolean;
}

export function resolveTutorialModalDerivedState(params: {
  readonly catalog: ResolvedTutorialCatalog | undefined;
  readonly selectedChapterId: string | null;
  readonly stepIndex: number;
  readonly completedSet: ReadonlySet<string>;
  readonly reducedMotionOverride: boolean | undefined;
  readonly mediaBaseUrl: string | undefined;
  readonly baseUrl: string;
  readonly stageModeOverride: {
    readonly key: string;
    readonly kind: TutorialMediaDisplayMode['kind'];
  } | null;
}): TutorialModalDerivedState {
  const {
    catalog,
    selectedChapterId,
    stepIndex,
    completedSet,
    reducedMotionOverride,
    mediaBaseUrl,
    baseUrl,
    stageModeOverride,
  } = params;

  const activeChapter =
    catalog?.chapters.find((chapter) => chapter.id === selectedChapterId) ?? catalog?.chapters[0] ?? null;
  const clampedStepIndex = activeChapter ? Math.min(stepIndex, activeChapter.steps.length - 1) : 0;
  const activeStep = activeChapter?.steps[clampedStepIndex] ?? null;
  const activeStepKey = activeChapter && activeStep ? `${activeChapter.id}:${activeStep.id}` : '';

  if (!catalog || !activeChapter || !activeStep) {
    return {
      activeChapter: null,
      activeChapterIndex: 0,
      clampedStepIndex,
      activeStep: null,
      activeStepKey,
      isChapterComplete: false,
      isLastStep: false,
      effectiveMediaKind: 'card-only',
      showTranscriptOpenByDefault: false,
    };
  }

  const activeChapterIndex = Math.max(
    0,
    catalog.chapters.findIndex((chapter) => chapter.id === activeChapter.id)
  );
  const initialMediaMode = resolveTutorialMediaMode({
    step: activeStep,
    reducedMotion: reducedMotionOverride ?? prefersReducedMotion(),
    videoFailed: false,
    mediaBaseUrl,
    baseUrl,
  });
  const effectiveMediaKind =
    stageModeOverride?.key === activeStepKey ? stageModeOverride.kind : initialMediaMode.kind;

  return {
    activeChapter,
    activeChapterIndex,
    clampedStepIndex,
    activeStep,
    activeStepKey,
    isChapterComplete: completedSet.has(activeChapter.id),
    isLastStep: clampedStepIndex >= activeChapter.steps.length - 1,
    effectiveMediaKind,
    showTranscriptOpenByDefault:
      initialMediaMode.kind === 'static-slide' && initialMediaMode.reason === 'reduced-motion',
  };
}

export function handleTutorialRailKeyDown(params: {
  readonly event: React.KeyboardEvent<HTMLButtonElement>;
  readonly flatIndex: number;
  readonly chapters: readonly CompiledKinloomTutorialChapter[];
  readonly railButtons: readonly (HTMLButtonElement | null)[];
  readonly onSelectChapter: (chapterId: string) => void;
}): void {
  const { event, flatIndex, chapters, railButtons, onSelectChapter } = params;
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
    return;
  }
  event.preventDefault();
  const total = chapters.length;
  if (total === 0) {
    return;
  }
  const delta = event.key === 'ArrowDown' ? 1 : -1;
  const nextIdx = (flatIndex + delta + total) % total;
  const nextChapter = chapters[nextIdx];
  if (nextChapter) {
    onSelectChapter(nextChapter.id);
    railButtons[nextIdx]?.focus();
  }
}

export function findNextIncompleteChapterId(
  chapters: readonly CompiledKinloomTutorialChapter[],
  activeChapterId: string,
  completedSet: ReadonlySet<string>
): string | null {
  const currentIdx = chapters.findIndex((c) => c.id === activeChapterId);
  const nextAfter = chapters.find(
    (c, idx) => idx > currentIdx && c.id !== activeChapterId && !completedSet.has(c.id)
  );
  if (nextAfter) {
    return nextAfter.id;
  }
  const earlier = chapters.find(
    (c, idx) => (currentIdx === -1 || idx < currentIdx) && c.id !== activeChapterId && !completedSet.has(c.id)
  );
  return earlier?.id ?? null;
}

const onboardingChecklistFocusTimer = createManagedTimeout();

export function focusOnboardingChecklistLater(): void {
  onboardingChecklistFocusTimer.schedule(() => {
    document.getElementById('onboarding-checklist')?.focus({ preventScroll: false });
  }, 0);
}

export interface TutorialModalHeaderProps {
  readonly titleId: string;
  readonly descId: string;
  readonly completedCount: number;
  readonly totalCount: number;
  readonly activeChapterIndex: number;
  readonly activeChapterTitle: string;
  readonly mobileRailOpen: boolean;
  readonly onClose: () => void;
  readonly onToggleMobileRail: () => void;
}

export const TutorialModalHeader: React.FC<TutorialModalHeaderProps> = ({
  titleId,
  descId,
  completedCount,
  totalCount,
  activeChapterIndex,
  activeChapterTitle,
  mobileRailOpen,
  onClose,
  onToggleMobileRail,
}) => (
  <>
    <header className={cx(styles, 'tutorial-header')}>
      <div className={cx(styles, 'tutorial-header-top')}>
        <div className={cx(styles, 'tutorial-header-meta')}>
          <span className={cx(styles, 'tutorial-eyebrow')}>
            Archive Orientation · {completedCount} of {totalCount} complete
          </span>
          <h2 id={titleId} className={cx(styles, 'tutorial-title')}>
            Kinloom Archive Guide
          </h2>
        </div>
        <button type="button" className={cx(styles, 'tutorial-close-btn')} onClick={onClose}>
          Close
        </button>
      </div>
      <p id={descId} className={cx(styles, 'tutorial-desc')}>
        Calm, step-by-step orientation for reading family records, tracing places, and tending the archive.
        Reopen anytime from the Guide or Archive menu.
      </p>
    </header>

    <div className={cx(styles, 'tutorial-mobile-picker-bar')}>
      <button
        type="button"
        className={cx(styles, 'tutorial-mobile-picker-btn')}
        aria-expanded={mobileRailOpen}
        aria-label={buildAccessibleName(
          [
            `Chapter ${activeChapterIndex + 1} of ${totalCount}`,
            mobileRailOpen ? 'Hide chapters' : 'All chapters',
          ],
          activeChapterTitle
        )}
        onClick={onToggleMobileRail}
      >
        <span className={cx(styles, 'tutorial-mobile-picker-current')}>
          Chapter {activeChapterIndex + 1} of {totalCount}
        </span>
        <span>
          {mobileRailOpen ? 'Hide chapters' : 'All chapters'}{' '}
          <span aria-hidden="true">{mobileRailOpen ? '▴' : '▾'}</span>
        </span>
      </button>
    </div>
  </>
);

interface TutorialChapterRailItemProps {
  readonly chapter: CompiledKinloomTutorialChapter;
  readonly flatIndex: number;
  readonly isActive: boolean;
  readonly isDone: boolean;
  readonly onRegisterButton: (flatIndex: number, el: HTMLButtonElement | null) => void;
  readonly onSelectChapter: (chapterId: string) => void;
  readonly onRailKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>, flatIndex: number) => void;
}

const TutorialChapterRailItem: React.FC<TutorialChapterRailItemProps> = ({
  chapter,
  flatIndex,
  isActive,
  isDone,
  onRegisterButton,
  onSelectChapter,
  onRailKeyDown,
}) => {
  const duration = formatTutorialDuration(chapter.estimatedSeconds);
  return (
    <li>
      <button
        ref={(el) => {
          onRegisterButton(flatIndex, el);
        }}
        type="button"
        className={cx(styles, `tutorial-rail-btn${isActive ? ' is-active' : ''}`)}
        aria-current={isActive ? 'true' : undefined}
        onClick={() => {
          onSelectChapter(chapter.id);
        }}
        onKeyDown={(event) => {
          onRailKeyDown(event, flatIndex);
        }}
      >
        <span className={cx(styles, 'tutorial-rail-btn-top')}>
          <span className={cx(styles, 'tutorial-rail-btn-title')}>{chapter.title}</span>
          {isDone && <span className={cx(styles, 'tutorial-done-badge')}>✓ Done</span>}
        </span>
        <span className={cx(styles, 'tutorial-rail-btn-meta')}>
          <span>
            {chapter.steps.length} {chapter.steps.length === 1 ? 'step' : 'steps'}
          </span>
          {duration && <span>{duration}</span>}
        </span>
      </button>
    </li>
  );
};

export interface TutorialChapterRailProps {
  readonly catalog: ResolvedTutorialCatalog;
  readonly activeChapterId: string;
  readonly completedSet: ReadonlySet<string>;
  readonly mobileRailOpen: boolean;
  readonly onRegisterButton: (flatIndex: number, el: HTMLButtonElement | null) => void;
  readonly onSelectChapter: (chapterId: string) => void;
  readonly onRailKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>, flatIndex: number) => void;
}

export const TutorialChapterRail: React.FC<TutorialChapterRailProps> = ({
  catalog,
  activeChapterId,
  completedSet,
  mobileRailOpen,
  onRegisterButton,
  onSelectChapter,
  onRailKeyDown,
}) => (
  <nav
    aria-label="Tutorial chapters"
    className={cx(styles, `tutorial-rail${mobileRailOpen ? ' is-mobile-open' : ''}`)}
  >
    <div>
      <p className={cx(styles, 'tutorial-rail-group-label')}>Core Archive Guide</p>
      <ul className={cx(styles, 'tutorial-rail-list')}>
        {catalog.coreChapters.map((chapter, idx) => (
          <TutorialChapterRailItem
            key={chapter.id}
            chapter={chapter}
            flatIndex={idx}
            isActive={chapter.id === activeChapterId}
            isDone={completedSet.has(chapter.id)}
            onRegisterButton={onRegisterButton}
            onSelectChapter={onSelectChapter}
            onRailKeyDown={onRailKeyDown}
          />
        ))}
      </ul>
    </div>

    {catalog.pluginChapters.length > 0 && (
      <div>
        <p className={cx(styles, 'tutorial-rail-group-label')}>Installed Plugins</p>
        <ul className={cx(styles, 'tutorial-rail-list')}>
          {catalog.pluginChapters.map((chapter, idx) => (
            <TutorialChapterRailItem
              key={chapter.id}
              chapter={chapter}
              flatIndex={catalog.coreChapters.length + idx}
              isActive={chapter.id === activeChapterId}
              isDone={completedSet.has(chapter.id)}
              onRegisterButton={onRegisterButton}
              onSelectChapter={onSelectChapter}
              onRailKeyDown={onRailKeyDown}
            />
          ))}
        </ul>
      </div>
    )}
  </nav>
);

export interface TutorialStepStageProps {
  readonly stageRef: React.RefObject<HTMLElement | null>;
  readonly chapterHeadingRef?: React.RefObject<HTMLHeadingElement | null> | undefined;
  readonly stepHeadingRef?: React.RefObject<HTMLHeadingElement | null> | undefined;
  readonly activeChapter: CompiledKinloomTutorialChapter;
  readonly activeStep: CompiledKinloomTutorialChapter['steps'][number];
  readonly clampedStepIndex: number;
  readonly isChapterComplete: boolean;
  readonly baseUrl: string;
  readonly mediaBaseUrl: string | undefined;
  readonly reducedMotionOverride?: boolean | undefined;
  readonly effectiveMediaKind: TutorialMediaDisplayMode['kind'];
  readonly showTranscriptOpenByDefault: boolean;
  readonly onStageModeKindChange: (kind: TutorialMediaDisplayMode['kind']) => void;
}

export const TutorialStepStage: React.FC<TutorialStepStageProps> = ({
  stageRef,
  chapterHeadingRef,
  stepHeadingRef,
  activeChapter,
  activeStep,
  clampedStepIndex,
  isChapterComplete,
  baseUrl,
  mediaBaseUrl,
  reducedMotionOverride,
  effectiveMediaKind,
  showTranscriptOpenByDefault,
  onStageModeKindChange,
}) => (
  <section ref={stageRef} className={cx(styles, 'tutorial-stage')} aria-label={activeChapter.title}>
    <div className={cx(styles, 'tutorial-stage-header')}>
      <div className={cx(styles, 'tutorial-stage-kicker-row')}>
        <span className={cx(styles, 'tutorial-source-pill')}>
          {activeChapter.source === 'core' ? 'Core' : (activeChapter.pluginName ?? 'Plugin')}
        </span>
        <span className={cx(styles, 'tutorial-step-counter')}>
          Step {clampedStepIndex + 1} of {activeChapter.steps.length}
        </span>
        {isChapterComplete && <span className={cx(styles, 'tutorial-done-badge')}>✓ Completed</span>}
      </div>
      <h3 ref={chapterHeadingRef} tabIndex={-1} className={cx(styles, 'tutorial-chapter-heading')}>
        {activeChapter.title}
      </h3>
      <p className={cx(styles, 'tutorial-chapter-summary')}>{activeChapter.summary}</p>
    </div>

    <TutorialMediaStage
      step={activeStep}
      baseUrl={baseUrl}
      mediaBaseUrl={mediaBaseUrl}
      reducedMotionOverride={reducedMotionOverride}
      onModeKindChange={onStageModeKindChange}
    />

    {effectiveMediaKind !== 'card-only' && (
      <>
        <h4 ref={stepHeadingRef} tabIndex={-1} className={cx(styles, 'tutorial-step-title')}>
          {activeStep.title}
        </h4>
        <p className={cx(styles, 'tutorial-step-instructions')}>{activeStep.instructions}</p>
        {activeStep.highlights && activeStep.highlights.length > 0 && (
          <ul className={cx(styles, 'tutorial-highlights')}>
            {activeStep.highlights.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}

        <details
          key={`${activeChapter.id}:${activeStep.id}:${showTranscriptOpenByDefault ? 'open' : 'closed'}`}
          open={showTranscriptOpenByDefault}
          className={cx(styles, 'tutorial-transcript')}
        >
          <summary className={cx(styles, 'tutorial-transcript-summary')}>Read full transcript</summary>
          <p className={cx(styles, 'tutorial-transcript-body')}>{activeStep.transcript}</p>
        </details>
      </>
    )}
  </section>
);

export interface TutorialModalFooterProps {
  readonly clampedStepIndex: number;
  readonly isLastStep: boolean;
  readonly isChapterComplete: boolean;
  readonly hasNextIncompleteChapter: boolean;
  readonly targetRoute: string | undefined;
  readonly targetAction: TutorialTargetAction | undefined;
  readonly targetRouteLabel: string | undefined;
  readonly showFirstLoginControls: boolean;
  readonly suppressAutoOpenChecked: boolean;
  readonly prevStepBtnRef?: React.RefObject<HTMLButtonElement | null> | undefined;
  readonly onPrevStep: () => void;
  readonly onNextStep: () => void;
  readonly onTryItNow: () => void;
  readonly onCompleteChapter: () => void;
  readonly onSuppressAutoOpenChange: (checked: boolean) => void;
  readonly onSkipToChecklist: () => void;
}

export const TutorialModalFooter: React.FC<TutorialModalFooterProps> = ({
  clampedStepIndex,
  isLastStep,
  isChapterComplete,
  hasNextIncompleteChapter,
  targetRoute,
  targetAction,
  targetRouteLabel,
  showFirstLoginControls,
  suppressAutoOpenChecked,
  prevStepBtnRef,
  onPrevStep,
  onNextStep,
  onTryItNow,
  onCompleteChapter,
  onSuppressAutoOpenChange,
  onSkipToChecklist,
}) => {
  const isSearchAction = targetAction === 'open-search';
  const showTryItNow = isSearchAction || Boolean(targetRoute);
  const tryItNowLabel = isSearchAction
    ? (targetRouteLabel ?? 'Open Global Search')
    : (targetRouteLabel ?? targetRoute ?? '');
  const finalStepLabel = isChapterComplete
    ? hasNextIncompleteChapter
      ? 'Next incomplete chapter'
      : 'Close guide'
    : 'Mark chapter complete';

  return (
    <footer className={cx(styles, 'tutorial-footer')}>
      <div className={cx(styles, 'tutorial-footer-actions')}>
        <div className={cx(styles, 'tutorial-footer-group')}>
          <button
            ref={prevStepBtnRef}
            type="button"
            className={cx(styles, 'tutorial-btn')}
            disabled={clampedStepIndex === 0}
            onClick={onPrevStep}
          >
            Previous step
          </button>
          {showTryItNow && (
            <button
              type="button"
              className={cx(styles, 'tutorial-btn tutorial-btn-try')}
              onClick={onTryItNow}
            >
              {isSearchAction && (
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m21 21-4.35-4.35" />
                </svg>
              )}
              <span>Try it now: {tryItNowLabel}</span>
            </button>
          )}
        </div>

        <div className={cx(styles, 'tutorial-footer-group')}>
          {!isLastStep ? (
            <button
              type="button"
              className={cx(styles, 'tutorial-btn tutorial-btn-primary')}
              onClick={onNextStep}
            >
              Next step
            </button>
          ) : (
            <button
              type="button"
              className={cx(styles, 'tutorial-btn tutorial-btn-primary')}
              onClick={onCompleteChapter}
            >
              {finalStepLabel}
            </button>
          )}
        </div>
      </div>

      {showFirstLoginControls && (
        <div className={cx(styles, 'tutorial-first-login-bar')}>
          <label className={cx(styles, 'tutorial-suppress-label')}>
            <input
              type="checkbox"
              checked={suppressAutoOpenChecked}
              onChange={(event) => {
                onSuppressAutoOpenChange(event.target.checked);
              }}
            />
            <span>Don’t show automatically on sign-in</span>
          </label>
          <button type="button" className={cx(styles, 'tutorial-skip-link-btn')} onClick={onSkipToChecklist}>
            Skip to my setup checklist
          </button>
        </div>
      )}
    </footer>
  );
};
