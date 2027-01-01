import type React from 'react';
import { useEffect, useLayoutEffect } from 'react';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * Keeps CSS scroll-driven horizontal edge fades inactive whenever content stops overflowing
 * (preventing Blink from retaining a finished ScrollTimeline hold time across view switches or
 * viewport resizes, #103), synchronizes `data-overflowing` before first paint across all browsers,
 * and falls back to IntersectionObserver edge classes where `animation-timeline: scroll()` is
 * unsupported.
 */
export function useHorizontalScrollFade(
  scrollerRef: React.RefObject<HTMLElement | null>,
  depsKey: string
): void {
  useIsomorphicLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !depsKey) {
      return;
    }

    let wasOverflowing: boolean | null = null;
    const syncOverflow = (): void => {
      const isOverflowing = scroller.scrollWidth > scroller.clientWidth + 1;
      if (isOverflowing !== wasOverflowing) {
        scroller.dataset['overflowing'] = isOverflowing ? 'true' : 'false';
      }
      if ((!isOverflowing || wasOverflowing === false) && scroller.scrollLeft !== 0) {
        scroller.scrollLeft = 0;
      }
      wasOverflowing = isOverflowing;
    };

    syncOverflow();

    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(syncOverflow) : null;
    resizeObserver?.observe(scroller);

    const supportsScrollTimeline =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('animation-timeline', 'scroll()');

    if (supportsScrollTimeline || typeof IntersectionObserver !== 'function') {
      return () => {
        resizeObserver?.disconnect();
      };
    }

    const first = scroller.firstElementChild;
    const last = scroller.lastElementChild;
    if (!first || !last) {
      return () => {
        resizeObserver?.disconnect();
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const hasOverflow = entry.intersectionRatio < 1;
          if (entry.target === first) {
            scroller.classList.toggle('is-scrollable-start', hasOverflow);
          }
          if (entry.target === last) {
            scroller.classList.toggle('is-scrollable-end', hasOverflow);
          }
        }
      },
      { root: scroller, threshold: 1, rootMargin: '1px' }
    );

    observer.observe(first);
    if (last !== first) {
      observer.observe(last);
    }

    return () => {
      resizeObserver?.disconnect();
      observer.disconnect();
      scroller.classList.remove('is-scrollable-start', 'is-scrollable-end');
    };
  }, [scrollerRef, depsKey]);
}
