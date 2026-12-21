import type React from 'react';
import { useEffect, useId, useRef } from 'react';
import { cx } from '../lib/cx.js';
import { useDialogFocusTrap } from './useDialogFocusTrap.js';

export const MOBILE_FILTER_DRAWER_BREAKPOINT = 768;

export type MobileFilterDrawerDialogProps =
  | { readonly role: 'dialog'; readonly 'aria-modal': 'true'; readonly 'aria-labelledby': string }
  | Readonly<Record<string, never>>;

export interface UseMobileFilterDrawerOptions {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly backdropAttr: `data-${string}`;
  readonly styles: Readonly<Record<string, string>>;
  readonly prefix: string;
}

export interface UseMobileFilterDrawerResult {
  readonly open: boolean;
  readonly backdropAttr: `data-${string}`;
  readonly cls: (suffix: string, ...extra: ReadonlyArray<string | false | null | undefined>) => string;
  readonly panelId: string;
  readonly titleId: string;
  readonly shellRef: React.RefObject<HTMLDivElement | null>;
  readonly triggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly closeRef: React.RefObject<HTMLButtonElement | null>;
  readonly dialogRef: React.RefObject<HTMLDivElement | null>;
  readonly dialogProps: MobileFilterDrawerDialogProps;
  readonly close: () => void;
  readonly closeAndFocus: () => void;
}

export function useMobileFilterDrawer({
  open,
  onClose,
  backdropAttr,
  styles,
  prefix,
}: UseMobileFilterDrawerOptions): UseMobileFilterDrawerResult {
  const panelId = useId();
  const titleId = `${panelId}-title`;
  const shellRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const closeAndFocus = (): void => {
    onCloseRef.current();
    triggerRef.current?.focus();
  };

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    open,
    onClose,
    initialFocusRef: closeRef,
  });

  useEffect(() => {
    if (!open) return undefined;
    const doc = document;
    const backdropSelector = `[${backdropAttr}="true"]`;
    const onPointerDown = ({ target }: MouseEvent): void => {
      if (target instanceof Element && target.closest(backdropSelector)) return;
      if (shellRef.current && target instanceof Node && !shellRef.current.contains(target)) {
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
    doc.addEventListener('mousedown', onPointerDown);
    doc.addEventListener('keydown', onKeyDown);

    const htmlStyle = doc.documentElement.style;
    const bodyStyle = doc.body.style;
    let locked = false;
    let prevHtml = '';
    let prevBody = '';
    const setLock = (lock: boolean): void => {
      if (locked === lock) return;
      locked = lock;
      if (lock) {
        prevHtml = htmlStyle.overflow;
        prevBody = bodyStyle.overflow;
        htmlStyle.overflow = bodyStyle.overflow = 'hidden';
      } else {
        htmlStyle.overflow = prevHtml;
        bodyStyle.overflow = prevBody;
      }
    };
    const isMobile = (): boolean => window.innerWidth <= MOBILE_FILTER_DRAWER_BREAKPOINT;
    const onResize = (): void => {
      const mobile = isMobile();
      setLock(mobile);
      if (!mobile) onCloseRef.current();
    };
    if (isMobile()) setLock(true);
    window.addEventListener('resize', onResize, { passive: true });

    return (): void => {
      doc.removeEventListener('mousedown', onPointerDown);
      doc.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      setLock(false);
    };
  }, [open, backdropAttr]);

  const dialogProps: MobileFilterDrawerDialogProps = open
    ? { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }
    : {};

  return {
    open,
    backdropAttr,
    cls: (suffix, ...extra) => cx(styles, `${prefix}-${suffix}`, ...extra),
    panelId,
    titleId,
    shellRef,
    triggerRef,
    closeRef,
    dialogRef,
    dialogProps,
    close: onClose,
    closeAndFocus,
  };
}
