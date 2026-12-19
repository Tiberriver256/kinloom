import type React from 'react';
import { useEffect, useEffectEvent, useRef } from 'react';

export interface UseNativeModalDialogOptions {
  readonly dialogRef: React.RefObject<HTMLDialogElement | null>;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly deferClosedBy?: boolean | undefined;
  readonly initialFocusRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly getInitialFocusTarget?: ((dialog: HTMLDialogElement) => HTMLElement | null) | undefined;
  readonly returnFocusRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly preventScroll?: boolean | undefined;
  readonly reopenKey?: unknown;
}

/**
 * Returns true when the browser supports the native HTML `<dialog closedby="...">`
 * light-dismiss attribute (missing in Safari, which requires pointer fallback).
 */
export function supportsNativeClosedBy(): boolean {
  return typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
}

/**
 * Returns true when a pointer event occurs outside a rendered `<dialog>` bounding rect.
 */
export function isPointerOutsideDialog(
  dialog: HTMLDialogElement,
  event: Pick<PointerEvent, 'clientX' | 'clientY'>
): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    (event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom)
  );
}

function closeDialogElement(dialog: HTMLDialogElement): void {
  if (!dialog.open) {
    return;
  }
  if (typeof dialog.close === 'function') {
    try {
      dialog.close();
    } catch {
      dialog.removeAttribute('open');
    }
  } else {
    dialog.removeAttribute('open');
  }
  if (dialog.hasAttribute('open')) {
    dialog.removeAttribute('open');
  }
}

function openDialogElement(dialog: HTMLDialogElement): boolean {
  if (typeof dialog.showModal === 'function' && dialog.isConnected) {
    if (!dialog.open) {
      try {
        dialog.showModal();
        return true;
      } catch {
        dialog.setAttribute('open', '');
        return false;
      }
    }
    return true;
  }
  if (!dialog.open) {
    dialog.setAttribute('open', '');
  }
  return false;
}

function focusElement(target: HTMLElement | null, preventScroll: boolean): void {
  if (!target) {
    return;
  }
  if (preventScroll) {
    target.focus({ preventScroll: true });
  } else {
    target.focus();
  }
}

function restoreFocus(target: HTMLElement | null, preventScroll: boolean): void {
  if (!target || target === document.body || !target.isConnected) {
    return;
  }
  focusElement(target, preventScroll);
}

function attachBackdropPointerFallback(dialog: HTMLDialogElement, onDismiss: () => void): () => void {
  let pressedOutside = false;
  const handlePointerDown = (event: PointerEvent): void => {
    if (event.target !== dialog) {
      pressedOutside = false;
      return;
    }
    pressedOutside = isPointerOutsideDialog(dialog, event);
  };
  const handlePointerUp = (event: PointerEvent): void => {
    const clickedOutside = pressedOutside && event.target === dialog && isPointerOutsideDialog(dialog, event);
    pressedOutside = false;
    if (clickedOutside) {
      onDismiss();
    }
  };
  const handlePointerCancel = (): void => {
    pressedOutside = false;
  };
  dialog.addEventListener('pointerdown', handlePointerDown);
  dialog.addEventListener('pointerup', handlePointerUp);
  dialog.addEventListener('pointercancel', handlePointerCancel);
  return (): void => {
    dialog.removeEventListener('pointerdown', handlePointerDown);
    dialog.removeEventListener('pointerup', handlePointerUp);
    dialog.removeEventListener('pointercancel', handlePointerCancel);
  };
}

/**
 * Manages the native top-layer `<dialog>` lifecycle: `showModal()`/`close()` with
 * jsdom/attribute fallbacks, optional `requestAnimationFrame`-deferred `closedby="any"`,
 * `Escape` dismissal, initial focus, focus restoration, and Safari pointer backdrop fallback.
 */
export function useNativeModalDialog({
  dialogRef,
  isOpen,
  onClose,
  deferClosedBy = false,
  initialFocusRef,
  getInitialFocusTarget,
  returnFocusRef,
  preventScroll = false,
  reopenKey,
}: UseNativeModalDialogOptions): void {
  const invokerRef = useRef<HTMLElement | null>(null);
  const emitClose = useEffectEvent(onClose);
  const resolveInitialFocus = useEffectEvent((dialog: HTMLDialogElement): HTMLElement | null => {
    if (getInitialFocusTarget) {
      return getInitialFocusTarget(dialog);
    }
    return initialFocusRef?.current ?? null;
  });

  useEffect(() => {
    void reopenKey;
    const dialog = dialogRef.current;

    if (!isOpen) {
      if (dialog) {
        closeDialogElement(dialog);
      }
      if (!returnFocusRef) {
        const returnTarget = invokerRef.current;
        invokerRef.current = null;
        restoreFocus(returnTarget, preventScroll);
      }
      return undefined;
    }

    if (!dialog) {
      return undefined;
    }

    if (
      !returnFocusRef &&
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      !dialog.contains(document.activeElement)
    ) {
      invokerRef.current = document.activeElement;
    }

    if (!deferClosedBy) {
      dialog.setAttribute('closedby', 'any');
    }

    const usedNativeModal = openDialogElement(dialog);

    focusElement(resolveInitialFocus(dialog), preventScroll);

    let closed = false;
    const finishClose = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      const returnTarget = returnFocusRef ? returnFocusRef.current : invokerRef.current;
      if (!returnFocusRef) {
        invokerRef.current = null;
      }
      emitClose();
      restoreFocus(returnTarget, preventScroll);
    };

    const requestClose = (): void => {
      if (usedNativeModal && typeof dialog.close === 'function' && dialog.open) {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
        if (dialog.hasAttribute('open')) {
          dialog.removeAttribute('open');
        }
        finishClose();
        return;
      }
      dialog.removeAttribute('open');
      finishClose();
    };

    const handleCancel = (event: Event): void => {
      event.preventDefault();
      requestClose();
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        requestClose();
      }
    };

    const detachBackdropFallback = supportsNativeClosedBy()
      ? null
      : attachBackdropPointerFallback(dialog, requestClose);

    const closedByRaf = deferClosedBy
      ? window.requestAnimationFrame(() => {
          if (dialog.open) {
            dialog.setAttribute('closedby', 'any');
          }
        })
      : null;

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', finishClose);
    dialog.addEventListener('keydown', handleKeyDown);

    return (): void => {
      if (closedByRaf !== null) {
        window.cancelAnimationFrame(closedByRaf);
      }
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', finishClose);
      dialog.removeEventListener('keydown', handleKeyDown);
      detachBackdropFallback?.();
    };
  }, [dialogRef, isOpen, deferClosedBy, returnFocusRef, preventScroll, reopenKey]);
}
