import { useEffect, useLayoutEffect, useRef } from 'react';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(', ');

const activeDialogStack: HTMLElement[] = [];

function hasHiddenDomState(el: HTMLElement): boolean {
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') {
    return true;
  }
  if (el.style.display === 'none' || el.style.visibility === 'hidden') {
    return true;
  }
  return Boolean(el.closest('[hidden], [inert], [aria-hidden="true"]'));
}

function isElementVisible(el: HTMLElement): boolean {
  if (hasHiddenDomState(el)) {
    return false;
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
  }
  return true;
}

function isFocusableCandidate(el: HTMLElement): boolean {
  if (el.classList.contains('lightbox-backdrop-close')) {
    return false;
  }
  if (el.tabIndex < 0) {
    return false;
  }
  return isElementVisible(el);
}

function findFirstFocusableElement(container: HTMLElement): HTMLElement | null {
  const candidates = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  for (const el of candidates) {
    if (isFocusableCandidate(el)) {
      return el;
    }
  }
  return null;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  const result: HTMLElement[] = [];
  for (const el of candidates) {
    if (!isFocusableCandidate(el)) {
      continue;
    }
    result.push(el);
  }
  return result;
}

export interface UseDialogFocusTrapOptions<T extends HTMLElement = HTMLDialogElement> {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly initialFocusRef?: React.RefObject<HTMLElement | null>;
  readonly containerRef?: React.RefObject<T | null> | undefined;
  readonly shouldRestoreFocus?: (() => boolean) | undefined;
}

/**
 * Traps keyboard Tab/Shift+Tab focus inside an open overlay dialog, closes on Escape
 * only when topmost in the active dialog stack, sets initial focus on open, and restores
 * focus to the previously focused element on close.
 */
export function useDialogFocusTrap<T extends HTMLElement = HTMLDialogElement>({
  open,
  onClose,
  initialFocusRef,
  containerRef: externalContainerRef,
  shouldRestoreFocus,
}: UseDialogFocusTrapOptions<T>): React.RefObject<T | null> {
  const internalContainerRef = useRef<T | null>(null);
  const containerRef = externalContainerRef ?? internalContainerRef;
  const onCloseRef = useRef(onClose);
  const shouldRestoreFocusRef = useRef(shouldRestoreFocus);
  useIsomorphicLayoutEffect(() => {
    onCloseRef.current = onClose;
    shouldRestoreFocusRef.current = shouldRestoreFocus;
  }, [onClose, shouldRestoreFocus]);

  useEffect(() => {
    if (!open || typeof document === 'undefined' || typeof window === 'undefined') {
      return undefined;
    }
    const container = containerRef.current;
    if (!container) {
      return undefined;
    }

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    activeDialogStack.push(container);

    const focusInitial = (): void => {
      const explicitTarget = initialFocusRef?.current;
      if (explicitTarget && container.contains(explicitTarget) && !hasHiddenDomState(explicitTarget)) {
        explicitTarget.focus({ preventScroll: true });
        if (document.activeElement === explicitTarget) {
          return;
        }
      }
      const firstFocusable = findFirstFocusableElement(container);
      if (firstFocusable) {
        firstFocusable.focus({ preventScroll: true });
      } else {
        if (!container.hasAttribute('tabindex')) {
          container.setAttribute('tabindex', '-1');
        }
        container.focus({ preventScroll: true });
      }
    };

    focusInitial();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (activeDialogStack.at(-1) !== container) {
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key === 'Tab') {
        const focusables = getFocusableElements(container);
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus({ preventScroll: true });
          return;
        }
        const [first] = focusables;
        const last = focusables.at(-1) ?? first;
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

        if (event.shiftKey) {
          if (!active || !container.contains(active) || active === first) {
            event.preventDefault();
            last?.focus({ preventScroll: true });
          }
        } else if (!active || !container.contains(active) || active === last) {
          event.preventDefault();
          first?.focus({ preventScroll: true });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);

    return (): void => {
      window.removeEventListener('keydown', onKeyDown, true);
      const stackIdx = activeDialogStack.lastIndexOf(container);
      if (stackIdx !== -1) {
        activeDialogStack.splice(stackIdx, 1);
      }
      if (shouldRestoreFocusRef.current && !shouldRestoreFocusRef.current()) {
        return;
      }
      if (previousFocus && previousFocus !== document.body && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      } else {
        const fallbackTrigger = Array.from(
          document.querySelectorAll<HTMLElement>(
            'button[aria-label="Archive menu"], header button[aria-haspopup="menu"]'
          )
        ).find((el) => el.isConnected && isElementVisible(el));
        if (fallbackTrigger) {
          fallbackTrigger.focus({ preventScroll: true });
        }
      }
    };
  }, [open, initialFocusRef, containerRef]);

  return containerRef;
}

/**
 * Focuses the dialog's `[data-autofocus-primary="true"]` field on fine-pointer
 * devices without stealing focus if the user has already focused another control
 * inside the dialog.
 */
export function focusPrimaryDialogInput(
  dialog: HTMLElement | null,
  closeButton?: HTMLElement | null
): boolean {
  if (!dialog) {
    return false;
  }
  const isCoarsePointer =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  if (isCoarsePointer) {
    return false;
  }
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    dialog.contains(active) &&
    active !== dialog &&
    active !== closeButton
  ) {
    return false;
  }
  const firstInput = dialog.querySelector<HTMLElement>('[data-autofocus-primary="true"]');
  if (!firstInput || firstInput.hasAttribute('disabled')) {
    return false;
  }
  firstInput.focus({ preventScroll: true });
  return true;
}
