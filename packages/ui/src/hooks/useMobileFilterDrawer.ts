import type React from 'react';
import { useEffect, useId, useRef } from 'react';
import { useDialogFocusTrap } from './useDialogFocusTrap.js';

export const MOBILE_FILTER_DRAWER_BREAKPOINT = 768;

export type MobileFilterDrawerDialogProps =
  | { readonly role: 'dialog'; readonly 'aria-modal': 'true'; readonly 'aria-labelledby': string }
  | Readonly<Record<string, never>>;

export interface UseMobileFilterDrawerOptions {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly backdropDataAttribute: `data-${string}`;
}

export interface UseMobileFilterDrawerResult {
  readonly open: boolean;
  readonly backdropDataAttribute: `data-${string}`;
  readonly panelId: string;
  readonly titleId: string;
  readonly shellRef: React.RefObject<HTMLDivElement | null>;
  readonly triggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly closeButtonRef: React.RefObject<HTMLButtonElement | null>;
  readonly dialogRef: React.RefObject<HTMLDivElement | null>;
  readonly dialogProps: MobileFilterDrawerDialogProps;
  readonly close: () => void;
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

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const closeAndRestoreFocus = (): void => {
    onCloseRef.current();
    triggerRef.current?.focus();
  };

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    open,
    onClose,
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

    const { documentElement: html, body } = document;
    let locked = false;
    let prevHtml = '';
    let prevBody = '';
    const setLock = (lock: boolean): void => {
      if (locked === lock) return;
      if (lock) {
        prevHtml = html.style.overflow;
        prevBody = body.style.overflow;
        html.style.overflow = body.style.overflow = 'hidden';
      } else {
        html.style.overflow = prevHtml;
        body.style.overflow = prevBody;
      }
      locked = lock;
    };
    const onResize = (): void => {
      const mobile = window.innerWidth <= MOBILE_FILTER_DRAWER_BREAKPOINT;
      setLock(mobile);
      if (!mobile) onCloseRef.current();
    };
    if (window.innerWidth <= MOBILE_FILTER_DRAWER_BREAKPOINT) setLock(true);
    window.addEventListener('resize', onResize, { passive: true });

    return (): void => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      setLock(false);
    };
  }, [open, backdropDataAttribute]);

  const dialogProps: MobileFilterDrawerDialogProps = open
    ? { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }
    : {};

  return {
    open,
    backdropDataAttribute,
    panelId,
    titleId,
    shellRef,
    triggerRef,
    closeButtonRef,
    dialogRef,
    dialogProps,
    close: onClose,
    closeAndRestoreFocus,
  };
}
