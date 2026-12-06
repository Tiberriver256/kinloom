import type React from 'react';
import { useEffect, useEffectEvent, useRef } from 'react';

function isPointerOutsideRect(clientX: number, clientY: number, rect: DOMRect): boolean {
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom;
}

export function useLightboxScrollLock(isOpen: boolean): void {
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') {
      return undefined;
    }
    const prevBodyOverflow = document.body.style.overflow;
    const prevDocOverscroll = document.documentElement.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    return (): void => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overscrollBehavior = prevDocOverscroll;
    };
  }, [isOpen]);
}

export function useLightboxModalSync(
  dialogRef: React.RefObject<HTMLDialogElement | null>,
  closeButtonRef: React.RefObject<HTMLButtonElement | null>,
  isOpen: boolean
): void {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return undefined;
    }
    if (!isOpen) {
      if (dialog.open) {
        if (typeof dialog.close === 'function') {
          dialog.close();
        } else {
          dialog.removeAttribute('open');
        }
      }
      return undefined;
    }

    const previousFocus =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    dialog.setAttribute('closedby', 'any');
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }
    closeButtonRef.current?.focus();

    return (): void => {
      if (
        previousFocus &&
        previousFocus !== document.body &&
        !dialog.contains(previousFocus) &&
        previousFocus.isConnected
      ) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, [dialogRef, closeButtonRef, isOpen]);
}

export function useLightboxDismiss(
  dialogRef: React.RefObject<HTMLDialogElement | null>,
  isOpen: boolean,
  onClose: () => void
): void {
  const pressedOutsideRef = useRef(false);
  const handleCloseEvent = useEffectEvent(onClose);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !isOpen) {
      return undefined;
    }

    const handleNativeClose = (): void => {
      dialog.returnValue = '';
      handleCloseEvent();
    };
    dialog.addEventListener('close', handleNativeClose);

    const supportsClosedBy =
      typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

    const handlePointerDownOutside = (event: PointerEvent): void => {
      if (event.target !== dialog) {
        pressedOutsideRef.current = false;
        return;
      }
      const rect = dialog.getBoundingClientRect();
      pressedOutsideRef.current =
        rect.width > 0 && rect.height > 0 && isPointerOutsideRect(event.clientX, event.clientY, rect);
    };

    const handlePointerUpOutside = (event: PointerEvent): void => {
      const rect = dialog.getBoundingClientRect();
      const clickedOutside =
        pressedOutsideRef.current &&
        event.target === dialog &&
        rect.width > 0 &&
        rect.height > 0 &&
        isPointerOutsideRect(event.clientX, event.clientY, rect);
      pressedOutsideRef.current = false;
      if (!clickedOutside) {
        return;
      }
      if (typeof dialog.close === 'function' && dialog.open) {
        dialog.close();
      } else {
        handleCloseEvent();
      }
    };

    const hasNativeModal = typeof dialog.showModal === 'function';
    const handleWindowEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return;
      }
      if (event.target instanceof Node && dialog.contains(event.target)) {
        return;
      }
      event.preventDefault();
      handleCloseEvent();
    };
    if (!hasNativeModal) {
      window.addEventListener('keydown', handleWindowEscape);
    }

    if (!supportsClosedBy) {
      dialog.addEventListener('pointerdown', handlePointerDownOutside);
      dialog.addEventListener('pointerup', handlePointerUpOutside);
    }

    return (): void => {
      dialog.removeEventListener('close', handleNativeClose);
      if (!hasNativeModal) {
        window.removeEventListener('keydown', handleWindowEscape);
      }
      if (!supportsClosedBy) {
        dialog.removeEventListener('pointerdown', handlePointerDownOutside);
        dialog.removeEventListener('pointerup', handlePointerUpOutside);
      }
    };
  }, [dialogRef, isOpen]);
}
