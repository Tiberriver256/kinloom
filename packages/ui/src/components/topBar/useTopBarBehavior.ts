import type React from 'react';
import { useEffect, useLayoutEffect, useState } from 'react';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export const MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH = 1023;
export const COMPACT_DESKTOP_TOPBAR_MEDIA_QUERY = '(min-width: 1024px) and (max-width: 1279px)';

function matchesCompactDesktopTopBar(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return Boolean(window.matchMedia(COMPACT_DESKTOP_TOPBAR_MEDIA_QUERY)?.matches);
}

export function useCompactDesktopViewport(): boolean {
  const [isCompactDesktop, setIsCompactDesktop] = useState<boolean>(matchesCompactDesktopTopBar);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mql = window.matchMedia(COMPACT_DESKTOP_TOPBAR_MEDIA_QUERY);
    if (!mql) {
      return undefined;
    }
    const sync = (): void => {
      setIsCompactDesktop(Boolean(mql.matches));
    };
    sync();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', sync);
      return (): void => {
        mql.removeEventListener('change', sync);
      };
    }
    return undefined;
  }, []);

  return isCompactDesktop;
}
const TOPBAR_HIDE_MIN_SCROLL_Y = 140;
const TOPBAR_REVEAL_TOP_Y = 32;
const TOPBAR_HIDE_DELTA_PX = 18;
const TOPBAR_REVEAL_DELTA_PX = 12;
const TOPBAR_BOTTOM_BOUNCE_GUARD_PX = 24;

export interface TopBarScrollTracker {
  lastScrollY: number;
  directionAnchorY: number;
  lastDirection: 1 | -1 | 0;
}

export function getVisibleMenuControls(container: HTMLElement | null): HTMLElement[] {
  if (!container) {
    return [];
  }
  return [...container.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), summary')].filter(
    (el) => {
      if (el.closest('details:not([open])') && el.tagName !== 'SUMMARY') {
        return false;
      }
      if (typeof window !== 'undefined') {
        const cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') {
          return false;
        }
        const parentLi = el.closest('li');
        if (parentLi && window.getComputedStyle(parentLi).display === 'none') {
          return false;
        }
      }
      return true;
    }
  );
}

export function isFocusVisibleElement(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) {
    return false;
  }
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
}

const DEFAULT_TOPBAR_HEIGHT_PX = 58;
const activeTopBarHeaders = new Set<HTMLElement>();
let syncedTopbarHeightPx: number | null = null;

function releaseTopBarHeightSync(headerEl: HTMLElement): void {
  activeTopBarHeaders.delete(headerEl);
  for (const el of activeTopBarHeaders) {
    if (!el.isConnected) {
      activeTopBarHeaders.delete(el);
    }
  }
  if (activeTopBarHeaders.size === 0) {
    syncedTopbarHeightPx = null;
  }
}

export function getSyncedTopbarHeightPx(): number | null {
  return syncedTopbarHeightPx;
}

function readObservedBorderBoxHeight(entry: ResizeObserverEntry | undefined): number | null {
  if (!entry) {
    return null;
  }
  const boxSizes = entry.borderBoxSize;
  const firstBox = Array.isArray(boxSizes) ? boxSizes[0] : boxSizes;
  if (firstBox && typeof firstBox.blockSize === 'number' && firstBox.blockSize > 0) {
    return firstBox.blockSize;
  }
  const contentHeight = entry.contentRect?.height;
  return typeof contentHeight === 'number' && contentHeight > 0 ? contentHeight : null;
}

export function useTopBarHeightSync(headerRef: React.RefObject<HTMLElement | null>): void {
  useIsomorphicLayoutEffect(() => {
    const headerEl = headerRef.current;
    if (!headerEl || typeof window === 'undefined') {
      return undefined;
    }
    activeTopBarHeaders.add(headerEl);
    let cancelled = false;
    let lastMeasured = -1;
    let pendingFrame = false;
    let rafId: number | null = null;
    let pendingHeight: number | null = null;
    const applyHeight = (rawHeight: number): void => {
      if (cancelled) {
        return;
      }
      const measured = Math.floor(rawHeight);
      if (measured <= 0 || measured === lastMeasured) {
        return;
      }
      lastMeasured = measured;
      syncedTopbarHeightPx = measured;
      const rootStyle = document.documentElement.style;
      if (measured === DEFAULT_TOPBAR_HEIGHT_PX && !rootStyle.getPropertyValue('--topbar-height')) {
        return;
      }
      rootStyle.setProperty('--topbar-height', `${measured}px`);
    };
    const syncTopbarHeight = (): void => {
      if (cancelled) {
        return;
      }
      applyHeight(headerEl.getBoundingClientRect().height);
    };
    if (typeof ResizeObserver === 'undefined') {
      syncTopbarHeight();
      void document.fonts?.ready?.then(syncTopbarHeight);
      window.addEventListener('resize', syncTopbarHeight);
      return (): void => {
        cancelled = true;
        releaseTopBarHeightSync(headerEl);
        window.removeEventListener('resize', syncTopbarHeight);
      };
    }
    const flushObservedHeight = (): void => {
      pendingFrame = false;
      rafId = null;
      const nextHeight = pendingHeight;
      pendingHeight = null;
      if (nextHeight !== null) {
        applyHeight(nextHeight);
      } else {
        syncTopbarHeight();
      }
    };
    const observer = new ResizeObserver((entries) => {
      pendingHeight = readObservedBorderBoxHeight(entries[0]);
      if (typeof window.requestAnimationFrame !== 'function') {
        flushObservedHeight();
        return;
      }
      if (pendingFrame) {
        return;
      }
      pendingFrame = true;
      const id = window.requestAnimationFrame(flushObservedHeight);
      if (pendingFrame) {
        rafId = id;
      }
    });
    observer.observe(headerEl, { box: 'border-box' });
    return (): void => {
      cancelled = true;
      if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      releaseTopBarHeightSync(headerEl);
      observer.disconnect();
    };
  }, [headerRef]);
}

function resetTracker(tracker: TopBarScrollTracker, scrollY: number): void {
  tracker.lastScrollY = scrollY;
  tracker.directionAnchorY = scrollY;
  tracker.lastDirection = 0;
}

const KEYBOARD_NAV_KEYS = new Set([
  'Tab',
  'ArrowDown',
  'ArrowUp',
  'ArrowLeft',
  'ArrowRight',
  'Enter',
  ' ',
  'Escape',
]);

interface TopBarScrollDomCache {
  hasMutationObserver: boolean;
  dialogDirty: boolean;
  hasOpenDialog: boolean;
  layoutDirty: boolean;
  sentinel: HTMLElement | null;
  sentinelDocTop: number | null;
  maxScrollY: number;
}

function readHasOpenDialog(cache: TopBarScrollDomCache): boolean {
  if (document.body.style.position === 'fixed') {
    return true;
  }
  if (cache.hasMutationObserver && !cache.dialogDirty) {
    return cache.hasOpenDialog;
  }
  let open = false;
  const dialogs = document.getElementsByTagName('dialog');
  for (const dialog of dialogs) {
    if (dialog.open) {
      open = true;
      break;
    }
  }
  if (!open) {
    open = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
  }
  cache.hasOpenDialog = open;
  if (cache.hasMutationObserver) {
    cache.dialogDirty = false;
  }
  return open;
}

function readScrollGeometry(
  cache: TopBarScrollDomCache,
  scrollY: number
): { readonly jumpSentinelTop: number | null; readonly maxScrollY: number } {
  const needsSentinelLookup = cache.sentinel !== null && !cache.sentinel.isConnected;
  if (cache.layoutDirty || needsSentinelLookup) {
    const sentinel = cache.sentinel?.isConnected
      ? cache.sentinel
      : document.querySelector<HTMLElement>(
          '[data-jump-strip-sentinel="true"], [data-sticky-subbar-sentinel="true"]'
        );
    cache.sentinel = sentinel;
    cache.sentinelDocTop = sentinel ? sentinel.getBoundingClientRect().top + scrollY : null;
    cache.maxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    cache.layoutDirty = false;
  }
  return {
    jumpSentinelTop: cache.sentinelDocTop !== null ? cache.sentinelDocTop - scrollY : null,
    maxScrollY: cache.maxScrollY,
  };
}

function evaluateMobileTopBarScroll(params: {
  tracker: TopBarScrollTracker;
  hadOpenDialogRef: { current: boolean };
  domCache: TopBarScrollDomCache;
  lastInteractionWasKeyboardRef: React.RefObject<boolean>;
  setIsMobileViewport: (mobile: boolean) => void;
  setTopbarHidden: (hidden: boolean) => void;
  setHeaderFocused: (focused: boolean) => void;
}): void {
  const {
    tracker,
    hadOpenDialogRef,
    domCache,
    lastInteractionWasKeyboardRef,
    setIsMobileViewport,
    setTopbarHidden,
    setHeaderFocused,
  } = params;

  const scrollY = Math.max(0, window.scrollY);
  const mobileNow = window.innerWidth <= MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH;
  setIsMobileViewport(mobileNow);

  if (!mobileNow) {
    setTopbarHidden(false);
    resetTracker(tracker, scrollY);
    return;
  }

  const hasOpenDialog = readHasOpenDialog(domCache);
  if (hasOpenDialog) {
    hadOpenDialogRef.current = true;
    resetTracker(tracker, scrollY);
    return;
  }
  if (hadOpenDialogRef.current) {
    hadOpenDialogRef.current = false;
    resetTracker(tracker, scrollY);
    if (!lastInteractionWasKeyboardRef.current) {
      setHeaderFocused(false);
    }
    return;
  }

  const { jumpSentinelTop, maxScrollY } = readScrollGeometry(domCache, scrollY);
  if (scrollY <= TOPBAR_REVEAL_TOP_Y || (jumpSentinelTop !== null && jumpSentinelTop > 0)) {
    setTopbarHidden(false);
    resetTracker(tracker, scrollY);
    return;
  }

  if (maxScrollY > TOPBAR_HIDE_MIN_SCROLL_Y && scrollY >= maxScrollY - TOPBAR_BOTTOM_BOUNCE_GUARD_PX) {
    tracker.lastScrollY = scrollY;
    return;
  }

  const stepDelta = scrollY - tracker.lastScrollY;
  if (stepDelta === 0) {
    return;
  }

  const direction: 1 | -1 = stepDelta > 0 ? 1 : -1;
  if (direction !== tracker.lastDirection) {
    tracker.lastDirection = direction;
    tracker.directionAnchorY = tracker.lastScrollY;
  }

  const cumulativeDelta = scrollY - tracker.directionAnchorY;
  const canHideAtPosition =
    jumpSentinelTop !== null ? jumpSentinelTop <= 0 : scrollY > TOPBAR_HIDE_MIN_SCROLL_Y;
  if (direction === 1 && canHideAtPosition && cumulativeDelta >= TOPBAR_HIDE_DELTA_PX) {
    if (!lastInteractionWasKeyboardRef.current) {
      setHeaderFocused(false);
    }
    setTopbarHidden(true);
    tracker.directionAnchorY = scrollY;
  } else if (direction === -1 && cumulativeDelta <= -TOPBAR_REVEAL_DELTA_PX) {
    setTopbarHidden(false);
    tracker.directionAnchorY = scrollY;
  }

  tracker.lastScrollY = scrollY;
}

export function useTopBarScrollAutoHide(params: {
  scrollTrackerRef: React.RefObject<TopBarScrollTracker>;
  lastInteractionWasKeyboardRef: React.RefObject<boolean>;
  setIsMobileViewport: (mobile: boolean) => void;
  setTopbarHidden: (hidden: boolean) => void;
  setHeaderFocused: (focused: boolean) => void;
}): void {
  const {
    scrollTrackerRef,
    lastInteractionWasKeyboardRef,
    setIsMobileViewport,
    setTopbarHidden,
    setHeaderFocused,
  } = params;

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const hadOpenDialogRef = { current: false };
    const domCache: TopBarScrollDomCache = {
      hasMutationObserver:
        typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && Boolean(document.body),
      dialogDirty: true,
      hasOpenDialog: false,
      layoutDirty: true,
      sentinel: null,
      sentinelDocTop: null,
      maxScrollY: 0,
    };
    let pendingFrame = false;
    let rafId: number | null = null;

    const markPointer = (): void => {
      lastInteractionWasKeyboardRef.current = false;
    };
    const markKeyboard = (event: KeyboardEvent): void => {
      if (KEYBOARD_NAV_KEYS.has(event.key)) {
        lastInteractionWasKeyboardRef.current = true;
      }
    };
    const evaluateScroll = (): void => {
      pendingFrame = false;
      rafId = null;
      evaluateMobileTopBarScroll({
        tracker: scrollTrackerRef.current,
        hadOpenDialogRef,
        domCache,
        lastInteractionWasKeyboardRef,
        setIsMobileViewport,
        setTopbarHidden,
        setHeaderFocused,
      });
    };
    const scheduleEvaluate = (): void => {
      if (pendingFrame) {
        return;
      }
      pendingFrame = true;
      const id = window.requestAnimationFrame(evaluateScroll);
      if (pendingFrame) {
        rafId = id;
      }
    };
    const handleResize = (): void => {
      domCache.layoutDirty = true;
      scheduleEvaluate();
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && typeof document !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        domCache.layoutDirty = true;
      });
      resizeObserver.observe(document.documentElement);
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.body) {
      mutationObserver = new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === 'childList') {
            domCache.dialogDirty = true;
            domCache.layoutDirty = true;
            break;
          }
          domCache.dialogDirty = true;
        }
      });
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['open', 'aria-modal', 'role'],
      });
    }

    document.addEventListener('pointerdown', markPointer, { capture: true, passive: true });
    document.addEventListener('touchstart', markPointer, { capture: true, passive: true });
    window.addEventListener('keydown', markKeyboard, { capture: true });
    window.addEventListener('scroll', scheduleEvaluate, { passive: true });
    window.addEventListener('resize', handleResize, { passive: true });
    return (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      document.removeEventListener('pointerdown', markPointer, { capture: true });
      document.removeEventListener('touchstart', markPointer, { capture: true });
      window.removeEventListener('keydown', markKeyboard, { capture: true });
      window.removeEventListener('scroll', scheduleEvaluate);
      window.removeEventListener('resize', handleResize);
    };
  }, [
    scrollTrackerRef,
    lastInteractionWasKeyboardRef,
    setIsMobileViewport,
    setTopbarHidden,
    setHeaderFocused,
  ]);
}

export function useTopBarVisibleOffsetCss(effectiveHidden: boolean): void {
  useIsomorphicLayoutEffect(() => {
    if (typeof document === 'undefined') {
      return undefined;
    }
    const root = document.documentElement;
    root.dataset['topbarHidden'] = effectiveHidden ? 'true' : 'false';
    root.style.setProperty('--topbar-visible-offset', effectiveHidden ? '0px' : 'var(--topbar-height)');
    return (): void => {
      root.dataset['topbarHidden'] = 'false';
      root.style.setProperty('--topbar-visible-offset', 'var(--topbar-height)');
    };
  }, [effectiveHidden]);
}

export function useCanvasChromeCollapse(params: {
  canvasChromeCollapsible: boolean;
  effectiveHidden: boolean;
  isOverlayOrMenuOpen: boolean;
  lastInteractionWasKeyboardRef: React.RefObject<boolean>;
  setHeaderFocused: (focused: boolean) => void;
  setTopbarHidden: (hidden: boolean) => void;
}): void {
  const {
    canvasChromeCollapsible,
    effectiveHidden,
    isOverlayOrMenuOpen,
    lastInteractionWasKeyboardRef,
    setHeaderFocused,
    setTopbarHidden,
  } = params;

  useEffect(() => {
    if (!canvasChromeCollapsible || typeof window === 'undefined') {
      return undefined;
    }
    const handleCanvasInteract = (): void => {
      if (window.innerWidth > MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH || isOverlayOrMenuOpen) {
        return;
      }
      if (!lastInteractionWasKeyboardRef.current) {
        setHeaderFocused(false);
      }
      setTopbarHidden(true);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && effectiveHidden && !isOverlayOrMenuOpen) {
        setTopbarHidden(false);
      }
    };
    window.addEventListener('kinloom:canvas-interact', handleCanvasInteract);
    window.addEventListener('keydown', handleKeyDown);
    return (): void => {
      window.removeEventListener('kinloom:canvas-interact', handleCanvasInteract);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    canvasChromeCollapsible,
    effectiveHidden,
    isOverlayOrMenuOpen,
    lastInteractionWasKeyboardRef,
    setHeaderFocused,
    setTopbarHidden,
  ]);
}

export function useHeaderFocusTracking(
  headerRef: React.RefObject<HTMLElement | null>,
  lastInteractionWasKeyboardRef: React.RefObject<boolean>,
  setHeaderFocused: (focused: boolean) => void
): void {
  useEffect(() => {
    const headerEl = headerRef.current;
    if (!headerEl) {
      return undefined;
    }
    const handleFocusIn = (event: FocusEvent): void => {
      setHeaderFocused(lastInteractionWasKeyboardRef.current && isFocusVisibleElement(event.target));
    };
    const handleFocusOut = (event: FocusEvent): void => {
      const next = event.relatedTarget as Node | null;
      if (!headerEl.contains(next)) {
        setHeaderFocused(false);
      } else {
        setHeaderFocused(lastInteractionWasKeyboardRef.current && isFocusVisibleElement(next));
      }
    };
    headerEl.addEventListener('focusin', handleFocusIn);
    headerEl.addEventListener('focusout', handleFocusOut);
    return (): void => {
      headerEl.removeEventListener('focusin', handleFocusIn);
      headerEl.removeEventListener('focusout', handleFocusOut);
    };
  }, [headerRef, lastInteractionWasKeyboardRef, setHeaderFocused]);
}

export function useOverlayCloseFocusReset(params: {
  isOverlayOrMenuOpen: boolean;
  wasOverlayOpenRef: React.RefObject<boolean>;
  scrollTrackerRef: React.RefObject<TopBarScrollTracker>;
  headerRef: React.RefObject<HTMLElement | null>;
  lastInteractionWasKeyboardRef: React.RefObject<boolean>;
  setHeaderFocused: (focused: boolean) => void;
}): void {
  const {
    isOverlayOrMenuOpen,
    wasOverlayOpenRef,
    scrollTrackerRef,
    headerRef,
    lastInteractionWasKeyboardRef,
    setHeaderFocused,
  } = params;

  useEffect(() => {
    const wasOpen = wasOverlayOpenRef.current;
    wasOverlayOpenRef.current = isOverlayOrMenuOpen;
    if (isOverlayOrMenuOpen) {
      return;
    }
    if (wasOpen && typeof window !== 'undefined') {
      resetTracker(scrollTrackerRef.current, Math.max(0, window.scrollY));
    }
    const headerEl = headerRef.current;
    if (!headerEl) {
      return;
    }
    const active = document.activeElement;
    const keepFocus =
      lastInteractionWasKeyboardRef.current && headerEl.contains(active) && isFocusVisibleElement(active);
    if (!keepFocus) {
      if (
        wasOpen &&
        !lastInteractionWasKeyboardRef.current &&
        active instanceof HTMLElement &&
        headerEl.contains(active)
      ) {
        active.blur();
      }
      setHeaderFocused(false);
    }
  }, [
    isOverlayOrMenuOpen,
    wasOverlayOpenRef,
    scrollTrackerRef,
    headerRef,
    lastInteractionWasKeyboardRef,
    setHeaderFocused,
  ]);
}

function focusNextMenuItem(items: readonly HTMLElement[], key: string): void {
  if (items.length === 0) {
    return;
  }
  const activeIdx = items.indexOf(document.activeElement as HTMLElement);
  const delta = key === 'ArrowDown' ? 1 : -1;
  const nextIdx = activeIdx === -1 ? 0 : (activeIdx + delta + items.length) % items.length;
  items[nextIdx]?.focus();
}

export function useDropdownMenuDismiss(params: {
  open: boolean;
  onClose: () => void;
  containerRef: React.RefObject<HTMLElement | null>;
  dropdownRef: React.RefObject<HTMLElement | null>;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  itemSelector?: string;
  preventScrollFocus?: boolean;
  ignoreMobileScrim?: boolean;
  onOutsideDismiss?: () => void;
}): void {
  const {
    open,
    onClose,
    containerRef,
    dropdownRef,
    triggerRef,
    itemSelector,
    preventScrollFocus = false,
    ignoreMobileScrim = false,
    onOutsideDismiss,
  } = params;

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const queryItems = (): HTMLElement[] =>
      itemSelector
        ? [...(dropdownRef.current?.querySelectorAll<HTMLElement>(itemSelector) ?? [])]
        : getVisibleMenuControls(dropdownRef.current);

    queryItems()[0]?.focus(preventScrollFocus ? { preventScroll: true } : undefined);

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (
        ignoreMobileScrim &&
        target instanceof Element &&
        target.closest('[data-testid="mobile-menu-scrim"]')
      ) {
        return;
      }
      const inContainer = Boolean(containerRef.current?.contains(target as Node));
      const inDropdown = Boolean(dropdownRef.current?.contains(target as Node));
      if (!inContainer && !inDropdown) {
        onClose();
        onOutsideDismiss?.();
      }
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        triggerRef.current?.focus(preventScrollFocus ? { preventScroll: true } : undefined);
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const items = queryItems();
        if (items.length > 0) {
          event.preventDefault();
          focusNextMenuItem(items, event.key);
        }
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return (): void => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [
    open,
    onClose,
    containerRef,
    dropdownRef,
    triggerRef,
    itemSelector,
    preventScrollFocus,
    ignoreMobileScrim,
    onOutsideDismiss,
  ]);
}
