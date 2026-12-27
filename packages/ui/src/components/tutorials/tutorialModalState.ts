import type React from 'react';
import { prefersReducedMotion } from '../../browser/motion.js';
import { getFocusableElements } from '../../hooks/useDialogFocusTrap.js';
import {
  DEFAULT_TUTORIAL_VIEWPORT_CONTEXT,
  resolveCoreTutorialStepForViewport,
  type TutorialViewportContext,
} from '../../lib/coreTutorialChapters.js';
import {
  type ResolvedTutorialCatalog,
  resolveTutorialMediaMode,
  type TutorialMediaDisplayMode,
} from '../../lib/tutorialModel.js';
import type { CompiledKinloomTutorialChapter } from '../../plugins/validatePlugins.js';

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
}): void {
  const { event, dialog, shellEl, clampedStepIndex, activeChapterStepsLength, setStepIndex } = params;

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
    setStepIndex((prev) => Math.min(activeChapterStepsLength - 1, prev + 1));
  } else if (event.key === 'ArrowLeft' && clampedStepIndex > 0) {
    event.preventDefault();
    setStepIndex((prev) => Math.max(0, prev - 1));
  }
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
  readonly viewportContext?: TutorialViewportContext | undefined;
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
    viewportContext,
    stageModeOverride,
  } = params;

  const activeChapter =
    catalog?.chapters.find((chapter) => chapter.id === selectedChapterId) ?? catalog?.chapters[0] ?? null;
  const clampedStepIndex = activeChapter ? Math.min(stepIndex, activeChapter.steps.length - 1) : 0;
  const rawActiveStep = activeChapter?.steps[clampedStepIndex] ?? null;
  const activeStep =
    activeChapter && rawActiveStep
      ? resolveCoreTutorialStepForViewport(
          activeChapter.id,
          rawActiveStep,
          viewportContext ?? DEFAULT_TUTORIAL_VIEWPORT_CONTEXT
        )
      : null;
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
