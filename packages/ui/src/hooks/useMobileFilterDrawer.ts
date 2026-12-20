import type React from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { useDialogFocusTrap } from './useDialogFocusTrap.js';

export const MOBILE_FILTER_DRAWER_BREAKPOINT = 768;

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export type MobileFilterDrawerDialogProps =
  | { readonly role: 'dialog'; readonly 'aria-modal': 'true'; readonly 'aria-labelledby': string }
  | Readonly<Record<string, never>>;

export interface UseMobileFilterDrawerOptions {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly backdropDataAttribute: `data-${string}`;
}

export interface UseMobileFilterDrawerResult {
  readonly panelId: string;
  readonly titleId: string;
  readonly shellRef: React.RefObject<HTMLDivElement | null>;
  readonly triggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly closeButtonRef: React.RefObject<HTMLButtonElement | null>;
  readonly dialogRef: React.RefObject<HTMLDivElement | null>;
  readonly dialogProps: MobileFilterDrawerDialogProps;
  readonly closeAndRestoreFocus: () => void;
}

export function useMobileFilterDrawer({
  open,
  onClose,
  backdropDataAttribute,
}: UseMobileFilterDrawerOptions): UseMobileFilterDrawerResult {
  const panelId = useId();
  const titleId = `${panelId}-title`;
  const shellRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);

  useIsomorphicLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const handleClose = useCallback((): void => {
    onCloseRef.current();
  }, []);

  const closeAndRestoreFocus = useCallback((): void => {
    onCloseRef.current();
    triggerRef.current?.focus();
  }, []);

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    open,
    onClose: handleClose,
    initialFocusRef: closeButtonRef,
  });

  useEffect(() => {
    if (!open) return undefined;
    const backdropSelector = `[${backdropDataAttribute}="true"]`;
    const onPointerDown = (e: MouseEvent): void => {
      if (e.target instanceof Element && e.target.closest(backdropSelector)) return;
      if (shellRef.current && e.target instanceof Node && !shellRef.current.contains(e.target)) {
        onCloseRef.current();
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return (): void => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, backdropDataAttribute]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const { documentElement: html, body } = document;
    let locked = false;
    let prevHtmlOverflow = '';
    let prevBodyOverflow = '';

    const lockScroll = (): void => {
      if (locked) return;
      prevHtmlOverflow = html.style.overflow;
      prevBodyOverflow = body.style.overflow;
      html.style.overflow = 'hidden';
      body.style.overflow = 'hidden';
      locked = true;
    };
    const unlockScroll = (): void => {
      if (!locked) return;
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      locked = false;
    };
    const handleResize = (): void => {
      if (window.innerWidth <= MOBILE_FILTER_DRAWER_BREAKPOINT) {
        lockScroll();
      } else {
        unlockScroll();
        onCloseRef.current();
      }
    };

    if (window.innerWidth <= MOBILE_FILTER_DRAWER_BREAKPOINT) lockScroll();
    window.addEventListener('resize', handleResize, { passive: true });
    return (): void => {
      window.removeEventListener('resize', handleResize);
      unlockScroll();
    };
  }, [open]);

  const dialogProps: MobileFilterDrawerDialogProps = open
    ? { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }
    : {};

  return {
    panelId,
    titleId,
    shellRef,
    triggerRef,
    closeButtonRef,
    dialogRef,
    dialogProps,
    closeAndRestoreFocus,
  };
}
