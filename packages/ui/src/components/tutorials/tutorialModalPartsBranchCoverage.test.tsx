import { describe, expect, it, vi } from 'vitest';
import type { CompiledKinloomTutorialChapter } from '../../plugins/validatePlugins.js';
import {
  findNextIncompleteChapterId,
  focusOnboardingChecklistLater,
  handleTutorialDialogKeyDown,
  handleTutorialRailKeyDown,
  isStepKeyInteractiveElement,
  resolveTutorialModalDerivedState,
} from './TutorialModalParts.js';

function makeChapter(id: string, stepCount = 2): CompiledKinloomTutorialChapter {
  return {
    id,
    title: `Chapter ${id}`,
    summary: `Summary ${id}`,
    category: 'explore',
    roles: ['viewer'],
    estimatedSeconds: 60,
    steps: Array.from({ length: stepCount }, (_, idx) => ({
      id: `step_${idx + 1}`,
      title: `Step ${idx + 1}`,
      body: `Body ${idx + 1}`,
      media: {
        kind: 'static-slide' as const,
        src: `/tutorials/${id}-${idx + 1}.png`,
        alt: `Slide ${idx + 1}`,
      },
      transcript: `Transcript ${idx + 1}`,
    })),
  } as unknown as CompiledKinloomTutorialChapter;
}

describe('TutorialModalParts branch coverage', () => {
  it('classifies interactive elements for tutorial step keyboard navigation', () => {
    expect(isStepKeyInteractiveElement(null)).toBe(false);
    expect(isStepKeyInteractiveElement(document.createElement('textarea'))).toBe(true);
    expect(isStepKeyInteractiveElement(document.createElement('select'))).toBe(true);
    expect(isStepKeyInteractiveElement(document.createElement('video'))).toBe(true);
    expect(isStepKeyInteractiveElement(document.createElement('audio'))).toBe(true);

    const textInput = document.createElement('input');
    textInput.type = 'text';
    expect(isStepKeyInteractiveElement(textInput)).toBe(true);

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    expect(isStepKeyInteractiveElement(checkbox)).toBe(false);

    const radio = document.createElement('input');
    radio.type = 'radio';
    expect(isStepKeyInteractiveElement(radio)).toBe(false);

    const editable = document.createElement('div');
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    expect(isStepKeyInteractiveElement(editable)).toBe(true);

    const plainDiv = document.createElement('div');
    expect(isStepKeyInteractiveElement(plainDiv)).toBeFalsy();
  });

  it('handles tutorial dialog keydown for Shift+Tab wrap, modifiers, interactive targets, and ArrowLeft/ArrowRight', () => {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    const shell = document.createElement('div');
    shell.tabIndex = -1;
    const btn = document.createElement('button');
    btn.textContent = 'Close';
    dialog.appendChild(shell);
    dialog.appendChild(btn);
    document.body.appendChild(dialog);

    const setStepIndex = vi.fn();

    // Shift+Tab when activeElement is shellEl focuses last focusable
    shell.focus();
    const shiftTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true });
    handleTutorialDialogKeyDown({
      event: shiftTab,
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 3,
      setStepIndex,
    });
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(btn);

    // Modifier key returns early
    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 3,
      setStepIndex,
    });
    expect(setStepIndex).not.toHaveBeenCalled();

    // Non-arrow key returns early
    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'Enter' }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 3,
      setStepIndex,
    });
    expect(setStepIndex).not.toHaveBeenCalled();

    // Interactive target returns early
    const ta = document.createElement('textarea');
    const interactiveEvt = new KeyboardEvent('keydown', { key: 'ArrowRight' });
    Object.defineProperty(interactiveEvt, 'target', { value: ta });
    handleTutorialDialogKeyDown({
      event: interactiveEvt,
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 3,
      setStepIndex,
    });
    expect(setStepIndex).not.toHaveBeenCalled();

    // ArrowRight advances step
    const rightEvt = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
    handleTutorialDialogKeyDown({
      event: rightEvt,
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 3,
      setStepIndex,
    });
    expect(rightEvt.defaultPrevented).toBe(true);
    const nextUpdater = setStepIndex.mock.calls[0]?.[0] as (n: number) => number;
    expect(nextUpdater(0)).toBe(1);

    // ArrowLeft retreats step
    const leftEvt = new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true });
    handleTutorialDialogKeyDown({
      event: leftEvt,
      dialog,
      shellEl: shell,
      clampedStepIndex: 2,
      activeChapterStepsLength: 3,
      setStepIndex,
    });
    expect(leftEvt.defaultPrevented).toBe(true);
    const prevUpdater = setStepIndex.mock.calls[1]?.[0] as (n: number) => number;
    expect(prevUpdater(2)).toBe(1);

    dialog.remove();
  });

  it('handles rail keydown navigation, next incomplete chapter lookup, derived state, and focus timer', () => {
    const ch1 = makeChapter('ch1');
    const ch2 = makeChapter('ch2');
    const ch3 = makeChapter('ch3');
    const chapters = [ch1, ch2, ch3];
    const onSelectChapter = vi.fn();
    const b1 = document.createElement('button');
    const b2 = document.createElement('button');
    const b3 = document.createElement('button');
    const focusSpy = vi.spyOn(b2, 'focus');

    // Non-arrow key ignored
    handleTutorialRailKeyDown({
      event: { key: 'Enter', preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLButtonElement>,
      flatIndex: 0,
      chapters,
      railButtons: [b1, b2, b3],
      onSelectChapter,
    });
    expect(onSelectChapter).not.toHaveBeenCalled();

    // Empty chapters ignored
    handleTutorialRailKeyDown({
      event: {
        key: 'ArrowDown',
        preventDefault: vi.fn(),
      } as unknown as React.KeyboardEvent<HTMLButtonElement>,
      flatIndex: 0,
      chapters: [],
      railButtons: [],
      onSelectChapter,
    });
    expect(onSelectChapter).not.toHaveBeenCalled();

    // ArrowDown moves to index 1
    handleTutorialRailKeyDown({
      event: {
        key: 'ArrowDown',
        preventDefault: vi.fn(),
      } as unknown as React.KeyboardEvent<HTMLButtonElement>,
      flatIndex: 0,
      chapters,
      railButtons: [b1, b2, b3],
      onSelectChapter,
    });
    expect(onSelectChapter).toHaveBeenCalledWith('ch2');
    expect(focusSpy).toHaveBeenCalledTimes(1);

    // ArrowUp wraps to last
    handleTutorialRailKeyDown({
      event: { key: 'ArrowUp', preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLButtonElement>,
      flatIndex: 0,
      chapters,
      railButtons: [b1, b2, b3],
      onSelectChapter,
    });
    expect(onSelectChapter).toHaveBeenLastCalledWith('ch3');

    expect(findNextIncompleteChapterId(chapters, 'ch1', new Set(['ch2']))).toBe('ch3');
    expect(findNextIncompleteChapterId(chapters, 'ch1', new Set(['ch2', 'ch3']))).toBeNull();

    // Derived state with missing catalog
    const emptyDerived = resolveTutorialModalDerivedState({
      catalog: undefined,
      selectedChapterId: null,
      stepIndex: 0,
      completedSet: new Set(),
      reducedMotionOverride: true,
      mediaBaseUrl: undefined,
      baseUrl: '/',
      stageModeOverride: null,
    });
    expect(emptyDerived.activeChapter).toBeNull();
    expect(emptyDerived.effectiveMediaKind).toBe('card-only');

    // Derived state with valid catalog + stageModeOverride
    const populatedDerived = resolveTutorialModalDerivedState({
      catalog: { chapters, groups: [], totalCount: 3 } as unknown as Parameters<
        typeof resolveTutorialModalDerivedState
      >[0]['catalog'],
      selectedChapterId: 'ch2',
      stepIndex: 5,
      completedSet: new Set(['ch2']),
      reducedMotionOverride: true,
      mediaBaseUrl: undefined,
      baseUrl: '/',
      stageModeOverride: { key: 'ch2:step_2', kind: 'video' },
    });
    expect(populatedDerived.activeChapter?.id).toBe('ch2');
    expect(populatedDerived.isChapterComplete).toBe(true);
    expect(populatedDerived.isLastStep).toBe(true);
    expect(populatedDerived.effectiveMediaKind).toBe('video');

    vi.useFakeTimers();
    const checklistEl = document.createElement('section');
    checklistEl.id = 'onboarding-checklist';
    const checklistFocus = vi.spyOn(checklistEl, 'focus');
    document.body.appendChild(checklistEl);
    focusOnboardingChecklistLater();
    vi.advanceTimersByTime(10);
    expect(checklistFocus).toHaveBeenCalledTimes(1);
    checklistEl.remove();
    vi.useRealTimers();
  });
});
