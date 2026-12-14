import type { EntityPayload } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { useOptionalOnboarding } from '../../../context/OnboardingContext.js';
import { focusPrimaryDialogInput } from '../../../hooks/useDialogFocusTrap.js';

export function useInitialSectionFocus(
  initialSection: 'pronunciation' | undefined,
  syncingRevision: boolean,
  dialogRef: React.RefObject<HTMLDialogElement | null>,
  closeBtnRef: React.RefObject<HTMLButtonElement | null>,
  pronunciationFieldsetRef: React.RefObject<HTMLFieldSetElement | null>,
  pronunciationPrimaryFocusRef: React.RefObject<HTMLElement | null>
): void {
  const hasScrolledRef = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus pronunciation section once revision sync finishes
  useEffect(() => {
    if (initialSection !== 'pronunciation') {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      const fieldset = pronunciationFieldsetRef.current;
      if (fieldset && !hasScrolledRef.current) {
        hasScrolledRef.current = true;
        if (typeof fieldset.scrollIntoView === 'function') {
          fieldset.scrollIntoView({ block: 'start', behavior: 'auto' });
        }
      }
      const focusTarget = pronunciationPrimaryFocusRef.current;
      if (focusTarget && !focusTarget.hasAttribute('disabled')) {
        focusTarget.focus({ preventScroll: true });
      }
    }, 20);
    return (): void => {
      window.clearTimeout(timer);
    };
  }, [initialSection, syncingRevision, pronunciationFieldsetRef, pronunciationPrimaryFocusRef]);

  useEffect(() => {
    if (initialSection === 'pronunciation' || syncingRevision) {
      return;
    }
    focusPrimaryDialogInput(dialogRef.current, closeBtnRef.current);
  }, [initialSection, syncingRevision, dialogRef, closeBtnRef]);
}

export function useEditorMachineSideEffects(
  actorRef: {
    subscribe: (
      listener: (state: {
        matches: (s: 'saved' | 'reverted' | 'conflict409' | 'networkErrorRetryable' | 'deleted') => boolean;
        context: { baseRevisionId: number; baseSnapshot: EntityPayload };
      }) => void
    ) => { unsubscribe: () => void };
  },
  send: (event: { type: 'DISMISS_DELETED' }) => void,
  bodyRef: React.RefObject<HTMLDivElement | null>,
  callbacksRef: React.RefObject<{
    reloadArchive: () => void;
    onSaved?: ((revisionId: number, snapshot: EntityPayload) => void) | undefined;
    onReverted?: ((revisionId: number, snapshot: EntityPayload) => void) | undefined;
    onDeleted?: (() => void) | undefined;
    onClose: () => void;
  }>,
  onResetFormFlags: () => void
): void {
  const onboarding = useOptionalOnboarding();
  const recordSignalRef = useRef(onboarding?.recordSignal);
  useEffect(() => {
    recordSignalRef.current = onboarding?.recordSignal;
  }, [onboarding?.recordSignal]);

  const resetFlagsRef = useRef(onResetFormFlags);
  useEffect(() => {
    resetFlagsRef.current = onResetFormFlags;
  }, [onResetFormFlags]);

  useEffect(() => {
    let prevSaved = false;
    let prevReverted = false;
    let prevErrorBanner = false;
    let prevDeleted = false;
    const subscription = actorRef.subscribe((state) => {
      const nowSaved = state.matches('saved');
      const nowReverted = state.matches('reverted');
      const nowErrorBanner = state.matches('conflict409') || state.matches('networkErrorRetryable');
      const nowDeleted = state.matches('deleted');

      if (nowSaved && !prevSaved) {
        resetFlagsRef.current();
        recordSignalRef.current?.('entity_saved');
        callbacksRef.current.reloadArchive();
        callbacksRef.current.onSaved?.(state.context.baseRevisionId, state.context.baseSnapshot);
      } else if (nowReverted && !prevReverted) {
        callbacksRef.current.reloadArchive();
        callbacksRef.current.onReverted?.(state.context.baseRevisionId, state.context.baseSnapshot);
      } else if (nowErrorBanner && !prevErrorBanner && bodyRef.current) {
        bodyRef.current.scrollTop = 0;
      }

      if (nowDeleted && !prevDeleted) {
        callbacksRef.current.reloadArchive();
        send({ type: 'DISMISS_DELETED' });
        callbacksRef.current.onDeleted?.();
        callbacksRef.current.onClose();
      }

      prevSaved = nowSaved;
      prevReverted = nowReverted;
      prevErrorBanner = nowErrorBanner;
      prevDeleted = nowDeleted;
    });
    return (): void => {
      subscription.unsubscribe();
    };
  }, [actorRef, send, bodyRef, callbacksRef]);
}
