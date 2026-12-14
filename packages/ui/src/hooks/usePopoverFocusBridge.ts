import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { getFocusableElements } from './useDialogFocusTrap.js';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface ClosePopoverOptions {
  readonly restoreFocus?: boolean;
}

export interface UsePopoverFocusBridgeOptions {
  readonly isOpen: boolean;
  readonly anchorEl?: HTMLElement | null | undefined;
  readonly anchorRef?: { readonly current: HTMLElement | null } | undefined;
  readonly popoverRef: { readonly current: HTMLElement | null };
  readonly onDismiss: () => void;
}

export interface PopoverFocusBridge {
  readonly closePopover: (options?: ClosePopoverOptions) => void;
  readonly focusFirstInPopover: () => boolean;
  readonly isRestoringFocus: () => boolean;
}

function findNextFocusableAfterAnchor(anchorEl: HTMLElement, popoverEl: HTMLElement): HTMLElement | null {
  if (typeof document === 'undefined' || !document.body) {
    return null;
  }
  const docFocusables = getFocusableElements(document.body).filter((el) => !popoverEl.contains(el));
  const anchorIndex = docFocusables.indexOf(anchorEl);
  if (anchorIndex !== -1) {
    return docFocusables[anchorIndex + 1] ?? null;
  }
  return (
    docFocusables.find(
      (el) => (anchorEl.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    ) ?? null
  );
}

/**
 * Bridges logical keyboard Tab/Shift+Tab order, Escape dismissal, and focus restoration
 * between an inline trigger and a portaled `<dialog open>` popover without modal focus trapping.
 */
export function usePopoverFocusBridge({
  isOpen,
  anchorEl,
  anchorRef,
  popoverRef,
  onDismiss,
}: UsePopoverFocusBridgeOptions): PopoverFocusBridge {
  const suppressAnchorFocusRef = useRef(false);
  const anchorElRef = useRef<HTMLElement | null>(anchorEl ?? null);
  const onDismissRef = useRef(onDismiss);

  useIsomorphicLayoutEffect(() => {
    anchorElRef.current = anchorEl ?? null;
  }, [anchorEl]);

  useIsomorphicLayoutEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  const resolveAnchor = useCallback(
    (): HTMLElement | null => anchorElRef.current ?? anchorRef?.current ?? null,
    [anchorRef]
  );

  const isRestoringFocus = useCallback((): boolean => suppressAnchorFocusRef.current, []);

  const closePopover = useCallback(
    (options?: ClosePopoverOptions): void => {
      const restoreFocus = options?.restoreFocus ?? false;
      const anchor = resolveAnchor();
      onDismissRef.current();
      if (restoreFocus && anchor?.isConnected) {
        suppressAnchorFocusRef.current = true;
        try {
          anchor.focus({ preventScroll: true });
        } finally {
          suppressAnchorFocusRef.current = false;
        }
      }
    },
    [resolveAnchor]
  );

  const focusFirstInPopover = useCallback((): boolean => {
    const popoverEl = popoverRef.current;
    if (!popoverEl) {
      return false;
    }
    const focusables = getFocusableElements(popoverEl);
    const first = focusables[0];
    if (!first) {
      return false;
    }
    first.focus({ preventScroll: true });
    return true;
  }, [popoverRef]);

  const handleKeyDown = useEffectEvent((event: KeyboardEvent): void => {
    const popoverEl = popoverRef.current;
    const anchor = resolveAnchor();

    if (event.key === 'Escape') {
      if (event.repeat) {
        return;
      }
      const active = document.activeElement;
      const focusWasInside = Boolean(popoverEl && active && popoverEl.contains(active));
      event.preventDefault();
      event.stopPropagation();
      closePopover({ restoreFocus: focusWasInside });
      return;
    }

    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }

    if (!popoverEl || !anchor) {
      return;
    }

    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!active) {
      return;
    }

    if (!event.shiftKey && (active === anchor || anchor.contains(active))) {
      const focusables = getFocusableElements(popoverEl);
      if (focusables.length > 0) {
        event.preventDefault();
        focusables[0]?.focus({ preventScroll: true });
      }
      return;
    }

    if (popoverEl.contains(active)) {
      const focusables = getFocusableElements(popoverEl);
      if (focusables.length === 0) {
        return;
      }
      const [first] = focusables;
      const last = focusables.at(-1) ?? first;

      if (event.shiftKey) {
        if (active === first || active === popoverEl) {
          event.preventDefault();
          if (anchor.isConnected) {
            anchor.focus({ preventScroll: true });
          }
        }
        return;
      }

      if (active === last) {
        const nextFocusable = findNextFocusableAfterAnchor(anchor, popoverEl);
        if (nextFocusable) {
          event.preventDefault();
          closePopover({ restoreFocus: false });
          nextFocusable.focus({ preventScroll: true });
        } else {
          closePopover({ restoreFocus: false });
        }
      }
    }
  });

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      handleKeyDown(event);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return (): void => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isOpen]);

  return {
    closePopover,
    focusFirstInPopover,
    isRestoringFocus,
  };
}
