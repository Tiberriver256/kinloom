import type React from 'react';
import { useEffect } from 'react';

const STICKY_SUBBAR_CSS_VAR = '--sticky-subbar-height';

const activeSubbarHeights = new Map<symbol, number>();

export function syncStickySubbarHeightVar(): void {
  if (typeof document === 'undefined') {
    return;
  }
  const rootEl = document.documentElement;
  if (!rootEl) {
    return;
  }
  let maxHeight = 0;
  for (const height of activeSubbarHeights.values()) {
    if (height > maxHeight) {
      maxHeight = height;
    }
  }
  if (maxHeight > 0) {
    rootEl.style.setProperty(STICKY_SUBBAR_CSS_VAR, `${maxHeight}px`);
  } else {
    rootEl.style.removeProperty(STICKY_SUBBAR_CSS_VAR);
  }
}

export function measureStickySubbarHeight(
  el: HTMLElement | null,
  observedBorderBoxHeight?: number,
  observedContentHeight?: number
): number {
  if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return 0;
  }
  const computed = window.getComputedStyle(el);
  if (computed.position !== 'sticky' || computed.display === 'none' || computed.visibility === 'hidden') {
    return 0;
  }
  if (
    typeof observedBorderBoxHeight === 'number' &&
    Number.isFinite(observedBorderBoxHeight) &&
    observedBorderBoxHeight > 0
  ) {
    return Math.ceil(observedBorderBoxHeight);
  }
  const rectHeight = el.getBoundingClientRect().height;
  if (Number.isFinite(rectHeight) && rectHeight > 0) {
    return Math.ceil(rectHeight);
  }
  if (
    typeof observedContentHeight === 'number' &&
    Number.isFinite(observedContentHeight) &&
    observedContentHeight > 0
  ) {
    return Math.ceil(observedContentHeight);
  }
  return 0;
}

/**
 * Measures an active `position: sticky` subbar element and synchronizes the largest
 * active sticky subbar height to `--sticky-subbar-height` on `document.documentElement`.
 *
 * Non-sticky elements (for example `.timeline-spine` on desktop viewports) contribute `0px`,
 * and unmounting removes the entry and clears `--sticky-subbar-height` when no sticky
 * subbars remain active.
 */
export function useStickySubbarOffset(elementRef: React.RefObject<HTMLElement | null>, active = true): void {
  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof document === 'undefined') {
      return undefined;
    }
    const el = elementRef.current;
    if (!el) {
      return undefined;
    }

    const entryKey = Symbol('sticky-subbar');
    let cancelled = false;
    let pendingResizeFrame = false;
    let resizeRafId: number | null = null;

    const publishHeight = (observedBorderBoxHeight?: number, observedContentHeight?: number): void => {
      if (cancelled) {
        return;
      }
      const nextHeight = measureStickySubbarHeight(el, observedBorderBoxHeight, observedContentHeight);
      if (activeSubbarHeights.get(entryKey) === nextHeight) {
        return;
      }
      activeSubbarHeights.set(entryKey, nextHeight);
      syncStickySubbarHeightVar();
    };

    const handleResize = (): void => {
      if (typeof window.requestAnimationFrame !== 'function') {
        publishHeight();
        return;
      }
      if (pendingResizeFrame) {
        return;
      }
      pendingResizeFrame = true;
      const id = window.requestAnimationFrame(() => {
        pendingResizeFrame = false;
        resizeRafId = null;
        publishHeight();
      });
      if (pendingResizeFrame) {
        resizeRafId = id;
      }
    };

    const handleFallbackMeasure = (): void => {
      publishHeight();
    };

    const hasResizeObserver = typeof ResizeObserver !== 'undefined';
    const onResize = hasResizeObserver ? handleResize : handleFallbackMeasure;

    let observer: ResizeObserver | null = null;
    if (hasResizeObserver) {
      observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        const boxSizes = entry?.borderBoxSize;
        const firstBox = Array.isArray(boxSizes) ? boxSizes[0] : boxSizes;
        const borderBoxHeight = firstBox?.blockSize;
        const contentHeight = entry?.contentRect?.height;
        publishHeight(borderBoxHeight, contentHeight);
      });
      observer.observe(el, { box: 'border-box' });
    } else {
      handleFallbackMeasure();
      void document.fonts?.ready?.then(handleFallbackMeasure);
    }
    window.addEventListener('resize', onResize, { passive: true });

    return (): void => {
      cancelled = true;
      window.removeEventListener('resize', onResize);
      if (resizeRafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(resizeRafId);
      }
      observer?.disconnect();
      activeSubbarHeights.delete(entryKey);
      syncStickySubbarHeightVar();
    };
  }, [elementRef, active]);
}
